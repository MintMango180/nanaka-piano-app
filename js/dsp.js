/**
 * Pure DSP primitives for acoustic upright piano polyphonic pitch detection.
 * Zero DOM dependencies so every acoustic edge case (bass inharmonicity,
 * two-hand chords, octave bleed, repeated notes, room noise) is unit-testable.
 */

import { midiToFreq } from './theory.js';

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function midiToNoteName(midi) {
  if (!Number.isFinite(midi)) return '—';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Compute RMS amplitude of a time-domain slice (most recent `winLen` samples).
 */
export function computeRms(timeBuf, winLen = timeBuf.length) {
  const n = Math.min(timeBuf.length, Math.max(1, winLen));
  const start = timeBuf.length - n;
  let sum = 0;
  for (let i = start; i < timeBuf.length; i++) {
    const v = timeBuf[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/**
 * Windowed Goertzel single-frequency DFT magnitude in dB.
 * Gives exact frequency resolution in the piano bass register (A0–C3)
 * where fixed FFT bins (~5.86 Hz) are wider than a semitone.
 */
export function computeGoertzelDb(timeBuf, sampleRate, targetFreq, winLen = 8192) {
  if (!timeBuf || timeBuf.length === 0 || targetFreq <= 0 || targetFreq >= sampleRate * 0.48) {
    return -120;
  }
  const n = Math.min(timeBuf.length, winLen);
  const start = timeBuf.length - n;
  const omega = (2 * Math.PI * targetFreq) / sampleRate;
  const coeff = 2 * Math.cos(omega);

  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  const invNm1 = n > 1 ? (2 * Math.PI) / (n - 1) : 0;

  for (let i = 0; i < n; i++) {
    // Hann window prevents spectral leakage from adjacent semitones
    const w = 0.5 * (1 - Math.cos(invNm1 * i));
    s0 = timeBuf[start + i] * w + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }

  const power = Math.max(1e-18, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  // Normalize by coherent Hann window gain (0.5 * n) so scale matches Web Audio dBFS
  const mag = (2 * Math.sqrt(power)) / (n * 0.5);
  return 20 * Math.log10(Math.max(1e-6, mag));
}

/**
 * Peak value in a spectrum array around `freq` within ±centsTol (default ±38 cents
 * to accommodate upright piano stretched tuning and string inharmonicity).
 */
export function peakAroundFreq(buf, freq, binHz, centsTol = 38) {
  if (!buf || !buf.length || freq <= 0 || binHz <= 0) return -120;
  const ratio = Math.pow(2, centsTol / 1200) - 1;
  const center = Math.round(freq / binHz);
  const radius = Math.max(1, Math.round((freq * ratio) / binHz));
  const lo = Math.max(1, center - radius);
  const hi = Math.min(buf.length - 1, center + radius);
  let best = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const v = buf[i];
    if (v > best) best = v;
  }
  return Number.isFinite(best) ? best : -120;
}

/**
 * Local spectral floor (dB) around `freq`, excluding the immediate peak collar
 * so local SNR measures genuine tonal prominence above room noise or percussive thumps.
 */
export function localFloorDb(freqBuf, freq, binHz) {
  if (!freqBuf || !freqBuf.length || freq <= 0 || binHz <= 0) return -100;
  const center = Math.round(freq / binHz);
  const outer = Math.max(8, Math.round((freq * 0.14) / binHz));
  const inner = Math.max(2, Math.round((freq * 0.032) / binHz));
  const lo = Math.max(1, center - outer);
  const hi = Math.min(freqBuf.length - 1, center + outer);

  let sum = 0;
  let count = 0;
  for (let i = lo; i <= hi; i++) {
    if (Math.abs(i - center) <= inner) continue;
    const v = freqBuf[i];
    if (Number.isFinite(v)) {
      sum += v;
      count++;
    }
  }
  return count > 0 ? sum / count : -96;
}

export function localSnrDb(freqBuf, freq, binHz, sampleRate = 48000, centsTol = 38) {
  if (freq <= 0 || freq > sampleRate * 0.45) return -20;
  return peakAroundFreq(freqBuf, freq, binHz, centsTol) - localFloorDb(freqBuf, freq, binHz);
}

/**
 * Multi-harmonic Goertzel energy (2f, 3f, 4f) for deep bass semitone discrimination.
 * In the piano bass register (A0–D3), fundamental frequencies are only 2–8 Hz apart
 * (below single-frame FFT separation), while 2f/3f/4f partials are 8–32 Hz apart
 * AND acoustically stronger on upright pianos.
 */
export function bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz) {
  const f1 = midiToFreq(midi);
  if (timeBuf && timeBuf.length >= 2048) {
    const g2 = computeGoertzelDb(timeBuf, sampleRate, f1 * 2);
    const g3 = computeGoertzelDb(timeBuf, sampleRate, f1 * 3);
    const g4 = computeGoertzelDb(timeBuf, sampleRate, f1 * 4);
    return g2 * 0.3 + g3 * 0.4 + g4 * 0.3;
  }
  const s2 = localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, 32);
  const s3 = localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, 34);
  const s4 = localSnrDb(freqBuf, f1 * 4, binHz, sampleRate, 36);
  return s2 * 0.3 + s3 * 0.4 + s4 * 0.3;
}

/**
 * Evaluate harmonic evidence for a specific piano MIDI pitch using:
 * - Multi-harmonic Goertzel (2f/3f/4f) for deep upright bass semitone contrast (< 150 Hz)
 * - High-resolution FFT with upright inharmonicity tolerance for 1st, 2nd & 3rd partials
 * - Positive spectral onset delta (`rise1`, `rise2`, `rise3`) for repeated notes & sustain bleed
 */
export function analyzeNoteEvidence(midi, {
  freqBuf,
  deltaBuf,
  timeBuf = null,
  sampleRate = 48000,
  binHz = sampleRate / 8192,
}) {
  const f1 = midiToFreq(midi);
  const isDeepBass = f1 < 150; // Below D3 (where f1 semitones are < 9 Hz apart)
  const isBass = midi < 55;    // Below G3

  // Upright piano bass strings have measurable inharmonicity (higher partials run slightly sharp)
  const tol1 = isBass ? 42 : 36;
  const tol2 = isBass ? 48 : 40;
  const tol3 = isBass ? 56 : 44;

  let peak1 = peakAroundFreq(freqBuf, f1, binHz, tol1);
  let snr1 = peak1 - localFloorDb(freqBuf, f1, binHz);

  // Discriminate deep upright bass notes via 2f/3f/4f harmonic contrast vs adjacent semitones
  let bassProminence = null;
  if (isDeepBass) {
    const scoreTarget = bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz);
    const scorePrev = bassHarmonicScoreDb(midi - 1, freqBuf, timeBuf, sampleRate, binHz);
    const scoreNext = bassHarmonicScoreDb(midi + 1, freqBuf, timeBuf, sampleRate, binHz);
    bassProminence = scoreTarget - Math.max(scorePrev, scoreNext);
    if (timeBuf && timeBuf.length >= 2048) {
      peak1 = Math.max(peak1, computeGoertzelDb(timeBuf, sampleRate, f1));
    }
  }

  const peak2 = peakAroundFreq(freqBuf, f1 * 2, binHz, tol2);
  const snr2 = localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, tol2);
  const snr3 = localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, tol3);

  const rise1 = deltaBuf ? peakAroundFreq(deltaBuf, f1, binHz, tol1) : 0;
  const rise2 = deltaBuf ? peakAroundFreq(deltaBuf, f1 * 2, binHz, tol2) : 0;
  const rise3 = deltaBuf ? peakAroundFreq(deltaBuf, f1 * 3, binHz, tol3) : 0;

  // Adjacent semitone rejection (prevents adjacent wrong key from bleeding into target)
  const neighborSnr = Math.max(
    localSnrDb(freqBuf, midiToFreq(midi - 1), binHz, sampleRate, 28),
    localSnrDb(freqBuf, midiToFreq(midi + 1), binHz, sampleRate, 28),
  );

  return {
    midi,
    f1,
    isBass,
    isDeepBass,
    peak1,
    peak2,
    snr1,
    snr2,
    snr3,
    rise1,
    rise2,
    rise3,
    bassProminence,
    neighborSnr,
  };
}

/**
 * Score-informed polyphonic note match check tuned for acoustic upright pianos.
 * Returns { matched, confidence, reason } for a single expected MIDI note.
 */
export function evaluateTargetMidi(midi, ctx, options = {}) {
  const {
    freqBuf,
    deltaBuf,
    timeBuf,
    sampleRate = 48000,
    binHz = sampleRate / 8192,
    hasGlobalAttack = false,
    hasStrongAttack = false,
    sensitivityBias = 0, // -3 dB (more sensitive) to +3 dB (stricter)
  } = ctx;

  const {
    requireFreshAttack = true,
    isRepeat = false,
    chordPeers = [], // Other MIDI pitches expected simultaneously in this chord
  } = options;

  const ev = analyzeNoteEvidence(midi, { freqBuf, deltaBuf, timeBuf, sampleRate, binHz });

  // Deep bass upright check: reject immediately if an adjacent bass semitone dominates
  if (ev.isDeepBass && ev.bassProminence !== null && ev.bassProminence < 2.2) {
    return { matched: false, confidence: 0, reason: 'bass-semitone-bleed', ev };
  }

  // Presence thresholds tuned for upright acoustics:
  // Upright bass notes often have weaker f1 than f2/f3, while treble notes have strong f1.
  const floorDb = -74 + sensitivityBias;
  let strongPresence = false;

  if (ev.isBass) {
    const bassHarmonicCore = ev.snr2 >= (8.5 + sensitivityBias) && ev.snr3 >= (5.5 + sensitivityBias);
    const bassFundCore = ev.snr1 >= (6.0 + sensitivityBias) && ev.peak1 > (floorDb - 4);
    strongPresence = (bassFundCore && (ev.snr2 >= (7.0 + sensitivityBias) || ev.snr1 >= (12.0 + sensitivityBias)))
      || (bassHarmonicCore && ev.snr1 >= (4.0 + sensitivityBias) && ev.peak2 > floorDb);
  } else if (midi >= 84) {
    // High treble (C6+): short strings have very strong fundamental and faint upper harmonics
    strongPresence = ev.snr1 >= (9.5 + sensitivityBias) && ev.peak1 > floorDb;
  } else {
    // Core piano range (G3–B5)
    strongPresence = (ev.snr1 >= (9.5 + sensitivityBias) && ev.peak1 > floorDb)
      || (ev.snr1 >= (7.0 + sensitivityBias) && ev.snr2 >= (8.5 + sensitivityBias) && ev.peak1 > (floorDb - 2));
  }

  if (!strongPresence) {
    return { matched: false, confidence: 0, reason: 'below-presence', ev };
  }

  // Wrong-note semitone guard (unless the adjacent semitone is intentionally part of this chord!)
  const hasAdjacentPeer = chordPeers.includes(midi - 1) || chordPeers.includes(midi + 1);
  if (!hasAdjacentPeer && !ev.isDeepBass && ev.neighborSnr > ev.snr1 + 4.5 && ev.snr2 < ev.snr1 + 3) {
    return { matched: false, confidence: 0, reason: 'neighbor-stronger', ev };
  }

  // Octave-bleed guard: playing C3 creates a 2nd harmonic at C4 (f = 2*f_sub).
  // Reject C4 if C3 is actively ringing with strong ODD harmonics (3*f_sub) AND C4 isn't paired with C3 in the chord.
  const octaveBelowExpected = chordPeers.includes(midi - 12);
  if (midi >= 48 && !octaveBelowExpected) {
    const subEv = analyzeNoteEvidence(midi - 12, { freqBuf, deltaBuf, timeBuf, sampleRate, binHz });
    const subLooksReal = subEv.snr1 >= 8.0 && subEv.snr3 >= 7.5;
    const targetLacksOwnOdd = ev.snr3 < 5.5 && ev.rise1 <= subEv.rise1 + 3.0;
    if (subLooksReal && targetLacksOwnOdd) {
      return { matched: false, confidence: 0, reason: 'octave-bleed', ev };
    }
  }

  // Fresh attack / repeated-note guard
  if (isRepeat) {
    const repeatRise = ev.rise1 >= (5.8 + sensitivityBias * 0.5)
      || ev.rise2 >= (6.2 + sensitivityBias * 0.5)
      || (hasStrongAttack && (ev.rise1 >= 3.8 || ev.rise2 >= 4.2));
    if (!repeatRise) {
      return { matched: false, confidence: 0, reason: 'repeat-no-attack', ev };
    }
  } else if (requireFreshAttack) {
    const freshRise = ev.rise1 >= (4.6 + sensitivityBias * 0.5)
      || ev.rise2 >= (5.2 + sensitivityBias * 0.5)
      || (ev.isBass && ev.rise3 >= 5.5)
      || (hasGlobalAttack && (ev.rise1 >= 2.8 || ev.rise2 >= 3.2 || ev.snr1 >= 13.5));
    if (!freshRise) {
      return { matched: false, confidence: 0, reason: 'no-fresh-onset', ev };
    }
  }

  const confidence = Math.max(0, Math.min(1, (ev.snr1 + Math.max(0, ev.snr2) * 0.5) / 26));
  return { matched: true, confidence, reason: 'matched', ev };
}

/**
 * Detect the single strongest piano key currently sounding (A1–C7) for the live
 * Settings Mic Monitor so the user can test tablet placement before playing.
 */
export function detectMonitorPitch({
  freqBuf,
  timeBuf = null,
  sampleRate = 48000,
  binHz = sampleRate / 8192,
  minSnrDb = 9.5,
}) {
  let bestMidi = null;
  let bestScore = -Infinity;

  // Scan piano range C2 (36) to C7 (96) using harmonic-sum scoring
  for (let midi = 36; midi <= 96; midi++) {
    const f1 = midiToFreq(midi);
    if (f1 >= sampleRate * 0.44) break;
    const peak1 = peakAroundFreq(freqBuf, f1, binHz, 36);
    if (peak1 < -72) continue;

    const snr1 = peak1 - localFloorDb(freqBuf, f1, binHz);
    if (snr1 < minSnrDb * 0.65) continue;

    const snr2 = Math.max(0, localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, 42));
    const snr3 = Math.max(0, localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, 48));

    // Harmonic-weighted salience prefers true fundamental over its 2nd harmonic
    let score = snr1 * 1.0 + snr2 * 0.55 + snr3 * 0.35;
    if (midi < 55 && snr2 > 8) score += 2.0; // Compensate upright bass roll-off

    if (score > bestScore && (snr1 >= minSnrDb || (midi < 55 && snr1 >= 6 && snr2 >= 10))) {
      bestScore = score;
      bestMidi = midi;
    }
  }

  // Octave-up correction for upright bass in the monitor readout
  if (bestMidi !== null && bestMidi >= 48) {
    const subMidi = bestMidi - 12;
    const fSub = midiToFreq(subMidi);
    const snrSub = localSnrDb(freqBuf, fSub, binHz, sampleRate, 40);
    const snrSub3 = localSnrDb(freqBuf, fSub * 3, binHz, sampleRate, 48);
    if (snrSub >= 7.0 && snrSub3 >= 7.5) {
      bestMidi = subMidi;
    }
  }

  if (bestMidi === null) return null;
  return {
    midi: bestMidi,
    name: midiToNoteName(bestMidi),
    freq: midiToFreq(bestMidi),
    score: bestScore,
  };
}
