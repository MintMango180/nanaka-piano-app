/**
 * Tablet-safe Web Audio Microphone Engine tuned for acoustic upright pianos.
 *
 * Key iPadOS / Android Safari hardening:
 * - Explicitly disables echoCancellation, noiseSuppression, and autoGainControl
 * - Uses dual zero-smoothing AnalyserNodes + zero-gain destination sink
 * - Resets navigator.audioSession on stop so iPad speaker volume doesn't stay ducked
 * - Automatic 0.85s room noise floor calibration + count-in click suppression window
 */

import { computeRms, evaluateTargetMidi, detectMonitorPitch } from './dsp.js';

export class MicEngine {
  constructor() {
    this.ctx = null;
    this.ownsContext = false;
    this.stream = null;
    this.source = null;
    this.hpFilter = null;
    this.lpFilter = null;
    this.timeAnalyser = null;
    this.freqAnalyser = null;
    this.silentGain = null;

    this.timeBuf = null;
    this.freqBuf = null;
    this.prevFreqBuf = null;
    this.recentDeltaBuf = null;

    this.active = false;
    this.sensitivity01 = 0.65; // 0 (strict) .. 1 (very sensitive)
    this.calibratedFloorRms = 0;

    // Room calibration state
    this.calibrating = false;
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

    // Per-MIDI debounce so a single acoustic strike never double-triggers a repeated note
    this.lastMidiTriggerMs = new Map();
  }

  get sensitivityBiasDb() {
    // sensitivity 0.65 -> 0 dB neutral; 0 -> +3.5 dB stricter; 1 -> -2.8 dB more sensitive
    return (0.65 - this.sensitivity01) * 5.5;
  }

  getEffectiveRmsGate() {
    const base = 0.022 * Math.pow(0.08, this.sensitivity01); // ~0.0042 at 0.65
    const roomFloor = this.calibratedFloorRms * 1.9;
    return Math.max(base, Math.min(0.045, roomFloor));
  }

  setSensitivity(level01) {
    this.sensitivity01 = Math.max(0, Math.min(1, Number(level01)));
  }

  /**
   * Briefly suppress mic onset triggers (e.g. for 75ms right after a count-in or
   * metronome click plays from the tablet speaker).
   */
  suppressFor(ms = 75) {
    this.suppressUntilMs = Math.max(this.suppressUntilMs, performance.now() + ms);
  }

  resetTriggers() {
    this.lastMidiTriggerMs.clear();
    this.lastAttackMs = 0;
    this.lastStrongAttackMs = 0;
    if (this.recentDeltaBuf) this.recentDeltaBuf.fill(0);
  }

  notifyMidiMatched(midi, nowMs = performance.now()) {
    this.lastMidiTriggerMs.set(midi, nowMs);
  }

  wasRecentlyTriggered(midi, nowMs = performance.now(), windowMs = 155) {
    const prev = this.lastMidiTriggerMs.get(midi);
    return prev !== undefined && (nowMs - prev) < windowMs;
  }

  startCalibration(durationMs = 850, onDone = null) {
    if (!this.active) return;
    this.calibrating = true;
    this.calibrationSamples = [];
    this.calibrationEndMs = performance.now() + durationMs;
    this.onCalibrationDone = onDone;
  }

  async start(sharedCtx = null) {
    if (this.active) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone requires HTTPS (such as GitHub Pages) and browser permission.');
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });
    } catch (firstErr) {
      // Fallback for stricter browsers that reject individual audio constraints
      if (firstErr?.name === 'NotAllowedError' || firstErr?.name === 'PermissionDeniedError') {
        throw new Error('Microphone access was denied. Enable mic permission in browser settings.');
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }

    if (sharedCtx) {
      this.ctx = sharedCtx;
      this.ownsContext = false;
    } else {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ownsContext = true;
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.stream = stream;
    this.source = this.ctx.createMediaStreamSource(stream);

    // Acoustic upright piano conditioning: strip sub-45 Hz floor/footstep rumble & >5.8 kHz hiss
    this.hpFilter = this.ctx.createBiquadFilter();
    this.hpFilter.type = 'highpass';
    this.hpFilter.frequency.value = 45;
    this.hpFilter.Q.value = 0.707;

    this.lpFilter = this.ctx.createBiquadFilter();
    this.lpFilter.type = 'lowpass';
    this.lpFilter.frequency.value = 5800;
    this.lpFilter.Q.value = 0.707;

    // Zero-smoothing analysers eliminate Web Audio internal lag
    this.timeAnalyser = this.ctx.createAnalyser();
    this.timeAnalyser.fftSize = 4096;
    this.timeAnalyser.smoothingTimeConstant = 0.0;

    this.freqAnalyser = this.ctx.createAnalyser();
    this.freqAnalyser.fftSize = 8192;
    this.freqAnalyser.smoothingTimeConstant = 0.0;

    // Silent sink keeps iPadOS Safari actively pulling mic audio frames
    this.silentGain = this.ctx.createGain();
    this.silentGain.gain.value = 0;

    this.source.connect(this.hpFilter);
    this.hpFilter.connect(this.lpFilter);
    this.lpFilter.connect(this.timeAnalyser);
    this.lpFilter.connect(this.freqAnalyser);
    this.lpFilter.connect(this.silentGain);
    this.silentGain.connect(this.ctx.destination);

    this.timeBuf = new Float32Array(this.timeAnalyser.fftSize);
    this.bassTimeBuf = new Float32Array(this.freqAnalyser.fftSize);
    const bins = this.freqAnalyser.frequencyBinCount;
    this.freqBuf = new Float32Array(bins);
    this.prevFreqBuf = new Float32Array(bins);
    this.recentDeltaBuf = new Float32Array(bins);

    this.hasPrevSpectrum = false;
    this.lastRms = 0;
    this.prevRms = 0;
    this.lastSampleMs = performance.now();
    this.monitorNote = null;
    this.resetTriggers();
    this.active = true;

    return true;
  }

  stop() {
    this.active = false;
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
   * Returns lightweight telemetry for the Settings level meter & pitch monitor.
   */
  sample(nowMs = performance.now(), { updateMonitor = false } = {}) {
    if (!this.active || !this.timeAnalyser || !this.freqAnalyser || !this.ctx) {
      return { active: false, calibrating: false, level01: 0, rms: 0, monitorNote: null };
    }

    const dtMs = Math.max(4, Math.min(80, nowMs - this.lastSampleMs));
    this.lastSampleMs = nowMs;

    this.timeAnalyser.getFloatTimeDomainData(this.timeBuf);
    this.freqAnalyser.getFloatTimeDomainData(this.bassTimeBuf);
    this.freqAnalyser.getFloatFrequencyData(this.freqBuf);

    // Dual-window RMS detects crisp acoustic upright hammer transients (~10ms vs ~42ms)
    const fastRms = computeRms(this.timeBuf, 512);
    const slowRms = computeRms(this.timeBuf, 2048);
    this.prevRms = this.lastRms;
    this.lastRms = slowRms;

    // Room calibration sampling
    if (this.calibrating) {
      this.calibrationSamples.push(slowRms);
      if (nowMs >= this.calibrationEndMs) {
        this.calibrating = false;
        const sorted = [...this.calibrationSamples].sort((a, b) => a - b);
        // 75th percentile captures steady room hum without overreacting to one stray noise
        const p75 = sorted[Math.floor(sorted.length * 0.75)] || 0;
        this.calibratedFloorRms = p75;
        if (typeof this.onCalibrationDone === 'function') {
          this.onCalibrationDone(p75);
        }
      }
    }

    const rmsGate = this.getEffectiveRmsGate();
    const jumpRatio = fastRms / Math.max(rmsGate * 0.7, this.prevRms, 0.0012);
    if (fastRms > rmsGate && jumpRatio >= 1.45) {
      this.lastAttackMs = nowMs;
      if (jumpRatio >= 2.05) {
        this.lastStrongAttackMs = nowMs;
      }
    }

    // Update decaying peak positive spectral rise buffer (~115ms decay so fast strikes aren't missed)
    const decay = Math.exp(-dtMs / 115);
    const len = this.freqBuf.length;
    if (this.hasPrevSpectrum) {
      for (let i = 0; i < len; i++) {
        const cur = Number.isFinite(this.freqBuf[i]) ? this.freqBuf[i] : -120;
        const prev = this.prevFreqBuf[i];
        const posDelta = Math.max(0, cur - prev);
        this.recentDeltaBuf[i] = Math.max(this.recentDeltaBuf[i] * decay, posDelta);
        this.prevFreqBuf[i] = cur;
      }
    } else {
      for (let i = 0; i < len; i++) {
        this.prevFreqBuf[i] = Number.isFinite(this.freqBuf[i]) ? this.freqBuf[i] : -120;
        this.recentDeltaBuf[i] = 0;
      }
      this.hasPrevSpectrum = true;
    }

    // Optional live note monitor readout (throttled to ~12 Hz when Settings popover is open)
    if (updateMonitor && (nowMs - this.lastMonitorReadMs) >= 85) {
      this.lastMonitorReadMs = nowMs;
      if (slowRms > rmsGate * 0.9) {
        const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
        this.monitorNote = detectMonitorPitch({
          freqBuf: this.freqBuf,
          timeBuf: this.timeBuf,
          sampleRate: this.ctx.sampleRate,
          binHz,
          minSnrDb: Math.max(7.5, 9.5 + this.sensitivityBiasDb),
        });
      } else {
        this.monitorNote = null;
      }
    }

    // Smooth perceptual meter level (0..1)
    const level01 = Math.max(0, Math.min(1, Math.log10(1 + slowRms * 60) / Math.log10(1 + 12)));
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
   */
  checkTargetPitch(midi, options = {}, nowMs = performance.now()) {
    if (!this.active || this.calibrating || !this.ctx || !this.freqAnalyser) {
      return { matched: false, confidence: 0, reason: 'inactive' };
    }
    if (nowMs < this.suppressUntilMs) {
      return { matched: false, confidence: 0, reason: 'suppressed-click' };
    }
    if (this.lastRms < this.getEffectiveRmsGate() * 0.85) {
      return { matched: false, confidence: 0, reason: 'below-noise-gate' };
    }
    if (this.wasRecentlyTriggered(midi, nowMs, 155)) {
      return { matched: false, confidence: 0, reason: 'debounced' };
    }

    const binHz = this.ctx.sampleRate / this.freqAnalyser.fftSize;
    const hasGlobalAttack = (nowMs - this.lastAttackMs) <= 135;
    const hasStrongAttack = (nowMs - this.lastStrongAttackMs) <= 135;

    return evaluateTargetMidi(
      midi,
      {
        freqBuf: this.freqBuf,
        deltaBuf: this.recentDeltaBuf,
        timeBuf: this.bassTimeBuf,
        sampleRate: this.ctx.sampleRate,
        binHz,
        hasGlobalAttack,
        hasStrongAttack,
        sensitivityBias: this.sensitivityBiasDb,
      },
      options
    );
  }
}
