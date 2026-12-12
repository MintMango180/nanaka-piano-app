# Nanaka Piano

A calm, single-screen tablet PWA for piano practice in a **Zen Concert** visual style — extra-large scrolling sheet music, a fixed judgment line (判定ライン), colorblind-safe 5-finger coloring, tactile ripple feedback (波紋), and an organized grouped Scores Library.

## Features (Phase 1)
- **Single-Screen Zen Concert UI:** Extra-large full-height scrolling grand staff with no keyboard strip and zero page switching.
- **Colorblind-Safe Finger Coloring (`1`–`5`):** High-separation default palette (`Deep Navy`, `Charcoal Ink`, `Vivid Orange`, `Bright Cyan`, `Warm Yellow`) paired with bold `1`–`5` digits — tap any two finger pills in Settings (`⚙`) to swap colors live.
- **Tactile Feedback & Fixed HUD:** Double concentric ripples (波紋) + 110ms clicky notehead snap right on the fixed judgment line, fixed top-center judgment/combo text (`文字は定位置で`), and inline sustain duration bars (`伸ばし表示`).
- **Universal Piano Score Engine:** Measure-based [`nanaka-score` v1 JSON format](./SONG_FORMAT.md) supporting key signatures (all 15 major/minor keys), measure-scoped accidentals, beaming by meter, chords with adjacent-second offset, exact fractional tuplets (`"1/3"`), ties across barlines, pickup bars, mid-song key/time/tempo/clef changes, `8va`/`8vb`, rolled chords, pedal markings, and automatic legacy `keycraft` JSON import.
- **Organized Scores Library:** Slide-over drawer with `★ Favorites`, collapsible custom groups/folders, search, move-between-groups, file/paste/drag-and-drop JSON import, and export.
- **Practice Tools:** Tempo speed (`50%`–`125%`), A–B measure looping, optional gentle Web Audio piano guide, metronome, drag-to-scrub, and a Tap Rhythm Test mode.

## Roadmap
- **Phase 1 (Current):** Universal Score Engine, `SONG_FORMAT.md`, Zen Concert scrolling UI, grouped Scores Library, tablet PWA foundation.
- **Phase 2 (Next):** Live tablet microphone pitch engine tuned for real acoustic/digital pianos (polyphonic chord matching, tie hold awareness, calibration).

## Adding Custom Songs
See **[`SONG_FORMAT.md`](./SONG_FORMAT.md)** for the full `nanaka-score` v1 schema and a ready-to-use song-generation prompt for external tools.

You can load custom `.json` scores directly in the app via **☰ Scores Library → + JSON** (file picker, paste, or drag-and-drop), or commit them into `songs/` and register them in `songs/index.json`.

## Hosting on GitHub Pages (Tablet PWA)
This app uses static ES modules with zero build step:
1. Enable **GitHub Pages** in repository Settings → Pages → Deploy from `main` branch (`/ (root)`).
2. Open the GitHub Pages URL on your iPad/tablet in Safari/Chrome and choose **Add to Home Screen**.
