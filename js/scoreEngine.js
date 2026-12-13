/**
 * Universal Piano Score Engine for nanaka-piano-app.
 * Compiles `nanaka-score` v1 JSON (and auto-converts legacy `keycraft` JSON)
 * into a fully engraved, tick-exact timeline ready for Canvas rendering,
 * audio preview, and live microphone judgment.
 */

import {
  PPQ,
  ALTER_TO_SYMBOL,
  parseKeySignature,
  parseRational,
  parsePitch,
  getStaffStep,
  parseTimeSig,
  getBeamBoundaries,
  classifyNoteDuration,
} from './theory.js?v=15';

/**
 * Convert legacy keycraft-piano flat JSON format into nanaka-score v1.
 */
export function convertLegacyKeycraft(raw) {
  let key = raw.key || 'C';
  let timeSig = typeof raw.timeSig === 'string'
    ? raw.timeSig
    : (Array.isArray(raw.timeSig) ? `${raw.timeSig[0]}/${raw.timeSig[1]}` : '4/4');
  let bpm = Number(raw.bpm) || 84;
  const defaultClef = raw.clef || 'grand';

  let tsInfo = parseTimeSig(timeSig);
  const measures = [];
  let curMeasure = {
    number: 1,
    rh: [],
    lh: [],
  };
  let curBeat = 0;

  const pushMeasure = (overrides = {}) => {
    measures.push(curMeasure);
    curMeasure = {
      number: measures.length + 1,
      rh: [],
      lh: [],
      ...overrides,
    };
    curBeat = 0;
  };

  for (const item of raw.notes || []) {
    if (item && !Array.isArray(item) && typeof item === 'object') {
      if (curBeat > 0) pushMeasure();
      if (item.timeSig) {
        timeSig = typeof item.timeSig === 'string' ? item.timeSig : `${item.timeSig[0]}/${item.timeSig[1]}`;
        tsInfo = parseTimeSig(timeSig);
        curMeasure.timeSig = timeSig;
      }
      if (item.key) {
        key = item.key;
        curMeasure.key = key;
      }
      if (item.bpm) {
        bpm = Number(item.bpm) || bpm;
        curMeasure.bpm = bpm;
      }
      if (item.label) curMeasure.section = item.label;
      continue;
    }

    if (!Array.isArray(item) || item.length < 2) continue;
    const [pitchField, durVal, fingerField, handField] = item;
    const dur = parseRational(durVal, 1).beats;
    if (dur <= 0) continue;

    if (curBeat >= tsInfo.measureBeats - 1e-6) {
      pushMeasure();
    }

    if (pitchField === 'REST' || pitchField === 'rest') {
      curBeat += dur;
      while (curBeat >= tsInfo.measureBeats - 1e-6) {
        const overflow = curBeat - tsInfo.measureBeats;
        pushMeasure();
        curBeat = overflow > 1e-6 ? overflow : 0;
      }
      continue;
    }

    const pitches = Array.isArray(pitchField) ? pitchField : [pitchField];
    const fingers = typeof fingerField === 'string'
      ? fingerField.split('+').map(s => Number(s.trim()) || undefined)
      : (typeof fingerField === 'number' ? [fingerField] : []);

    const remainingInBar = tsInfo.measureBeats - curBeat;
    const noteDur = Math.min(dur, remainingInBar);
    const spillover = dur - noteDur;

    pitches.forEach((pStr, i) => {
      const parsed = parsePitch(pStr);
      let hand = handField === 'lh' || handField === 'L' ? 'lh'
        : (handField === 'rh' || handField === 'R' ? 'rh' : null);
      if (!hand) {
        if (defaultClef === 'bass') hand = 'lh';
        else if (defaultClef === 'treble') hand = 'rh';
        else hand = parsed.midi < 60 ? 'lh' : 'rh';
      }
      const noteObj = {
        beat: Number(curBeat.toFixed(4)),
        pitch: parsed.raw,
        dur: Number(noteDur.toFixed(4)),
      };
      if (fingers[i] >= 1 && fingers[i] <= 5) noteObj.finger = fingers[i];
      if (spillover > 1e-4) noteObj.tie = 'start';
      curMeasure[hand].push(noteObj);
    });

    curBeat += noteDur;
    if (spillover > 1e-4) {
      pushMeasure();
      pitches.forEach((pStr) => {
        const parsed = parsePitch(pStr);
        const hand = defaultClef === 'bass' ? 'lh' : (defaultClef === 'treble' ? 'rh' : (parsed.midi < 60 ? 'lh' : 'rh'));
        curMeasure[hand].push({
          beat: 0,
          pitch: parsed.raw,
          dur: Number(spillover.toFixed(4)),
          tie: 'stop',
        });
      });
      curBeat = spillover;
    }
  }

  if (curMeasure.rh.length > 0 || curMeasure.lh.length > 0 || measures.length === 0) {
    measures.push(curMeasure);
  }

  return {
    format: 'nanaka-score',
    version: 1,
    meta: {
      title: raw.title || 'Untitled Score',
      artist: raw.artist || '',
      group: raw.group || 'Imported',
      difficulty: raw.difficulty || 'beginner',
      key: raw.key || 'C',
      timeSig: typeof raw.timeSig === 'string' ? raw.timeSig : '4/4',
      bpm: Number(raw.bpm) || 84,
      tip: raw.tip || '',
    },
    measures,
  };
}

/**
 * Validate and normalize raw score JSON into nanaka-score v1 shape.
 */
export function normalizeScoreInput(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Score JSON must be an object.');
  }

  // Legacy keycraft auto-conversion
  if (!Array.isArray(raw.measures) && Array.isArray(raw.notes)) {
    return convertLegacyKeycraft(raw);
  }

  if (!Array.isArray(raw.measures) || raw.measures.length === 0) {
    throw new Error('Score must contain a non-empty "measures" array.');
  }

  const meta = raw.meta || {};
  return {
    format: 'nanaka-score',
    version: Number(raw.version) || 1,
    meta: {
      title: String(meta.title || raw.title || 'Untitled Score').trim(),
      artist: String(meta.artist || raw.artist || '').trim(),
      group: String(meta.group || raw.group || 'Library').trim(),
      difficulty: String(meta.difficulty || raw.difficulty || 'beginner').trim(),
      key: String(meta.key || raw.key || 'C').trim(),
      timeSig: meta.timeSig || raw.timeSig || '4/4',
      bpm: Math.max(30, Math.min(240, Number(meta.bpm || raw.bpm) || 84)),
      clef: {
        rh: meta.clef?.rh || 'treble',
        lh: meta.clef?.lh || 'bass',
      },
      tip: String(meta.tip || raw.tip || '').trim(),
    },
    measures: raw.measures,
  };
}

/**
 * Compile a score JSON object into a complete engraved & playable CompiledScore.
 */
export function compileScore(rawInput) {
  const normalized = normalizeScoreInput(rawInput);
  const { meta } = normalized;

  let activeKey = parseKeySignature(meta.key);
  let activeTimeSig = parseTimeSig(meta.timeSig);
  let activeBpm = meta.bpm;
  let activeClef = { ...meta.clef };

  let globalTick = 0;
  let globalSec = 0;
  let autoNumber = 1;
  let noteIdCounter = 1;

  const compiledMeasures = [];
  const allNotes = [];
  const allChords = [];
  const allBeams = [];
  const allTuplets = [];
  const tempoSegments = [];
  const warnings = [];

  // Track active tied pitches crossing a barline: key = `${hand}:${midi}` -> prevNote
  const openTies = new Map();

  normalized.measures.forEach((rawM, mIdx) => {
    const isPickup = Boolean(rawM.pickup);
    const number = rawM.number !== undefined ? Number(rawM.number) : (isPickup && mIdx === 0 ? 0 : autoNumber++);
    if (rawM.number !== undefined && !isPickup) {
      autoNumber = number + 1;
    }

    const keyChanged = Boolean(rawM.key && rawM.key !== activeKey.name);
    if (rawM.key) activeKey = parseKeySignature(rawM.key);

    const timeSigChanged = Boolean(rawM.timeSig);
    if (rawM.timeSig) activeTimeSig = parseTimeSig(rawM.timeSig);

    const bpmChanged = Boolean(rawM.bpm && Number(rawM.bpm) !== activeBpm);
    if (rawM.bpm) activeBpm = Math.max(30, Math.min(240, Number(rawM.bpm)));

    const clefChanges = {};
    if (rawM.clef?.rh && rawM.clef.rh !== activeClef.rh) {
      activeClef = { ...activeClef, rh: rawM.clef.rh };
      clefChanges.rh = rawM.clef.rh;
    }
    if (rawM.clef?.lh && rawM.clef.lh !== activeClef.lh) {
      activeClef = { ...activeClef, lh: rawM.clef.lh };
      clefChanges.lh = rawM.clef.lh;
    }

    const measureTicks = rawM.beats !== undefined
      ? parseRational(rawM.beats, activeTimeSig.measureBeats).ticks
      : activeTimeSig.measureTicks;
    const measureBeats = measureTicks / PPQ;

    const startTick = globalTick;
    const startBeat = startTick / PPQ;
    const endTick = startTick + measureTicks;
    const endBeat = endTick / PPQ;

    const secPerBeat = 60 / activeBpm;
    const startSec = globalSec;
    const endSec = startSec + measureBeats * secPerBeat;

    tempoSegments.push({
      measureIndex: mIdx,
      startBeat,
      endBeat,
      startSec,
      endSec,
      bpm: activeBpm,
      secPerBeat,
    });

    const octaves = (rawM.octaves || []).map(o => ({
      hand: o.hand === 'lh' ? 'lh' : 'rh',
      type: o.type === '8vb' ? '8vb' : '8va',
      fromTick: parseRational(o.fromBeat ?? 0, 0).ticks,
      toTick: parseRational(o.toBeat ?? measureBeats, measureBeats).ticks,
      fromBeat: startBeat + parseRational(o.fromBeat ?? 0, 0).beats,
      toBeat: startBeat + parseRational(o.toBeat ?? measureBeats, measureBeats).beats,
    }));

    const pedal = (rawM.pedal || []).map(p => ({
      type: p.type === 'up' || p.type === 'release' ? 'up' : 'down',
      localTick: parseRational(p.beat ?? 0, 0).ticks,
      globalBeat: startBeat + parseRational(p.beat ?? 0, 0).beats,
    }));

    const measureObj = {
      index: mIdx,
      number,
      pickup: isPickup,
      section: rawM.section || null,
      key: activeKey,
      keyChanged: mIdx === 0 || keyChanged,
      timeSig: activeTimeSig,
      timeSigChanged: mIdx === 0 || timeSigChanged,
      bpm: activeBpm,
      bpmChanged: mIdx === 0 || bpmChanged,
      clef: { ...activeClef },
      clefChanges,
      beamGroups: rawM.beamGroups || null,
      startTick,
      endTick,
      startBeat,
      endBeat,
      beats: measureBeats,
      ticks: measureTicks,
      startSec,
      endSec,
      octaves,
      pedal,
      tempoRamp: rawM.tempoRamp || null,
      notes: [],
      chords: [],
      beams: [],
      tuplets: [],
    };

    // Per-measure, per-staff octave accidental memory
    const staffAccidentals = {
      treble: new Map(),
      bass: new Map(),
    };

    // Process each hand
    for (const hand of ['rh', 'lh']) {
      const rawEvents = Array.isArray(rawM[hand]) ? rawM[hand] : [];
      const handNotes = [];

      // Sort by local tick then pitch ascending for deterministic accidental & chord ordering
      const sortedRaw = rawEvents
        .filter(ev => ev && !ev.rest && ev.pitch)
        .map(ev => ({
          ev,
          beatInfo: parseRational(ev.beat ?? 0, 0),
          durInfo: parseRational(ev.dur ?? 1, 1),
        }))
        .sort((a, b) => a.beatInfo.ticks - b.beatInfo.ticks);

      // Check whether this hand uses multiple voices in this measure
      const voicesPresent = new Set(sortedRaw.map(x => Number(x.ev.voice) || 1));
      const multiVoice = voicesPresent.size > 1;

      for (const { ev, beatInfo, durInfo } of sortedRaw) {
        let parsedPitch;
        try {
          parsedPitch = parsePitch(ev.pitch);
        } catch (err) {
          warnings.push(`Measure ${number} (${hand}): ${err.message}`);
          continue;
        }

        if (parsedPitch.midi < 21 || parsedPitch.midi > 108) {
          warnings.push(`Measure ${number} (${hand}): ${parsedPitch.raw} is outside 88-key piano range.`);
        }

        const localTick = Math.max(0, beatInfo.ticks);
        const durTicks = Math.max(1, durInfo.ticks);
        const noteStartTick = startTick + localTick;
        const noteEndTick = noteStartTick + durTicks;
        const noteStartBeat = noteStartTick / PPQ;
        const noteEndBeat = noteEndTick / PPQ;

        const staff = ev.staff === 'treble' || ev.staff === 'bass'
          ? ev.staff
          : (hand === 'rh' ? 'treble' : 'bass');
        const clef = staff === 'treble' ? activeClef.rh : activeClef.lh;

        // Check active 8va / 8vb span for display octave shift
        let octaveShift = 0;
        for (const span of octaves) {
          if (span.hand === hand && localTick >= span.fromTick && localTick < span.toTick) {
            octaveShift = span.type === '8va' ? -1 : 1;
          }
        }

        const staffStep = getStaffStep(parsedPitch.diatonic, clef, octaveShift);
        const tuplet = ev.tuplet ? Number(ev.tuplet) : null;
        const durationClass = classifyNoteDuration(durTicks, tuplet);
        const voice = Number(ev.voice) || 1;
        const finger = (ev.finger >= 1 && ev.finger <= 5) ? Number(ev.finger) : null;
        const tie = (ev.tie === 'start' || ev.tie === 'continue' || ev.tie === 'stop') ? ev.tie : null;
        const isTiedContinuation = tie === 'continue' || tie === 'stop';

        const tieKey = `${hand}:${parsedPitch.midi}`;
        const continuesAcrossBar = isTiedContinuation && localTick === 0 && openTies.has(tieKey);

        const noteObj = {
          id: noteIdCounter++,
          measureIndex: mIdx,
          measureNumber: number,
          hand,
          staff,
          clef,
          voice,
          multiVoice,
          pitch: parsedPitch,
          midi: parsedPitch.midi,
          staffStep,
          octaveShift,
          localTick,
          durTicks,
          startTick: noteStartTick,
          endTick: noteEndTick,
          startBeat: noteStartBeat,
          endBeat: noteEndBeat,
          durBeats: durTicks / PPQ,
          // Extended hold end beat (updated when ties are linked)
          holdEndBeat: noteEndBeat,
          holdDurBeats: durTicks / PPQ,
          durationClass,
          tuplet,
          finger,
          tie,
          isTiedContinuation,
          tiedFromId: null,
          tiedToId: null,
          displayAccidental: '',
          isCourtesy: false,
          _continuesAcrossBar: continuesAcrossBar,
          _rawCourtesy: Boolean(ev.courtesy),
          arp: Boolean(ev.arp),
          grace: Boolean(ev.grace),
          articulation: ev.articulation || null,
          dynamic: ev.dynamic || null,
          headOffsetX: 0,
          chordId: null,
        };

        // Link incoming tie if present
        if (isTiedContinuation && openTies.has(tieKey)) {
          const prevNote = openTies.get(tieKey);
          prevNote.tiedToId = noteObj.id;
          noteObj.tiedFromId = prevNote.id;
          // Propagate total hold duration back to the original attack note
          let root = prevNote;
          while (root._tieRoot) root = root._tieRoot;
          noteObj._tieRoot = root;
          root.holdEndBeat = Math.max(root.holdEndBeat, noteObj.endBeat);
          root.holdDurBeats = root.holdEndBeat - root.startBeat;

          if (tie === 'stop') {
            openTies.delete(tieKey);
          } else {
            openTies.set(tieKey, noteObj);
          }
        } else if (tie === 'start') {
          openTies.set(tieKey, noteObj);
        }

        handNotes.push(noteObj);
        measureObj.notes.push(noteObj);
        allNotes.push(noteObj);
      }

      // Build ChordGroups (same hand + voice + localTick + durTicks + grace)
      const chordMap = new Map();
      for (const n of handNotes) {
        const cKey = `${n.voice}:${n.localTick}:${n.durTicks}:${n.grace ? 1 : 0}`;
        if (!chordMap.has(cKey)) chordMap.set(cKey, []);
        chordMap.get(cKey).push(n);
      }

      const handChords = [];
      for (const notesInChord of chordMap.values()) {
        notesInChord.sort((a, b) => a.staffStep - b.staffStep);
        const lowest = notesInChord[0];
        const highest = notesInChord[notesInChord.length - 1];

        // Stem direction: multi-voice forces V1 up, V2 down; single voice uses farthest from middle line
        let stemDir;
        if (lowest.multiVoice) {
          stemDir = lowest.voice === 1 ? 'up' : 'down';
        } else {
          const avgOrFar = Math.abs(highest.staffStep) >= Math.abs(lowest.staffStep)
            ? highest.staffStep
            : lowest.staffStep;
          stemDir = avgOrFar >= 0 ? 'down' : 'up';
        }

        // Adjacent-second notehead offset
        applySecondOffsets(notesInChord, stemDir);

        const chordObj = {
          id: allChords.length + 1,
          measureIndex: mIdx,
          hand,
          staff: lowest.staff,
          voice: lowest.voice,
          multiVoice: lowest.multiVoice,
          localTick: lowest.localTick,
          endLocalTick: lowest.localTick + lowest.durTicks,
          startTick: lowest.startTick,
          endTick: lowest.endTick,
          startBeat: lowest.startBeat,
          endBeat: lowest.endBeat,
          durTicks: lowest.durTicks,
          durationClass: lowest.durationClass,
          tuplet: lowest.tuplet,
          grace: lowest.grace,
          arp: notesInChord.some(n => n.arp),
          stemDir,
          notes: notesInChord,
          beamed: false,
        };
        notesInChord.forEach(n => { n.chordId = chordObj.id; });
        handChords.push(chordObj);
        measureObj.chords.push(chordObj);
        allChords.push(chordObj);
      }

      handChords.sort((a, b) => a.localTick - b.localTick);

      // Compute beaming groups per voice according to timeSig boundaries
      const beamBounds = getBeamBoundaries(activeTimeSig, measureObj.beamGroups);
      for (const voice of voicesPresent) {
        const voiceChords = handChords.filter(c => c.voice === voice && !c.grace);
        const groups = computeBeamGroups(voiceChords, beamBounds);
        for (const grp of groups) {
          // Harmonize stem direction across entire beamed group
          let stemDir;
          if (grp[0].multiVoice) {
            stemDir = voice === 1 ? 'up' : 'down';
          } else {
            let maxAbove = 0;
            let maxBelow = 0;
            for (const c of grp) {
              for (const n of c.notes) {
                if (n.staffStep > maxAbove) maxAbove = n.staffStep;
                if (n.staffStep < maxBelow) maxBelow = n.staffStep;
              }
            }
            stemDir = maxAbove >= Math.abs(maxBelow) ? 'down' : 'up';
          }
          grp.forEach(c => {
            c.stemDir = stemDir;
            c.beamed = true;
            applySecondOffsets(c.notes, stemDir);
          });
          const beamObj = {
            measureIndex: mIdx,
            hand,
            staff: grp[0].staff,
            voice,
            stemDir,
            chords: grp,
          };
          measureObj.beams.push(beamObj);
          allBeams.push(beamObj);
        }

        // Compute tuplet brackets
        const tupletGroups = computeTupletGroups(voiceChords);
        for (const tg of tupletGroups) {
          measureObj.tuplets.push(tg);
          allTuplets.push(tg);
        }
      }
    }

    // Resolve measure-scoped accidentals in strict chronological order across both hands per staff
    const chronoNotes = [...measureObj.notes].sort((a, b) =>
      a.localTick - b.localTick
      || (a.hand === 'rh' ? 0 : 1) - (b.hand === 'rh' ? 0 : 1)
      || a.midi - b.midi
    );
    for (const n of chronoNotes) {
      const accMap = staffAccidentals[n.staff];
      const keyAlter = activeKey.alterMap[n.pitch.letter] ?? 0;
      const currentAlter = accMap.has(n.pitch.octaveLetterKey)
        ? accMap.get(n.pitch.octaveLetterKey)
        : keyAlter;

      if (n._continuesAcrossBar) {
        // Tied across barline: suppress repeated accidental unless courtesy requested,
        // and do NOT update measure state (a later re-struck note in this bar must restate it).
        if (n._rawCourtesy) {
          n.displayAccidental = ALTER_TO_SYMBOL[String(n.pitch.alter)] || '';
          n.isCourtesy = true;
        }
      } else if (n.pitch.alter !== currentAlter) {
        n.displayAccidental = ALTER_TO_SYMBOL[String(n.pitch.alter)] || '';
        accMap.set(n.pitch.octaveLetterKey, n.pitch.alter);
      } else if (n._rawCourtesy) {
        n.displayAccidental = ALTER_TO_SYMBOL[String(n.pitch.alter)] || '';
        n.isCourtesy = true;
      }
    }

    compiledMeasures.push(measureObj);
    globalTick = endTick;
    globalSec = endSec;
  });

  // Clean up temporary internal tie & accidental flags
  for (const n of allNotes) {
    delete n._tieRoot;
    delete n._continuesAcrossBar;
    delete n._rawCourtesy;
  }

  // Build lookup map by note ID
  const noteById = new Map(allNotes.map(n => [n.id, n]));

  // Playable onset events (non-tied attacks, useful for playback & Phase 2 mic judgment)
  const attackNotes = allNotes.filter(n => !n.isTiedContinuation);

  const totalBeats = globalTick / PPQ;
  const totalSec = globalSec;
  const fallbackSecPerBeat = 60 / (meta.bpm || 80);

  const beatToBaseSecUnclamped = (beat) => {
    if (tempoSegments.length === 0) return beat * fallbackSecPerBeat;
    const first = tempoSegments[0];
    if (beat <= first.startBeat) {
      return first.startSec + (beat - first.startBeat) * first.secPerBeat;
    }
    const last = tempoSegments[tempoSegments.length - 1];
    if (beat >= last.endBeat) {
      return last.endSec + (beat - last.endBeat) * last.secPerBeat;
    }
    let lo = 0;
    let hi = tempoSegments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (beat <= tempoSegments[mid].endBeat + 1e-6) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    const seg = tempoSegments[lo];
    return seg.startSec + (beat - seg.startBeat) * seg.secPerBeat;
  };

  const baseSecToBeatUnclamped = (baseSec) => {
    if (tempoSegments.length === 0) return baseSec / fallbackSecPerBeat;
    const first = tempoSegments[0];
    if (baseSec <= first.startSec) {
      return first.startBeat + (baseSec - first.startSec) / first.secPerBeat;
    }
    const last = tempoSegments[tempoSegments.length - 1];
    if (baseSec >= last.endSec) {
      return last.endBeat + (baseSec - last.endSec) / last.secPerBeat;
    }
    let lo = 0;
    let hi = tempoSegments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (baseSec <= tempoSegments[mid].endSec + 1e-6) {
        hi = mid;
      } else {
        lo = mid + 1;
      }
    }
    const seg = tempoSegments[lo];
    return seg.startBeat + (baseSec - seg.startSec) / seg.secPerBeat;
  };

  // Pre-cache exact base-tempo timestamps (seconds at 100% tempo) once at compile time
  // so constant-speed time-based rendering is O(1) per note with zero frame lag.
  let maxHoldSec = 0;
  for (const n of allNotes) {
    n.startSec = beatToBaseSecUnclamped(n.startBeat);
    n.endSec = beatToBaseSecUnclamped(n.endBeat);
    n.holdEndSec = beatToBaseSecUnclamped(n.holdEndBeat);
    n.holdDurSec = Math.max(0, n.holdEndSec - n.startSec);
    if (n.holdDurSec > maxHoldSec) maxHoldSec = n.holdDurSec;
  }
  for (const c of allChords) {
    c.startSec = beatToBaseSecUnclamped(c.startBeat);
    c.endSec = beatToBaseSecUnclamped(c.endBeat);
  }
  for (const m of compiledMeasures) {
    for (const oct of m.octaves) {
      oct.fromSec = beatToBaseSecUnclamped(oct.fromBeat);
      oct.toSec = beatToBaseSecUnclamped(oct.toBeat);
    }
    for (const ped of m.pedal) {
      ped.globalSec = beatToBaseSecUnclamped(ped.globalBeat);
    }
  }

  return {
    meta,
    measures: compiledMeasures,
    notes: allNotes,
    attackNotes,
    noteById,
    chords: allChords,
    beams: allBeams,
    tuplets: allTuplets,
    tempoSegments,
    totalTicks: globalTick,
    totalBeats,
    totalSec,
    maxHoldSec,
    warnings,
    beatToSec(beat, tempoScale = 1) {
      const clamped = Math.max(0, Math.min(totalBeats, beat));
      const rate = Math.max(0.25, tempoScale);
      return beatToBaseSecUnclamped(clamped) / rate;
    },
    beatToSecUnclamped(beat, tempoScale = 1) {
      const rate = Math.max(0.25, tempoScale);
      return beatToBaseSecUnclamped(beat) / rate;
    },
    secToBeat(sec, tempoScale = 1) {
      const rate = Math.max(0.25, tempoScale);
      const clampedSec = Math.max(0, Math.min(totalSec, sec * rate));
      return baseSecToBeatUnclamped(clampedSec);
    },
    secToBeatUnclamped(sec, tempoScale = 1) {
      const rate = Math.max(0.25, tempoScale);
      return baseSecToBeatUnclamped(sec * rate);
    },
    getMeasureAtBeat(beat) {
      if (compiledMeasures.length === 0) return null;
      if (beat <= compiledMeasures[0].startBeat) return compiledMeasures[0];
      const last = compiledMeasures[compiledMeasures.length - 1];
      if (beat >= last.endBeat - 1e-6) return last;
      let lo = 0;
      let hi = compiledMeasures.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (beat < compiledMeasures[mid].endBeat - 1e-6) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      return compiledMeasures[lo];
    },
    getMeasureAtSec(baseSec) {
      if (compiledMeasures.length === 0) return null;
      if (baseSec <= compiledMeasures[0].startSec) return compiledMeasures[0];
      const last = compiledMeasures[compiledMeasures.length - 1];
      if (baseSec >= last.endSec - 1e-6) return last;
      let lo = 0;
      let hi = compiledMeasures.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (baseSec < compiledMeasures[mid].endSec - 1e-6) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      return compiledMeasures[lo];
    },
  };
}

/**
 * Offset noteheads on adjacent seconds (interval of 1 staff step) so they never collide.
 */
function applySecondOffsets(notesSortedAsc, stemDir) {
  notesSortedAsc.forEach(n => { n.headOffsetX = 0; });
  if (notesSortedAsc.length < 2) return;

  if (stemDir === 'up') {
    for (let i = 1; i < notesSortedAsc.length; i++) {
      const prev = notesSortedAsc[i - 1];
      const curr = notesSortedAsc[i];
      if (curr.staffStep - prev.staffStep === 1 && prev.headOffsetX === 0) {
        curr.headOffsetX = 1;
      }
    }
  } else {
    for (let i = notesSortedAsc.length - 2; i >= 0; i--) {
      const upper = notesSortedAsc[i + 1];
      const curr = notesSortedAsc[i];
      if (upper.staffStep - curr.staffStep === 1 && upper.headOffsetX === 0) {
        curr.headOffsetX = -1;
      }
    }
  }
}

/**
 * Group consecutive beamable chords within meter beam boundaries.
 */
function computeBeamGroups(chords, beamBounds) {
  const groups = [];
  let current = [];
  let currentBoundIdx = -1;

  const findBoundIdx = (tick) => {
    for (let i = 0; i < beamBounds.length - 1; i++) {
      if (tick >= beamBounds[i] && tick < beamBounds[i + 1]) return i;
    }
    return beamBounds.length - 1;
  };

  const flush = () => {
    if (current.length >= 2) groups.push(current);
    current = [];
    currentBoundIdx = -1;
  };

  for (const ch of chords) {
    if (ch.durationClass.beams < 1) {
      flush();
      continue;
    }
    const bIdx = findBoundIdx(ch.localTick);
    const prev = current[current.length - 1];
    const contiguous = !prev || Math.abs(ch.localTick - prev.endLocalTick) <= 4;
    // Also break if chord spans across the beam boundary
    const fitsBound = ch.endLocalTick <= (beamBounds[bIdx + 1] ?? Infinity) + 4;

    if (current.length === 0) {
      if (fitsBound) {
        current = [ch];
        currentBoundIdx = bIdx;
      }
    } else if (bIdx === currentBoundIdx && contiguous && fitsBound) {
      current.push(ch);
    } else {
      flush();
      if (fitsBound) {
        current = [ch];
        currentBoundIdx = bIdx;
      }
    }
  }
  flush();
  return groups;
}

/**
 * Group consecutive chords sharing a tuplet numeral (e.g. triplets of 3).
 */
function computeTupletGroups(chords) {
  const result = [];
  let i = 0;
  while (i < chords.length) {
    const num = chords[i].tuplet;
    if (!num || num < 2) {
      i++;
      continue;
    }
    const batch = [chords[i]];
    let j = i + 1;
    while (j < chords.length && batch.length < num && chords[j].tuplet === num) {
      batch.push(chords[j]);
      j++;
    }
    if (batch.length >= 2) {
      result.push({
        numeral: num,
        hand: batch[0].hand,
        staff: batch[0].staff,
        stemDir: batch[0].stemDir,
        chords: batch,
      });
    }
    i = j;
  }
  return result;
}
