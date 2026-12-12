/**
 * Cross-tablet Web Audio Microphone Engine (Xiaomi Android Chrome + iPadOS Safari).
 *
 * Key fixes from real-device testing:
 * 1. Xiaomi Android Chrome startup reliability:
 *    - Single-call `{ ideal: false }` constraints (never burns transient user gesture on retry)
 *    - Dedicated mic AudioContext created cleanly with non-blocking timeout-guarded `resume()`
 *      so `await ctx.resume()` can NEVER hang `toggleMic()` forever
 *    - Hidden muted `<audio>` stream anchor so Android Chrome WebRTC always pumps audio frames
 * 2. iPad Safari zero-false-positive hardening:
 *    - Skips initial zero-filled CoreAudio/Android ADC warm-up frames before calibrating room floor
 *    - Calibrates BOTH broadband RMS AND per-bin room noise spectrum (`roomFloorBuf`)
 *    - Linear-power 2-frame EMA (`smoothFreqBuf`) + pre-strike `baselineFreqBuf` eliminates
 *      Rayleigh noise spikes and fake onset rises in silence
 *    - 2-consecutive-frame pitch confirmation + 190ms speaker-click suppression
 */

import { computeRms, evaluateTargetMidi, detectMonitorPitch } from './dsp.js?v=5';

function raceTimeout(promise, ms, timeoutMessage = null) {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (timeoutMessage) reject(new Error(timeoutMessage));
      else resolve(false);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class MicEngine {
  constructor() {
    this.ctx = null;
    this.ownsContext = false;
    this.stream = null;
    this.audioKeepAlive = null;
    this.source = null;
    this.hpFilter = null;
    this.lpFilter = null;
    this.timeAnalyser = null;
    this.freqAnalyser = null;
    this.silentGain = null;

    this.timeBuf = null;
    this.bassTimeBuf = null;
    this.rawFreqBuf = null;
    this.smoothPowerBuf = null;
    this.smoothFreqBuf = null;
    this.baselineFreqBuf = null;
    this.onsetDeltaBuf = null;
    this.roomFloorBuf = null;

    this.active = false;
    this.starting = false;
    this.sensitivity01 = 0.55; // Balanced upright default (0 = strict, 1 = very sensitive)
    this.calibratedFloorRms = 0.0025;

    // Warmup-aware room calibration state
    this.calibrating = false;
    this.calibWarmupDeadlineMs = 0;
    this.calibStartedSampling = false;
    this.calibrationSamples = [];
    this.calibrationEndMs = 0;
    this.onCalibrationDone = null;

    // Frame telemetry & onset state
    this.lastSampleMs = 0;
    this.lastRms = 0;
    this.prevRms = 0;
    this.lastAttackMs = 0;
    this.lastStrongAttackMs = 0;
    this.hasPrevSpectrum = false;
    this.suppressUntilMs = 0;
    this.lastMonitorReadMs = 0;
    this.monitorNote = null;
    this.monitorHoldUntilMs = 0;

    // 2-frame confirmation & per-MIDI debounce
    this.candidateStreak = new Map(); // midi -> consecutive frame count
    this.lastMidiTriggerMs = new Map();
  }

  get sensitivityBiasDb() {
    // sensitivity 0.55 -> 0 dB neutral; 0 -> +3.3 dB stricter; 1 -> -2.7 dB more sensitive
    return (0.55 - this.sensitivity01) * 6.0;
  }

  getEffectiveRmsGate() {
    // Minimum absolute gate + at least 2.35x calibrated ambient room RMS
    const base = 0.032 * Math.pow(0.055, this.sensitivity01); // ~0.0065 at 0.55
    const roomGate = this.calibratedFloorRms * (2.65 - this.sensitivity01 * 0.55); // ~2.35x at 0.55
    return Math.max(base, Math.min(0.08, roomGate));
  }

  setSensitivity(level01) {
    this.sensitivity01 = Math.max(0, Math.min(1, Number(level01)));
  }

  /**
   * Suppress mic triggers for 190ms after tablet speaker clicks (covers speaker
   * output latency + the 8192-sample 170ms FFT buffer window).
   */
  suppressFor(ms = 190) {
    this.suppressUntilMs = Math.max(this.suppressUntilMs, performance.now() + ms);
  }

  resetTriggers() {
    this.lastMidiTriggerMs.clear();
    this.candidateStreak.clear();
    this.lastAttackMs = 0;
    this.lastStrongAttackMs = 0;
    if (this.onsetDeltaBuf) this.onsetDeltaBuf.fill(0);
    if (this.smoothFreqBuf && this.baselineFreqBuf && this.hasPrevSpectrum) {
      this.baselineFreqBuf.set(this.smoothFreqBuf);
    }
  }

  notifyMidiMatched(midi, nowMs = performance.now()) {
    this.lastMidiTriggerMs.set(midi, nowMs);
    this.candidateStreak.delete(midi);
  }

  wasRecentlyTriggered(midi, nowMs = performance.now(), windowMs = 165) {
    const prev = this.lastMidiTriggerMs.get(midi);
    return prev !== undefined && (nowMs - prev) < windowMs;
  }

  startCalibration(durationMs = 850, onDone = null) {
    if (!this.active) return;
    const now = performance.now();
    this.calibrating = true;
    this.calibStartedSampling = false;
    this.calibWarmupDeadlineMs = now + 1100; // Wait up to 1.1s for non-zero ADC samples
    this.calibDurationMs = durationMs;
    this.calibrationSamples = [];
    this.calibrationEndMs = now + durationMs + 1100;
    this.onCalibrationDone = onDone;
    if (this.roomFloorBuf) this.roomFloorBuf.fill(-110);
  }

  async start() {
    if (this.active) return true;
    if (this.starting) return false;

    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Mic requires HTTPS (GitHub Pages) and browser permission.');
    }

    this.starting = true;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API is not supported on this browser.');
      }

      // Create dedicated mic AudioContext synchronously inside user tap gesture
      // (avoids Android sample-rate / suspended conflict with pre-existing playback AudioContext)
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.ownsContext = true;
      if (ctx.state === 'suspended') {
        // Kick off resume synchronously during user gesture (do NOT await yet!)
        ctx.resume().catch(() => {});
      }

      // Use `{ ideal: false }` so Android/Xiaomi stereo HALs never reject the first call
      let stream;
      try {
        stream = await raceTimeout(
          navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: { ideal: false },
              noiseSuppression: { ideal: false },
              autoGainControl: { ideal: false },
            },
            video: false,
          }),
          15000,
          'Mic permission timed out — check Chrome/Android microphone permission.'
        );
      } catch (err) {
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
          throw new Error('Mic blocked — allow Microphone in Chrome site settings & Android app permissions.');
        }
        if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
          throw new Error('No microphone hardware detected on this device.');
        }
        if (err?.name === 'NotReadableError' || err?.name === 'TrackStartError') {
          throw new Error('Microphone is busy in another app. Close other voice/recorder apps and retry.');
        }
        throw err;
      }

      // Non-blocking resume check (never hangs if mobile browser deferred gesture state!)
      if (ctx.state === 'suspended') {
        await raceTimeout(ctx.resume().catch(() => {}), 450);
      }

      // Hidden muted <audio> element ensures Chromium/Xiaomi Android actively pumps WebRTC MediaStream frames
      try {
        const keepAlive = document.createElement('audio');
        keepAlive.muted = true;
        keepAlive.autoplay = true;
        keepAlive.setAttribute('playsinline', '');
        keepAlive.srcObject = stream;
        keepAlive.play().catch(() => {});
        this.audioKeepAlive = keepAlive;
      } catch {}

      this.stream = stream;
      this.source = ctx.createMediaStreamSource(stream);

      // Acoustic upright piano passband: cut <45 Hz floor rumble & >5.8 kHz hiss
      this.hpFilter = ctx.createBiquadFilter();
      this.hpFilter.type = 'highpass';
      this.hpFilter.frequency.value = 45;
      this.hpFilter.Q.value = 0.707;

      this.lpFilter = ctx.createBiquadFilter();
      this.lpFilter.type = 'lowpass';
      this.lpFilter.frequency.value = 5800;
      this.lpFilter.Q.value = 0.707;

      this.timeAnalyser = ctx.createAnalyser();
      this.timeAnalyser.fftSize = 4096;
      this.timeAnalyser.smoothingTimeConstant = 0.0;

      this.freqAnalyser = ctx.createAnalyser();
      this.freqAnalyser.fftSize = 8192;
      this.freqAnalyser.smoothingTimeConstant = 0.0;

      this.silentGain = ctx.createGain();
      this.silentGain.gain.value = 0;

      this.source.connect(this.hpFilter);
      this.hpFilter.connect(this.lpFilter);
      this.lpFilter.connect(this.timeAnalyser);
      this.lpFilter.connect(this.freqAnalyser);
      this.lpFilter.connect(this.silentGain);
      this.silentGain.connect(ctx.destination);

      this.timeBuf = new Float32Array(this.timeAnalyser.fftSize);
      this.bassTimeBuf = new Float32Array(this.freqAnalyser.fftSize);
      const bins = this.freqAnalyser.frequencyBinCount;
      this.rawFreqBuf = new Float32Array(bins);
      this.smoothPowerBuf = new Float32Array(bins);
      this.smoothFreqBuf = new Float32Array(bins).fill(-100);
      this.baselineFreqBuf = new Float32Array(bins).fill(-100);
      this.onsetDeltaBuf = new Float32Array(bins);
      this.roomFloorBuf = new Float32Array(bins).fill(-95);

      this.hasPrevSpectrum = false;
      this.lastRms = 0;
      this.prevRms = 0;
      this.lastSampleMs = performance.now();
      this.monitorNote = null;
      this.resetTriggers();
      this.active = true;
      return true;
    } catch (err) {
      this.stop();
      throw err;
    } finally {
      this.starting = false;
    }
  }

  /**
   * Ensure the mic AudioContext isn't suspended on a later user tap (e.g. pressing Play).
   */
  resumeIfNeeded() {
    if (this.active && this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  stop() {
    this.active = false;
    this.starting = false;
    this.calibrating = false;
    this.monitorNote = null;

    try { this.source?.disconnect(); } catch {}
    try { this.hpFilter?.disconnect(); } catch {}
    try { this.lpFilter?.disconnect(); } catch {}
    try { this.timeAnalyser?.disconnect(); } catch {}
    try { this.freqAnalyser?.disconnect(); } catch {}
    try { this.silentGain?.disconnect(); } catch {}

    this.source = null;
    this.hpFilter = null;
    this.lpFilter = null;
    this.timeAnalyser = null;
    this.freqAnalyser = null;
    this.silentGain = null;

    if (this.audioKeepAlive) {
      try {
        this.audioKeepAlive.pause();
        this.audioKeepAlive.srcObject = null;
      } catch {}
      this.audioKeepAlive = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }

    if (this.ctx && this.ownsContext) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }

    // iPadOS Safari workaround: kick audioSession out of play-and-record so speaker volume recovers
    try {
      if (navigator.audioSession && 'type' in navigator.audioSession) {
        navigator.audioSession.type = 'playback';
        navigator.audioSession.type = 'auto';
      }
    } catch {}
  }

  /**
   * Sample current audio buffers once per animation frame.
   * Always computes lightweight live pitch monitor so the top-bar Mic pill
   * can show `Live · C4` when you play a key and stay calm `Live` in silence.
   */
  sample(nowMs = performance.now()) {
    if (!this.active || !this.timeAnalyser || !this.freqAnalyser || !this.ctx) {
      return { active: false, calibrating: false, level01: 0, rms: 0, monitorNote: null };
    }

    const dtMs = Math.max(4, Math.min(80, nowMs - this.lastSampleMs));
    this.lastSampleMs = nowMs;

    this.timeAnalyser.getFloatTimeDomainData(this.timeBuf);
    this.freqAnalyser.getFloatTimeDomainData(this.bassTimeBuf);
    this.freqAnalyser.getFloatFrequencyData(this.rawFreqBuf);

    const fastRms = computeRms(this.timeBuf, 512);
    const slowRms = computeRms(this.timeBuf, 2048);

    // 1. Linear-power 2-frame EMA spectrum + pre-strike baseline spectrum
    const len = this.rawFreqBuf.length;
    const decay = Math.exp(-dtMs / 85);

    if (!this.hasPrevSpectrum) {
      if (slowRms > 1e-6) {
        for (let i = 0; i < len; i++) {
          const db = Number.isFinite(this.rawFreqBuf[i]) ? Math.max(-120, this.rawFreqBuf[i]) : -110;
          this.smoothPowerBuf[i] = Math.pow(10, db / 10);
          this.smoothFreqBuf[i] = db;
          this.baselineFreqBuf[i] = db;
          this.onsetDeltaBuf[i] = 0;
        }
        this.hasPrevSpectrum = true;
      }
    } else {
      for (let i = 0; i < len; i++) {
        const rawDb = Number.isFinite(this.rawFreqBuf[i]) ? Math.max(-120, this.rawFreqBuf[i]) : -110;
        const rawPow = Math.pow(10, rawDb / 10);
        const smPow = this.smoothPowerBuf[i] * 0.52 + rawPow * 0.48;
        this.smoothPowerBuf[i] = smPow;

        const smDb = 10 * Math.log10(Math.max(1e-12, smPow));
        this.smoothFreqBuf[i] = smDb;

        // Pre-strike baseline tracks ambient/sustain slowly, freezing slightly during sharp upward jumps
        const baseDb = this.baselineFreqBuf[i];
        const riseAboveBase = smDb - baseDb;
        const alphaBase = riseAboveBase > 5.5 ? 0.018 : 0.12;
        this.baselineFreqBuf[i] = baseDb + (smDb - baseDb) * alphaBase;

        const posOnset = Math.max(0, riseAboveBase);
        this.onsetDeltaBuf[i] = Math.max(this.onsetDeltaBuf[i] * decay, posOnset);
      }
    }

    // 2. Warmup-safe Room Calibration (skips zero-filled hardware startup frames!)
    if (this.calibrating) {
      if (!this.calibStartedSampling) {
        if (slowRms > 1e-6 || nowMs >= this.calibWarmupDeadlineMs) {
          this.calibStartedSampling = true;
          this.calibrationEndMs = nowMs + (this.calibDurationMs || 800);
        }
      }

      if (this.calibStartedSampling) {
        if (slowRms > 1e-6) {
          this.calibrationSamples.push(slowRms);
          if (this.hasPrevSpectrum) {
            for (let i = 0; i < len; i++) {
              // Capture upper envelope of room hum/noise per frequency bin
              if (this.smoothFreqBuf[i] > this.roomFloorBuf[i]) {
                this.roomFloorBuf[i] = this.smoothFreqBuf[i];
              }
            }
          }
        }

        if (nowMs >= this.calibrationEndMs) {
          this.calibrating = false;
          if (this.calibrationSamples.length > 0) {
            const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
            const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.90))];
            this.calibratedFloorRms = Math.max(0.0018, p90);
          } else {
            this.calibratedFloorRms = 0.0035;
          }
          this.resetTriggers();
          if (typeof this.onCalibrationDone === 'function') {
            this.onCalibrationDone(this.calibratedFloorRms);
          }
        }
      }
    }

    const rmsGate = this.getEffectiveRmsGate();
    const jumpRatio = fastRms / Math.max(rmsGate * 0.85, this.lastRms, 0.002);
    if (fastRms > rmsGate && jumpRatio >= 1.58) {
      this.lastAttackMs = nowMs;
      if (jumpRatio >= 2.15) {
        this.lastStrongAttackMs = nowMs;
      }
    }

    this.prevRms = this.lastRms;
    this.lastRms = slowRms;

    // 3. Throttled Live Pitch Monitor (~11 Hz) for top-bar Mic pill & Settings readout
    if (!this.calibrating && nowMs >= this.suppressUntilMs && (nowMs - this.lastMonitorReadMs) >= 90) {
      this.lastMonitorReadMs = nowMs;
      if (slowRms >= rmsGate && this.hasPrevSpectrum) {
        const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
        const detected = detectMonitorPitch({
          freqBuf: this.smoothFreqBuf,
          roomFloorBuf: this.roomFloorBuf,
          timeBuf: this.bassTimeBuf,
          sampleRate: this.ctx.sampleRate,
          binHz,
          minSnrDb: Math.max(10.0, 12.5 + this.sensitivityBiasDb),
        });
        if (detected) {
          this.monitorNote = detected;
          this.monitorHoldUntilMs = nowMs + 360;
        } else if (nowMs > this.monitorHoldUntilMs) {
          this.monitorNote = null;
        }
      } else if (nowMs > this.monitorHoldUntilMs) {
        this.monitorNote = null;
      }
    }

    // Meter bar relative to calibrated gate (stays near 0% in quiet room, rises cleanly on key strike)
    const cleanRms = Math.max(0, slowRms - this.calibratedFloorRms * 1.1);
    const level01 = Math.max(0, Math.min(1, Math.log10(1 + cleanRms * 85) / Math.log10(1 + 14)));

    return {
      active: true,
      calibrating: this.calibrating,
      level01,
      rms: slowRms,
      monitorNote: this.monitorNote,
    };
  }

  /**
   * Check whether a specific expected piano MIDI pitch is being struck right now.
   * Requires 2 consecutive matching frames (~16–33ms) so single-frame clicks/noise never false-fire.
   */
  checkTargetPitch(midi, options = {}, nowMs = performance.now()) {
    if (!this.active || this.calibrating || !this.hasPrevSpectrum || !this.ctx || !this.freqAnalyser) {
      return { matched: false, confidence: 0, reason: 'inactive' };
    }
    if (nowMs < this.suppressUntilMs) {
      this.candidateStreak.set(midi, 0);
      return { matched: false, confidence: 0, reason: 'suppressed-click' };
    }
    if (this.lastRms < this.getEffectiveRmsGate()) {
      this.candidateStreak.set(midi, 0);
      return { matched: false, confidence: 0, reason: 'below-noise-gate' };
    }
    if (this.wasRecentlyTriggered(midi, nowMs, 165)) {
      return { matched: false, confidence: 0, reason: 'debounced' };
    }

    const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
    const hasGlobalAttack = (nowMs - this.lastAttackMs) <= 120;
    const hasStrongAttack = (nowMs - this.lastStrongAttackMs) <= 120;

    const res = evaluateTargetMidi(
      midi,
      {
        freqBuf: this.smoothFreqBuf,
        deltaBuf: this.onsetDeltaBuf,
        roomFloorBuf: this.roomFloorBuf,
        timeBuf: this.bassTimeBuf,
        sampleRate: this.ctx.sampleRate,
        binHz,
        hasGlobalAttack,
        hasStrongAttack,
        sensitivityBias: this.sensitivityBiasDb,
      },
      options
    );

    if (!res.matched) {
      this.candidateStreak.set(midi, 0);
      return res;
    }

    const nextStreak = (this.candidateStreak.get(midi) || 0) + 1;
    this.candidateStreak.set(midi, nextStreak);
    if (nextStreak < 2) {
      return { matched: false, confidence: res.confidence, reason: 'awaiting-2nd-frame' };
    }

    return res;
  }
}
