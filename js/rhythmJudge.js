/**
 * Score-informed Rhythm Judgment Engine & Session Stats Tracker.
 * Pure JS (no DOM dependency) so timing windows, latency offset,
 * hand filtering, rolled chords, repeated notes, and accuracy stats
 * can be thoroughly unit-tested.
 */

export const STRICTNESS_PRESETS = {
  easy: {
    label: 'Easy',
    perfectMs: 150,
    goodMs: 280,
  },
  normal: {
    label: 'Normal',
    perfectMs: 95,
    goodMs: 200,
  },
};

export class RhythmJudge {
  constructor() {
    this.strictness = 'easy'; // 'easy' | 'normal'
    this.offsetMs = 40;       // Acoustic upright + tablet mic latency compensation
    this.handMode = 'both';   // 'both' | 'rh' | 'lh'

    this.judged = new Map();       // noteId -> 'perfect' | 'good' | 'miss'
    this.lastHitBeatByMidi = new Map(); // midi -> startBeat of last matched note
    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.goodCount = 0;
    this.missCount = 0;
  }

  configure({ strictness, offsetMs, handMode } = {}) {
    if (strictness && strictness in STRICTNESS_PRESETS) this.strictness = strictness;
    if (offsetMs !== undefined && Number.isFinite(Number(offsetMs))) {
      this.offsetMs = Math.max(-120, Math.min(150, Number(offsetMs)));
    }
    if (handMode === 'both' || handMode === 'rh' || handMode === 'lh') {
      this.handMode = handMode;
    }
  }

  reset() {
    this.judged.clear();
    this.lastHitBeatByMidi.clear();
    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.goodCount = 0;
    this.missCount = 0;
  }

  isNoteActiveForHand(note) {
    if (this.handMode === 'both') return true;
    return note.hand === this.handMode;
  }

  getWindowsMs(note) {
    const preset = STRICTNESS_PRESETS[this.strictness] || STRICTNESS_PRESETS.easy;
    const arpBonus = note.arp ? 65 : 0;
    return {
      perfectMs: preset.perfectMs + arpBonus * 0.5,
      goodMs: preset.goodMs + arpBonus,
    };
  }

  /**
   * Evaluate live microphone input against all active unjudged attack notes
   * near the fixed judgment line.
   *
   * `checkPitchFn(midi, options)` -> { matched, confidence }
   * Returns { hits: [{ note, quality, deltaMs }], misses: [note] }
   */
  evaluateMicFrame({
    score,
    currentBeat,
    playOriginBeat = 0,
    effectiveBpm = 80,
    checkPitchFn,
    onPitchMatched,
  }) {
    const hits = [];
    const misses = [];
    if (!score || !checkPitchFn) return { hits, misses };

    const beatsPerSec = Math.max(0.25, effectiveBpm / 60);
    const msPerBeat = 1000 / beatsPerSec;
    // Subtract hardware/acoustic latency so playing strictly on the beat aligns with 0 ms error
    const adjustedBeat = currentBeat - (this.offsetMs / 1000) * beatsPerSec;

    // Don't start judging while still far back in the count-in
    if (adjustedBeat < playOriginBeat - 0.35) {
      return { hits, misses };
    }

    // Collect candidate unjudged attack notes in the active hand
    const activeCandidates = [];
    for (const note of score.attackNotes) {
      if (note.startBeat < playOriginBeat - 1e-4) continue;
      if (!this.isNoteActiveForHand(note)) continue;
      if (this.judged.has(note.id)) continue;

      const deltaMs = (adjustedBeat - note.startBeat) * msPerBeat; // negative = early, positive = late
      const { goodMs } = this.getWindowsMs(note);

      if (deltaMs > goodMs) {
        // Past the late boundary -> MISS (grace notes are optional ornaments and never break combo)
        if (note.grace) {
          this.judged.set(note.id, 'skipped');
        } else {
          this.judged.set(note.id, 'miss');
          this.missCount++;
          this.combo = 0;
          misses.push(note);
        }
        continue;
      }

      if (Math.abs(deltaMs) <= goodMs) {
        activeCandidates.push({ note, deltaMs });
      }
    }

    if (activeCandidates.length === 0) {
      return { hits, misses };
    }

    // Sort earliest beat first so repeated notes always match in chronological order
    activeCandidates.sort((a, b) => a.note.startBeat - b.note.startBeat);

    // Avoid matching two future notes of the exact same MIDI in one frame
    const matchedMidisThisFrame = new Set();

    for (const { note, deltaMs } of activeCandidates) {
      if (matchedMidisThisFrame.has(note.midi)) continue;

      // Gather simultaneous peer pitches (within 0.08 beat) so chord harmonic checks know about octaves/2nds
      const chordPeers = score.attackNotes
        .filter(n => n.id !== note.id && Math.abs(n.startBeat - note.startBeat) <= 0.08)
        .map(n => n.midi);

      const prevHitBeat = this.lastHitBeatByMidi.get(note.midi);
      const isRepeat = prevHitBeat !== undefined && (note.startBeat - prevHitBeat) <= 2.5;

      const res = checkPitchFn(note.midi, {
        requireFreshAttack: true,
        isRepeat,
        chordPeers,
      });

      if (res && res.matched) {
        const { perfectMs } = this.getWindowsMs(note);
        const quality = Math.abs(deltaMs) <= perfectMs ? 'perfect' : 'good';

        this.judged.set(note.id, quality);
        this.lastHitBeatByMidi.set(note.midi, note.startBeat);
        matchedMidisThisFrame.add(note.midi);

        if (quality === 'perfect') this.perfectCount++;
        else this.goodCount++;

        this.combo++;
        if (this.combo > this.maxCombo) this.maxCombo = this.combo;

        if (typeof onPitchMatched === 'function') {
          onPitchMatched(note.midi);
        }
        hits.push({ note, quality, deltaMs });
      }
    }

    return { hits, misses };
  }

  /**
   * Record manual tap-test hits/misses cleanly into the same stats tracker.
   */
  recordManualOutcome(note, quality) {
    if (this.judged.has(note.id)) return;
    this.judged.set(note.id, quality);
    if (quality === 'perfect') {
      this.perfectCount++;
      this.combo++;
    } else if (quality === 'good') {
      this.goodCount++;
      this.combo++;
    } else if (quality === 'miss') {
      this.missCount++;
      this.combo = 0;
    }
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
  }

  /**
   * Compute end-of-song motivation summary.
   */
  getSummary() {
    const total = this.perfectCount + this.goodCount + this.missCount;
    const weightedHits = this.perfectCount + this.goodCount * 0.7;
    const accuracy = total > 0 ? Math.round((weightedHits / total) * 100) : 100;

    let label = 'Keep Practicing';
    if (total === 0) label = 'Session Complete';
    else if (accuracy >= 96 && this.missCount === 0) label = 'Brilliant!';
    else if (accuracy >= 90) label = 'Wonderful!';
    else if (accuracy >= 75) label = 'Nice Flow';

    return {
      total,
      perfect: this.perfectCount,
      good: this.goodCount,
      miss: this.missCount,
      accuracy,
      maxCombo: this.maxCombo,
      combo: this.combo,
      label,
    };
  }
}
