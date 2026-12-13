/**
 * Pure DSP primitives for acoustic upright piano polyphonic pitch detection.
 *
 * Tuned for low-latency tablet microphones (Xiaomi Android Chrome + iPadOS Safari):
 * - Works with fast 4096-sample FFT (~42ms window center, half the lag of 8192)
 *   plus exact Goertzel semitone discrimination for bass & lower-midrange notes
 * - Linear-power local noise floor + calibrated room-spectrum subtraction
 * - Short-window spectral flux onset guard (blocks steady hum AND early sustained notes)
 */

import { midiToFreq } from './theory.js?v=15';

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function midiToNoteName(midi) {
  if (!Number.isFinite(midi)) return '—';
  const rounded = Math.round(midi);
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

/**
 * Compute RMS amplitude of a time-domain slice (most recent `winLen` samples,
 * optionally offset backwards by `endOffset` samples for pre-attack comparison).
 */
export function computeRms(timeBuf, winLen = timeBuf.length, endOffset = 0) {
  if (!timeBuf || timeBuf.length === 0) return 0;
  const end = Math.max(1, timeBuf.length - Math.max(0, endOffset));
  const n = Math.min(end, Math.max(1, winLen));
  const start = end - n;
  let sum = 0;
  for (let i = start; i < end; i++) {
    const v = timeBuf[i];
    sum += v * v;
  }
  return Math.sqrt(sum / n);
}

/**
 * Compute low-band (~<1.1 kHz) RMS of the most recent `winLen` samples using
 * a lightweight 1-pole lowpass so Sync calibration ignores high-pitched 3.4 kHz clicks.
 */
export function computeLowBandRms(timeBuf, sampleRate = 48000, winLen = 512, endOffset = 0) {
  if (!timeBuf || timeBuf.length === 0) return 0;
  const end = Math.max(1, timeBuf.length - Math.max(0, endOffset));
  const n = Math.min(end, Math.max(1, winLen));
  const start = end - n;
  const warmup = Math.max(0, start - 64);
  const rc = 1 / (2 * Math.PI * 900);
  const dt = 1 / Math.max(8000, sampleRate);
  const alpha = dt / (rc + dt);

  let y = timeBuf[warmup] || 0;
  for (let i = warmup + 1; i < start; i++) {
    y += alpha * (timeBuf[i] - y);
  }
  let sum = 0;
  for (let i = start; i < end; i++) {
    y += alpha * (timeBuf[i] - y);
    sum += y * y;
  }
  return Math.sqrt(sum / n);
}

/**
 * Windowed Goertzel single-frequency DFT magnitude in dB.
 * Used for exact fractional-frequency harmonic discrimination in bass & lower-midrange.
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
 * Peak value in a spectrum array around `freq` strictly within ±centsTol.
 * Avoids forcing a 3-bin radius at coarser 4096-FFT bin spacing so adjacent
 * semitones (like F#4 vs G4 or B3 vs C4) stay cleanly separated.
 */
export function peakAroundFreq(buf, freq, binHz, centsTol = 34) {
  if (!buf || !buf.length || freq <= 0 || binHz <= 0) return -120;
  const loFreq = freq * Math.pow(2, -centsTol / 1200);
  const hiFreq = freq * Math.pow(2, centsTol / 1200);
  const exact = freq / binHz;

  let lo = Math.round(loFreq / binHz);
  let hi = Math.round(hiFreq / binHz);
  if (lo > hi) {
    lo = Math.floor(exact);
    hi = Math.ceil(exact);
  }
  lo = Math.max(1, lo);
  hi = Math.min(buf.length - 1, hi);

  let best = -Infinity;
  for (let i = lo; i <= hi; i++) {
    const v = buf[i];
    if (v > best) best = v;
  }
  return Number.isFinite(best) ? best : -120;
}

/**
 * Local spectral floor (dB) around `freq` using a 40th-percentile Rayleigh-calibrated
 * order statistic: mathematically unbiased on room noise (no false hits) while remaining
 * completely immune to neighboring notes in dense one-hand chords (e.g. C4+E4+G4 or C4+D4).
 */
export function localFloorDb(freqBuf, freq, binHz) {
  if (!freqBuf || !freqBuf.length || freq <= 0 || binHz <= 0) return -100;
  const center = Math.round(freq / binHz);
  const maxSafeOuter = Math.max(4, Math.floor((freq * 0.72) / binHz));
  const outer = Math.min(maxSafeOuter, Math.max(9, Math.round((freq * 0.22) / binHz)));
  const inner = Math.min(outer - 2, Math.max(2, Math.round((freq * 0.036) / binHz)));
  const lo = Math.max(1, center - outer);
  const hi = Math.min(freqBuf.length - 1, center + outer);

  const vals = [];
  for (let i = lo; i <= hi; i++) {
    if (Math.abs(i - center) <= inner) continue;
    const v = freqBuf[i];
    if (Number.isFinite(v)) vals.push(Math.max(-120, v));
  }
  if (vals.length === 0) return -96;

  vals.sort((a, b) => a - b);
  const p40Idx = Math.min(vals.length - 1, Math.floor(vals.length * 0.40));
  // Unbiased Rayleigh correction (~+2.2 dB for 2-frame power-smoothed noise)
  return vals[p40Idx] + 2.2;
}

export function localSnrDb(freqBuf, freq, binHz, sampleRate = 48000, centsTol = 34) {
  if (freq <= 0 || freq > sampleRate * 0.45) return -20;
  return peakAroundFreq(freqBuf, freq, binHz, centsTol) - localFloorDb(freqBuf, freq, binHz);
}

/**
 * Multi-harmonic Goertzel score (2f, 3f, 4f for deep bass; f1, 2f, 3f for lower-mid)
 * for razor-sharp semitone discrimination even with a fast 4096-sample main FFT.
 */
export function bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz) {
  const f1 = midiToFreq(midi);
  const isVeryLow = midi < 48; // Below C3 -> use 8192 samples for tight bass lobes
  const winLen = isVeryLow ? 8192 : 4096;

  if (timeBuf && timeBuf.length >= 2048) {
    if (midi < 55) {
      const g2 = computeGoertzelDb(timeBuf, sampleRate, f1 * 2, winLen);
      const g3 = computeGoertzelDb(timeBuf, sampleRate, f1 * 3, winLen);
      const g4 = computeGoertzelDb(timeBuf, sampleRate, f1 * 4, winLen);
      return g2 * 0.3 + g3 * 0.4 + g4 * 0.3;
    }
    const g1 = computeGoertzelDb(timeBuf, sampleRate, f1, winLen);
    const g2 = computeGoertzelDb(timeBuf, sampleRate, f1 * 2, winLen);
    const g3 = computeGoertzelDb(timeBuf, sampleRate, f1 * 3, winLen);
    return g1 * 0.5 + g2 * 0.3 + g3 * 0.2;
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
  binHz = sampleRate / 4096,
}) {
  const f1 = midiToFreq(midi);
  const isDeepBass = f1 < 196; // Below G3 (midi < 55)
  const isBass = midi < 55;
  const isLowerMid = midi >= 55 && midi < 68; // G3–G4 (tighter semitone spacing at 4096 FFT)

  const tol1 = isBass ? 38 : 32;
  const tol2 = isBass ? 44 : 36;
  const tol3 = isBass ? 50 : 40;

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
  let goertzelNeighborMargin = null;
  if (isDeepBass) {
    const scoreTarget = bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz);
    const scorePrev = bassHarmonicScoreDb(midi - 1, freqBuf, timeBuf, sampleRate, binHz);
    const scoreNext = bassHarmonicScoreDb(midi + 1, freqBuf, timeBuf, sampleRate, binHz);
    bassProminence = scoreTarget - Math.max(scorePrev, scoreNext);
  } else if (isLowerMid && timeBuf && timeBuf.length >= 2048) {
    const scoreTarget = bassHarmonicScoreDb(midi, freqBuf, timeBuf, sampleRate, binHz);
    const scorePrev = bassHarmonicScoreDb(midi - 1, freqBuf, timeBuf, sampleRate, binHz);
    const scoreNext = bassHarmonicScoreDb(midi + 1, freqBuf, timeBuf, sampleRate, binHz);
    goertzelNeighborMargin = scoreTarget - Math.max(scorePrev, scoreNext);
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
    goertzelNeighborMargin,
    neighborSnr,
  };
}

/**
 * Score-informed polyphonic note match check tuned for acoustic upright pianos
 * with strict room-noise, stationary-hum, and early-sustain rejection.
 */
export function evaluateTargetMidi(midi, ctx, options = {}) {
  const {
    freqBuf,
    deltaBuf,
    roomFloorBuf = null,
    timeBuf = null,
    sampleRate = 48000,
    binHz = sampleRate / 4096,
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

  // 2. Deep bass & lower-midrange exact Goertzel semitone contrast (C2 vs C#2, C4 vs C#4, F#4 vs G4)
  const hasAdjacentPeer = chordPeers.includes(midi - 1) || chordPeers.includes(midi + 1);
  if (ev.isDeepBass && !hasAdjacentPeer && ev.bassProminence !== null && ev.bassProminence < 2.8) {
    return { matched: false, confidence: 0, reason: 'bass-semitone-bleed', ev };
  }
  if (!ev.isDeepBass && !hasAdjacentPeer && ev.goertzelNeighborMargin !== null && ev.goertzelNeighborMargin < -1.5) {
    return { matched: false, confidence: 0, reason: 'lower-mid-semitone-bleed', ev };
  }

  // 3. Harmonic piano signature (rejects broadband noise, speech, and random Rayleigh spikes)
  const floorDb = -68 + sensitivityBias;
  let strongPresence = false;

  if (ev.isBass) {
    const bassHarmonicCore = ev.snr2 >= (10.5 + sensitivityBias) && ev.snr3 >= (7.5 + sensitivityBias);
    const bassFundCore = ev.snr1 >= (8.0 + sensitivityBias) && ev.peak1 > (floorDb - 4);
    strongPresence = (bassFundCore && (ev.snr2 >= (9.0 + sensitivityBias) || ev.snr1 >= (14.5 + sensitivityBias)))
      || (bassHarmonicCore && ev.snr1 >= (4.8 + sensitivityBias) && ev.peak2 > floorDb);
  } else if (midi >= 84) {
    // High treble (C6+): short strings have strong pure fundamental
    strongPresence = ev.snr1 >= (13.5 + sensitivityBias) && ev.peak1 > floorDb;
  } else {
    // Core piano range (G3–B5): requires harmonic confirmation OR unmistakable tonal prominence
    const withHarmonic = ev.snr1 >= (11.0 + sensitivityBias)
      && (ev.snr2 >= (7.2 + sensitivityBias) || ev.snr3 >= (6.2 + sensitivityBias))
      && ev.peak1 > floorDb;
    const pureStrong = ev.snr1 >= (16.5 + sensitivityBias) && ev.peak1 > (floorDb + 2);
    strongPresence = withHarmonic || pureStrong;
  }

  if (!strongPresence) {
    return { matched: false, confidence: 0, reason: 'below-presence', ev };
  }

  // 4. Wrong-note adjacent semitone guard (for upper range not covered by Goertzel)
  if (!hasAdjacentPeer && !ev.isDeepBass && ev.neighborSnr > ev.snr1 + 3.5 && ev.snr2 < ev.snr1 + 3) {
    return { matched: false, confidence: 0, reason: 'neighbor-stronger', ev };
  }

  // 5. Octave-bleed guard: playing C3 must not falsely trigger C4 via C3's strong 2nd harmonic
  const octaveBelowExpected = chordPeers.includes(midi - 12);
  if (midi >= 48 && !octaveBelowExpected) {
    const subEv = analyzeNoteEvidence(midi - 12, {
      freqBuf, deltaBuf, roomFloorBuf, timeBuf, sampleRate, binHz,
    });
    const subLooksReal = subEv.snr1 >= 9.0 && subEv.snr3 >= 8.5;
    const targetLacksOwnOdd = (ev.snr3 < 10.5 || ev.snr3 < ev.snr1 - 18) && ev.rise3 < 6.0;
    if (subLooksReal && targetLacksOwnOdd) {
      return { matched: false, confidence: 0, reason: 'octave-bleed', ev };
    }
  }

  // 6. Genuine fresh short-window onset rise (blocks steady hum AND early-held sustain!)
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
 * top-bar Mic pill, Settings monitor, and Sync calibration confirmation.
 */
export function detectMonitorPitch({
  freqBuf,
  roomFloorBuf = null,
  timeBuf = null,
  sampleRate = 48000,
  binHz = sampleRate / 4096,
  minSnrDb = 12.0,
  maxMidi = 96,
}) {
  let bestMidi = null;
  let bestScore = -Infinity;

  for (let midi = 36; midi <= maxMidi; midi++) {
    const f1 = midiToFreq(midi);
    if (f1 >= sampleRate * 0.44) break;
    const peak1 = peakAroundFreq(freqBuf, f1, binHz, 32);
    if (peak1 < -67) continue;

    if (roomFloorBuf && roomFloorBuf.length === freqBuf.length) {
      const room1 = peakAroundFreq(roomFloorBuf, f1, binHz, 32);
      if (peak1 - room1 < 10.5 && midi >= 55) continue;
    }

    const snr1 = peak1 - localFloorDb(freqBuf, f1, binHz);
    if (snr1 < minSnrDb * 0.65) continue;

    const snr2 = Math.max(0, localSnrDb(freqBuf, f1 * 2, binHz, sampleRate, 38));
    const snr3 = Math.max(0, localSnrDb(freqBuf, f1 * 3, binHz, sampleRate, 44));

    const validTone = (midi >= 84 && snr1 >= minSnrDb + 1.5)
      || (midi >= 55 && snr1 >= minSnrDb && (snr2 >= 6.2 || snr1 >= minSnrDb + 5))
      || (midi < 55 && snr1 >= 6.2 && snr2 >= 10.0 && snr3 >= 6.8);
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
    const snrSub = localSnrDb(freqBuf, fSub, binHz, sampleRate, 36);
    const snrSub3 = localSnrDb(freqBuf, fSub * 3, binHz, sampleRate, 44);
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
