# `nanaka-score` Song File Format (`*.json`, v1)

`nanaka-piano-app` reads universal piano score files in the **`nanaka-score` v1** JSON format.
This format is designed to handle **any piano piece** — from simple beginner exercises to classical, pop, anime, film, and jazz scores — while remaining compact and easy for external tools or AI generators to create.

> **Compatibility:** The app also automatically converts legacy `keycraft-piano` flat `.json` files on import.

---

## 1. Quick Example

```json
{
  "format": "nanaka-score",
  "version": 1,
  "meta": {
    "title": "Morning Prelude",
    "artist": "Original",
    "group": "Beginner Practice",
    "difficulty": "beginner",
    "key": "C",
    "timeSig": "4/4",
    "bpm": 80,
    "tip": "Keep your wrist relaxed on the held left-hand bass notes."
  },
  "measures": [
    {
      "number": 1,
      "section": "A",
      "rh": [
        { "beat": 0,   "pitch": "E4", "dur": 1,   "finger": 1 },
        { "beat": 1,   "pitch": "G4", "dur": 1,   "finger": 2 },
        { "beat": 2,   "pitch": "C5", "dur": 1.5, "finger": 5 },
        { "beat": 3.5, "pitch": "B4", "dur": 0.5, "finger": 4 }
      ],
      "lh": [
        { "beat": 0, "pitch": "C3", "dur": 2, "finger": 5 },
        { "beat": 2, "pitch": "G3", "dur": 2, "finger": 1 }
      ]
    }
  ]
}
```

---

## 2. Top-Level Structure

| Field | Required | Type | Description |
| :--- | :--- | :--- | :--- |
| `format` | Yes | `"nanaka-score"` | Format identifier. |
| `version` | Yes | `1` | Schema version integer. |
| `meta` | Yes | `Object` | Song metadata & initial musical attributes. |
| `measures` | Yes | `Measure[]` | Ordered list of measures (linear play order, or with optional `repeats`). |

### `meta` Object

| Field | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `title` | Yes | — | Display title of the piece. |
| `artist` | No | `""` | Composer or artist name. |
| `group` | No | `"Library"` | Default folder/group name in the Scores Library. |
| `difficulty` | No | `"beginner"` | `"beginner"`, `"intermediate"`, `"advanced"`, etc. |
| `key` | No | `"C"` | Initial key signature. Supports all 15 major (`C`, `G`, `D`, `A`, `E`, `B`, `F#`, `C#`, `F`, `Bb`, `Eb`, `Ab`, `Db`, `Gb`, `Cb`) and 15 minor (`Am`, `Em`, `Bm`, `F#m`, `C#m`, `G#m`, `D#m`, `A#m`, `Dm`, `Gm`, `Cm`, `Fm`, `Bbm`, `Ebm`, `Abm`) keys. |
| `timeSig` | No | `"4/4"` | Initial time signature string (`"4/4"`, `"3/4"`, `"2/4"`, `"2/2"`, `"6/8"`, `"9/8"`, `"12/8"`, `"3/8"`, `"5/4"`, `"7/8"`, etc.). |
| `bpm` | No | `84` | Initial quarter-note beats per minute (`30`–`240`). |
| `clef` | No | `{"rh":"treble","lh":"bass"}` | Initial clefs for each hand. |
| `tip` | No | `""` | Short optional practice note. |

---

## 3. Measure Object (`measures[]`)

Each measure has its **own local `beat` clock starting at `0`**, measured in **quarter-note beats** (e.g., a `4/4` bar has length `4`, a `3/4` bar has length `3`, a `6/8` bar has length `3` quarter-note beats = 6 eighth notes).

| Field | Required | Description |
| :--- | :--- | :--- |
| `number` | No | Measure number (`0` for pickup bar, then `1, 2, 3...`). Auto-assigned if omitted. |
| `pickup` | No | `true` if this is an anacrusis / pickup measure (弱起). |
| `beats` | No | Explicit length of this measure in quarter-note beats (useful for pickup bars; otherwise computed from `timeSig`). |
| `section` | No | Optional rehearsal/section label shown above the barline (e.g. `"Intro"`, `"A"`, `"Chorus"`). |
| `key` | No | Mid-song key signature change starting at this measure. |
| `timeSig` | No | Mid-song time signature change starting at this measure. |
| `bpm` | No | Mid-song tempo change starting at this measure. |
| `clef` | No | Mid-song clef change for either hand, e.g. `{"lh": "treble"}` or `{"rh": "bass"}`. |
| `beamGroups` | No | Optional custom eighth-note beam grouping for odd meters (e.g. `[2, 2, 3]` for `7/8`). |
| `rh` | No | Array of right-hand `Note` events (default `[]`). |
| `lh` | No | Array of left-hand `Note` events (default `[]`). |
| `pedal` | No | Optional sustain pedal events: `[{"beat": 0, "type": "down"}, {"beat": 3.5, "type": "up"}]`. |
| `octaves` | No | Optional octave spans: `[{"hand": "rh", "type": "8va", "fromBeat": 0, "toBeat": 4}]` (`"8va"` or `"8vb"`). |
| `tempoRamp` | No | Optional expressive tempo hint: `{"type": "rit" | "accel", "toBpm": 72}`. |

---

## 4. Note Object (`rh[]` / `lh[]`)

Only `beat`, `pitch`, and `dur` are required. Chords are simply multiple note objects sharing the same `beat`.

| Field | Required | Type | Description |
| :--- | :--- | :--- | :--- |
| `beat` | Yes | `number \| string` | Start position inside the measure, in quarter-note beats (`0` = downbeat). Accepts exact fractions like `"1/3"`, `"2/3"`, `"7/3"` to eliminate floating-point drift on tuplets. |
| `pitch` | Yes | `string` | Written pitch name across the full 88-key piano (`A0`–`C8`), preserving enharmonic spelling: letter `A`–`G`, optional accidental (`#`, `b`, `x` for double-sharp, `bb` for double-flat), and octave (`0`–`8`). Examples: `"C4"`, `"F#4"`, `"Bb3"`, `"Fx4"`. |
| `dur` | Yes | `number \| string` | Duration in quarter-note beats: `4` = whole, `3` = dotted half, `2` = half, `1.5` = dotted quarter, `1` = quarter, `0.75` = dotted eighth, `0.5` = eighth, `0.25` = sixteenth, `"1/3"` = eighth triplet, `"2/3"` = quarter triplet. |
| `finger` | No | `1 \| 2 \| 3 \| 4 \| 5` | Piano finger number (`1` = thumb, `5` = pinky). Used for colorblind-safe finger coloring and bold digit labels. |
| `voice` | No | `1 \| 2` | Optional polyphonic voice within the same hand (`1` = stems up, `2` = stems down when both voices are active). |
| `tie` | No | `"start" \| "continue" \| "stop"` | Connects held notes of the same pitch across beats or barlines. Tied continuations (`"continue"` / `"stop"`) are **held, not re-struck** during microphone judgment. |
| `tuplet` | No | `number` | Optional tuplet numeral (e.g. `3` for triplet, `5` for quintuplet, `6` for sextuplet). |
| `arp` | No | `boolean` | `true` for rolled / arpeggiated chords (draws wavy vertical line and widens mic onset window). |
| `grace` | No | `boolean` | `true` for slashed grace notes (acciaccatura) played quickly before the beat. |
| `staff` | No | `"treble" \| "bass"` | Optional cross-staff display override (e.g., left hand playing a note drawn on the treble staff). |
| `courtesy` | No | `boolean` | `true` to force a cautionary accidental in parentheses, e.g. `(♮)`. |
| `articulation` | No | `"staccato" \| "tenuto" \| "accent" \| "fermata"` | Optional articulation mark. |
| `dynamic` | No | `"pp" \| "p" \| "mp" \| "mf" \| "f" \| "ff"` | Optional dynamic marking attached to the beat. |

### Rests
Rests do **not** need to be explicitly listed — empty gaps between notes are clean musical space in the scrolling score. (If a generator includes `{ "rest": true, "beat": 1, "dur": 1 }`, the engine safely ignores it for playback and judgment.)

---

## 5. Music Rules Enforced Automatically by the App

Generators do **not** need to compute visual engraving details — `nanaka-piano-app` computes them automatically according to standard piano engraving rules:

1. **Key Signatures & Measure-Scoped Accidentals:** Displayed `#`, `b`, `♮`, `x`, `bb` are derived automatically from the active key signature and prior notes in the same measure & octave, resetting at barlines (and respecting ties across barlines).
2. **Enharmonic Accuracy:** `"F#4"` and `"Gb4"` render on their true staff positions while matching the same physical piano key (`MIDI 66`) for microphone pitch detection.
3. **Beaming by Meter:** Eighth/sixteenth notes beam automatically according to `timeSig` (`4/4` splits cleanly across beat 2→3; `6/8` groups in threes; odd meters honor `beamGroups`).
4. **Chords & Seconds:** Simultaneous notes in the same hand/voice merge onto a single stem, and adjacent intervals of a 2nd (`C4` + `D4`) offset neatly so noteheads never collide.
5. **Sustain Visualization (伸ばし表示):** Notes longer than 1 beat render an inline translucent sustain bar with a crisp end-cap tick that fills as the note crosses the judgment line.

---

## 6. Copy-Paste Prompt for Generating Songs in Another Project

Use this prompt with any LLM or song-generation tool:

```text
Create a piano score in `nanaka-score` v1 JSON format for: [SONG NAME / DIFFICULTY, e.g. "Gymnopédie No. 1, beginner simplified, 16 bars"].

Return ONLY valid JSON (no markdown commentary) matching this exact schema:
{
  "format": "nanaka-score",
  "version": 1,
  "meta": {
    "title": "Song Title",
    "artist": "Composer",
    "group": "Category (e.g. Classical, Anime, Beginner Practice)",
    "difficulty": "beginner",
    "key": "C",
    "timeSig": "4/4",
    "bpm": 80,
    "tip": "One short practice tip."
  },
  "measures": [
    {
      "number": 1,
      "section": "A",
      "rh": [
        { "beat": 0, "pitch": "E4", "dur": 1, "finger": 1 },
        { "beat": 1, "pitch": "G4", "dur": 1, "finger": 3 },
        { "beat": 2, "pitch": "C5", "dur": 2, "finger": 5 }
      ],
      "lh": [
        { "beat": 0, "pitch": "C3", "dur": 2, "finger": 5 },
        { "beat": 2, "pitch": "G3", "dur": 2, "finger": 1 }
      ]
    }
  ]
}

Rules:
- Every measure's `beat` starts at 0 and is measured in quarter-note beats (e.g. 4/4 = 0..4, 3/4 = 0..3, 6/8 = 0..3).
- Use exact pitch names with octave (`A0`–`C8`, Middle C = `C4`) matching the key signature's enharmonic spelling (e.g. `"Bb3"` in F major, `"F#4"` in G major).
- Include ergonomic `finger` numbers (1=thumb to 5=pinky) on every note.
- For chords, add multiple note objects at the same `beat`.
- For notes tied across a barline or beat, mark `"tie": "start"` on the first note and `"tie": "stop"` (or `"continue"`) on the next note of the same pitch.
- For triplets/tuplets, use exact fraction strings like `"1/3"`, `"2/3"` for `beat` and `dur`, plus `"tuplet": 3`.
- Keep beginner arrangements comfortable, musical, and playable on piano.
```

---

## 7. Adding Permanent Songs to GitHub

1. Save your `.json` file into `songs/` (for example, `songs/my-song.json`).
2. Register it in `songs/index.json`.
3. Push to GitHub — your tablet PWA picks it up on refresh.

You can also load any `.json` file directly on your tablet inside the **Scores Library** drawer (`+ Import JSON`) without touching GitHub.
