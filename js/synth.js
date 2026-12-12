/**
 * Gentle Web Audio API acoustic-style piano guide & soft wooden metronome.
 * Designed for iPad Safari / tablet PWAs (unlocks cleanly on first user tap).
 */

import { midiToFreq } from './theory.js?v=11';

export class PianoSynth {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.enabled = true;
    this.metronomeEnabled = false;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.35;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Play a warm, soft piano-like tone using fundamental + 2 gentle harmonics
   * with a hammer-attack decay envelope.
   */
  playNote(midi, durationSec = 0.6, velocity = 0.72) {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const freq = midiToFreq(midi);
    const hold = Math.max(0.12, Math.min(4.0, durationSec));

    const env = ctx.createGain();
    const peak = Math.min(0.45, 0.26 * velocity);
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.012);
    env.gain.exponentialRampToValueAtTime(peak * 0.42, now + Math.min(0.28, hold * 0.5));
    env.gain.exponentialRampToValueAtTime(0.0001, now + hold + 0.25);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(5200, freq * 6), now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(600, freq * 2.2), now + hold + 0.15);

    // Fundamental triangle + gentle second harmonic sine
    const osc1 = ctx.createOscillator();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);
    const g2 = ctx.createGain();
    g2.gain.value = 0.22;

    osc1.connect(filter);
    osc2.connect(g2);
    g2.connect(filter);
    filter.connect(env);
    env.connect(this.master);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + hold + 0.3);
    osc2.stop(now + hold + 0.3);
  }

  /**
   * Soft wooden metronome click (higher accent on downbeat).
   */
  playMetronomeClick(isDownbeat = false) {
    if (!this.metronomeEnabled) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isDownbeat ? 2600 : 2100, now);
    osc.frequency.exponentialRampToValueAtTime(isDownbeat ? 1750 : 1450, now + 0.022);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isDownbeat ? 0.22 : 0.14, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.032);
    return true;
  }

  /**
   * Soft wood-block click specifically for count-in preparation (5-4-3-2-1).
   */
  playCountInClick(isFinalCount = false) {
    if (!this.enabled && !this.metronomeEnabled) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isFinalCount ? 1120 : 820, now);
    osc.frequency.exponentialRampToValueAtTime(isFinalCount ? 560 : 420, now + 0.032);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isFinalCount ? 0.24 : 0.16, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.048);
    return true;
  }

  /**
   * High-band (3.4 kHz) soft tick for Piano Latency Sync calibration.
   * Cleanly audible to the player while staying far above the <1 kHz low-band
   * piano attack detector so the tablet speaker never self-triggers Sync.
   */
  playSyncClick(isLeadIn = false) {
    const ctx = this.ensureContext();
    if (!ctx) return false;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isLeadIn ? 3100 : 3550, now);
    osc.frequency.exponentialRampToValueAtTime(isLeadIn ? 2700 : 3150, now + 0.018);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isLeadIn ? 0.13 : 0.18, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.026);
    return true;
  }

  /**
   * Subtle tactile click sound for hit feedback (Tap Rhythm Test).
   */
  playHitTick() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1480, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.025);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.035);
  }
}
