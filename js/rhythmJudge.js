/**
 * Score-informed Per-Hand Rhythm Judgment Engine & Session Stats Tracker.
 *
 * Key rules:
 * - Independent PERFECT / GOOD / MISS judgments for Right Hand (RH) and Left Hand (LH)
 * - Multi-note chords within a hand are judged as a single hand event with strict
 *   worst-wins priority: MISS > GOOD > PERFECT (no premature Perfect/ripple if a
 *   chord note is Good or missed!)
 * - Symmetric early/late timing windows using fast attack timestamping (`eventAgeMs`)
 *   plus a 70ms detection grace margin so valid late Good strikes are never cut off early
 * - Pure JS (no DOM dependency) so all timing & chord rules are unit-tested
 */

export const STRICTNESS_PRESETS = {
  strict: {
    label: 'Strict',
    perfectMs: 65,
    goodMs: 190,
  },
  normal: {
    label: 'Normal',
    perfectMs: 95,
    goodMs: 265,
  },
  easy: {
    label: 'Easy',
    perfectMs: 130,
    goodMs: 340,
  },
};

export const QUALITY_SEVERITY = {
  perfect: 0,
  good: 1,
  miss: 2,
};

// Extra time past +goodMs to wait for FFT + 2nd-frame confirmation of a strike
// that physically occurred inside the late Good window (graded strictly by attack time!)
const DETECTION_GRACE_MS = 70;

const groupCache = new WeakMap();

/**
 * Partition non-grace attack notes into per-hand simultaneous chord groups
 * (within 0.04 beat in the same hand).
 */
export function getHandChordGroups(score) {
  if (!score || !Array.isArray(score.attackNotes)) return [];
  const cached = groupCache.get(score);
  if (cached) return cached;

  const byHand = { rh: [], lh: [] };
  for (const note of score.attackNotes) {
    if (note.grace) continue;
    const h = note.hand === 'lh' ? 'lh' : 'rh';
    byHand[h].push(note);
  }

  const groups = [];
  for (const hand of ['rh', 'lh']) {
    const notes = byHand[hand].sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
    let current = null;
    let idx = 0;

    for (const note of notes) {
      if (!current || Math.abs(note.startBeat - current.startBeat) > 0.01) {
        current = {
          id: `${hand}:g${idx++}`,
          hand,
          startBeat: note.startBeat,
          notes: [note],
          arp: Boolean(note.arp),
        };
        groups.push(current);
      } else {
        current.notes.push(note);
        if (note.arp) current.arp = true;
      }
    }
  }

  groups.sort((a, b) => a.startBeat - b.startBeat || (a.hand === 'lh' ? -1 : 1));
  groupCache.set(score, groups);
  return groups;
}

export function pickWorseQuality(a, b) {
  if (!a) return b;
  if (!b) return a;
  return (QUALITY_SEVERITY[b] ?? 0) > (QUALITY_SEVERITY[a] ?? 0) ? b : a;
}

function emptyHandStats() {
  return { perfect: 0, good: 0, miss: 0 };
}

export class RhythmJudge {
  constructor() {
    this.strictness = 'normal'; // 'strict' | 'normal' | 'easy'
    this.offsetMs = 80;         // Acoustic upright + tablet mic latency compensation (-100..+350)
    this.handMode = 'both';     // 'both' | 'rh' | 'lh'

    this.judged = new Map();             // noteId -> 'perfect' | 'good' | 'miss' | 'skipped'
    this.resolvedGroups = new Map();     // groupId -> 'perfect' | 'good' | 'miss'
    this.noteMatchedQuality = new Map(); // noteId -> 'perfect' | 'good' (pending chord completion)
    this.lastHitBeatByMidi = new Map();  // midi -> startBeat of last matched note

    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.goodCount = 0;
    this.missCount = 0;
    this.handStats = {
      rh: emptyHandStats(),
      lh: emptyHandStats(),
    };
  }

  configure({ strictness, offsetMs, handMode } = {}) {
    if (strictness && strictness in STRICTNESS_PRESETS) this.strictness = strictness;
    if (offsetMs !== undefined && Number.isFinite(Number(offsetMs))) {
      this.offsetMs = Math.max(-100, Math.min(350, Number(offsetMs)));
    }
    if (handMode === 'both' || handMode === 'rh' || handMode === 'lh') {
      this.handMode = handMode;
    }
  }

  reset() {
    this.judged.clear();
    this.resolvedGroups.clear();
    this.noteMatchedQuality.clear();
    this.lastHitBeatByMidi.clear();
    this.combo = 0;
    this.maxCombo = 0;
    this.perfectCount = 0;
    this.goodCount = 0;
    this.missCount = 0;
    this.handStats = {
      rh: emptyHandStats(),
      lh: emptyHandStats(),
    };
  }

  /**
   * Re-open note/group tracking on A–B loop wrap while preserving session stats & combo.
   */
  resetLoopWindow() {
    this.judged.clear();
    this.resolvedGroups.clear();
    this.noteMatchedQuality.clear();
    this.lastHitBeatByMidi.clear();
  }

  isHandActive(hand) {
    if (this.handMode === 'both') return true;
    return hand === this.handMode;
  }

  isNoteActiveForHand(note) {
    return this.isHandActive(note.hand);
  }

  getWindowsMs(target) {
    const preset = STRICTNESS_PRESETS[this.strictness] || STRICTNESS_PRESETS.normal;
    const arpBonus = target?.arp ? 45 : 0;
    return {
      perfectMs: preset.perfectMs + arpBonus * 0.5,
      goodMs: preset.goodMs + arpBonus,
    };
  }

  _recordGroupOutcome(group, quality, missedNotes = []) {
    this.resolvedGroups.set(group.id, quality);
    const missedSet = new Set(missedNotes.map(n => n.id));
    for (const n of group.notes) {
      if (quality === 'miss') {
        this.judged.set(n.id, missedSet.has(n.id) ? 'miss' : (this.noteMatchedQuality.get(n.id) || 'good'));
      } else {
        this.judged.set(n.id, quality);
      }
      this.noteMatchedQuality.delete(n.id);
    }

    const hs = this.handStats[group.hand] || this.handStats.rh;
    if (quality === 'perfect') {
      this.perfectCount++;
      hs.perfect++;
      this.combo++;
    } else if (quality === 'good') {
      this.goodCount++;
      hs.good++;
      this.combo++;
    } else {
      this.missCount++;
      hs.miss++;
      this.combo = 0;
    }
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
  }

  /**
   * Evaluate live microphone input against all active per-hand chord groups
   * near the fixed judgment line.
   *
   * `checkPitchFn(midi, options)` -> { matched, confidence, eventAgeMs? }
   * Returns:
   * - `handEvents`: [{ hand, group, quality, notes, missedNotes, deltaMs }]
   * - `hits`: resolved non-miss hand events (for compatibility/rendering)
   * - `misses`: resolved miss hand events (each has `.missedNotes` & `.notes`)
   */
  evaluateMicFrame({
    score,
    currentBeat,
    playOriginBeat = 0,
    effectiveBpm = 80,
    checkPitchFn,
    onPitchMatched,
  }) {
    const handEvents = [];
    const hits = [];
    const misses = [];
    if (!score || !checkPitchFn) return { handEvents, hits, misses };

    const beatsPerSec = Math.max(0.25, effectiveBpm / 60);
    const msPerBeat = 1000 / beatsPerSec;
    // Subtract hardware/acoustic latency so playing strictly on the beat aligns with 0 ms error
    const adjustedBeat = currentBeat - (this.offsetMs / 1000) * beatsPerSec;

    // Don't start judging while still inside the count-in (allow full early Good window on beat 0)
    const { goodMs: baseGoodMs } = this.getWindowsMs(null);
    const maxEarlyBeats = Math.min(0.48, ((baseGoodMs + 60) / 1000) * beatsPerSec);
    if (adjustedBeat < playOriginBeat - maxEarlyBeats) {
      return { handEvents, hits, misses };
    }

    // Quietly skip optional grace notes once they pass
    for (const note of score.attackNotes) {
      if (!note.grace || note.startBeat < playOriginBeat - 1e-4) continue;
      if (this.judged.has(note.id)) continue;
      const gDeltaMs = (adjustedBeat - note.startBeat) * msPerBeat;
      if (gDeltaMs > 260) this.judged.set(note.id, 'skipped');
    }

    const groups = getHandChordGroups(score);
    const activeGroups = [];

    for (const group of groups) {
      if (group.startBeat < playOriginBeat - 1e-4) continue;
      if (!this.isHandActive(group.hand)) continue;
      if (this.resolvedGroups.has(group.id)) continue;

      const deltaMs = (adjustedBeat - group.startBeat) * msPerBeat; // negative = early, positive = late
      const { perfectMs, goodMs } = this.getWindowsMs(group);

      // Past late window + detection grace margin -> finalize as MISS (miss beats good/perfect!)
      if (deltaMs > goodMs + DETECTION_GRACE_MS) {
        const missedNotes = group.notes.filter(n => !this.noteMatchedQuality.has(n.id));
        this._recordGroupOutcome(group, 'miss', missedNotes);
        const ev = {
          hand: group.hand,
          group,
          quality: 'miss',
          notes: group.notes,
          missedNotes: missedNotes.length > 0 ? missedNotes : group.notes,
          deltaMs,
        };
        handEvents.push(ev);
        misses.push(ev);
        continue;
      }

      // Open candidate window: allow checking slightly early so eventAgeMs backdating works symmetrically
      if (deltaMs >= -(goodMs + 25) && deltaMs <= goodMs + DETECTION_GRACE_MS) {
        activeGroups.push({ group, deltaMs, perfectMs, goodMs });
      }
    }

    if (activeGroups.length === 0) {
      return { handEvents, hits, misses };
    }

    // Avoid matching two future notes of the exact same MIDI in a single frame
    const matchedMidisThisFrame = new Set();

    for (const { group, deltaMs, perfectMs, goodMs } of activeGroups) {
      // Simultaneous peers across BOTH hands (so harmonic checks know about octaves / 2nds in both hands)
      const chordPeersAll = score.attackNotes
        .filter(n => Math.abs(n.startBeat - group.startBeat) <= 0.08)
        .map(n => n.midi);

      for (const note of group.notes) {
        if (this.noteMatchedQuality.has(note.id)) continue;
        if (matchedMidisThisFrame.has(note.midi)) continue;

        const prevHitBeat = this.lastHitBeatByMidi.get(note.midi);
        const isRepeat = prevHitBeat !== undefined && (note.startBeat - prevHitBeat) <= 2.5;
        const chordPeers = chordPeersAll.filter(m => m !== note.midi);

        const res = checkPitchFn(note.midi, {
          requireFreshAttack: true,
          isRepeat,
          chordPeers,
        });

        if (res && res.matched) {
          const eventAgeMs = Number.isFinite(res.eventAgeMs) ? Math.max(0, Math.min(120, res.eventAgeMs)) : 0;
          const effectiveDeltaMs = deltaMs - eventAgeMs;

          // Strictly enforce symmetric [-goodMs, +goodMs] on the actual hammer attack time!
          if (effectiveDeltaMs < -goodMs || effectiveDeltaMs > goodMs) {
            continue;
          }

          const noteQuality = Math.abs(effectiveDeltaMs) <= perfectMs ? 'perfect' : 'good';
          this.noteMatchedQuality.set(note.id, noteQuality);
          this.lastHitBeatByMidi.set(note.midi, group.startBeat);
          matchedMidisThisFrame.add(note.midi);

          if (typeof onPitchMatched === 'function') {
            onPitchMatched(note.midi);
          }
        }
      }

      // Finalize the hand-chord group ONLY once ALL notes in this hand's chord have matched!
      const allMatched = group.notes.every(n => this.noteMatchedQuality.has(n.id));
      if (allMatched) {
        // Worst-wins within the hand: GOOD takes priority over PERFECT!
        let groupQuality = 'perfect';
        for (const n of group.notes) {
          groupQuality = pickWorseQuality(groupQuality, this.noteMatchedQuality.get(n.id));
        }

        this._recordGroupOutcome(group, groupQuality, []);
        const ev = {
          hand: group.hand,
          group,
          quality: groupQuality,
          notes: group.notes,
          missedNotes: [],
          deltaMs,
        };
        handEvents.push(ev);
        hits.push(ev);
      }
    }

    return { handEvents, hits, misses };
  }

  /**
   * Flush any remaining unjudged hand-chord groups at song end as misses.
   */
  flushRemainingAsMiss(score, playOriginBeat = 0) {
    const misses = [];
    if (!score) return misses;
    const groups = getHandChordGroups(score);
    for (const group of groups) {
      if (group.startBeat < playOriginBeat - 1e-4) continue;
      if (!this.isHandActive(group.hand)) continue;
      if (this.resolvedGroups.has(group.id)) continue;

      const missedNotes = group.notes.filter(n => !this.noteMatchedQuality.has(n.id));
      this._recordGroupOutcome(group, 'miss', missedNotes);
      misses.push({
        hand: group.hand,
        group,
        quality: 'miss',
        notes: group.notes,
        missedNotes: missedNotes.length > 0 ? missedNotes : group.notes,
      });
    }
    return misses;
  }

  /**
   * Record manual Tap-Rhythm-Test outcomes per hand-chord group.
   */
  recordManualGroupOutcome(group, quality) {
    if (!group || this.resolvedGroups.has(group.id)) return false;
    const missedNotes = quality === 'miss' ? group.notes : [];
    this._recordGroupOutcome(group, quality, missedNotes);
    return true;
  }

  /**
   * Compute end-of-song motivation summary (overall + independent RH/LH breakdowns).
   */
  getSummary() {
    const summarize = (p, g, m) => {
      const total = p + g + m;
      const weighted = p + g * 0.7;
      const accuracy = total > 0 ? Math.round((weighted / total) * 100) : 100;
      return { total, perfect: p, good: g, miss: m, accuracy };
    };

    const overall = summarize(this.perfectCount, this.goodCount, this.missCount);
    const rh = summarize(this.handStats.rh.perfect, this.handStats.rh.good, this.handStats.rh.miss);
    const lh = summarize(this.handStats.lh.perfect, this.handStats.lh.good, this.handStats.lh.miss);

    let label = 'Keep Practicing';
    if (overall.total === 0) label = 'Session Complete';
    else if (overall.accuracy >= 96 && overall.miss === 0) label = 'Brilliant!';
    else if (overall.accuracy >= 90) label = 'Wonderful!';
    else if (overall.accuracy >= 75) label = 'Nice Flow';

    return {
      ...overall,
      maxCombo: this.maxCombo,
      combo: this.combo,
      label,
      hands: { rh, lh },
    };
  }
}
