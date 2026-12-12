/**
 * Music theory & piano engraving primitives for nanaka-piano-app.
 * Uses integer ticks (PPQ = 480) to represent simple, compound, dotted,
 * and tuplet rhythms without floating-point drift.
 */

export const PPQ = 480; // Ticks per quarter note (divisible by 2, 3, 4, 5, 6, 8, 12, 16, 24, 32)

export const LETTER_TO_SEMITONE = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};

export const LETTER_TO_DIATONIC = {
  C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6,
};

export const ACCIDENTAL_TO_ALTER = {
  '': 0,
  '#': 1,
  'b': -1,
  'x': 2,
  '##': 2,
  'bb': -2,
};

export const ALTER_TO_SYMBOL = {
  '-2': '𝄫',
  '-1': '♭',
  '0': '♮',
  '1': '♯',
  '2': '𝄪',
};

// Standard clef middle-line diatonic indices (C4 = 4*7 + 0 = 28)
// Treble middle line = B4 (34); Bass middle line = D3 (22)
export const CLEF_MIDDLE_DIATONIC = {
  treble: 34,
  bass: 22,
};

const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

// Diatonic steps relative to middle line of each clef for key signatures
export const KEY_SIG_STEPS = {
  treble: {
    sharp: [4, 1, 5, 2, -1, 3, 0],     // F5 C5 G5 D5 A4 E5 B4
    flat: [0, 3, -1, 2, -2, 1, -3],    // B4 E5 A4 D5 G4 C5 F4
  },
  bass: {
    sharp: [2, -1, 3, 0, -3, 1, -2],   // F3 C3 G3 D3 A2 E3 B2
    flat: [-2, 1, -3, 0, -4, -1, -5],  // B2 E3 A2 D3 G2 C3 F2
  },
};

// All 15 major + 15 minor keys mapped to circle-of-fifths count (-7..+7)
export const KEY_TO_FIFTHS = {
  'C': 0,  'Am': 0,
  'G': 1,  'Em': 1,
  'D': 2,  'Bm': 2,
  'A': 3,  'F#m': 3,
  'E': 4,  'C#m': 4,
  'B': 5,  'G#m': 5,
  'F#': 6, 'D#m': 6,
  'C#': 7, 'A#m': 7,
  'F': -1,  'Dm': -1,
  'Bb': -2, 'Gm': -2,
  'Eb': -3, 'Cm': -3,
  'Ab': -4, 'Fm': -4,
  'Db': -5, 'Bbm': -5,
  'Gb': -6, 'Ebm': -6,
  'Cb': -7, 'Abm': -7,
};

/**
 * Parse key signature string into structured fifths, symbol, and per-letter alteration map.
 */
export function parseKeySignature(keyStr = 'C') {
  const cleaned = String(keyStr || 'C').trim();
  const fifths = KEY_TO_FIFTHS[cleaned] ?? 0;
  const alterMap = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  let type = 'none';
  let count = 0;

  if (fifths > 0) {
    type = 'sharp';
    count = fifths;
    for (let i = 0; i < count; i++) {
      alterMap[SHARP_ORDER[i]] = 1;
    }
  } else if (fifths < 0) {
    type = 'flat';
    count = Math.abs(fifths);
    for (let i = 0; i < count; i++) {
      alterMap[FLAT_ORDER[i]] = -1;
    }
  }

  return {
    name: cleaned in KEY_TO_FIFTHS ? cleaned : 'C',
    fifths,
    type,
    count,
    alterMap,
  };
}

/**
 * Parse a beat or duration value (number or fraction string like "1/3", "7/3", "1+1/3").
 * Returns { beats, ticks }.
 */
export function parseRational(val, fallback = 0) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return { beats: val, ticks: Math.round(val * PPQ) };
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      return { beats: n, ticks: Math.round(n * PPQ) };
    }
    // Mixed fraction e.g. "1+1/3" or "2 1/3"
    const mixed = trimmed.match(/^([+-]?\d+)\s*[+\s]\s*(\d+)\s*\/\s*(\d+)$/);
    if (mixed) {
      const whole = Number(mixed[1]);
      const num = Number(mixed[2]);
      const den = Number(mixed[3]);
      if (den !== 0) {
        const sign = whole < 0 ? -1 : 1;
        const beats = whole + sign * (num / den);
        return { beats, ticks: Math.round(beats * PPQ) };
      }
    }
    // Simple fraction e.g. "1/3" or "7/3"
    const frac = trimmed.match(/^([+-]?\d+)\s*\/\s*(\d+)$/);
    if (frac) {
      const num = Number(frac[1]);
      const den = Number(frac[2]);
      if (den !== 0) {
        const beats = num / den;
        return { beats, ticks: Math.round((num * PPQ) / den) };
      }
    }
  }
  return { beats: fallback, ticks: Math.round(fallback * PPQ) };
}

/**
 * Parse standard scientific pitch string ("C4", "F#4", "Bb3", "Fx4", "Dbb5").
 */
export function parsePitch(pitchStr) {
  if (typeof pitchStr !== 'string') {
    throw new Error(`Invalid pitch value: ${String(pitchStr)}`);
  }
  const m = pitchStr.trim().match(/^([A-Ga-g])(bb|##|x|#|b)?(-?\d)$/);
  if (!m) {
    throw new Error(`Unrecognized pitch spelling: "${pitchStr}"`);
  }
  const letter = m[1].toUpperCase();
  const accRaw = m[2] || '';
  const octave = Number(m[3]);
  const alter = ACCIDENTAL_TO_ALTER[accRaw];
  const midi = (octave + 1) * 12 + LETTER_TO_SEMITONE[letter] + alter;
  const diatonic = octave * 7 + LETTER_TO_DIATONIC[letter];

  return {
    raw: pitchStr.trim(),
    letter,
    accidental: accRaw === '##' ? 'x' : accRaw,
    alter,
    octave,
    midi,
    diatonic,
    // Key for measure-scoped accidental tracking: pitch letter + octave
    octaveLetterKey: `${letter}${octave}`,
  };
}

/**
 * Convert MIDI pitch to Hz (A4 = 440Hz).
 */
export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Staff step offset relative to middle line of the given clef.
 * Positive = upwards on staff; each 2 steps = 1 full staff space.
 * Middle line = 0, top line = +4, bottom line = -4.
 * octaveShift: -1 for 8va (drawn 1 octave lower), +1 for 8vb (drawn 1 octave higher).
 */
export function getStaffStep(diatonic, clef = 'treble', octaveShift = 0) {
  const middle = CLEF_MIDDLE_DIATONIC[clef] ?? CLEF_MIDDLE_DIATONIC.treble;
  return (diatonic + octaveShift * 7) - middle;
}

/**
 * Parse a time signature string ("4/4", "6/8", "3/4", "7/8") or [num, den] array.
 */
export function parseTimeSig(input = '4/4') {
  let num = 4;
  let den = 4;

  if (Array.isArray(input) && input.length >= 2) {
    num = Number(input[0]) || 4;
    den = Number(input[1]) || 4;
  } else if (typeof input === 'string') {
    const cleaned = input.trim();
    if (cleaned === 'C') {
      num = 4; den = 4;
    } else if (cleaned === 'C|' || cleaned === 'cut') {
      num = 2; den = 2;
    } else {
      const m = cleaned.match(/^(\d+)\s*\/\s*(\d+)$/);
      if (m) {
        num = Number(m[1]);
        den = Number(m[2]);
      }
    }
  }

  // Quarter-note beats in a full bar
  const measureBeats = (num * 4) / den;
  const measureTicks = Math.round(measureBeats * PPQ);
  const compound = den === 8 && num >= 6 && num % 3 === 0;

  return {
    text: `${num}/${den}`,
    num,
    den,
    measureBeats,
    measureTicks,
    compound,
    // Pulse interval in quarter-note beats (for metronome)
    pulseBeats: compound ? 1.5 : (den === 8 ? 0.5 : (den === 2 ? 2 : 1)),
  };
}

/**
 * Return sorted beam-group boundary ticks within a measure for standard piano engraving.
 * Eighth notes and shorter break beams cleanly across these boundaries.
 */
export function getBeamBoundaries(timeSig, customBeamGroups = null) {
  if (Array.isArray(customBeamGroups) && customBeamGroups.length > 0) {
    const unitTicks = timeSig.den === 8 ? PPQ / 2 : (timeSig.den === 16 ? PPQ / 4 : PPQ);
    const bounds = [0];
    let acc = 0;
    for (const grp of customBeamGroups) {
      acc += Math.round(Number(grp) * unitTicks);
      bounds.push(acc);
    }
    return bounds;
  }

  const { num, den, measureTicks, compound } = timeSig;

  // Compound meters (6/8, 9/8, 12/8): group by dotted-quarter (3 eighths = 720 ticks)
  if (compound) {
    const bounds = [];
    for (let t = 0; t <= measureTicks; t += 720) bounds.push(t);
    return bounds;
  }

  // 3/8: single group of 3 eighths
  if (num === 3 && den === 8) {
    return [0, measureTicks];
  }

  // 4/4: split cleanly at the middle of the bar (beat 2 -> 3) for 8ths
  if (num === 4 && den === 4) {
    return [0, PPQ * 2, PPQ * 4];
  }

  // 2/2 (cut time): two half-note groups
  if (num === 2 && den === 2) {
    return [0, PPQ * 2, PPQ * 4];
  }

  // 2/4, 3/4, 5/4, etc.: group per quarter beat
  const step = den === 8 ? PPQ : PPQ;
  const bounds = [];
  for (let t = 0; t < measureTicks; t += step) bounds.push(t);
  bounds.push(measureTicks);
  return bounds;
}

/**
 * Determine symbolic note visual properties (hollow head, dots, beam count)
 * from tick duration and optional tuplet ratio.
 */
export function classifyNoteDuration(durTicks, tuplet = null) {
  // Adjust tuplet durations back to their written note value
  let writtenTicks = durTicks;
  if (tuplet === 3) writtenTicks = Math.round((durTicks * 3) / 2);
  else if (tuplet === 5) writtenTicks = Math.round((durTicks * 5) / 4);
  else if (tuplet === 6) writtenTicks = Math.round((durTicks * 6) / 4);
  else if (tuplet === 7) writtenTicks = Math.round((durTicks * 7) / 4);

  // Catalog of standard written durations in ticks (PPQ = 480)
  const TABLE = [
    { ticks: 1920, base: 'whole',        dots: 0, hollow: true,  hasStem: false, beams: 0 },
    { ticks: 1680, base: 'half',         dots: 2, hollow: true,  hasStem: true,  beams: 0 },
    { ticks: 1440, base: 'half',         dots: 1, hollow: true,  hasStem: true,  beams: 0 },
    { ticks: 960,  base: 'half',         dots: 0, hollow: true,  hasStem: true,  beams: 0 },
    { ticks: 840,  base: 'quarter',      dots: 2, hollow: false, hasStem: true,  beams: 0 },
    { ticks: 720,  base: 'quarter',      dots: 1, hollow: false, hasStem: true,  beams: 0 },
    { ticks: 480,  base: 'quarter',      dots: 0, hollow: false, hasStem: true,  beams: 0 },
    { ticks: 420,  base: 'eighth',       dots: 2, hollow: false, hasStem: true,  beams: 1 },
    { ticks: 360,  base: 'eighth',       dots: 1, hollow: false, hasStem: true,  beams: 1 },
    { ticks: 240,  base: 'eighth',       dots: 0, hollow: false, hasStem: true,  beams: 1 },
    { ticks: 180,  base: 'sixteenth',    dots: 1, hollow: false, hasStem: true,  beams: 2 },
    { ticks: 120,  base: 'sixteenth',    dots: 0, hollow: false, hasStem: true,  beams: 2 },
    { ticks: 60,   base: 'thirtysecond', dots: 0, hollow: false, hasStem: true,  beams: 3 },
  ];

  let best = TABLE[6]; // default quarter
  let minDiff = Infinity;
  for (const row of TABLE) {
    const diff = Math.abs(writtenTicks - row.ticks);
    if (diff < minDiff) {
      minDiff = diff;
      best = row;
    }
  }
  return { ...best };
}
