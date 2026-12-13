/**
 * Zen Concert v4 High-DPI Canvas Score Renderer.
 *
 * Visual principles:
 * - Extra-large full-height scrolling grand staff (no keyboard strip)
 * - Fixed judgment line (判定ライン) on the left; notes scroll right -> left
 * - Colorblind-safe 5-finger palette (customizable) + bold 1–5 digits
 * - Crisp double concentric ripples (波紋) + 110ms clicky notehead snap
 * - Smooth sustain duration bars (伸ばし表示) with release end-cap ticks
 * - Standard piano engraving: key signatures, time signatures, beaming,
 *   accidentals, ledger lines, chord second offsets, ties, tuplets, 8va/8vb, pedal
 */

import { KEY_SIG_STEPS } from './theory.js?v=15';

function findFirstMeasureIndex(measures, minEndSec) {
  let lo = 0;
  let hi = measures.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (measures[mid].endSec < minEndSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export const DEFAULT_FINGER_COLORS = {
  1: { hex: '#48B8F0', label: 'Light Blue', outline: true },
  2: { hex: '#0A2259', label: 'Dark Blue', outline: false },
  3: { hex: '#F65E8A', label: 'Light Red', outline: true },
  4: { hex: '#9A5E00', label: 'Dark Yellow', outline: false },
  5: { hex: '#F4C800', label: 'Light Yellow', outline: true },
};

const THEME = {
  paper: '#F4F3EF',
  ink: '#262925',
  inkMuted: '#6B7268',
  inkLight: '#9EA39A',
  staffLine: '#C4C6BE',
  barline: '#D4D7CE',
  loopTint: 'rgba(0, 158, 212, 0.06)',
  fallbackNote: '#4B5148',
  missColor: '#848A81',
  missCross: '#262925',
};

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function hexToRgba(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function darkenHex(hex, factor = 0.56) {
  const { r, g, b } = hexToRgb(hex);
  const toH = (v) => Math.max(0, Math.min(255, Math.round(v * factor))).toString(16).padStart(2, '0');
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export class ScoreRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.fingerColors = structuredClone(DEFAULT_FINGER_COLORS);
    this.showFingerDigits = true;
    this.showSustainBars = true;
    this.colorByFinger = true;
    this.mirrorLhColors = true; // LH maps left->right (5..1 -> slots 1..5) so both hands share L->R gradient
    this.scoreSize = 'compact'; // 'small' | 'compact' | 'medium' | 'large'
    this.lookaheadBeats = 7.5;

    // Active ripples & note judgment states
    this.ripples = [];
    this.noteStates = new Map(); // noteId -> { state: 'hit'|'good'|'miss', time: sec }

    // Computed layout metrics (updated every frame for pointer hit-testing / ripples)
    this.metrics = {
      W: 800,
      H: 500,
      spacing: 22,
      trebleMidY: 160,
      bassMidY: 340,
      judgeX: 200,
      pxPerBeat: 120,
      clipLeft: 130,
      rightX: 770,
    };
  }

  setFingerColors(palette) {
    this.fingerColors = structuredClone(palette);
  }

  resetFeedback() {
    this.ripples.length = 0;
    this.noteStates.clear();
  }

  getColorSlot(note) {
    if (!note || !note.finger) return null;
    return (this.mirrorLhColors && note.hand === 'lh') ? (6 - note.finger) : note.finger;
  }

  getNoteColorEntry(note) {
    if (!this.colorByFinger || !note?.finger) return null;
    const slot = this.getColorSlot(note);
    return this.fingerColors[slot] || DEFAULT_FINGER_COLORS[slot] || null;
  }

  getNoteColor(note) {
    return this.getNoteColorEntry(note)?.hex || THEME.fallbackNote;
  }

  /**
   * Convert a note's staff & staffStep to canvas Y coordinate.
   * Each staffStep = 0.5 * spacing; positive step = higher pitch = smaller Y.
   */
  staffStepToY(staff, staffStep) {
    const midY = staff === 'treble' ? this.metrics.trebleMidY : this.metrics.bassMidY;
    return midY - staffStep * (this.metrics.spacing * 0.5);
  }

  /**
   * Record note hit state; fire tactile concentric 波紋 ripple ONLY on PERFECT.
   * Ripples track the note's beat & staff position so they follow the scrolling notehead.
   */
  triggerHit(note, nowSec, quality = 'perfect') {
    const isPerfect = quality === 'perfect';
    this.noteStates.set(note.id, { state: isPerfect ? 'hit' : 'good', time: nowSec });
    if (!isPerfect) return;

    const entry = this.getNoteColorEntry(note);
    const rawColor = entry?.hex || THEME.fallbackNote;
    const color = entry?.outline ? darkenHex(rawColor, 0.80) : rawColor;
    const base = {
      startBeat: note.startBeat,
      startSec: note.startSec,
      staff: note.staff,
      staffStep: note.staffStep,
      headOffsetX: note.headOffsetX || 0,
      grace: Boolean(note.grace),
      color,
    };

    this.ripples.push({ ...base, age: 0, maxAge: 0.38, maxR: 32, width: 2.6 });
    this.ripples.push({ ...base, age: -0.055, maxAge: 0.46, maxR: 48, width: 1.4 });
  }

  triggerMiss(note, nowSec) {
    // Miss marks the notehead muted gray + crisp × without firing a distracting ripple
    this.noteStates.set(note.id, { state: 'miss', time: nowSec });
  }

  /**
   * Force backing-store re-check after Android PWA visibility/orientation changes.
   */
  invalidateSize() {
    this._forceResize = true;
  }

  /**
   * Render one frame of the scrolling score.
   */
  render(score, currentBeat, nowSec, dt, options = {}) {
    const {
      loopRange = null,
      countInBeats = 0,
      playOriginBeat = 0,
      handMode = 'both',
      tempoScale = 1.0,
    } = options;
    this._activePlayOriginBeat = playOriginBeat;
    this._activeHandMode = handMode;
    const canvas = this.canvas;
    const stageEl = canvas.parentElement || canvas;
    const rect = stageEl.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(320, Math.floor(rect.width || window.innerWidth || 800));
    const H = Math.max(240, Math.floor(rect.height || window.innerHeight * 0.7 || 500));

    // Exact integer backing dimensions prevent fractional-DPR (e.g. 1.75x on Xiaomi Pad)
    // from triggering a full GPU canvas wipe & reallocation on every animation frame!
    const targetW = Math.max(1, Math.round(W * dpr));
    const targetH = Math.max(1, Math.round(H * dpr));
    if (this._forceResize || canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      this._forceResize = false;
    }

    const scaleX = targetW / W;
    const scaleY = targetH / H;
    const ctx = this.ctx;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.save();

    // Paper background
    ctx.fillStyle = THEME.paper;
    ctx.fillRect(0, 0, W, H);

    if (!score) {
      ctx.fillStyle = THEME.inkMuted;
      ctx.font = '500 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Select or import a score from the library', W / 2, H / 2);
      ctx.restore();
      return;
    }

    // Active measure at playhead determines fixed left-side clef, key sig, and time sig
    const activeMeasure = score.getMeasureAtBeat(Math.max(0, Math.max(currentBeat, playOriginBeat))) || score.measures[0];

    // === Proportionally-centered grand staff layout (works cleanly in landscape & portrait) ===
    // Real-time constant-speed lookahead (seconds): Compact on 1180px landscape ≈ 164 px/s
    const SIZE_PRESETS = {
      small:   { maxSpacing: 13.8, minSpacing: 9.5,  hDiv: 29, wDiv: 66, lookaheadSecWide: 5.4, lookaheadSecNarrow: 3.6 },
      compact: { maxSpacing: 17.5, minSpacing: 11.5, hDiv: 24, wDiv: 56, lookaheadSecWide: 4.5, lookaheadSecNarrow: 3.0 },
      medium:  { maxSpacing: 21.5, minSpacing: 13.0, hDiv: 20, wDiv: 48, lookaheadSecWide: 3.8, lookaheadSecNarrow: 2.6 },
      large:   { maxSpacing: 26.0, minSpacing: 14.5, hDiv: 17, wDiv: 42, lookaheadSecWide: 3.2, lookaheadSecNarrow: 2.2 },
    };
    const preset = SIZE_PRESETS[this.scoreSize] || SIZE_PRESETS.compact;

    const topPad = 10;
    const bottomPad = 12;
    const usableH = H - topPad - bottomPad;
    const spacing = Math.max(
      preset.minSpacing,
      Math.min(preset.maxSpacing, usableH / preset.hDiv, W / preset.wDiv)
    );

    // Balanced printed-sheet-music grand staff gap (9.0 spaces center-to-center = 5.0 clear spaces)
    const centerY = topPad + usableH * 0.5;
    const staffHalfGap = spacing * 4.5;
    const trebleMidY = centerY - staffHalfGap;
    const bassMidY = centerY + staffHalfGap;
    const trebleTop = trebleMidY - 2 * spacing;
    const trebleBottom = trebleMidY + 2 * spacing;
    const bassTop = bassMidY - 2 * spacing;
    const bassBottom = bassMidY + 2 * spacing;

    const leftX = Math.max(18, Math.min(34, W * 0.028));
    const rightX = W - Math.max(16, Math.min(28, W * 0.024));

    // Calculate fixed left header width dynamically from key signature count
    const keyCount = activeMeasure.key.count;
    const clefWidth = Math.max(32, spacing * 2.15);
    const keySigWidth = keyCount > 0 ? keyCount * (spacing * 0.62) + 8 : 6;
    const timeSigWidth = Math.max(24, spacing * 1.35);
    const headerEndX = leftX + clefWidth + keySigWidth + timeSigWidth + 10;

    // Fixed judgment line (判定ライン) positioned comfortably at ~35% (between left edge and center)
    const targetJudgeX = W < 640 ? W * 0.34 : W * 0.35;
    const judgeX = Math.min(W * 0.46, Math.max(headerEndX + 52, targetJudgeX));
    const clipLeft = headerEndX + 4;

    // Real-time constant scroll speed (Mode C): notes glide at steady pxPerSec across all tempos
    // AND lowering the Tempo slider widens horizontal spacing proportionally!
    const tempoRate = Math.max(0.25, tempoScale);
    const lookaheadSec = W < 640 ? preset.lookaheadSecNarrow : preset.lookaheadSecWide;
    const pxPerSec = Math.max(85, Math.min(280, (rightX - judgeX) / lookaheadSec));
    const pxPerSongSec = pxPerSec / tempoRate;
    const activeSecPerBeat = 60 / (activeMeasure?.bpm || score.meta.bpm || 80);
    const pxPerBeat = activeSecPerBeat * pxPerSongSec;

    this.metrics = {
      W, H, spacing, trebleMidY, bassMidY,
      trebleTop, trebleBottom, bassTop, bassBottom,
      judgeX, pxPerBeat, pxPerSec, pxPerSongSec, clipLeft, rightX,
    };

    // === Draw full-width grand staff lines ===
    ctx.strokeStyle = THEME.staffLine;
    ctx.lineWidth = 1.35;
    for (let i = -2; i <= 2; i++) {
      const ty = trebleMidY + i * spacing;
      ctx.beginPath();
      ctx.moveTo(leftX, ty);
      ctx.lineTo(rightX, ty);
      ctx.stroke();

      const by = bassMidY + i * spacing;
      ctx.beginPath();
      ctx.moveTo(leftX, by);
      ctx.lineTo(rightX, by);
      ctx.stroke();
    }

    // Left vertical brace & subtle curved bracket
    ctx.strokeStyle = THEME.inkLight;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(leftX, trebleTop);
    ctx.lineTo(leftX, bassBottom);
    ctx.stroke();

    // === Draw Fixed Left Header: Clefs, Key Signature, Time Signature ===
    this.drawClef(ctx, activeMeasure.clef.rh, leftX + 8, trebleMidY, spacing, 1);
    this.drawClef(ctx, activeMeasure.clef.lh, leftX + 8, bassMidY, spacing, 1);

    const keyStartX = leftX + clefWidth;
    if (keyCount > 0) {
      this.drawKeySignature(ctx, activeMeasure.key, activeMeasure.clef.rh, keyStartX, trebleMidY, spacing);
      this.drawKeySignature(ctx, activeMeasure.key, activeMeasure.clef.lh, keyStartX, bassMidY, spacing);
    }

    const timeX = keyStartX + keySigWidth + timeSigWidth * 0.45;
    this.drawTimeSignature(ctx, activeMeasure.timeSig, timeX, trebleMidY, spacing);
    this.drawTimeSignature(ctx, activeMeasure.timeSig, timeX, bassMidY, spacing);

    // === Draw Fixed Judgment Line (判定ライン) ===
    const judgeTopY = trebleTop - spacing * 0.9;
    const judgeBotY = bassBottom + spacing * 0.9;

    // Whisper-soft ambient glow strip right at the line
    const lineGrad = ctx.createLinearGradient(judgeX - 10, 0, judgeX + 10, 0);
    lineGrad.addColorStop(0, 'rgba(38,41,37,0)');
    lineGrad.addColorStop(0.5, 'rgba(38,41,37,0.06)');
    lineGrad.addColorStop(1, 'rgba(38,41,37,0)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(judgeX - 10, judgeTopY, 20, judgeBotY - judgeTopY);

    ctx.strokeStyle = THEME.ink;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.moveTo(judgeX, judgeTopY);
    ctx.lineTo(judgeX, judgeBotY);
    ctx.stroke();

    // Small crisp diamond caps top & bottom
    this.drawDiamond(ctx, judgeX, judgeTopY, 4.5, THEME.ink);
    this.drawDiamond(ctx, judgeX, judgeBotY, 4.5, THEME.ink);

    // === Scrolling Viewport (Mode C: Real-time constant speed pxPerSec, clipped right of clef/key header) ===
    const beatToBaseSec = (b) => (score.beatToSecUnclamped
      ? score.beatToSecUnclamped(b, 1)
      : score.beatToSec(b, 1));
    const originMeasure = score.getMeasureAtBeat(Math.max(0, playOriginBeat)) || score.measures[0];
    const originSecPerBeat = 60 / (originMeasure?.bpm || score.meta.bpm || 80);
    const originSongSec = beatToBaseSec(playOriginBeat);
    const currentSongSec = currentBeat < playOriginBeat
      ? originSongSec - (playOriginBeat - currentBeat) * originSecPerBeat
      : beatToBaseSec(currentBeat);
    this._activeCurrentSongSec = currentSongSec;

    const secToX = (songSec) => judgeX + (songSec - currentSongSec) * pxPerSongSec;
    const minVisibleSongSec = currentSongSec - ((judgeX - clipLeft) / pxPerSongSec) - 1.5;
    const maxVisibleSongSec = currentSongSec + ((rightX - judgeX) / pxPerSongSec) + 1.5;

    // Binary-search only the visible measures so 310-bar Beethoven sonatas render with zero lag!
    const measures = score.measures;
    const visibleMeasures = [];
    const firstVisIdx = findFirstMeasureIndex(measures, minVisibleSongSec);
    for (let i = firstVisIdx; i < measures.length; i++) {
      if (measures[i].startSec > maxVisibleSongSec) break;
      visibleMeasures.push(measures[i]);
    }

    // Extended window for sustain bars & ties that started before the left edge and extend into view
    const holdMeasures = [];
    const firstHoldIdx = findFirstMeasureIndex(measures, minVisibleSongSec - (score.maxHoldSec || 8) - 1.5);
    for (let i = firstHoldIdx; i < measures.length; i++) {
      if (measures[i].startSec > maxVisibleSongSec) break;
      holdMeasures.push(measures[i]);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(clipLeft, 0, rightX - clipLeft + 8, H);
    ctx.clip();

    // 1. Loop Region Highlight Band
    if (loopRange && loopRange.endBeat > loopRange.startBeat) {
      const lx1 = Math.max(clipLeft, secToX(beatToBaseSec(loopRange.startBeat)));
      const lx2 = Math.min(rightX, secToX(beatToBaseSec(loopRange.endBeat)));
      if (lx2 > lx1) {
        ctx.fillStyle = THEME.loopTint;
        ctx.fillRect(lx1, trebleTop - spacing * 0.6, lx2 - lx1, (bassBottom - trebleTop) + spacing * 1.2);
      }
    }

    // 2. Measure Barlines, Section Labels, Mid-Song Changes, Octave Spans & Pedal
    for (const m of visibleMeasures) {
      const xStart = secToX(m.startSec);
      const xEnd = secToX(m.endSec);

      // Measure start barline (skip barline at beat 0 unless pickup)
      if (m.index > 0) {
        ctx.strokeStyle = THEME.barline;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(xStart, trebleTop);
        ctx.lineTo(xStart, bassBottom);
        ctx.stroke();
      }

      // Final double barline at the very end of the piece
      if (m.index === measures.length - 1) {
        ctx.strokeStyle = THEME.inkMuted;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(xEnd - 5, trebleTop);
        ctx.lineTo(xEnd - 5, bassBottom);
        ctx.stroke();
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(xEnd, trebleTop);
        ctx.lineTo(xEnd, bassBottom);
        ctx.stroke();
      }

      // Measure number (quiet ink)
      if (!m.pickup && xStart > clipLeft - 10 && xStart < rightX) {
        ctx.fillStyle = THEME.inkLight;
        ctx.font = `500 ${Math.max(11, Math.round(spacing * 0.56))}px system-ui, sans-serif`;
        ctx.textAlign = 'left';
        ctx.fillText(String(m.number), xStart + 5, trebleTop - spacing * 0.65);
      }

      // Section label (e.g. "Intro", "A", "Chorus")
      if (m.section) {
        ctx.fillStyle = THEME.ink;
        ctx.font = `600 ${Math.max(12, Math.round(spacing * 0.64))}px Georgia, serif`;
        ctx.textAlign = 'left';
        ctx.fillText(m.section, xStart + 26, trebleTop - spacing * 0.65);
      }

      // Mid-song key/time/bpm/clef change badges (when m.index > 0)
      if (m.index > 0) {
        let badgeOffset = 6;
        if (m.bpmChanged) {
          ctx.fillStyle = THEME.inkMuted;
          ctx.font = `600 ${Math.max(11, Math.round(spacing * 0.52))}px system-ui, sans-serif`;
          ctx.textAlign = 'left';
          ctx.fillText(`♩=${m.bpm}`, xStart + badgeOffset, trebleTop - spacing * 1.4);
          badgeOffset += 48;
        }
        if (m.keyChanged) {
          ctx.fillStyle = THEME.ink;
          ctx.font = `600 ${Math.max(11, Math.round(spacing * 0.52))}px system-ui, sans-serif`;
          ctx.textAlign = 'left';
          ctx.fillText(`Key: ${m.key.name}`, xStart + badgeOffset, trebleTop - spacing * 1.4);
          badgeOffset += 56;
        }
        if (m.timeSigChanged) {
          ctx.fillStyle = THEME.ink;
          ctx.font = `700 ${Math.max(11, Math.round(spacing * 0.54))}px Georgia, serif`;
          ctx.textAlign = 'left';
          ctx.fillText(m.timeSig.text, xStart + badgeOffset, trebleTop - spacing * 1.4);
        }
        if (m.clefChanges.rh) {
          this.drawClef(ctx, m.clefChanges.rh, xStart - spacing * 1.5, trebleMidY, spacing, 0.72);
        }
        if (m.clefChanges.lh) {
          this.drawClef(ctx, m.clefChanges.lh, xStart - spacing * 1.5, bassMidY, spacing, 0.72);
        }
      }

      // 8va / 8vb octave brackets (clear of high ledger-line noteheads)
      for (const oct of m.octaves) {
        const ox1 = secToX(oct.fromSec ?? beatToBaseSec(oct.fromBeat));
        const ox2 = secToX(oct.toSec ?? beatToBaseSec(oct.toBeat)) - 6;
        let oy = oct.hand === 'rh' ? trebleTop - spacing * 1.8 : bassBottom + spacing * 2.2;
        for (const n of m.notes) {
          if (n.hand !== oct.hand) continue;
          if (n.startBeat < oct.fromBeat - 1e-4 || n.startBeat > oct.toBeat + 1e-4) continue;
          const ny = this.staffStepToY(n.staff, n.staffStep);
          if (oct.type === '8va') {
            oy = Math.min(oy, ny - spacing * 1.15);
          } else {
            oy = Math.max(oy, ny + spacing * 1.15);
          }
        }
        oy = oct.type === '8va' ? Math.max(14, oy) : Math.min(H - 18, oy);
        ctx.save();
        ctx.fillStyle = THEME.inkMuted;
        ctx.font = `italic 600 ${Math.max(11, Math.round(spacing * 0.58))}px Georgia, serif`;
        ctx.textAlign = 'left';
        ctx.fillText(oct.type, ox1, oy + 3);
        ctx.strokeStyle = THEME.inkLight;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(ox1 + 26, oy);
        ctx.lineTo(ox2, oy);
        ctx.lineTo(ox2, oct.hand === 'rh' ? oy + 7 : oy - 7);
        ctx.stroke();
        ctx.restore();
      }

      // Sustain pedal markings below bass staff (placed cleanly below low ledger-line chord fingerings)
      for (const ped of m.pedal) {
        const px = secToX(ped.globalSec ?? beatToBaseSec(ped.globalBeat));
        const py = Math.min(H - 8, bassBottom + spacing * 4.4);
        ctx.fillStyle = THEME.inkMuted;
        ctx.font = `italic 600 ${Math.max(11, Math.round(spacing * 0.56))}px Georgia, serif`;
        ctx.textAlign = 'center';
        ctx.fillText(ped.type === 'down' ? 'Ped.' : '✳', px, py);
      }
    }

    // 3. Sustain Duration Bars (伸ばし表示) — drawn underneath noteheads
    if (this.showSustainBars) {
      const barH = Math.max(9, spacing * 0.48);
      const headRx = Math.max(7.2, spacing * 0.46);
      for (const m of holdMeasures) {
        for (const n of m.notes) {
          if (n.isTiedContinuation || n.holdDurBeats <= 1.0 + 1e-4) continue;
          const nStartSec = n.startSec ?? beatToBaseSec(n.startBeat);
          const nHoldEndSec = n.holdEndSec ?? beatToBaseSec(n.holdEndBeat);
          if (nHoldEndSec < minVisibleSongSec || nStartSec > maxVisibleSongSec) continue;

          const nx = secToX(nStartSec);
          const startOffset = n.durationClass.dots > 0
            ? headRx * 2.15 + (n.durationClass.dots - 1) * 6.5
            : headRx * 1.15;
          const barStartX = nx + startOffset;
          const holdDurSec = Math.max(0.05, nHoldEndSec - nStartSec);
          const releaseInsetSec = Math.min(0.09, holdDurSec * 0.14);
          const endX = secToX(nHoldEndSec - releaseInsetSec);
          const barW = Math.max(10, endX - barStartX);
          const ny = this.staffStepToY(n.staff, n.staffStep);
          const entry = this.getNoteColorEntry(n);
          const col = entry?.hex || THEME.fallbackNote;
          const hasOutline = Boolean(entry?.outline);
          const rimHex = hasOutline ? darkenHex(col, 0.56) : col;
          const st = this.noteStates.get(n.id);
          const handDimmed = this._activeHandMode !== 'both' && n.hand !== this._activeHandMode;

          // Soft upcoming bar
          ctx.fillStyle = hexToRgba(col, handDimmed ? 0.06 : (hasOutline ? 0.22 : 0.16));
          ctx.beginPath();
          ctx.roundRect(barStartX, ny - barH / 2, barW, barH, barH / 2);
          ctx.fill();
          if (hasOutline && !handDimmed) {
            ctx.strokeStyle = hexToRgba(rimHex, 0.34);
            ctx.lineWidth = 1;
            ctx.stroke();
          }

          // Active fill as note holds across the judgment line!
          if (!handDimmed && currentSongSec > nStartSec && (!st || st.state !== 'miss')) {
            const heldX = Math.min(barStartX + barW, judgeX);
            const heldW = Math.max(0, heldX - barStartX);
            if (heldW > 1) {
              ctx.fillStyle = hexToRgba(col, hasOutline ? 0.48 : 0.42);
              ctx.beginPath();
              ctx.roundRect(barStartX, ny - barH / 2, heldW, barH, barH / 2);
              ctx.fill();
            }
          }

          // Crisp vertical release end-cap tick
          ctx.strokeStyle = hexToRgba(rimHex, handDimmed ? 0.18 : (hasOutline ? 0.72 : 0.58));
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(barStartX + barW, ny - barH * 0.65);
          ctx.lineTo(barStartX + barW, ny + barH * 0.65);
          ctx.stroke();
        }
      }
    }

    // 4. Tie Arcs
    for (const m of holdMeasures) {
      for (const n of m.notes) {
        if (!n.tiedToId) continue;
        const target = score.noteById.get(n.tiedToId);
        if (!target) continue;
        const nStartSec = n.startSec ?? beatToBaseSec(n.startBeat);
        const targetStartSec = target.startSec ?? beatToBaseSec(target.startBeat);
        if (targetStartSec < minVisibleSongSec || nStartSec > maxVisibleSongSec) continue;

        const x1 = secToX(nStartSec) + spacing * 0.42;
        const x2 = secToX(targetStartSec) - spacing * 0.42;
        const y = this.staffStepToY(n.staff, n.staffStep);
        const entry = this.getNoteColorEntry(n);
        const col = entry?.hex || THEME.fallbackNote;
        const arcHex = entry?.outline ? darkenHex(col, 0.72) : col;
        const curveDir = n.staffStep >= 0 ? -1 : 1;
        const arch = Math.max(10, Math.min(20, (x2 - x1) * 0.16));

        ctx.strokeStyle = hexToRgba(arcHex, 0.76);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(x1, y + curveDir * (spacing * 0.35));
        ctx.quadraticCurveTo((x1 + x2) / 2, y + curveDir * (spacing * 0.35 + arch), x2, y + curveDir * (spacing * 0.35));
        ctx.stroke();
      }
    }

    // 5. Chords, Stems, Flags, Noteheads, Accidentals, Ledger Lines & Finger Digits
    const rxBase = Math.max(7.2, spacing * 0.46);
    const ryBase = Math.max(5.2, spacing * 0.33);
    const stemLenBase = Math.max(26, spacing * 2.5);

    // Map chordId -> { x, stemX, tipY, color } for drawing beams & tuplets cleanly
    const chordLayout = new Map();
    const lastDigitX = { rh: -Infinity, lh: -Infinity };

    for (const m of visibleMeasures) {
      for (const ch of m.chords) {
        const chStartSec = ch.startSec ?? beatToBaseSec(ch.startBeat);
        const chEndSec = ch.endSec ?? beatToBaseSec(ch.endBeat);
        if (chEndSec < minVisibleSongSec || chStartSec > maxVisibleSongSec) continue;

        const cx = secToX(chStartSec);
        const scaleGrace = ch.grace ? 0.66 : 1;
        const rx = rxBase * scaleGrace;
        const ry = ryBase * scaleGrace;
        const stemLen = stemLenBase * (ch.grace ? 0.72 : 1);

      const ys = ch.notes.map(n => this.staffStepToY(n.staff, n.staffStep));
      const minY = Math.min(...ys); // highest pitch on screen
      const maxY = Math.max(...ys); // lowest pitch on screen

      // Primary chord color (topmost finger for RH, bottommost for LH; individual noteheads still use own finger color!)
      const stemNote = ch.hand === 'rh' ? ch.notes[ch.notes.length - 1] : ch.notes[0];
      const stemStyle = this.resolveNoteStyle(stemNote, currentBeat, nowSec);
      const stemCol = stemStyle.stem;

      const stemX = ch.stemDir === 'up' ? cx + rx * 0.88 : cx - rx * 0.88;
      const stemBaseY = ch.stemDir === 'up' ? maxY : minY;
      let stemTipY = ch.stemDir === 'up' ? minY - stemLen : maxY + stemLen;

      // Behind Bars rule: extend stem to at least the middle staff line for far ledger-line notes
      const midY = ch.staff === 'treble' ? trebleMidY : bassMidY;
      if (ch.stemDir === 'up' && stemTipY > midY) stemTipY = midY;
      if (ch.stemDir === 'down' && stemTipY < midY) stemTipY = midY;

      chordLayout.set(ch.id, {
        cx, stemX, stemBaseY, stemTipY, minY, maxY, rx, ry, color: stemCol, chord: ch,
      });

      // Rolled chord (arpeggio) wavy vertical line
      if (ch.arp && ch.notes.length >= 2) {
        this.drawArpeggioLine(ctx, cx - rx * 1.9, minY - 4, maxY + 4, THEME.inkMuted);
      }

      // Draw unbeamed stems & flags immediately (beamed stems drawn in step 6 for exact slanted beam fit)
      if (!ch.beamed && ch.durationClass.hasStem) {
        ctx.strokeStyle = stemCol;
        ctx.lineWidth = ch.grace ? 1.3 : 1.75;
        ctx.beginPath();
        ctx.moveTo(stemX, stemBaseY);
        ctx.lineTo(stemX, stemTipY);
        ctx.stroke();

        // Slashed grace note stroke
        if (ch.grace) {
          ctx.beginPath();
          ctx.moveTo(stemX - 6, stemTipY + 9);
          ctx.lineTo(stemX + 8, stemTipY + 1);
          ctx.stroke();
        }

        // Unbeamed flags (8th, 16th, 32nd)
        if (ch.durationClass.beams > 0) {
          this.drawFlags(ctx, stemX, stemTipY, ch.stemDir, ch.durationClass.beams, stemCol, spacing * scaleGrace);
        }
      }

      // Draw each notehead in the chord
      let accOffsetStep = 0;
      for (let i = 0; i < ch.notes.length; i++) {
        const n = ch.notes[i];
        const ny = ys[i];
        const nx = cx + n.headOffsetX * (rx * 1.85);
        const style = this.resolveNoteStyle(n, currentBeat, nowSec);
        const drawCol = style.fill;

        // Ledger lines
        this.drawLedgerLines(ctx, nx, n.staff, n.staffStep, rx * 1.55);

        // Accidental
        if (n.displayAccidental) {
          const accText = n.isCourtesy ? `(${n.displayAccidental})` : n.displayAccidental;
          const accX = cx - rx * 1.75 - accOffsetStep * (spacing * 0.65);
          ctx.font = `600 ${Math.round(spacing * 1.05)}px "Times New Roman", Georgia, serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          if (style.outlined) {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 1.8;
            ctx.strokeStyle = style.rim;
            ctx.strokeText(accText, accX, ny + 1);
          }
          ctx.fillStyle = drawCol;
          ctx.fillText(accText, accX, ny + 1);
          ctx.textBaseline = 'alphabetic';
          accOffsetStep++;
        }

        // Clicky 110ms scale snap on PERFECT hit only
        let popScale = 1;
        const st = this.noteStates.get(n.id);
        if (st && st.state === 'hit') {
          const age = nowSec - st.time;
          if (age >= 0 && age < 0.11) {
            popScale = 1 + Math.sin((age / 0.11) * Math.PI) * 0.28;
          }
        }

        // Notehead
        ctx.save();
        ctx.translate(nx, ny);
        ctx.scale(popScale, popScale);
        ctx.beginPath();
        if (n.durationClass.base === 'whole') {
          ctx.ellipse(0, 0, rx * 1.2, ry * 1.02, 0, 0, Math.PI * 2);
          ctx.fillStyle = THEME.paper;
          ctx.fill();
          if (style.outlined) {
            ctx.strokeStyle = style.rim;
            ctx.lineWidth = 4.2;
            ctx.stroke();
          }
          ctx.strokeStyle = drawCol;
          ctx.lineWidth = 2.6;
          ctx.stroke();
        } else if (n.durationClass.hollow) {
          ctx.ellipse(0, 0, rx, ry, -0.28, 0, Math.PI * 2);
          ctx.fillStyle = THEME.paper;
          ctx.fill();
          if (style.outlined) {
            ctx.strokeStyle = style.rim;
            ctx.lineWidth = 4.0;
            ctx.stroke();
          }
          ctx.strokeStyle = drawCol;
          ctx.lineWidth = 2.5;
          ctx.stroke();
        } else {
          ctx.ellipse(0, 0, rx, ry, -0.28, 0, Math.PI * 2);
          ctx.fillStyle = drawCol;
          ctx.fill();
          if (style.outlined) {
            ctx.strokeStyle = style.rim;
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
        }

        // Non-red Miss crisp × mark so missed notes never look like Light Red finger 3
        if (style.isMiss) {
          ctx.strokeStyle = THEME.missCross;
          ctx.lineWidth = 2.0;
          ctx.lineCap = 'round';
          const s = rx * 0.72;
          ctx.beginPath();
          ctx.moveTo(-s, -s);
          ctx.lineTo(s, s);
          ctx.moveTo(s, -s);
          ctx.lineTo(-s, s);
          ctx.stroke();
        }
        ctx.restore();

        // Augmentation dots (offset out of staff lines!)
        if (n.durationClass.dots > 0) {
          const isOnLine = Math.abs(n.staffStep) % 2 === 0;
          const dotY = isOnLine ? ny - spacing * 0.26 : ny;
          for (let d = 0; d < n.durationClass.dots; d++) {
            ctx.beginPath();
            ctx.arc(nx + rx * 1.45 + d * 6.5, dotY, Math.max(2.1, spacing * 0.12), 0, Math.PI * 2);
            ctx.fillStyle = drawCol;
            ctx.fill();
            if (style.outlined) {
              ctx.strokeStyle = style.rim;
              ctx.lineWidth = 0.9;
              ctx.stroke();
            }
          }
        }

        // Articulation marks
        if (n.articulation) {
          this.drawArticulation(ctx, nx, ny, ch.stemDir, n.articulation, style.stem, spacing);
        }

        // Dynamic marking (e.g. p, mf, f)
        if (n.dynamic) {
          ctx.fillStyle = THEME.inkMuted;
          ctx.font = `italic 700 ${Math.max(12, Math.round(spacing * 0.68))}px Georgia, serif`;
          ctx.textAlign = 'center';
          ctx.fillText(n.dynamic, cx, (trebleBottom + bassTop) / 2 + 5);
        }
      }

      // Bold Finger Digits (stacked neatly if chord has multiple fingers)
      if (this.showFingerDigits && !ch.grace) {
        const fingerNotes = ch.notes.filter(n => n.finger && !n.isTiedContinuation);
        if (fingerNotes.length > 0) {
          const fontSize = Math.max(12, Math.round(spacing * 0.78));
          const handKey = ch.hand === 'lh' ? 'lh' : 'rh';
          const prevX = lastDigitX[handKey];
          const dxFromPrev = cx - prevX;
          // Avoid illegible ink collisions on ultra-dense 64th/128th runs while preserving simultaneous chords & normal passages
          const tooCrowded = dxFromPrev > 2 && dxFromPrev < fontSize * 0.85;
          if (!tooCrowded) {
            if (cx > prevX) lastDigitX[handKey] = cx;
            ctx.font = `800 ${fontSize}px system-ui, sans-serif`;
            ctx.textAlign = 'center';

            const placeAbove = ch.hand === 'rh' && !(ch.multiVoice && ch.voice === 2);
            const stepH = fontSize + 2;
            const ordered = placeAbove ? fingerNotes : [...fingerNotes].reverse();
            const hasTopOrnament = placeAbove && ch.notes.some(
              n => n.articulation === 'mordent' || n.articulation === 'trill' || n.articulation === 'fermata'
            );
            const hasTopArtic = placeAbove && ch.stemDir === 'down' && ch.notes.some(
              n => n.articulation === 'staccato' || n.articulation === 'tenuto' || n.articulation === 'accent'
            );
            const topExtra = hasTopOrnament ? spacing * 0.85 : (hasTopArtic ? spacing * 0.42 : 0);
            const hasUpStem = ch.durationClass.hasStem && ch.stemDir === 'up';
            const hasDownStem = ch.durationClass.hasStem && ch.stemDir === 'down';

            const baseY = placeAbove
              ? Math.min(minY - spacing * 0.9 - topExtra, hasUpStem ? stemTipY - 7 - topExtra : minY - spacing * 0.95 - topExtra)
              : Math.max(maxY + spacing * 1.25, hasDownStem ? stemTipY + fontSize + 5 : maxY + spacing * 1.25);
            const totalStackH = (ordered.length - 1) * stepH;
            const clampedBaseY = placeAbove
              ? Math.max(fontSize + 4 + totalStackH, baseY)
              : Math.min(H - 6 - totalStackH, baseY);

            ordered.forEach((n, idx) => {
              const style = this.resolveNoteStyle(n, currentBeat, nowSec);
              const ty = placeAbove
                ? clampedBaseY - idx * stepH
                : clampedBaseY + idx * stepH;

              if (style.outlined) {
                ctx.lineJoin = 'round';
                ctx.lineWidth = 2.4;
                ctx.strokeStyle = style.rim;
                ctx.strokeText(String(n.finger), cx, ty);
              }
              ctx.fillStyle = style.fill;
              ctx.fillText(String(n.finger), cx, ty);
            });
          }
        }
      }
      }
    }

    // 6. Beamed Groups (unified slanted beam + exact trimmed stems)
    for (const m of visibleMeasures) {
      for (const beam of m.beams) {
        const items = beam.chords.map(c => chordLayout.get(c.id)).filter(Boolean);
        if (items.length < 2) continue;

        const first = items[0];
        const last = items[items.length - 1];
        const dx = Math.max(1, last.stemX - first.stemX);

        // Limit slope so beams stay graceful and engraved
        const rawSlope = (last.stemTipY - first.stemTipY) / dx;
        const slope = Math.max(-0.24, Math.min(0.24, rawSlope));

        // Shift beam outward so every chord keeps at least minimum stem length
        let yStart = first.stemTipY;
        for (const it of items) {
          const beamYAtX = yStart + slope * (it.stemX - first.stemX);
          if (beam.stemDir === 'up') {
            const maxAllowed = it.minY - spacing * 1.9;
            if (beamYAtX > maxAllowed) yStart -= (beamYAtX - maxAllowed);
          } else {
            const minAllowed = it.maxY + spacing * 1.9;
            if (beamYAtX < minAllowed) yStart += (minAllowed - beamYAtX);
          }
        }

        const beamThick = Math.max(3.6, spacing * 0.22);
        const beamGap = beamThick + 2.5;
        const beamCol = first.color;

        // Draw each chord's stem up/down to the beam line
        for (const it of items) {
          const by = yStart + slope * (it.stemX - first.stemX);
          ctx.strokeStyle = it.color;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.moveTo(it.stemX, it.stemBaseY);
          ctx.lineTo(it.stemX, by);
          ctx.stroke();
          it.beamedTipY = by;
        }

        // Draw primary beam (8th)
        const yEnd = yStart + slope * (last.stemX - first.stemX);
        ctx.fillStyle = beamCol;
        const dir = beam.stemDir === 'up' ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(first.stemX - 0.8, yStart);
        ctx.lineTo(last.stemX + 0.8, yEnd);
        ctx.lineTo(last.stemX + 0.8, yEnd + dir * beamThick);
        ctx.lineTo(first.stemX - 0.8, yStart + dir * beamThick);
        ctx.closePath();
        ctx.fill();

        // Secondary beams (16th / 32nd)
        for (let level = 2; level <= 3; level++) {
          for (let i = 0; i < items.length; i++) {
            if (items[i].chord.durationClass.beams < level) continue;
            const x1 = items[i].stemX;
            let x2 = x1;
            if (i + 1 < items.length && items[i + 1].chord.durationClass.beams >= level) {
              x2 = items[i + 1].stemX;
            } else if (i === 0 || items[i - 1].chord.durationClass.beams < level) {
              // Short partial beamlet
              const stub = Math.min(12, dx * 0.35);
              x2 = i === items.length - 1 ? x1 - stub : x1 + stub;
            } else {
              continue;
            }
            const off = dir * (level - 1) * beamGap;
            const sy1 = yStart + slope * (x1 - first.stemX) + off;
            const sy2 = yStart + slope * (x2 - first.stemX) + off;
            ctx.beginPath();
            ctx.moveTo(x1, sy1);
            ctx.lineTo(x2, sy2);
            ctx.lineTo(x2, sy2 + dir * beamThick * 0.85);
            ctx.lineTo(x1, sy1 + dir * beamThick * 0.85);
            ctx.closePath();
            ctx.fill();
          }
        }
      }
    }

    // 7. Tuplet Brackets & Numerals (e.g. "3")
    for (const m of visibleMeasures) {
      for (const tup of m.tuplets) {
        const items = tup.chords.map(c => chordLayout.get(c.id)).filter(Boolean);
        if (items.length < 2) continue;

        const first = items[0];
        const last = items[items.length - 1];
        const above = tup.stemDir === 'up';
        const yAnchor = above
          ? Math.min(...items.map(it => it.beamedTipY ?? it.stemTipY)) - 12
          : Math.max(...items.map(it => it.beamedTipY ?? it.stemTipY)) + 14;

        const midX = (first.cx + last.cx) / 2;
        ctx.strokeStyle = THEME.inkMuted;
        ctx.lineWidth = 1.2;

        // Left & right bracket wings leaving space for the numeral
        ctx.beginPath();
        ctx.moveTo(first.cx - 4, yAnchor + (above ? 5 : -5));
        ctx.lineTo(first.cx - 4, yAnchor);
        ctx.lineTo(midX - 9, yAnchor);
        ctx.moveTo(midX + 9, yAnchor);
        ctx.lineTo(last.cx + 4, yAnchor);
        ctx.lineTo(last.cx + 4, yAnchor + (above ? 5 : -5));
        ctx.stroke();

        ctx.fillStyle = THEME.ink;
        ctx.font = `italic 700 ${Math.max(11, Math.round(spacing * 0.62))}px Georgia, serif`;
        ctx.textAlign = 'center';
        ctx.fillText(String(tup.numeral), midX, yAnchor + 4);
      }
    }

    // 8. Crisp Double Concentric 波紋 (Ripples) following each Perfect notehead
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.age += dt;
      if (rp.age < 0) continue;
      if (rp.age >= rp.maxAge) {
        this.ripples.splice(i, 1);
        continue;
      }
      const p = rp.age / rp.maxAge;
      const ease = 1 - Math.pow(1 - p, 3); // Fast tactile ease-out
      const radius = 9 + ease * rp.maxR;
      const alpha = (1 - p) * 0.84;

      const rx = rxBase * (rp.grace ? 0.66 : 1);
      const rpSec = rp.startSec ?? beatToBaseSec(rp.startBeat);
      const x = secToX(rpSec) + rp.headOffsetX * (rx * 1.85);
      const y = this.staffStepToY(rp.staff, rp.staffStep);

      ctx.strokeStyle = hexToRgba(rp.color, alpha);
      ctx.lineWidth = rp.width * (1 - p * 0.45);
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore(); // end scrolling clip

    // === Universal Count-in Badge (works for start, restart, and A–B loop count-ins) ===
    if (countInBeats > 0 && currentBeat < playOriginBeat - 0.01) {
      const remaining = Math.min(countInBeats, Math.ceil(playOriginBeat - currentBeat));
      const frac = (playOriginBeat - currentBeat) % 1; // 1.0 -> 0.0 within each count beat
      const pulse = frac > 0.72 ? 1 + ((frac - 0.72) / 0.28) * 0.12 : 1;
      const badgeY = (trebleBottom + bassTop) / 2;
      const badgeR = Math.max(18, Math.round(spacing * 1.15));

      ctx.save();
      ctx.translate(judgeX, badgeY);
      ctx.scale(pulse, pulse);

      ctx.fillStyle = 'rgba(250, 249, 246, 0.94)';
      ctx.beginPath();
      ctx.arc(0, 0, badgeR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = THEME.ink;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = THEME.ink;
      ctx.font = `700 ${Math.max(19, Math.round(spacing * 1.25))}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(remaining), 0, 1);
      ctx.restore();
    }

    ctx.restore();
  }

  resolveNoteStyle(note, currentBeat, nowSec) {
    const entry = this.getNoteColorEntry(note);
    const base = entry?.hex || THEME.fallbackNote;
    const outlined = Boolean(entry?.outline);
    const rimHex = outlined ? darkenHex(base, 0.56) : base;
    const stemHex = outlined ? darkenHex(base, 0.74) : base;

    const makeStyle = (alpha) => ({
      fill: alpha < 1 ? hexToRgba(base, alpha) : base,
      rim: alpha < 1 ? hexToRgba(rimHex, alpha) : rimHex,
      stem: alpha < 1 ? hexToRgba(stemHex, alpha) : stemHex,
      outlined,
      isMiss: false,
    });

    if (this._activeHandMode !== 'both' && note.hand !== this._activeHandMode) {
      return makeStyle(0.22);
    }
    if (this._activePlayOriginBeat > 0 && note.startBeat < this._activePlayOriginBeat - 1e-4) {
      return makeStyle(0.22);
    }
    const curSec = this._activeCurrentSongSec;
    const hasTime = typeof curSec === 'number' && typeof note.endSec === 'number';
    const st = this.noteStates.get(note.id);
    if (st) {
      if (st.state === 'miss') {
        return {
          fill: THEME.missColor,
          rim: THEME.missColor,
          stem: THEME.missColor,
          outlined: false,
          isMiss: true,
        };
      }
      if (hasTime ? (curSec > note.holdEndSec + 0.12) : (currentBeat > note.holdEndBeat + 0.15)) {
        return makeStyle(0.34);
      }
      return makeStyle(1);
    }
    if (hasTime ? (curSec > note.endSec + 0.18) : (currentBeat > note.endBeat + 0.25)) {
      return makeStyle(0.34);
    }
    return makeStyle(1);
  }

  resolveDrawColor(note, currentBeat, nowSec) {
    return this.resolveNoteStyle(note, currentBeat, nowSec).fill;
  }

  drawClef(ctx, clefType, x, midY, spacing, scale = 1) {
    const s = spacing * scale;
    ctx.save();
    ctx.strokeStyle = '#3B4039';
    ctx.fillStyle = '#3B4039';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (clefType === 'treble') {
      // Engraved G-clef vector anchored around the G4 line (midY + s)
      const cx = x + s * 0.85;
      const gY = midY + s; // 2nd line from bottom (G4)

      // Inner G-curl spiraling outward and up
      ctx.lineWidth = Math.max(1.8, s * 0.13);
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.04, gY + s * 0.12);
      ctx.bezierCurveTo(cx - s * 0.25, gY - s * 0.42, cx + s * 0.56, gY - s * 0.55, cx + s * 0.54, gY + s * 0.18);
      ctx.bezierCurveTo(cx + s * 0.52, gY + s * 0.92, cx - s * 0.62, gY + s * 0.96, cx - s * 0.60, gY + s * 0.02);
      ctx.bezierCurveTo(cx - s * 0.58, gY - s * 1.12, cx + s * 0.44, midY - s * 1.85, cx + s * 0.34, midY - s * 2.65);
      ctx.bezierCurveTo(cx + s * 0.28, midY - s * 3.18, cx - s * 0.18, midY - s * 3.12, cx - s * 0.18, midY - s * 2.38);
      // Long descending vertical spine to bottom finial
      ctx.bezierCurveTo(cx - s * 0.18, midY - s * 1.45, cx + s * 0.16, midY + s * 1.65, cx + s * 0.10, midY + s * 2.75);
      ctx.bezierCurveTo(cx + s * 0.06, midY + s * 3.22, cx - s * 0.42, midY + s * 3.22, cx - s * 0.42, midY + s * 2.84);
      ctx.stroke();

      // Bottom finial bulb
      ctx.beginPath();
      ctx.arc(cx - s * 0.34, midY + s * 2.78, Math.max(2.2, s * 0.16), 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Engraved F-clef vector anchored on the F3 line (midY - s)
      const fx = x + s * 0.42;
      const fy = midY - s; // 4th line from bottom (F3)

      // Starting bulb on F3 line
      ctx.beginPath();
      ctx.arc(fx, fy, Math.max(2.8, s * 0.23), 0, Math.PI * 2);
      ctx.fill();

      // Graceful curved arch sweeping over top line and down to 1st space
      ctx.lineWidth = Math.max(2.2, s * 0.19);
      ctx.beginPath();
      ctx.moveTo(fx - s * 0.06, fy - s * 0.06);
      ctx.bezierCurveTo(fx - s * 0.15, fy - s * 1.15, fx + s * 1.08, fy - s * 1.18, fx + s * 1.02, fy + s * 0.12);
      ctx.bezierCurveTo(fx + s * 0.96, fy + s * 1.25, fx + s * 0.24, midY + s * 1.45, fx - s * 0.18, midY + s * 1.65);
      ctx.stroke();

      // Two dots straddling the F3 line
      const dotR = Math.max(2.0, s * 0.145);
      ctx.beginPath();
      ctx.arc(fx + s * 1.38, fy - s * 0.46, dotR, 0, Math.PI * 2);
      ctx.arc(fx + s * 1.38, fy + s * 0.46, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawKeySignature(ctx, keySig, clefType, startX, midY, spacing) {
    const steps = KEY_SIG_STEPS[clefType]?.[keySig.type];
    if (!steps) return;
    const symbol = keySig.type === 'sharp' ? '♯' : '♭';
    ctx.fillStyle = '#434840';
    ctx.font = `500 ${Math.round(spacing * 1.18)}px "Times New Roman", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < keySig.count; i++) {
      const sx = startX + i * (spacing * 0.6) + spacing * 0.3;
      const sy = midY - steps[i] * (spacing * 0.5);
      ctx.fillText(symbol, sx, sy + 1);
    }
    ctx.textBaseline = 'alphabetic';
  }

  drawTimeSignature(ctx, timeSig, x, midY, spacing) {
    ctx.fillStyle = '#3B4039';
    ctx.font = `700 ${Math.round(spacing * 1.75)}px Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(timeSig.num), x, midY - spacing * 0.92);
    ctx.fillText(String(timeSig.den), x, midY + spacing * 1.02);
    ctx.textBaseline = 'alphabetic';
  }

  drawLedgerLines(ctx, x, staff, staffStep, halfW) {
    ctx.strokeStyle = THEME.inkLight;
    ctx.lineWidth = 1.3;
    if (staffStep >= 6) {
      for (let s = 6; s <= staffStep; s += 2) {
        const y = this.staffStepToY(staff, s);
        ctx.beginPath();
        ctx.moveTo(x - halfW, y);
        ctx.lineTo(x + halfW, y);
        ctx.stroke();
      }
    } else if (staffStep <= -6) {
      for (let s = -6; s >= staffStep; s -= 2) {
        const y = this.staffStepToY(staff, s);
        ctx.beginPath();
        ctx.moveTo(x - halfW, y);
        ctx.lineTo(x + halfW, y);
        ctx.stroke();
      }
    }
  }

  drawFlags(ctx, stemX, tipY, stemDir, count, color, spacing) {
    const dir = stemDir === 'up' ? 1 : -1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.0;
    for (let i = 0; i < count; i++) {
      const y0 = tipY + dir * i * (spacing * 0.38);
      ctx.beginPath();
      ctx.moveTo(stemX, y0);
      ctx.bezierCurveTo(
        stemX + spacing * 0.55, y0 + dir * spacing * 0.35,
        stemX + spacing * 0.65, y0 + dir * spacing * 0.85,
        stemX + spacing * 0.25, y0 + dir * spacing * 1.25
      );
      ctx.stroke();
    }
  }

  drawArpeggioLine(ctx, x, topY, botY, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    const step = 5;
    let flip = 1;
    ctx.moveTo(x, topY);
    for (let y = topY; y <= botY; y += step) {
      ctx.quadraticCurveTo(x + flip * 3.2, y + step / 2, x, y + step);
      flip *= -1;
    }
    ctx.stroke();
  }

  drawArticulation(ctx, nx, ny, stemDir, type, color, spacing) {
    const offsetDir = stemDir === 'up' ? 1 : -1; // notehead side
    const ay = ny + offsetDir * (spacing * 0.72);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (type === 'staccato') {
      ctx.beginPath();
      ctx.arc(nx, ay, Math.max(2.2, spacing * 0.12), 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'tenuto') {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(nx - 6, ay);
      ctx.lineTo(nx + 6, ay);
      ctx.stroke();
    } else if (type === 'accent') {
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(nx - 6, ay - 3);
      ctx.lineTo(nx + 6, ay);
      ctx.lineTo(nx - 6, ay + 3);
      ctx.stroke();
    } else if (type === 'fermata') {
      const fy = ny - spacing * 1.1;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(nx, fy, 7, Math.PI, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(nx, fy - 1, 1.8, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'mordent') {
      // Crisp Beethoven-style Pralltriller zigzag placed cleanly above the notehead
      const my = ny - spacing * 1.05;
      const w = Math.max(4, spacing * 0.28);
      const h = Math.max(2.6, spacing * 0.17);
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(nx - w * 1.6, my + h * 0.5);
      ctx.lineTo(nx - w * 0.8, my - h);
      ctx.lineTo(nx, my + h);
      ctx.lineTo(nx + w * 0.8, my - h);
      ctx.lineTo(nx + w * 1.6, my + h * 0.5);
      ctx.stroke();
    } else if (type === 'trill') {
      const ty = ny - spacing * 1.0;
      ctx.font = `italic 700 ${Math.max(11, Math.round(spacing * 0.72))}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.fillText('tr', nx, ty);
    }
  }

  drawDiamond(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.fill();
  }
}
