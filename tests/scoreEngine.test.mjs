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
import { getHandChordGroups } from '../js/rhythmJudge.js';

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

test('Cross-staff shared-staff accidentals resolve in strict chronological order across both hands', () => {
  const score = compileScore({
    format: 'nanaka-score',
    version: 1,
    meta: { title: 'Cross-Staff Accidental Test', key: 'Cm', timeSig: '4/4', bpm: 80 },
    measures: [
      {
        number: 1,
        rh: [{ beat: 2, pitch: 'E4', dur: 1, finger: 1 }], // E-natural on beat 2 (treble)
        lh: [{ beat: 1, pitch: 'Eb4', dur: 1, finger: 2, staff: 'treble' }], // Eb4 on beat 1 (treble)
      },
    ],
  });
  const lhNote = score.measures[0].notes.find(n => n.hand === 'lh');
  const rhNote = score.measures[0].notes.find(n => n.hand === 'rh');
  assert.equal(lhNote.displayAccidental, '');  // matches key Cm on beat 1 -> no premature flat!
  assert.equal(rhNote.displayAccidental, '♮'); // natural appears on beat 2
});

test('Beethoven Pathétique Op. 13 Mvt. I compiles cleanly with 310 bars, zero broken ties, and distinct 128th runs', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'songs/beethoven-pathetique-mvt1.json'), 'utf8'));
  const score = compileScore(raw);
  const groups = getHandChordGroups(score);

  assert.equal(score.warnings.length, 0);
  assert.equal(score.measures.length, 310);
  assert.equal(score.measures[0].bpm, 44);
  assert.equal(score.measures[10].bpm, 240);
  assert.equal(score.measures[10].timeSig.text, '2/2');
  assert.equal(score.measures[136].key.name, 'Am');
  assert.equal(score.measures[194].key.name, 'Cm');
  assert.equal(score.measures[294].bpm, 44);
  assert.equal(score.measures[298].bpm, 240);

  // Zero broken ties & zero duplicate same-hand MIDI within any chord group
  assert.equal(score.notes.filter(n => n.tie === 'start' && !n.tiedToId).length, 0);
  assert.equal(score.notes.filter(n => (n.tie === 'stop' || n.tie === 'continue') && !n.tiedFromId).length, 0);
  assert.equal(groups.filter(g => new Set(g.notes.map(n => n.midi)).size !== g.notes.length).length, 0);

  // Bar 10 descending 128th-note chromatic cascade stays individual sequential events (not merged into chords)
  const bar10RhGroups = groups.filter(g => g.hand === 'rh' && g.notes[0].measureNumber === 10);
  assert.ok(bar10RhGroups.length >= 40, `Expected >=40 sequential RH groups in Bar 10, got ${bar10RhGroups.length}`);
  assert.ok(bar10RhGroups.every(g => g.notes.length === 1));
});

test('Pathétique Op. 13 Mvt. I 4-score practice suite shares 1:1 bar/section map and exact Urtext hands', () => {
  const files = [
    'songs/pathetique-mvt1-lv1-skeleton.json',
    'songs/pathetique-mvt1-lv2-rh-focus.json',
    'songs/pathetique-mvt1-lv3-lh-focus.json',
    'songs/beethoven-pathetique-mvt1.json',
  ];
  const raws = files.map(f => JSON.parse(fs.readFileSync(path.join(repoRoot, f), 'utf8')));
  const compiled = raws.map(r => compileScore(r));

  for (let i = 0; i < compiled.length; i++) {
    assert.equal(compiled[i].warnings.length, 0, `${files[i]} had warnings`);
    assert.equal(compiled[i].measures.length, 310, `${files[i]} bar count mismatch`);
    assert.equal(raws[i].meta.group, 'Pathétique Op. 13 — I');
    // Identical section labels, BPMs, keys, and time signatures across all 4 scores
    for (let m = 0; m < 310; m++) {
      assert.equal(compiled[i].measures[m].section, compiled[3].measures[m].section);
      assert.equal(compiled[i].measures[m].bpm, compiled[3].measures[m].bpm);
      assert.equal(compiled[i].measures[m].key.name, compiled[3].measures[m].key.name);
      assert.equal(compiled[i].measures[m].timeSig.text, compiled[3].measures[m].timeSig.text);
    }
  }

  // Exact 1:1 hand transfer: Lv.2 RH === Lv.4 RH, Lv.3 LH === Lv.4 LH
  for (let m = 0; m < 310; m++) {
    assert.deepEqual(raws[1].measures[m].rh, raws[3].measures[m].rh, `Lv.2 RH differs from Lv.4 at bar ${m + 1}`);
    const stripDyn = (arr) => arr.map(({ dynamic, ...rest }) => rest);
    assert.deepEqual(stripDyn(raws[2].measures[m].lh), stripDyn(raws[3].measures[m].lh), `Lv.3 LH differs from Lv.4 at bar ${m + 1}`);
  }
});

test('Tchaikovsky June: Barcarolle Op. 37a No. 6 4-score suite compiles cleanly with 99 bars and 1:1 Urtext hands', () => {
  const files = [
    'songs/tchaikovsky-barcarolle-lv1-skeleton.json',
    'songs/tchaikovsky-barcarolle-lv2-rh-focus.json',
    'songs/tchaikovsky-barcarolle-lv3-lh-focus.json',
    'songs/tchaikovsky-barcarolle-complete.json',
  ];
  const raws = files.map(f => JSON.parse(fs.readFileSync(path.join(repoRoot, f), 'utf8')));
  const compiled = raws.map(r => compileScore(r));

  for (let i = 0; i < compiled.length; i++) {
    const score = compiled[i];
    const groups = getHandChordGroups(score);
    assert.equal(score.warnings.length, 0, `${files[i]} had warnings`);
    assert.equal(score.measures.length, 99, `${files[i]} bar count mismatch`);
    assert.equal(raws[i].meta.group, 'Barcarolle Op. 37a No. 6');
    assert.equal(score.measures[0].key.name, 'Gm');
    assert.equal(score.measures[0].timeSig.text, '4/4');
    assert.equal(score.measures[31].key.name, 'G');      // Bar 32 Poco più mosso
    assert.equal(score.measures[39].timeSig.text, '3/4'); // Bar 40 Allegro giocoso
    assert.equal(score.measures[51].key.name, 'Gm');     // Bar 52 Recitative
    assert.equal(score.measures[51].timeSig.text, '4/4');
    assert.equal(score.notes.filter(n => n.tie === 'start' && !n.tiedToId).length, 0);
    assert.equal(score.notes.filter(n => (n.tie === 'stop' || n.tie === 'continue') && !n.tiedFromId).length, 0);
    assert.equal(groups.filter(g => new Set(g.notes.map(n => n.midi)).size !== g.notes.length).length, 0);

    // Identical section labels, BPMs, keys, and time signatures across all 4 scores
    for (let m = 0; m < 99; m++) {
      assert.equal(score.measures[m].section, compiled[3].measures[m].section);
      assert.equal(score.measures[m].bpm, compiled[3].measures[m].bpm);
      assert.equal(score.measures[m].key.name, compiled[3].measures[m].key.name);
      assert.equal(score.measures[m].timeSig.text, compiled[3].measures[m].timeSig.text);
    }
  }

  // Harp Cadenza (Bars 50-51) has 8va octave span & rolled arp chords; Coda (Bar 99) ends with rolled fermata
  assert.ok(compiled[3].measures[49].octaves.some(o => o.type === '8va'));
  assert.ok(compiled[3].measures[50].octaves.some(o => o.type === '8va'));
  assert.ok(compiled[3].measures[50].notes.some(n => n.arp && n.articulation === 'fermata'));
  assert.ok(compiled[3].measures[98].notes.some(n => n.arp && n.articulation === 'fermata'));

  // Exact 1:1 hand transfer: Lv.2 RH === Lv.4 RH, Lv.3 LH === Lv.4 LH
  for (let m = 0; m < 99; m++) {
    assert.deepEqual(raws[1].measures[m].rh, raws[3].measures[m].rh, `Lv.2 RH differs from Lv.4 at bar ${m + 1}`);
    assert.deepEqual(raws[2].measures[m].lh, raws[3].measures[m].lh, `Lv.3 LH differs from Lv.4 at bar ${m + 1}`);
  }
});

test('Cached timestamps and unclamped beat/sec tempo-map stay exact across Grave (44 BPM) -> Allegro (240 BPM)', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(repoRoot, 'songs/beethoven-pathetique-mvt1.json'), 'utf8'));
  const score = compileScore(raw);

  // Bar 1-10 are 44 BPM (40 beats = 54.5454...s); Bar 11 is 240 BPM (1 beat = 0.25s)
  const bar11StartSec = (40 * 60) / 44;
  assert.ok(Math.abs(score.measures[10].startSec - bar11StartSec) < 1e-6);
  assert.ok(Math.abs(score.measures[10].endSec - (bar11StartSec + 1.0)) < 1e-6);
  assert.ok(score.maxHoldSec > 0);

  // Every note & chord has finite cached timestamps matching beatToSecUnclamped
  for (const ch of score.chords) {
    assert.ok(Math.abs(ch.startSec - score.beatToSecUnclamped(ch.startBeat, 1)) < 1e-6);
  }
  for (const n of score.notes) {
    assert.ok(Math.abs(n.holdEndSec - score.beatToSecUnclamped(n.holdEndBeat, 1)) < 1e-6);
  }

  // Count-in (negative beats) & trailing past-end extrapolate smoothly without clamping
  const neg5Sec = score.beatToSecUnclamped(-5, 1);
  assert.ok(Math.abs(neg5Sec - (-5 * 60 / 44)) < 1e-6);
  assert.ok(Math.abs(score.secToBeatUnclamped(neg5Sec, 1) - (-5)) < 1e-6);

  const pastEndSec = score.beatToSecUnclamped(score.totalBeats + 2, 1);
  assert.ok(pastEndSec > score.totalSec);
  assert.ok(Math.abs(score.secToBeatUnclamped(pastEndSec, 1) - (score.totalBeats + 2)) < 1e-6);

  // Binary search across Grave -> Allegro boundary matches linear expectations
  assert.equal(score.getMeasureAtBeat(39.99).number, 10);
  assert.equal(score.getMeasureAtBeat(40.0).number, 11);
  assert.equal(score.getMeasureAtSec(bar11StartSec - 0.001).number, 10);
  assert.equal(score.getMeasureAtSec(bar11StartSec + 0.001).number, 11);
});

console.log(`\nAll ${passed} score engine tests passed!`);
