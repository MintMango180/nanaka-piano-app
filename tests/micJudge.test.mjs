import assert from 'node:assert/strict';
import { midiToFreq } from '../js/theory.js';
import { compileScore } from '../js/scoreEngine.js';
import {
  bassHarmonicScoreDb,
  evaluateTargetMidi,
  detectMonitorPitch,
} from '../js/dsp.js';
import { RhythmJudge } from '../js/rhythmJudge.js';

const SAMPLE_RATE = 48000;
const FFT_SIZE = 8192;
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;

/**
 * In-place radix-2 Cooley-Tukey FFT so tests evaluate the exact same
 * frequency-bin representation Web Audio's AnalyserNode produces.
 */
function computeSpectrumDb(samples) {
  const n = FFT_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = (samples[i] || 0) * w;
  }

  // Bit-reversal permutation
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
  const scale = n * 0.25; // Hann coherent amplitude scaling
  for (let i = 0; i < out.length; i++) {
    const mag = Math.hypot(re[i], im[i]) / scale;
    out[i] = 20 * Math.log10(Math.max(1e-6, mag));
  }
  return out;
}

/**
 * Synthesize realistic acoustic upright piano audio (fundamental + inharmonic partials + room noise).
 */
function synthUprightPiano(midis, { amp = 0.22, noiseAmp = 0.0008, detuneCents = 0 } = {}) {
  const buf = new Float32Array(FFT_SIZE);
  // Deterministic PRNG for repeatable tests
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < FFT_SIZE; i++) {
    buf[i] = rand() * noiseAmp;
  }

  const scale = amp / Math.sqrt(Math.max(1, midis.length));
  for (const midi of midis) {
    const f0 = midiToFreq(midi) * Math.pow(2, detuneCents / 1200);
    const isBass = midi < 55;
    // Upright piano bass strings have weak fundamental, stronger 2nd/3rd partials, and inharmonicity B
    const B = isBass ? 0.00032 : 0.00012;
    const weights = isBass
      ? [0.45, 0.85, 0.65, 0.35, 0.20]
      : [1.0, 0.52, 0.28, 0.14, 0.07];

    for (let k = 1; k <= weights.length; k++) {
      const fk = k * f0 * Math.sqrt(1 + B * k * k);
      if (fk >= SAMPLE_RATE * 0.45) break;
      const w = weights[k - 1] * scale;
      const phase = k * 0.7;
      for (let i = 0; i < FFT_SIZE; i++) {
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

test('Single acoustic upright notes match cleanly (even slightly detuned ±15 cents)', () => {
  for (const midi of [60, 67, 78]) { // C4, G4, F#5
    const timeBuf = synthUprightPiano([midi], { detuneCents: 14 });
    const freqBuf = computeSpectrumDb(timeBuf);
    const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);
    const res = evaluateTargetMidi(midi, {
      freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
    });
    assert.equal(res.matched, true, `Expected MIDI ${midi} to match, got ${res.reason}`);
  }
});

test('Wrong adjacent semitone key is rejected (F#4 does not trigger G4)', () => {
  const timeBuf = synthUprightPiano([66]); // F#4 played
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);
  const res = evaluateTargetMidi(67, { // G4 expected
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  assert.equal(res.matched, false, 'F#4 should NOT falsely trigger G4');
});

test('Deep upright bass Goertzel discriminates C2 (65.4 Hz) from C#2 (69.3 Hz)', () => {
  const timeBuf = synthUprightPiano([36]); // C2 played
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);

  const gC2 = bassHarmonicScoreDb(36, freqBuf, timeBuf, SAMPLE_RATE, BIN_HZ);
  const gCs2 = bassHarmonicScoreDb(37, freqBuf, timeBuf, SAMPLE_RATE, BIN_HZ);
  assert.ok(gC2 > gCs2 + 12, `Bass harmonic Goertzel C2 (${gC2.toFixed(1)} dB) should clearly beat C#2 (${gCs2.toFixed(1)} dB)`);

  const hitC2 = evaluateTargetMidi(36, {
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  const hitCs2 = evaluateTargetMidi(37, {
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  assert.equal(hitC2.matched, true, `Expected C2 to match, got ${hitC2.reason}`);
  assert.equal(hitCs2.matched, false, 'C2 should NOT trigger adjacent C#2');
});

test('Simultaneous two-hand chord (C3 + E4 + G4) matches every note independently', () => {
  const chord = [48, 64, 67];
  const timeBuf = synthUprightPiano(chord);
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);

  for (const midi of chord) {
    const res = evaluateTargetMidi(midi, {
      freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
    }, { chordPeers: chord.filter(m => m !== midi) });
    assert.equal(res.matched, true, `Expected chord note ${midi} to match, got ${res.reason}`);
  }
});

test('Octave-bleed guard: playing C3 alone does NOT falsely trigger C4', () => {
  const timeBuf = synthUprightPiano([48]); // Only C3 struck
  const freqBuf = computeSpectrumDb(timeBuf);
  const deltaBuf = makeDeltaFromStrike(quietSpec, freqBuf);

  const resC4 = evaluateTargetMidi(60, {
    freqBuf, deltaBuf, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ, hasGlobalAttack: true,
  });
  assert.equal(resC4.matched, false, 'C3 2nd harmonic must NOT falsely trigger C4');
});

test('Repeated notes require a fresh attack (ringing sustain alone does not double-trigger)', () => {
  const timeBuf = synthUprightPiano([67]); // G4 still ringing steadily
  const freqBuf = computeSpectrumDb(timeBuf);
  const flatDelta = new Float32Array(freqBuf.length); // Zero upward jump

  const steady = evaluateTargetMidi(67, {
    freqBuf, deltaBuf: flatDelta, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ,
    hasGlobalAttack: false, hasStrongAttack: false,
  }, { isRepeat: true, requireFreshAttack: true });
  assert.equal(steady.matched, false, 'Steady ringing G4 must not re-trigger repeated G4');

  const strikeDelta = makeDeltaFromStrike(quietSpec, freqBuf);
  const restruck = evaluateTargetMidi(67, {
    freqBuf, deltaBuf: strikeDelta, timeBuf, sampleRate: SAMPLE_RATE, binHz: BIN_HZ,
    hasGlobalAttack: true, hasStrongAttack: true,
  }, { isRepeat: true, requireFreshAttack: true });
  assert.equal(restruck.matched, true, 'Freshly re-struck G4 should match repeated note');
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

test('RhythmJudge applies +40ms latency offset, hand filter (RH only), and computes accuracy stats', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Judge Test', key: 'C', timeSig: '4/4', bpm: 60 }, // 1 beat = 1000ms
    measures: [{
      number: 1,
      rh: [
        { beat: 0, pitch: 'C4', dur: 1, finger: 1 },
        { beat: 1, pitch: 'E4', dur: 1, finger: 3 },
        { beat: 2, pitch: 'G4', dur: 1, finger: 5, arp: true },
      ],
      lh: [
        { beat: 0, pitch: 'C3', dur: 2, finger: 5 },
      ],
    }],
  });

  const judge = new RhythmJudge();
  judge.configure({ strictness: 'easy', offsetMs: 40, handMode: 'rh' });

  // Beat 0.04s (+40ms real time) -> with +40ms offset compensation, error = 0ms -> PERFECT!
  // Also C3 (LH) must be ignored because handMode === 'rh'.
  const r1 = judge.evaluateMicFrame({
    score,
    currentBeat: 0.04,
    effectiveBpm: 60,
    checkPitchFn: (midi) => ({ matched: midi === 60 || midi === 48, confidence: 0.95 }),
  });
  assert.equal(r1.hits.length, 1);
  assert.equal(r1.hits[0].note.midi, 60);
  assert.equal(r1.hits[0].quality, 'perfect');

  // Beat 1.24s (+200ms after offset) -> within Easy GOOD (±280ms) -> GOOD!
  const r2 = judge.evaluateMicFrame({
    score,
    currentBeat: 1.24,
    effectiveBpm: 60,
    checkPitchFn: (midi) => ({ matched: midi === 64, confidence: 0.9 }),
  });
  assert.equal(r2.hits.length, 1);
  assert.equal(r2.hits[0].quality, 'good');

  // Beat 2.40s (+360ms after offset) -> exceeds Easy GOOD (280 + 65 arp = 345ms) -> MISS!
  const r3 = judge.evaluateMicFrame({
    score,
    currentBeat: 2.40,
    effectiveBpm: 60,
    checkPitchFn: () => ({ matched: false, confidence: 0 }),
  });
  assert.equal(r3.misses.length, 1);

  const summary = judge.getSummary();
  assert.equal(summary.total, 3);
  assert.equal(summary.perfect, 1);
  assert.equal(summary.good, 1);
  assert.equal(summary.miss, 1);
  assert.equal(summary.maxCombo, 2);
  assert.equal(summary.accuracy, 57); // round((1 + 0.7) / 3 * 100)
});

test('Zero false-positive hits across 2,000 frames of iPad room noise + 60/120/180 Hz A/C hum', () => {
  const bins = FFT_SIZE / 2;
  const smoothPower = new Float32Array(bins).fill(Math.pow(10, -68 / 10));
  const smoothFreq = new Float32Array(bins).fill(-68);
  const baselineFreq = new Float32Array(bins).fill(-68);
  const onsetDelta = new Float32Array(bins);
  const roomFloor = new Float32Array(bins).fill(-95);

  // Deterministic PRNG simulating Rayleigh periodogram noise + steady room hum peaks
  let seed = 424242;
  const rand01 = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return Math.max(1e-8, seed / 0xffffffff);
  };

  const humBins = [60, 120, 180, 240, 261.63].map(f => Math.round(f / BIN_HZ)); // includes hum right on Middle C!

  const stepNoiseFrame = (recordCalibration = false) => {
    for (let i = 0; i < bins; i++) {
      // Pink-tilted room noise (-62 dBFS in bass tapering to -72 dBFS in treble) + Rayleigh variance
      const meanDb = -62 - 6 * Math.log10(1 + i / 40);
      let rawPow = Math.pow(10, meanDb / 10) * (-Math.log(rand01()));
      if (humBins.includes(i)) {
        // Strong steady room fan / mains hum right on C4 (261.6 Hz) and harmonics!
        rawPow += Math.pow(10, -48 / 10);
      }

      const smPow = smoothPower[i] * 0.52 + rawPow * 0.48;
      smoothPower[i] = smPow;
      const smDb = 10 * Math.log10(Math.max(1e-12, smPow));
      smoothFreq[i] = smDb;

      const baseDb = baselineFreq[i];
      const rise = smDb - baseDb;
      baselineFreq[i] = baseDb + rise * (rise > 5.5 ? 0.018 : 0.12);
      onsetDelta[i] = Math.max(onsetDelta[i] * 0.83, Math.max(0, rise));

      if (recordCalibration && smDb > roomFloor[i]) {
        roomFloor[i] = smDb;
      }
    }
  };

  // 45 frames (~0.75s) of quiet-room calibration
  for (let f = 0; f < 45; f++) stepNoiseFrame(true);

  let falseHits = 0;
  const testMidis = [48, 55, 60, 64, 67, 72]; // C3, G3, C4 (on hum!), E4, G4, C5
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
        sensitivityBias: -1.2, // Even at high 75% sensitivity!
      });
      const st = res.matched ? (streaks.get(midi) || 0) + 1 : 0;
      streaks.set(midi, st);
      if (st >= 2) falseHits++;
    }

    // Monitor pitch must ALSO stay completely quiet (null) in room noise + hum!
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

console.log(`\nAll ${passed} upright-piano DSP & rhythm judgment tests passed!`);
