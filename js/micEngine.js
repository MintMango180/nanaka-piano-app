/**
 * Cross-tablet Low-Latency Web Audio Microphone Engine (Xiaomi Android Chrome + iPadOS Safari).
 *
 * Key architecture:
 * 1. Low latency for rhythm-game feel:
 *    - 4096-sample main pitch FFT (~85ms window, half the lag of 8192)
 *    - Separate 8192-sample time-only buffer for deep-bass Goertzel (zero FFT lag)
 *    - 5.3ms fast time-domain hammer-attack timestamping (`eventAgeMs`) so timing scores
 *      reflect the actual hammer impact instead of waiting for FFT + 2-frame confirmation
 * 2. Zero false positives & zero early-sustain bleed:
 *    - Warmup-safe calibration captures both broadband RMS and per-bin `roomFloorBuf`
 *    - 4-frame (~65ms) short-window spectral flux ring buffer so notes struck way too early
 *      and held cannot falsely trigger upcoming notes
 *    - 2-consecutive-frame pitch confirmation
 * 3. Xiaomi Android Chrome reliability:
 *    - Dedicated mic AudioContext created synchronously in tap gesture + timeout-guarded resume
 *    - Single-call `{ ideal: false }` constraints + hidden muted `<audio>` keep-alive
 *    - Low-band (<1 kHz) piano strike detector for built-in 4-beat Latency Sync calibration
 */

import {
  computeRms,
  computeLowBandRms,
  evaluateTargetMidi,
  detectMonitorPitch,
} from './dsp.js?v=13';

const SPEC_HIST_LEN = 4; // ~65ms history at 60fps for short-window spectral flux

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
    this.bassAnalyser = null;
    this.silentGain = null;

    this.timeBuf = null;
    this.bassTimeBuf = null;
    this.rawFreqBuf = null;
    this.smoothPowerBuf = null;
    this.smoothFreqBuf = null;
    this.specHistory = [];
    this.specHistIdx = 0;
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
    this.calibDurationMs = 850;
    this.calibrationSamples = [];
    this.calibrationEndMs = 0;
    this.onCalibrationDone = null;

    // Frame telemetry & hammer attack timestamping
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

    // Sync calibration strike tracking (low-band <1kHz, immune to 3.4kHz clicks)
    this.syncMode = false;
    this.syncPendingAttackMs = 0;
    this.syncLastReportedMs = 0;
    this.latestSyncStrike = null;

    // 2-frame confirmation & per-MIDI debounce
    this.candidateStreak = new Map();       // midi -> consecutive frame count
    this.candidateFirstSeenMs = new Map();  // midi -> timestamp of 1st confirmation frame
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

  setSyncMode(enabled) {
    this.syncMode = Boolean(enabled);
    this.syncPendingAttackMs = 0;
    this.syncLastReportedMs = 0;
    this.latestSyncStrike = null;
  }

  consumeSyncStrike() {
    const s = this.latestSyncStrike;
    this.latestSyncStrike = null;
    return s;
  }

  /**
   * Brief mic suppression (used only for count-in clicks before beat 0).
   */
  suppressFor(ms = 90) {
    this.suppressUntilMs = Math.max(this.suppressUntilMs, performance.now() + ms);
  }

  resetTriggers() {
    this.lastMidiTriggerMs.clear();
    this.candidateStreak.clear();
    this.candidateFirstSeenMs.clear();
    this.lastAttackMs = 0;
    this.lastStrongAttackMs = 0;
    if (this.onsetDeltaBuf) this.onsetDeltaBuf.fill(0);
    if (this.smoothFreqBuf && this.hasPrevSpectrum && this.specHistory.length > 0) {
      for (const h of this.specHistory) h.set(this.smoothFreqBuf);
    }
  }

  notifyMidiMatched(midi, nowMs = performance.now()) {
    this.lastMidiTriggerMs.set(midi, nowMs);
    this.candidateStreak.delete(midi);
    this.candidateFirstSeenMs.delete(midi);
  }

  wasRecentlyTriggered(midi, nowMs = performance.now(), windowMs = 155) {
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

      // Dedicated mic AudioContext created synchronously inside the user tap gesture
      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this.ownsContext = true;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      // Single-call `{ ideal: false }` constraints so Android/Xiaomi HALs never burn the user gesture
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

      // Non-blocking resume check (never hangs if mobile browser deferred gesture state)
      if (ctx.state === 'suspended') {
        await raceTimeout(ctx.resume().catch(() => {}), 450);
      }

      // Hidden muted <audio> anchor ensures Chromium/Xiaomi Android always pumps WebRTC audio frames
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

      // Fast time-domain analyser for 5ms hammer attack transient detection
      this.timeAnalyser = ctx.createAnalyser();
      this.timeAnalyser.fftSize = 2048;
      this.timeAnalyser.smoothingTimeConstant = 0.0;

      // Low-latency 4096-sample FFT (~85ms window = half the lag of 8192)
      this.freqAnalyser = ctx.createAnalyser();
      this.freqAnalyser.fftSize = 4096;
      this.freqAnalyser.smoothingTimeConstant = 0.0;

      // Time-only 8192 buffer for deep-bass Goertzel (no FFT computed on this node)
      this.bassAnalyser = ctx.createAnalyser();
      this.bassAnalyser.fftSize = 8192;
      this.bassAnalyser.smoothingTimeConstant = 0.0;

      this.silentGain = ctx.createGain();
      this.silentGain.gain.value = 0;

      this.source.connect(this.hpFilter);
      this.hpFilter.connect(this.lpFilter);
      this.lpFilter.connect(this.timeAnalyser);
      this.lpFilter.connect(this.freqAnalyser);
      this.lpFilter.connect(this.bassAnalyser);
      this.lpFilter.connect(this.silentGain);
      this.silentGain.connect(ctx.destination);

      this.timeBuf = new Float32Array(this.timeAnalyser.fftSize);
      this.bassTimeBuf = new Float32Array(this.bassAnalyser.fftSize);
      const bins = this.freqAnalyser.frequencyBinCount;
      this.rawFreqBuf = new Float32Array(bins);
      this.smoothPowerBuf = new Float32Array(bins);
      this.smoothFreqBuf = new Float32Array(bins).fill(-100);
      this.specHistory = Array.from({ length: SPEC_HIST_LEN }, () => new Float32Array(bins).fill(-100));
      this.specHistIdx = 0;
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

  resumeIfNeeded() {
    if (this.active && this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  stop() {
    this.active = false;
    this.starting = false;
    this.calibrating = false;
    this.syncMode = false;
    this.latestSyncStrike = null;
    this.monitorNote = null;

    try { this.source?.disconnect(); } catch {}
    try { this.hpFilter?.disconnect(); } catch {}
    try { this.lpFilter?.disconnect(); } catch {}
    try { this.timeAnalyser?.disconnect(); } catch {}
    try { this.freqAnalyser?.disconnect(); } catch {}
    try { this.bassAnalyser?.disconnect(); } catch {}
    try { this.silentGain?.disconnect(); } catch {}

    this.source = null;
    this.hpFilter = null;
    this.lpFilter = null;
    this.timeAnalyser = null;
    this.freqAnalyser = null;
    this.bassAnalyser = null;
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

    // iPadOS Safari workaround: restore playback audioSession so speaker volume recovers
    try {
      if (navigator.audioSession && 'type' in navigator.audioSession) {
        navigator.audioSession.type = 'playback';
        navigator.audioSession.type = 'auto';
      }
    } catch {}
  }

  /**
   * Sample current audio buffers once per animation frame.
   */
  sample(nowMs = performance.now()) {
    if (!this.active || !this.timeAnalyser || !this.freqAnalyser || !this.bassAnalyser || !this.ctx) {
      return { active: false, calibrating: false, level01: 0, rms: 0, monitorNote: null };
    }

    const dtMs = Math.max(4, Math.min(80, nowMs - this.lastSampleMs));
    this.lastSampleMs = nowMs;

    this.timeAnalyser.getFloatTimeDomainData(this.timeBuf);
    this.bassAnalyser.getFloatTimeDomainData(this.bassTimeBuf);
    this.freqAnalyser.getFloatFrequencyData(this.rawFreqBuf);

    // 5.3ms fast hammer window vs preceding 21ms pre-attack window
    const fastRms = computeRms(this.timeBuf, 256, 0);
    const preAttackRms = computeRms(this.timeBuf, 1024, 256);
    const slowRms = computeRms(this.timeBuf, 1536, 0);

    // 1. Linear-power 2-frame EMA spectrum + 4-frame (~65ms) short-window spectral flux
    // (Prevents both Rayleigh noise spikes AND sustained early notes from posing as fresh attacks!)
    const len = this.rawFreqBuf.length;
    const decay = Math.exp(-dtMs / 55);

    if (!this.hasPrevSpectrum) {
      if (slowRms > 1e-6) {
        for (let i = 0; i < len; i++) {
          const db = Number.isFinite(this.rawFreqBuf[i]) ? Math.max(-120, this.rawFreqBuf[i]) : -110;
          this.smoothPowerBuf[i] = Math.pow(10, db / 10);
          this.smoothFreqBuf[i] = db;
          this.onsetDeltaBuf[i] = 0;
        }
        for (const h of this.specHistory) h.set(this.smoothFreqBuf);
        this.specHistIdx = 0;
        this.hasPrevSpectrum = true;
      }
    } else {
      const oldestHist = this.specHistory[this.specHistIdx];
      for (let i = 0; i < len; i++) {
        const rawDb = Number.isFinite(this.rawFreqBuf[i]) ? Math.max(-120, this.rawFreqBuf[i]) : -110;
        const rawPow = Math.pow(10, rawDb / 10);
        // Slightly snappier EMA (0.42 old / 0.58 new) for lower latency while smoothing Rayleigh nulls
        const smPow = this.smoothPowerBuf[i] * 0.42 + rawPow * 0.58;
        this.smoothPowerBuf[i] = smPow;

        const smDb = 10 * Math.log10(Math.max(1e-12, smPow));
        this.smoothFreqBuf[i] = smDb;

        const shortFlux = Math.max(0, smDb - oldestHist[i]);
        this.onsetDeltaBuf[i] = Math.max(this.onsetDeltaBuf[i] * decay, shortFlux);
      }
      // Overwrite oldest slot with current frame & advance ring index
      oldestHist.set(this.smoothFreqBuf);
      this.specHistIdx = (this.specHistIdx + 1) % SPEC_HIST_LEN;
    }

    // 2. Warmup-safe Room Calibration (skips zero-filled hardware startup frames)
    if (this.calibrating) {
      if (!this.calibStartedSampling) {
        if (slowRms > 1e-6 || nowMs >= this.calibWarmupDeadlineMs) {
          this.calibStartedSampling = true;
          this.calibrationEndMs = nowMs + (this.calibDurationMs || 850);
        }
      }

      if (this.calibStartedSampling) {
        if (slowRms > 1e-6) {
          this.calibrationSamples.push(slowRms);
          if (this.hasPrevSpectrum) {
            for (let i = 0; i < len; i++) {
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

    // 3. Fast leading-edge hammer transient timestamping (5.3ms precision!)
    const rmsGate = this.getEffectiveRmsGate();
    const jumpRatio = fastRms / Math.max(rmsGate * 0.78, preAttackRms, 0.002);
    if (fastRms > rmsGate && jumpRatio >= 1.55) {
      // Latch the LEADING EDGE of the hammer strike (don't keep overwriting as the sound swells)
      if ((nowMs - this.lastAttackMs) > 45) {
        this.lastAttackMs = nowMs;
      }
      if (jumpRatio >= 2.10 && (nowMs - this.lastStrongAttackMs) > 45) {
        this.lastStrongAttackMs = nowMs;
      }
    }

    // 4. Sync calibration low-band piano strike detector (immune to 3.4 kHz sync click!)
    if (this.syncMode && !this.calibrating && this.hasPrevSpectrum) {
      const lowFast = computeLowBandRms(this.timeBuf, this.ctx.sampleRate, 384, 0);
      const lowPre = computeLowBandRms(this.timeBuf, this.ctx.sampleRate, 1024, 384);
      const lowGate = Math.max(rmsGate * 0.85, 0.0045);
      if (lowFast > lowGate && lowFast / Math.max(lowGate * 0.75, lowPre, 0.0018) >= 1.65) {
        if ((nowMs - this.syncPendingAttackMs) > 220 && (nowMs - this.syncLastReportedMs) > 260) {
          this.syncPendingAttackMs = nowMs;
        }
      }

      if (this.syncPendingAttackMs > 0) {
        const age = nowMs - this.syncPendingAttackMs;
        if (age > 130) {
          // Timed out without confirming a tonal piano key (was a non-piano knock/click)
          this.syncPendingAttackMs = 0;
        } else if (age >= 12) {
          const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
          const confirmed = detectMonitorPitch({
            freqBuf: this.smoothFreqBuf,
            roomFloorBuf: this.roomFloorBuf,
            timeBuf: this.bassTimeBuf,
            sampleRate: this.ctx.sampleRate,
            binHz,
            minSnrDb: Math.max(9.5, 11.5 + this.sensitivityBiasDb),
            maxMidi: 83, // C2–B5 (< 1 kHz fundamental, completely below 3.4 kHz click!)
          });
          if (confirmed) {
            this.latestSyncStrike = {
              timeMs: this.syncPendingAttackMs,
              noteName: confirmed.name,
              midi: confirmed.midi,
            };
            this.syncLastReportedMs = nowMs;
            this.syncPendingAttackMs = 0;
          }
        }
      }
    }

    this.prevRms = this.lastRms;
    this.lastRms = slowRms;

    // 5. Throttled Live Pitch Monitor (~11 Hz) for top-bar Mic pill & Settings readout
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
          minSnrDb: Math.max(10.0, 12.0 + this.sensitivityBiasDb),
        });
        if (detected) {
          this.monitorNote = detected;
          this.monitorHoldUntilMs = nowMs + 340;
        } else if (nowMs > this.monitorHoldUntilMs) {
          this.monitorNote = null;
        }
      } else if (nowMs > this.monitorHoldUntilMs) {
        this.monitorNote = null;
      }
    }

    // Meter bar relative to calibrated gate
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
   * Requires 2 consecutive matching frames (~16–33ms) and returns `eventAgeMs`
   * pointing back to the leading-edge hammer impact so FFT/frame lag doesn't skew timing!
   */
  checkTargetPitch(midi, options = {}, nowMs = performance.now()) {
    if (!this.active || this.calibrating || !this.hasPrevSpectrum || !this.ctx || !this.freqAnalyser) {
      return { matched: false, confidence: 0, eventAgeMs: 0, reason: 'inactive' };
    }
    if (nowMs < this.suppressUntilMs) {
      this.candidateStreak.set(midi, 0);
      this.candidateFirstSeenMs.delete(midi);
      return { matched: false, confidence: 0, eventAgeMs: 0, reason: 'suppressed-click' };
    }
    if (this.lastRms < this.getEffectiveRmsGate()) {
      this.candidateStreak.set(midi, 0);
      this.candidateFirstSeenMs.delete(midi);
      return { matched: false, confidence: 0, eventAgeMs: 0, reason: 'below-noise-gate' };
    }
    if (this.wasRecentlyTriggered(midi, nowMs, 155)) {
      return { matched: false, confidence: 0, eventAgeMs: 0, reason: 'debounced' };
    }

    const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
    const hasGlobalAttack = (nowMs - this.lastAttackMs) <= 110;
    const hasStrongAttack = (nowMs - this.lastStrongAttackMs) <= 110;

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
      this.candidateFirstSeenMs.delete(midi);
      return { ...res, eventAgeMs: 0 };
    }

    const nextStreak = (this.candidateStreak.get(midi) || 0) + 1;
    this.candidateStreak.set(midi, nextStreak);
    if (nextStreak === 1) {
      this.candidateFirstSeenMs.set(midi, nowMs);
      return { matched: false, confidence: res.confidence, eventAgeMs: 0, reason: 'awaiting-2nd-frame' };
    }

    // Back-date this hit to the fast 5ms hammer impact so FFT & 2-frame latency don't shift timing!
    const sinceAttack = nowMs - this.lastAttackMs;
    let eventAgeMs;
    if (sinceAttack >= 0 && sinceAttack <= 105) {
      eventAgeMs = sinceAttack;
    } else {
      const firstSeen = this.candidateFirstSeenMs.get(midi) ?? (nowMs - 16);
      eventAgeMs = Math.min(65, Math.max(20, (nowMs - firstSeen) + 26));
    }

    return { ...res, eventAgeMs };
  }
}
