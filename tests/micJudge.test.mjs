import assert from 'node:assert/strict';
import { midiToFreq } from '../js/theory.js';
import { compileScore } from '../js/scoreEngine.js';
import {
  computeLowBandRms,
  bassHarmonicScoreDb,
  evaluateTargetMidi,
  detectMonitorPitch,
} from '../js/dsp.js';
import { RhythmJudge } from '../js/rhythmJudge.js';

const SAMPLE_RATE = 48000;
const FFT_SIZE = 4096; // Matches MicEngine low-latency 4096-sample main FFT
const BASS_BUF_SIZE = 8192;
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;

/**
 * In-place radix-2 Cooley-Tukey FFT evaluating the newest `FFT_SIZE` samples,
 * matching Web Audio's 4096-sample AnalyserNode frequency representation.
 */
function computeSpectrumDb(samples) {
  const n = FFT_SIZE;
  const start = Math.max(0, samples.length - n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = (samples[start + i] || 0) * w;
  }

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextRe;
      }
    }
  }

  const out = new Float32Array(n / 2);
  const scale = n * 0.25;
  for (let i = 0; i < out.length; i++) {
    const mag = Math.hypot(re[i], im[i]) / scale;
    out[i] = 20 * Math.log10(Math.max(1e-6, mag));
  }
  return out;
}

/**
 * Synthesize realistic acoustic upright piano audio (fundamental + inharmonic partials + room noise).
 */
function synthUprightPiano(midis, { amp = 0.22, noiseAmp = 0.0008, detuneCents = 0, len = BASS_BUF_SIZE } = {}) {
  const buf = new Float32Array(len);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < len; i++) {
    buf[i] = rand() * noiseAmp;
  }

  const scale = amp / Math.sqrt(Math.max(1, midis.length));
  for (const midi of midis) {
    const f0 = midiToFreq(midi) * Math.pow(2, detuneCents / 1200);
    const isBass = midi < 55;
    const B = isBass ? 0.00032 : 0.00012;
    const weights = isBass
      ? [0.45, 0.85, 0.65, 0.35, 0.20]
      : [1.0, 0.52, 0.28, 0.14, 0.07];

    for (let k = 1; k <= weights.length; k++) {
      const fk = k * f0 * Math.sqrt(1 + B * k * k);
      if (fk >= SAMPLE_RATE * 0.45) break;
      const w = weights[k - 1] * scale;
      const phase = k * 0.7;
      for (let i = 0; i < len; i++) {
        buf[i] += w * Math.sin((2 * Math.PI * fk * i) / SAMPLE_RATE + phase);
      }
    }
  }
  return buf;
}

function makeDeltaFromStrike(prevSpec, curSpec) {
  const delta = new Float32Array(curSpec.length);
  for (let i = 0; i < curSpec.length; i++) {
    delta[i] = Math.max(0, curSpec[i] - prevSpec[i]);
  }
  return delta;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

const quietRoom = synthUprightPiano([], { noiseAmp: 0.0008 });
const quietSpec = computeSpectrumDb(quietRoom);

test('Single acoustic upright notes match cleanly on 4096 FFT (detuned ±14 cents)', () => {
  for (const midi of [48, 55, 60, 67, 78]) { // C3, G3, C4, G4, F#5
    const timeBuf = synthUprightPiano([midi], { detuneCents: 14 });
    const freqBuf = computeSpectrumDb(timeBuf);
    const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);
    const res = evaluateTargetMidi(midi, {
      freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
    });
    assert.equal(res.matched, true, `Expected MIDI ${midi} to match, got ${res.reason}`);
  }
});

test('Wrong adjacent semitone keys are rejected across bass, lower-mid, and treble', () => {
  const pairs = [
    [36, 37], // C2 played -> C#2 expected
    [55, 56], // G3 played -> G#3 expected
    [59, 60], // B3 played -> C4 expected
    [66, 67], // F#4 played -> G4 expected
  ];
  for (const [played, expected] of pairs) {
    const timeBuf = synthUprightPiano([played]);
    const freqBuf = computeSpectrumDb(timeBuf);
    const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);
    const res = evaluateTargetMidi(expected, {
      freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
    });
    assert.equal(res.matched, false, `Played MIDI ${played} must NOT falsely trigger MIDI ${expected}`);
  }
});

test('Deep upright bass Goertzel discriminates C2 (65.4 Hz) from C#2 (69.3 Hz)', () => {
  const timeBuf = synthUprightPiano([36]);
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);

  const gC2 = bassHarmonicScoreDb(36, freqBuf, timeBuf, SAMPLE_RATE, BIN_HZ);
  const gCs2 = bassHarmonicScoreDb(37, freqBuf, timeBuf, SAMPLE_RATE, BIN_HZ);
  assert.ok(gC2 > gCs2 + 12, `Bass Goertzel C2 (${gC2.toFixed(1)} dB) should beat C#2 (${gCs2.toFixed(1)} dB)`);

  const hitC2 = evaluateTargetMidi(36, {
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  assert.equal(hitC2.matched, true, `Expected C2 to match, got ${hitC2.reason}`);
});

test('Polyphonic one-hand chords (C4+E4+G4, C3+G3, C4+D4) & two-hand chords match every note', () => {
  for (const chord of [[60, 64, 67], [48, 55], [60, 62], [48, 64, 67]]) {
    const timeBuf = synthUprightPiano(chord);
    const freqBuf = computeSpectrumDb(timeBuf);
    const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);
    for (const midi of chord) {
      const res = evaluateTargetMidi(midi, {
        freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
      }, { chordPeers: chord.filter(m => m !== midi) });
      assert.equal(res.matched, true, `Expected chord [${chord}] note ${midi} to match, got ${res.reason}`);
    }
  }
});

test('Octave-bleed guard: playing C3 alone does NOT falsely trigger C4', () => {
  const timeBuf = synthUprightPiano([48]);
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);

  const resC4 = evaluateTargetMidi(60, {
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  assert.equal(resC4.matched, false, 'C3 2nd harmonic must NOT falsely trigger C4');
});

test('Short-window spectral flux blocks early-struck sustained notes from bleeding into later beats', () => {
  const bins = FFT_SIZE / 2;
  const smoothFreq = new Float32Array(quietSpec);
  const hist = Array.from({ length: 4 }, () => new Float32Array(quietSpec));
  const onsetDelta = new Float32Array(bins);
  let histIdx = 0;

  const noteBuf = synthUprightPiano([60]);
  const noteSpec = computeSpectrumDb(noteBuf);

  // Strike C4 and hold steadily for 18 frames (~300ms at 60fps)
  let matchedAtStrike = false;
  let matchedWhileHeldLate = false;
  for (let frame = 0; frame < 18; frame++) {
    const oldest = hist[histIdx];
    for (let i = 0; i < bins; i++) {
      smoothFreq[i] = noteSpec[i];
      const flux = Math.max(0, smoothFreq[i] - oldest[i]);
      onsetDelta[i] = Math.max(onsetDelta[i] * Math.exp(-16.7 / 55), flux);
    }
    oldest.set(smoothFreq);
    histIdx = (histIdx + 1) % 4;

    const res = evaluateTargetMidi(60, {
      freqBuf: smoothFreq,
      deltaBuf: onsetDelta,
      roomFloorBuf: quietSpec,
      timeBuf: noteBuf,
      sampleRate: SAMPLE_RATE,
      binHz: BIN_HZ,
      hasGlobalAttack: frame < 2,
      hasStrongAttack: frame < 2,
    });
    if (frame === 1) matchedAtStrike = res.matched;
    if (frame === 17) matchedWhileHeldLate = res.matched;
  }

  assert.equal(matchedAtStrike, true, 'Fresh strike should match immediately');
  assert.equal(matchedWhileHeldLate, false, 'Note struck 300ms early and held must NOT trigger as fresh');
});

test('Low-band RMS for Sync calibration strongly rejects 3.4 kHz speaker clicks vs C4 piano strikes', () => {
  const clickBuf = new Float32Array(2048);
  for (let i = 0; i < clickBuf.length; i++) {
    clickBuf[i] = 0.20 * Math.sin((2 * Math.PI * 3400 * i) / SAMPLE_RATE);
  }
  const pianoBuf = synthUprightPiano([60], { amp: 0.20, len: 2048 });
  const clickLowRms = computeLowBandRms(clickBuf, SAMPLE_RATE, 384, 0);
  const pianoLowRms = computeLowBandRms(pianoBuf, SAMPLE_RATE, 384, 0);
  assert.ok(pianoLowRms > clickLowRms * 3.5, `Piano low-band (${pianoLowRms.toFixed(4)}) should crush 3.4kHz click (${clickLowRms.toFixed(4)})`);
});

test('Live Monitor pitch readout identifies upright bass C3 and treble G4 without octave jump', () => {
  const bufC3 = synthUprightPiano([48]);
  const monC3 = detectMonitorPitch({
    freqBuf: computeSpectrumDb(bufC3), timeBuf: bufC3, sampleRate: SAMPLE_RATE, binHz: BIN_HZ,
  });
  assert.equal(monC3?.midi, 48, `Expected monitor to report C3 (48), got ${monC3?.midi}`);

  const bufG4 = synthUprightPiano([67]);
  const monG4 = detectMonitorPitch({
    freqBuf: computeSpectrumDb(bufG4), timeBuf: bufG4, sampleRate: SAMPLE_RATE, binHz: BIN_HZ,
  });
  assert.equal(monG4?.name, 'G4');
});

test('Per-hand independent judgment: LH Perfect and RH Good/Miss resolve independently', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Per-Hand Test', key: 'C', timeSig: '4/4', bpm: 60 }, // 1 beat = 1000ms
    measures: [{
      number: 1,
      rh: [
        { beat: 0, pitch: 'E4', dur: 1 },
        { beat: 0, pitch: 'G4', dur: 1 },
        { beat: 2, pitch: 'C4', dur: 1 },
        { beat: 2, pitch: 'E4', dur: 1 },
        { beat: 2, pitch: 'G4', dur: 1 },
      ],
      lh: [
        { beat: 0, pitch: 'C3', dur: 1 },
        { beat: 2, pitch: 'F3', dur: 1 },
      ],
    }],
  });

  const judge = new RhythmJudge();
  judge.configure({ strictness: 'normal', offsetMs: 120, handMode: 'both' }); // Normal: ±95ms P, ±265ms G

  // Beat 0: LH C3 hits dead on time (currentBeat=0.165s, offset=120ms, eventAge=45ms -> err=0ms -> PERFECT)
  //         RH E4 hits on time (PERFECT), but RH G4 hits at +140ms late (GOOD) -> RH chord must be GOOD (good > perfect)!
  const f1 = judge.evaluateMicFrame({
    score,
    currentBeat: 0.165,
    effectiveBpm: 60,
    checkPitchFn: (midi) => (midi === 48 || midi === 64)
      ? { matched: true, confidence: 0.95, eventAgeMs: 45 }
      : { matched: false, confidence: 0, eventAgeMs: 0 },
  });
  // Only LH finalized on frame 1; RH MUST wait for G4 (no premature Perfect ripple!)
  assert.equal(f1.handEvents.length, 1);
  assert.equal(f1.handEvents[0].hand, 'lh');
  assert.equal(f1.handEvents[0].quality, 'perfect');

  // Now G4 arrives late: currentBeat=0.305s -> deltaMs = +185ms, eventAge=45ms -> effective=+140ms (GOOD)
  const f2 = judge.evaluateMicFrame({
    score,
    currentBeat: 0.305,
    effectiveBpm: 60,
    checkPitchFn: (midi) => (midi === 67)
      ? { matched: true, confidence: 0.9, eventAgeMs: 45 }
      : { matched: false, confidence: 0, eventAgeMs: 0 },
  });
  assert.equal(f2.handEvents.length, 1);
  assert.equal(f2.handEvents[0].hand, 'rh');
  assert.equal(f2.handEvents[0].quality, 'good', 'Good must take priority over Perfect in multi-note RH chord');

  // Beat 2: LH F3 hits Perfect; RH hits C4 + E4 Perfect, but MISSES G4!
  const f3 = judge.evaluateMicFrame({
    score,
    currentBeat: 2.165,
    effectiveBpm: 60,
    checkPitchFn: (midi) => (midi === 53 || midi === 60 || midi === 64)
      ? { matched: true, confidence: 0.95, eventAgeMs: 45 }
      : { matched: false, confidence: 0, eventAgeMs: 0 },
  });
  // LH resolves Perfect immediately; RH stays pending waiting for G4
  assert.equal(f3.handEvents.length, 1);
  assert.equal(f3.handEvents[0].hand, 'lh');
  assert.equal(f3.handEvents[0].quality, 'perfect');

  // Past late cutoff + detection grace (2.0 + 0.120 + 0.265 + 0.070 = 2.455s) -> RH MUST resolve as MISS (miss > perfect)!
  const f4 = judge.evaluateMicFrame({
    score,
    currentBeat: 2.47,
    effectiveBpm: 60,
    checkPitchFn: () => ({ matched: false, confidence: 0, eventAgeMs: 0 }),
  });
  assert.equal(f4.handEvents.length, 1);
  assert.equal(f4.handEvents[0].hand, 'rh');
  assert.equal(f4.handEvents[0].quality, 'miss', 'Miss must take priority over Perfect in multi-note RH chord');
  assert.equal(f4.handEvents[0].missedNotes.length, 1);
  assert.equal(f4.handEvents[0].missedNotes[0].midi, 67, 'Only unplayed G4 should be flagged as missedNote');

  const summary = judge.getSummary();
  assert.equal(summary.hands.lh.perfect, 2);
  assert.equal(summary.hands.lh.good, 0);
  assert.equal(summary.hands.lh.miss, 0);
  assert.equal(summary.hands.rh.perfect, 0);
  assert.equal(summary.hands.rh.good, 1);
  assert.equal(summary.hands.rh.miss, 1);
  assert.equal(summary.combo, 0, 'Miss resets combo');
  assert.equal(summary.maxCombo, 3);
});

test('Symmetric early/late windows with high Xiaomi offset (+200ms) & late Good grace margin', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Symmetry Test', key: 'C', timeSig: '4/4', bpm: 60 },
    measures: [{
      number: 1,
      rh: [
        { beat: 0, pitch: 'C4', dur: 1 },
        { beat: 2, pitch: 'E4', dur: 1 },
      ],
      lh: [],
    }],
  });

  const judge = new RhythmJudge();
  judge.configure({ strictness: 'normal', offsetMs: 200, handMode: 'rh' }); // ±95ms P, ±265ms G

  // 1) Strike 295ms EARLY (before -265ms Good boundary!) -> must be REJECTED
  // currentBeat = -0.05s -> adjusted = -0.25s (-250ms), minus eventAgeMs 45ms -> effective = -295ms (< -265ms)
  const earlyRej = judge.evaluateMicFrame({
    score,
    currentBeat: -0.05,
    effectiveBpm: 60,
    checkPitchFn: (midi) => ({ matched: midi === 60, confidence: 0.95, eventAgeMs: 45 }),
  });
  assert.equal(earlyRej.handEvents.length, 0, 'Strike 295ms early must NOT count as a hit');

  // 2) Strike 240ms LATE (inside +265ms Good!), detected 50ms later by FFT -> currentBeat = 0.490s
  // adjusted = +290ms (past +265ms raw, inside +70ms detection grace!), effective = 290 - 50 = +240ms -> GOOD!
  const lateGood = judge.evaluateMicFrame({
    score,
    currentBeat: 0.490,
    effectiveBpm: 60,
    checkPitchFn: (midi) => ({ matched: midi === 60, confidence: 0.95, eventAgeMs: 50 }),
  });
  assert.equal(lateGood.handEvents.length, 1, 'Valid +240ms late strike must be caught as GOOD, not cut off as MISS');
  assert.equal(lateGood.handEvents[0].quality, 'good');

  // 3) Strike 285ms LATE (outside +265ms Good!) -> currentBeat = 2.530s, adjusted = +330ms, effective = +285ms -> REJECTED!
  const tooLateRej = judge.evaluateMicFrame({
    score,
    currentBeat: 2.530,
    effectiveBpm: 60,
    checkPitchFn: (midi) => ({ matched: midi === 64, confidence: 0.95, eventAgeMs: 45 }),
  });
  assert.equal(tooLateRej.handEvents.length, 0, 'Strike 285ms late must NOT be accepted as Good');

  // Next frame past grace (2.0 + 0.200 + 0.265 + 0.070 = 2.535s) -> expires cleanly to MISS
  const lateMiss = judge.evaluateMicFrame({
    score,
    currentBeat: 2.550,
    effectiveBpm: 60,
    checkPitchFn: () => ({ matched: false, confidence: 0, eventAgeMs: 0 }),
  });
  assert.equal(lateMiss.handEvents.length, 1);
  assert.equal(lateMiss.handEvents[0].quality, 'miss');
});

test('Zero false-positive hits across 2,000 frames of room noise + 60/120/180/261.6 Hz hum on 4096 FFT', () => {
  const bins = FFT_SIZE / 2;
  const smoothPower = new Float32Array(bins).fill(Math.pow(10, -68 / 10));
  const smoothFreq = new Float32Array(bins).fill(-68);
  const hist = Array.from({ length: 4 }, () => new Float32Array(bins).fill(-68));
  let histIdx = 0;
  const onsetDelta = new Float32Array(bins);
  const roomFloor = new Float32Array(bins).fill(-95);

  let seed = 424242;
  const rand01 = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return Math.max(1e-8, seed / 0xffffffff);
  };

  const humBins = [60, 120, 180, 240, 261.63].map(f => Math.round(f / BIN_HZ));

  const stepNoiseFrame = (recordCalibration = false) => {
    const oldest = hist[histIdx];
    for (let i = 0; i < bins; i++) {
      const meanDb = -62 - 6 * Math.log10(1 + i / 40);
      let rawPow = Math.pow(10, meanDb / 10) * (-Math.log(rand01()));
      if (humBins.includes(i)) {
        rawPow += Math.pow(10, -48 / 10);
      }

      const smPow = smoothPower[i] * 0.42 + rawPow * 0.58;
      smoothPower[i] = smPow;
      const smDb = 10 * Math.log10(Math.max(1e-12, smPow));
      smoothFreq[i] = smDb;

      const flux = Math.max(0, smDb - oldest[i]);
      onsetDelta[i] = Math.max(onsetDelta[i] * Math.exp(-16.7 / 55), flux);

      if (recordCalibration && smDb > roomFloor[i]) {
        roomFloor[i] = smDb;
      }
    }
    oldest.set(smoothFreq);
    histIdx = (histIdx + 1) % 4;
  };

  for (let f = 0; f < 45; f++) stepNoiseFrame(true);

  let falseHits = 0;
  const testMidis = [48, 55, 60, 64, 67, 72];
  const streaks = new Map();

  for (let frame = 0; frame < 2000; frame++) {
    stepNoiseFrame(false);
    for (const midi of testMidis) {
      const res = evaluateTargetMidi(midi, {
        freqBuf: smoothFreq,
        deltaBuf: onsetDelta,
        roomFloorBuf: roomFloor,
        sampleRate: SAMPLE_RATE,
        binHz: BIN_HZ,
        hasGlobalAttack: false,
        hasStrongAttack: false,
        sensitivityBias: -1.2,
      });
      const st = res.matched ? (streaks.get(midi) || 0) + 1 : 0;
      streaks.set(midi, st);
      if (st >= 2) falseHits++;
    }

    if (frame % 25 === 0) {
      const mon = detectMonitorPitch({
        freqBuf: smoothFreq,
        roomFloorBuf: roomFloor,
        sampleRate: SAMPLE_RATE,
        binHz: BIN_HZ,
      });
      assert.equal(mon, null, `Monitor falsely displayed ${mon?.name} during room noise`);
    }
  }

  assert.equal(falseHits, 0, `Expected 0 false hits in 2000 noise frames, got ${falseHits}`);
});

console.log(`\nAll ${passed} upright-piano DSP & per-hand rhythm judgment tests passed!`);
