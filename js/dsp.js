/**
 * Pure DSP primitives for acoustic upright piano polyphonic pitch detection.
 * Hardened against tablet MEMS microphone room noise, Rayleigh FFT variance,
 * 50/60 Hz mains hum, octave bleed, and speaker click transients.
 */

import { midiToFreq } from './theory.js?v=5';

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
  if (!timeBuf || timeBuf.length === 0) return 0;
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
 * Used strictly for relative harmonic comparisons in the deep bass register (A0–D3).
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
    const w = 0.5 * (1 - Math.cos(invNm1 * i));
    s0 = timeBuf[start + i] * w + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }

  const power = Math.max(1e-18, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  const mag = (2 * Math.sqrt(power)) / n;
  return 20 * Math.log10(Math.max(1e-6, mag));
}

/**
 * Peak value in a spectrum array around `freq` within ±centsTol.
 */
export function peakAroundFreq(buf, freq, binHz, centsTol = 35) {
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
 * Local spectral floor (dB) around `freq` computed in linear power (not mean of dB!)
 * so Rayleigh spectral nulls never artificially depress the noise floor estimate.
 */
export function localFloorDb(freqBuf, freq, binHz) {
  if (!freqBuf || !freqBuf.length || freq <= 0 || binHz <= 0) return -100;
  const center = Math.round(freq / binHz);
  const outer = Math.max(8, Math.round((freq * 0.14) / binHz));
  const inner = Math.max(2, Math.round((freq * 0.034) / binHz));
  const lo = Math.max(1, center - outer);
  const hi = Math.min(freqBuf.length - 1, center + outer);

  let powerSum = 0;
  let count = 0;
  for (let i = lo; i <= hi; i++) {
    if (Math.abs(i - center) <= inner) continue;
    const v = freqBuf[i];
    if (Number.isFinite(v)) {
      powerSum += Math.pow(10, Math.max(-120, v) / 10);
      count++;
    }
  }
  return count > 0 ? 10 * Math.log10(Math.max(1e-12, powerSum / count)) : -96;
}

export function localSnrDb(freqBuf, freq, binHz, sampleRate = 48000, centsTol = 35) {
  if (freq <= 0 || freq > sampleRate * 0.45) return -20;
  return peakAroundFreq(freqBuf, freq, binHz, centsTol) - localFloorDb(freqBuf, freq, binHz);
}

/**
 * Multi-harmonic Goertzel energy (2f, 3f, 4f) for deep bass semitone discrimination (A0–D3).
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
 * Evaluate harmonic & onset evidence for a target piano MIDI pitch.
 */
export function analyzeNoteEvidence(midi, {
  freqBuf,
  deltaBuf = null,
  roomFloorBuf = null,
  timeBuf = null,
  sampleRate = 48000,
  binHz = sampleRate / 8192,
}) {
  const f1 = midiToFreq(midi);
  const isDeepBass = f1 < 150; // Below D3
  const isBass = midi < 55;    // Below G3

  const tol1 = isBass ? 40 : 34;
  const tol2 = isBass ? 46 : 38;
  const tol3 = isBass ? 54 : 42;

  const peak1 = peakAroundFreq(freqBuf, f1, binHz, tol1);
  const snr1 = peak1 - localFloorDb(freqBuf, f1, binHz);

  const peak2 = peakAroundFreq(freqBuf, f1 * 2, binHz, tol2);
  const snr2 = localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, tol2);
  const snr3 = localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, tol3);

  // Height above calibrated room spectrum (prevents A/C or 50/60Hz mains hum from posing as a note)
  let aboveRoom1 = 24;
  let aboveRoom2 = 24;
  if (roomFloorBuf && roomFloorBuf.length === freqBuf.length) {
    const room1 = peakAroundFreq(roomFloorBuf, f1, binHz, tol1);
    const room2 = peakAroundFreq(roomFloorBuf, f1 * 2, binHz, tol2);
    aboveRoom1 = peak1 - room1;
    aboveRoom2 = peak2 - room2;
  }

  let bassProminence = null;
  if (isDeepBass) {
    const scoreTarget = bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz);
    const scorePrev = bassHarmonicScoreDb(midi - 1, freqBuf, timeBuf, sampleRate, binHz);
    const scoreNext = bassHarmonicScoreDb(midi + 1, freqBuf, timeBuf, sampleRate, binHz);
    bassProminence = scoreTarget - Math.max(scorePrev, scoreNext);
  }

  const rise1 = deltaBuf ? peakAroundFreq(deltaBuf, f1, binHz, tol1) : 0;
  const rise2 = deltaBuf ? peakAroundFreq(deltaBuf, f1 * 2, binHz, tol2) : 0;
  const rise3 = deltaBuf ? peakAroundFreq(deltaBuf, f1 * 3, binHz, tol3) : 0;

  const neighborSnr = Math.max(
    localSnrDb(freqBuf, midiToFreq(midi - 1), binHz, sampleRate, 26),
    localSnrDb(freqBuf, midiToFreq(midi + 1), binHz, sampleRate, 26),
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
    aboveRoom1,
    aboveRoom2,
    rise1,
    rise2,
    rise3,
    bassProminence,
    neighborSnr,
  };
}

/**
 * Score-informed polyphonic note match check tuned for acoustic upright pianos
 * with strict room-noise & stationary-hum rejection.
 */
export function evaluateTargetMidi(midi, ctx, options = {}) {
  const {
    freqBuf,
    deltaBuf,
    roomFloorBuf = null,
    timeBuf = null,
    sampleRate = 48000,
    binHz = sampleRate / 8192,
    hasGlobalAttack = false,
    hasStrongAttack = false,
    sensitivityBias = 0, // -2.5 dB (more sensitive) to +3.5 dB (stricter)
  } = ctx;

  const {
    requireFreshAttack = true,
    isRepeat = false,
    chordPeers = [],
  } = options;

  const ev = analyzeNoteEvidence(midi, {
    freqBuf, deltaBuf, roomFloorBuf, timeBuf, sampleRate, binHz,
  });

  // 1. Must rise clearly above the calibrated quiet-room spectrum at this pitch
  const minRoomRise = 10.5 + sensitivityBias;
  const clearsRoom = ev.isBass
    ? (ev.aboveRoom1 >= minRoomRise - 2 || ev.aboveRoom2 >= minRoomRise)
    : (ev.aboveRoom1 >= minRoomRise);
  if (!clearsRoom) {
    return { matched: false, confidence: 0, reason: 'below-room-spectrum', ev };
  }

  // 2. Deep bass upright semitone contrast (C2 vs C#2)
  if (ev.isDeepBass && ev.bassProminence !== null && ev.bassProminence < 2.8) {
    return { matched: false, confidence: 0, reason: 'bass-semitone-bleed', ev };
  }

  // 3. Harmonic piano signature (rejects broadband noise, speech, and random Rayleigh spikes)
  const floorDb = -68 + sensitivityBias;
  let strongPresence = false;

  if (ev.isBass) {
    const bassHarmonicCore = ev.snr2 >= (11.0 + sensitivityBias) && ev.snr3 >= (8.0 + sensitivityBias);
    const bassFundCore = ev.snr1 >= (8.5 + sensitivityBias) && ev.peak1 > (floorDb - 4);
    strongPresence = (bassFundCore && (ev.snr2 >= (9.5 + sensitivityBias) || ev.snr1 >= (15.0 + sensitivityBias)))
      || (bassHarmonicCore && ev.snr1 >= (5.0 + sensitivityBias) && ev.peak2 > floorDb);
  } else if (midi >= 84) {
    // High treble (C6+): short strings have strong pure fundamental
    strongPresence = ev.snr1 >= (14.0 + sensitivityBias) && ev.peak1 > floorDb;
  } else {
    // Core piano range (G3–B5): requires harmonic confirmation OR unmistakable tonal prominence
    const withHarmonic = ev.snr1 >= (11.5 + sensitivityBias)
      && (ev.snr2 >= (7.5 + sensitivityBias) || ev.snr3 >= (6.5 + sensitivityBias))
      && ev.peak1 > floorDb;
    const pureStrong = ev.snr1 >= (17.0 + sensitivityBias) && ev.peak1 > (floorDb + 2);
    strongPresence = withHarmonic || pureStrong;
  }

  if (!strongPresence) {
    return { matched: false, confidence: 0, reason: 'below-presence', ev };
  }

  // 4. Wrong-note adjacent semitone guard
  const hasAdjacentPeer = chordPeers.includes(midi - 1) || chordPeers.includes(midi + 1);
  if (!hasAdjacentPeer && !ev.isDeepBass && ev.neighborSnr > ev.snr1 + 3.5 && ev.snr2 < ev.snr1 + 3) {
    return { matched: false, confidence: 0, reason: 'neighbor-stronger', ev };
  }

  // 5. Octave-bleed guard: playing C3 must not falsely trigger C4 via C3's 2nd harmonic
  const octaveBelowExpected = chordPeers.includes(midi - 12);
  if (midi >= 48 && !octaveBelowExpected) {
    const subEv = analyzeNoteEvidence(midi - 12, {
      freqBuf, deltaBuf, roomFloorBuf, timeBuf, sampleRate, binHz,
    });
    const subLooksReal = subEv.snr1 >= 9.0 && subEv.snr3 >= 8.5;
    const targetLacksOwnOdd = ev.snr3 < 6.0 && ev.rise1 <= subEv.rise1 + 3.0;
    if (subLooksReal && targetLacksOwnOdd) {
      return { matched: false, confidence: 0, reason: 'octave-bleed', ev };
    }
  }

  // 6. Genuine fresh onset rise above pre-strike baseline (blocks steady hum & old sustain!)
  if (isRepeat) {
    const repeatRise = ev.rise1 >= (7.5 + sensitivityBias * 0.5)
      || ev.rise2 >= (8.0 + sensitivityBias * 0.5)
      || (hasStrongAttack && (ev.rise1 >= 5.5 || ev.rise2 >= 6.0));
    if (!repeatRise) {
      return { matched: false, confidence: 0, reason: 'repeat-no-attack', ev };
    }
  } else if (requireFreshAttack) {
    const freshRise = ev.rise1 >= (6.8 + sensitivityBias * 0.5)
      || ev.rise2 >= (7.4 + sensitivityBias * 0.5)
      || (ev.isBass && ev.rise3 >= 7.8)
      || (hasGlobalAttack && (ev.rise1 >= 4.8 || ev.rise2 >= 5.2));
    if (!freshRise) {
      return { matched: false, confidence: 0, reason: 'no-fresh-onset', ev };
    }
  }

  const confidence = Math.max(0, Math.min(1, (ev.snr1 + Math.max(0, ev.snr2) * 0.5) / 28));
  return { matched: true, confidence, reason: 'matched', ev };
}

/**
 * Detect the single strongest piano key currently sounding (C2–C7) for the live
 * top-bar Mic pill & Settings monitor so you can see immediately what note the mic hears.
 */
export function detectMonitorPitch({
  freqBuf,
  roomFloorBuf = null,
  timeBuf = null,
  sampleRate = 48000,
  binHz = sampleRate / 8192,
  minSnrDb = 12.5,
}) {
  let bestMidi = null;
  let bestScore = -Infinity;

  for (let midi = 36; midi <= 96; midi++) {
    const f1 = midiToFreq(midi);
    if (f1 >= sampleRate * 0.44) break;
    const peak1 = peakAroundFreq(freqBuf, f1, binHz, 34);
    if (peak1 < -67) continue;

    if (roomFloorBuf && roomFloorBuf.length === freqBuf.length) {
      const room1 = peakAroundFreq(roomFloorBuf, f1, binHz, 34);
      if (peak1 - room1 < 10.5 && midi >= 55) continue;
    }

    const snr1 = peak1 - localFloorDb(freqBuf, f1, binHz);
    if (snr1 < minSnrDb * 0.65) continue;

    const snr2 = Math.max(0, localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, 40));
    const snr3 = Math.max(0, localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, 46));

    // Require harmonic confirmation in core range so random whistle/noise doesn't flicker a note name
    const validTone = (midi >= 84 && snr1 >= minSnrDb + 1.5)
      || (midi >= 55 && snr1 >= minSnrDb && (snr2 >= 6.5 || snr1 >= minSnrDb + 5))
      || (midi < 55 && snr1 >= 6.5 && snr2 >= 10.5 && snr3 >= 7.0);
    if (!validTone) continue;

    let score = snr1 * 1.0 + snr2 * 0.55 + snr3 * 0.35;
    if (midi < 55 && snr2 > 9) score += 2.0;

    if (score > bestScore) {
      bestScore = score;
      bestMidi = midi;
    }
  }

  // Octave-up correction for upright bass in the monitor readout
  if (bestMidi !== null && bestMidi >= 48) {
    const subMidi = bestMidi - 12;
    const fSub = midiToFreq(subMidi);
    const snrSub = localSnrDb(freqBuf, fSub, binHz, sampleRate, 38);
    const snrSub3 = localSnrDb(freqBuf, fSub * 3, binHz, sampleRate, 46);
    if (snrSub >= 8.0 && snrSub3 >= 8.5) {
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
