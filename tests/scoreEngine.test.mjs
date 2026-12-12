import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PPQ,
  parsePitch,
  parseRational,
  parseKeySignature,
  parseTimeSig,
  getStaffStep,
} from '../js/theory.js';
import { compileScore } from '../js/scoreEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

test('Enharmonic pitch spelling preserves distinct staff steps with identical MIDI', () => {
  const fSharp = parsePitch('F#4');
  const gFlat = parsePitch('Gb4');
  assert.equal(fSharp.midi, 66);
  assert.equal(gFlat.midi, 66);
  assert.notEqual(fSharp.diatonic, gFlat.diatonic);
  assert.equal(getStaffStep(fSharp.diatonic, 'treble'), -3);
  assert.equal(getStaffStep(gFlat.diatonic, 'treble'), -2);
  assert.equal(parsePitch('Fx4').midi, 67);
  assert.equal(parsePitch('Bbb3').midi, 57);
});

test('Exact rational tuplet parsing eliminates floating-point drift', () => {
  const a = parseRational('1/3');
  const b = parseRational('4/3');
  const c = parseRational('5/3');
  assert.equal(a.ticks, 160);
  assert.equal(b.ticks, 640);
  assert.equal(c.ticks, 800);
  assert.equal(a.ticks * 3, PPQ);
});

test('Key signature and measure-scoped accidental rules behave accurately', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Accidental Test', key: 'G', timeSig: '4/4', bpm: 80 },
    measures: [
      {
        number: 1,
        rh: [
          { beat: 0, pitch: 'F#4', dur: 1, finger: 2 }, // in key signature -> no accidental shown
          { beat: 1, pitch: 'F4', dur: 1, finger: 2 },  // natural cancels F# -> shows ♮
          { beat: 2, pitch: 'F4', dur: 1, finger: 2 },  // stays natural in bar -> no accidental shown
          { beat: 3, pitch: 'F#4', dur: 1, finger: 2 }, // restores sharp -> shows ♯
        ],
      },
      {
        number: 2,
        rh: [
          { beat: 0, pitch: 'F#4', dur: 2, finger: 2 }, // new bar resets to key sig -> no accidental
        ],
      },
    ],
  });
  const m1 = score.measures[0].notes;
  assert.equal(m1[0].displayAccidental, '');
  assert.equal(m1[1].displayAccidental, '♮');
  assert.equal(m1[2].displayAccidental, '');
  assert.equal(m1[3].displayAccidental, '♯');
  assert.equal(score.measures[1].notes[0].displayAccidental, '');
});

test('Ties across barlines link hold duration and skip re-strike attacks', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Tie Test', key: 'C', timeSig: '4/4', bpm: 60 },
    measures: [
      { number: 1, rh: [{ beat: 2, pitch: 'G#4', dur: 2, finger: 3, tie: 'start' }] },
      { number: 2, rh: [{ beat: 0, pitch: 'G#4', dur: 1, tie: 'stop' }, { beat: 2, pitch: 'G#4', dur: 1, finger: 3 }] },
    ],
  });
  assert.equal(score.notes.length, 3);
  assert.equal(score.attackNotes.length, 2); // tied continuation excluded from attacks
  const first = score.notes[0];
  const tied = score.notes[1];
  const restruck = score.notes[2];
  assert.equal(first.tiedToId, tied.id);
  assert.equal(first.holdDurBeats, 3); // 2 + 1 held seamlessly
  assert.equal(tied.displayAccidental, ''); // suppressed across barline tie
  assert.equal(restruck.displayAccidental, '♯'); // restated on fresh strike in bar 2
});

test('Adjacent seconds in chords offset cleanly and 4/4 beaming splits at beat 2', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Chord & Beam Test', key: 'C', timeSig: '4/4', bpm: 90 },
    measures: [
      {
        number: 1,
        rh: [
          { beat: 0, pitch: 'C4', dur: 0.5, finger: 1 },
          { beat: 0, pitch: 'D4', dur: 0.5, finger: 2 },
          { beat: 0.5, pitch: 'E4', dur: 0.5, finger: 3 },
          { beat: 1, pitch: 'F4', dur: 0.5, finger: 4 },
          { beat: 1.5, pitch: 'G4', dur: 0.5, finger: 5 },
          { beat: 2, pitch: 'A4', dur: 0.5, finger: 5 },
          { beat: 2.5, pitch: 'G4', dur: 0.5, finger: 4 },
        ],
      },
    ],
  });
  const firstChord = score.chords[0];
  assert.equal(firstChord.notes.length, 2);
  assert.notEqual(firstChord.notes[0].headOffsetX, firstChord.notes[1].headOffsetX);
  assert.equal(score.beams.length, 2); // beat 0..2 and beat 2..3 split cleanly across half-bar
  assert.equal(score.beams[0].chords.length, 4);
  assert.equal(score.beams[1].chords.length, 2);
});

test('Legacy keycraft-piano flat JSON auto-converts cleanly', () => {
  const legacy = {
    title: 'Legacy Song',
    artist: 'Old Format',
    key: 'C',
    timeSig: '4/4',
    bpm: 84,
    notes: [
      ['C4', 1, 1],
      ['E4', 1, 3],
      [['C3', 'G4'], 2, '5+5'],
      ['REST', 1],
      { timeSig: '3/4', key: 'G', bpm: 96, label: 'Bridge' },
      ['F#4', 1, 2],
      ['G4', 2, 3],
    ],
  };
  const compiled = compileScore(legacy);
  assert.equal(compiled.meta.title, 'Legacy Song');
  assert.equal(compiled.measures.length, 3);
  assert.equal(compiled.measures[2].timeSig.text, '3/4');
  assert.equal(compiled.measures[2].key.name, 'G');
  assert.equal(compiled.measures[2].section, 'Bridge');
  assert.equal(compiled.warnings.length, 0);
});

test('All built-in sample songs in songs/index.json compile cleanly with zero warnings', () => {
  const index = JSON.parse(fs.readFileSync(path.join(repoRoot, 'songs/index.json'), 'utf8'));
  assert.ok(index.songs.length >= 5);
  for (const item of index.songs) {
    const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'songs', item.file), 'utf8'));
    const compiled = compileScore(raw);
    assert.equal(compiled.warnings.length, 0, `${item.file} had warnings: ${compiled.warnings.join('; ')}`);
    assert.ok(compiled.notes.length > 0, `${item.file} has no notes`);
    // Verify tempo map round-trip
    const midBeat = compiled.totalBeats / 2;
    const sec = compiled.beatToSec(midBeat, 1.0);
    const back = compiled.secToBeat(sec, 1.0);
    assert.ok(Math.abs(back - midBeat) < 0.01, `Tempo round-trip drift on ${item.file}`);
  }
});

test('6/8 compound meter beams in groups of 3 eighths and supports 8va display shift', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'songs/autumn-sketches.json'), 'utf8'));
  const compiled = compileScore(raw);
  assert.equal(compiled.measures[0].timeSig.compound, true);
  assert.equal(compiled.measures[0].beams.length, 1);
  assert.equal(compiled.measures[0].beams[0].chords.length, 3);
  // Bar 5 has 8va on RH C6 -> drawn as C5 (staffStep +1) while sounding MIDI 84
  const c6 = compiled.measures[4].notes.find(n => n.pitch.raw === 'C6');
  assert.equal(c6.midi, 84);
  assert.equal(c6.octaveShift, -1);
  assert.equal(c6.staffStep, 1);
});

console.log(`\nAll ${passed} score engine tests passed!`);
