/**
 * Nanaka Piano — Main Single-Screen Application Controller (Phase 1).
 * Coordinates the Universal Score Engine, Zen Concert v4 Canvas Renderer,
 * Grouped Scores Library Drawer, Gentle Audio Preview, Scrubber, and Tap Test.
 */

import { ScoreRenderer, DEFAULT_FINGER_COLORS } from './renderer.js';
import { ScoreLibrary } from './library.js';
import { PianoSynth } from './synth.js';

const dom = {
  songTitle: document.getElementById('songTitle'),
  songMeta: document.getElementById('songMeta'),
  hudJudge: document.getElementById('hudJudge'),
  hudCombo: document.getElementById('hudCombo'),
  playBtn: document.getElementById('playBtn'),
  playBtnIcon: document.getElementById('playBtnIcon'),
  playBtnLabel: document.getElementById('playBtnLabel'),
  restartBtn: document.getElementById('restartBtn'),
  tempoPillBtn: document.getElementById('tempoPillBtn'),
  tempoPillText: document.getElementById('tempoPillText'),
  loopDot: document.getElementById('loopDot'),

  stage: document.getElementById('stage'),
  canvas: document.getElementById('scoreCanvas'),
  tapTestBadge: document.getElementById('tapTestBadge'),
  exitTapTestBtn: document.getElementById('exitTapTestBtn'),
  dropOverlay: document.getElementById('dropOverlay'),

  measureReadout: document.getElementById('measureReadout'),
  timeReadout: document.getElementById('timeReadout'),
  scrubberTrack: document.getElementById('scrubberTrack'),
  scrubberLoop: document.getElementById('scrubberLoop'),
  scrubberFill: document.getElementById('scrubberFill'),
  scrubberSections: document.getElementById('scrubberSections'),
  scrubberThumb: document.getElementById('scrubberThumb'),

  backdrop: document.getElementById('backdrop'),
  libraryTrigger: document.getElementById('libraryTrigger'),
  libraryDrawer: document.getElementById('libraryDrawer'),
  closeDrawerBtn: document.getElementById('closeDrawerBtn'),
  searchInput: document.getElementById('searchInput'),
  openImportBtn: document.getElementById('openImportBtn'),
  importPanel: document.getElementById('importPanel'),
  closeImportBtn: document.getElementById('closeImportBtn'),
  fileImportInput: document.getElementById('fileImportInput'),
  importGroupSelect: document.getElementById('importGroupSelect'),
  pasteJsonInput: document.getElementById('pasteJsonInput'),
  pasteImportBtn: document.getElementById('pasteImportBtn'),
  importError: document.getElementById('importError'),
  libraryList: document.getElementById('libraryList'),
  newGroupForm: document.getElementById('newGroupForm'),
  newGroupInput: document.getElementById('newGroupInput'),

  settingsPopover: document.getElementById('settingsPopover'),
  tempoDetail: document.getElementById('tempoDetail'),
  tempoSlider: document.getElementById('tempoSlider'),
  tempoResetBtn: document.getElementById('tempoResetBtn'),
  loopStartSelect: document.getElementById('loopStartSelect'),
  loopEndSelect: document.getElementById('loopEndSelect'),
  loopApplyBtn: document.getElementById('loopApplyBtn'),
  loopClearBtn: document.getElementById('loopClearBtn'),
  optGuideAudio: document.getElementById('optGuideAudio'),
  optMetronome: document.getElementById('optMetronome'),
  optFingerDigits: document.getElementById('optFingerDigits'),
  optSustainBars: document.getElementById('optSustainBars'),
  optColorByFinger: document.getElementById('optColorByFinger'),
  optTapTest: document.getElementById('optTapTest'),
  fingerSwatches: document.getElementById('fingerSwatches'),
  resetColorsBtn: document.getElementById('resetColorsBtn'),
  toast: document.getElementById('toast'),
};

const renderer = new ScoreRenderer(dom.canvas);
const library = new ScoreLibrary();
const synth = new PianoSynth();

const state = {
  activeSongId: null,
  score: null,
  playing: false,
  currentBeat: 0,
  lastBeat: -0.001,
  tempoScale: 1.0,
  loopRange: null, // { startMeasureIdx, endMeasureIdx, startBeat, endBeat }
  tapTestMode: false,
  combo: 0,
  judgedIds: new Set(),
  lastPulseKey: null,
  expandedToolId: null,
  swapFingerSelection: null,
  toastTimer: null,
};

/* ==========================================================================
   Toast & Fixed Judgment HUD Helpers
   ========================================================================== */

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.classList.add('hidden');
  }, 2400);
}

function setHud(stateKey, text, comboVal = state.combo) {
  dom.hudJudge.dataset.state = stateKey;
  dom.hudJudge.textContent = text;
  dom.hudJudge.classList.remove('pop');
  if (stateKey !== 'idle') {
    // Force reflow so crisp clicky pop replays every beat
    void dom.hudJudge.offsetWidth;
    dom.hudJudge.classList.add('pop');
  }
  dom.hudCombo.textContent = comboVal > 0 ? `${comboVal} COMBO` : '—';
}

function resetPlaybackState(beat = null) {
  const targetBeat = beat !== null
    ? beat
    : (state.loopRange ? state.loopRange.startBeat : 0);
  state.currentBeat = targetBeat;
  state.lastBeat = targetBeat - 0.001;
  state.combo = 0;
  state.judgedIds.clear();
  state.lastPulseKey = null;
  renderer.resetFeedback();
  setHud('idle', state.tapTestMode ? 'TAP ON BEAT' : 'READY', 0);
  updateScrubberUI();
}

/* ==========================================================================
   Score Loading & Controls Sync
   ========================================================================== */

async function openScore(id) {
  try {
    const { compiled } = await library.loadCompiledScore(id);
    state.activeSongId = id;
    state.score = compiled;
    state.playing = false;
    state.loopRange = null;
    updatePlayButton();
    populateLoopSelectors();
    renderSectionTicks();
    updateSongHeader();
    resetPlaybackState(0);
    renderLibraryDrawer();
  } catch (err) {
    console.error(err);
    showToast(`Could not load score: ${err.message}`);
  }
}

function updateSongHeader() {
  if (!state.score) return;
  const { meta } = state.score;
  dom.songTitle.textContent = meta.title;
  const parts = [];
  if (meta.artist) parts.push(meta.artist);
  parts.push(`Key ${meta.key}`);
  parts.push(state.score.measures[0]?.timeSig.text || '4/4');
  dom.songMeta.textContent = parts.join(' · ');
  updateTempoUI();
}

function updateTempoUI() {
  const pct = Math.round(state.tempoScale * 100);
  dom.tempoPillText.textContent = `${pct}%`;
  dom.tempoSlider.value = String(pct);
  const activeM = state.score?.getMeasureAtBeat(Math.max(0, state.currentBeat));
  const baseBpm = activeM?.bpm || state.score?.meta.bpm || 80;
  const effBpm = Math.round(baseBpm * state.tempoScale);
  dom.tempoDetail.textContent = `${pct}% · ${effBpm} BPM`;
}

function updatePlayButton() {
  dom.playBtnIcon.textContent = state.playing ? '⏸' : '▶';
  dom.playBtnLabel.textContent = state.playing ? 'Pause' : 'Play';
}

function populateLoopSelectors() {
  if (!state.score) return;
  const opts = state.score.measures
    .map((m, i) => `<option value="${i}">${m.pickup ? 'Pickup' : `Bar ${m.number}`}${m.section ? ` (${m.section})` : ''}</option>`)
    .join('');
  dom.loopStartSelect.innerHTML = opts;
  dom.loopEndSelect.innerHTML = opts;
  dom.loopStartSelect.value = '0';
  dom.loopEndSelect.value = String(Math.min(3, state.score.measures.length - 1));
  syncLoopIndicators();
}

function syncLoopIndicators() {
  const hasLoop = Boolean(state.loopRange);
  dom.loopDot.classList.toggle('hidden', !hasLoop);
  dom.loopClearBtn.classList.toggle('hidden', !hasLoop);
  if (hasLoop && state.score && state.score.totalBeats > 0) {
    const leftPct = (state.loopRange.startBeat / state.score.totalBeats) * 100;
    const widthPct = ((state.loopRange.endBeat - state.loopRange.startBeat) / state.score.totalBeats) * 100;
    dom.scrubberLoop.style.left = `${leftPct}%`;
    dom.scrubberLoop.style.width = `${widthPct}%`;
    dom.scrubberLoop.classList.remove('hidden');
  } else {
    dom.scrubberLoop.classList.add('hidden');
  }
}

function renderSectionTicks() {
  dom.scrubberSections.innerHTML = '';
  if (!state.score || state.score.totalBeats <= 0) return;
  for (const m of state.score.measures) {
    if (!m.section || m.index === 0) continue;
    const tick = document.createElement('div');
    tick.className = 'section-tick';
    tick.style.left = `${(m.startBeat / state.score.totalBeats) * 100}%`;
    tick.title = `${m.section} (Bar ${m.number})`;
    dom.scrubberSections.appendChild(tick);
  }
}

function formatSec(sec) {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function updateScrubberUI() {
  if (!state.score) return;
  const totalB = Math.max(0.001, state.score.totalBeats);
  const clampedB = Math.max(0, Math.min(totalB, state.currentBeat));
  const pct = (clampedB / totalB) * 100;

  dom.scrubberFill.style.width = `${pct}%`;
  dom.scrubberThumb.style.left = `${pct}%`;
  dom.scrubberTrack.setAttribute('aria-valuenow', String(Math.round(pct)));

  const m = state.score.getMeasureAtBeat(clampedB);
  const lastNum = state.score.measures[state.score.measures.length - 1]?.number ?? 1;
  dom.measureReadout.textContent = m?.pickup ? `Pickup / ${lastNum}` : `Bar ${m?.number ?? 1} / ${lastNum}`;

  const curSec = state.score.beatToSec(clampedB, state.tempoScale);
  const totSec = state.score.beatToSec(totalB, state.tempoScale);
  dom.timeReadout.textContent = `${formatSec(curSec)} / ${formatSec(totSec)}`;
}

/* ==========================================================================
   Playback, Auto-Preview Ripples & Tap Rhythm Test Engine
   ========================================================================== */

function togglePlay() {
  if (!state.score) return;
  synth.ensureContext();
  if (!state.playing) {
    // If at end of song (or end of loop), restart cleanly
    const endLimit = state.loopRange ? state.loopRange.endBeat : state.score.totalBeats;
    if (state.currentBeat >= endLimit - 0.05) {
      resetPlaybackState(state.loopRange ? state.loopRange.startBeat : 0);
    }
    state.playing = true;
    if (state.currentBeat === 0 && !state.loopRange) {
      // Gentle 2-beat lead-in so first note scrolls cleanly into the judgment line
      state.currentBeat = -2.0;
      state.lastBeat = -2.001;
    }
  } else {
    state.playing = false;
  }
  updatePlayButton();
}

/**
 * Evaluate a user tap / Spacebar hit during Tap Rhythm Test mode
 * against the closest unjudged attack notes near the fixed judgment line.
 */
function handleUserTapTest(nowSec) {
  if (!state.score || !state.playing) return;
  const activeM = state.score.getMeasureAtBeat(Math.max(0, state.currentBeat));
  const bpm = (activeM?.bpm || 80) * state.tempoScale;
  const beatPerSec = bpm / 60;

  // Timing windows: PERFECT ±115ms, GOOD ±230ms
  const perfectBeats = 0.115 * beatPerSec;
  const goodBeats = 0.230 * beatPerSec;

  // Find closest unjudged onset beat within the good window
  let bestDelta = Infinity;
  let targetBeat = null;

  for (const n of state.score.attackNotes) {
    if (state.judgedIds.has(n.id)) continue;
    const delta = Math.abs(n.startBeat - state.currentBeat);
    if (delta <= goodBeats && delta < bestDelta) {
      bestDelta = delta;
      targetBeat = n.startBeat;
    }
  }

  if (targetBeat === null) return;

  // Judge all simultaneous notes at that chord beat
  const chordNotes = state.score.attackNotes.filter(
    n => !state.judgedIds.has(n.id) && Math.abs(n.startBeat - targetBeat) <= 0.04
  );
  const isPerfect = bestDelta <= perfectBeats;

  for (const n of chordNotes) {
    state.judgedIds.add(n.id);
    renderer.triggerHit(n, nowSec, isPerfect ? 'perfect' : 'good');
    const holdSec = Math.max(0.18, (n.holdDurBeats * 60) / bpm);
    synth.playNote(n.midi, holdSec, 0.72);
  }
  synth.playHitTick();
  state.combo++;
  setHud(isPerfect ? 'perfect' : 'good', isPerfect ? 'PERFECT' : 'GOOD', state.combo);
}

let lastFrameTs = performance.now();

function animationLoop(ts) {
  const dt = Math.min(0.05, (ts - lastFrameTs) / 1000);
  lastFrameTs = ts;
  const nowSec = ts / 1000;

  if (state.score && state.playing) {
    const m = state.score.getMeasureAtBeat(Math.max(0, state.currentBeat));
    const effectiveBpm = (m?.bpm || state.score.meta.bpm || 80) * state.tempoScale;
    const deltaBeats = (dt * effectiveBpm) / 60;

    state.lastBeat = state.currentBeat;
    state.currentBeat += deltaBeats;

    // Metronome pulses (including count-in!)
    if (synth.metronomeEnabled) {
      if (state.currentBeat < 0) {
        const pulseIdx = Math.floor(state.currentBeat);
        const key = `pre:${pulseIdx}`;
        if (key !== state.lastPulseKey) {
          state.lastPulseKey = key;
          synth.playMetronomeClick(pulseIdx === -2);
        }
      } else if (m) {
        const pulseUnit = m.timeSig.pulseBeats || 1;
        const localPulse = Math.floor((state.currentBeat - m.startBeat + 1e-4) / pulseUnit);
        const key = `${m.index}:${localPulse}`;
        if (key !== state.lastPulseKey) {
          state.lastPulseKey = key;
          synth.playMetronomeClick(localPulse === 0);
        }
      }
    }

    if (!state.tapTestMode) {
      // Auto-Preview Mode: trigger crisp 波紋 + gentle piano guide right on the judgment line
      let chordHitThisFrame = false;
      for (const n of state.score.attackNotes) {
        if (n.startBeat > state.lastBeat && n.startBeat <= state.currentBeat) {
          renderer.triggerHit(n, nowSec, 'perfect');
          const holdSec = Math.max(0.2, (n.holdDurBeats * 60) / effectiveBpm);
          synth.playNote(n.midi, holdSec, n.hand === 'rh' ? 0.74 : 0.56);
          chordHitThisFrame = true;
        }
      }
      if (chordHitThisFrame) {
        state.combo++;
        setHud('perfect', 'PERFECT', state.combo);
      }
    } else {
      // Tap Rhythm Test Mode: mark notes missed once they pass 240ms past the judgment line
      const missLagBeats = (0.24 * effectiveBpm) / 60;
      let missedAny = false;
      for (const n of state.score.attackNotes) {
        if (!state.judgedIds.has(n.id) && state.currentBeat > n.startBeat + missLagBeats) {
          state.judgedIds.add(n.id);
          renderer.triggerMiss(n, nowSec);
          missedAny = true;
        }
      }
      if (missedAny) {
        state.combo = 0;
        setHud('miss', 'MISS', 0);
      }
    }

    // Handle loop or end-of-song boundary
    if (state.loopRange && state.currentBeat >= state.loopRange.endBeat) {
      state.currentBeat = state.loopRange.startBeat;
      state.lastBeat = state.loopRange.startBeat - 0.001;
      state.judgedIds.clear();
      renderer.resetFeedback();
    } else if (state.currentBeat >= state.score.totalBeats + 0.5) {
      state.currentBeat = state.score.totalBeats;
      state.playing = false;
      updatePlayButton();
      setHud('idle', 'COMPLETE', state.combo);
    }

    updateScrubberUI();
  }

  renderer.render(state.score, state.currentBeat, nowSec, dt, {
    loopRange: state.loopRange,
    countInBeats: 2,
  });

  requestAnimationFrame(animationLoop);
}

/* ==========================================================================
   Slide-Over Grouped Scores Library UI
   ========================================================================== */

function openDrawer() {
  closeSettings();
  dom.libraryDrawer.classList.add('open');
  dom.libraryDrawer.setAttribute('aria-hidden', 'false');
  dom.libraryTrigger.setAttribute('aria-expanded', 'true');
  dom.backdrop.classList.remove('hidden');
  renderLibraryDrawer();
}

function closeDrawer() {
  dom.libraryDrawer.classList.remove('open');
  dom.libraryDrawer.setAttribute('aria-hidden', 'true');
  dom.libraryTrigger.setAttribute('aria-expanded', 'false');
  dom.importPanel.classList.add('hidden');
  if (dom.settingsPopover.classList.contains('hidden')) {
    dom.backdrop.classList.add('hidden');
  }
}

function openSettings() {
  closeDrawer();
  dom.settingsPopover.classList.remove('hidden');
  dom.backdrop.classList.remove('hidden');
  updateTempoUI();
  renderFingerSwatches();
}

function closeSettings() {
  dom.settingsPopover.classList.add('hidden');
  if (!dom.libraryDrawer.classList.contains('open')) {
    dom.backdrop.classList.add('hidden');
  }
}

function renderImportGroupOptions() {
  const groups = library.getAllGroupNames();
  dom.importGroupSelect.innerHTML = groups
    .map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`)
    .join('');
}

function renderLibraryDrawer() {
  const query = dom.searchInput.value || '';
  const { favorites, groups } = library.getGroupedCatalog(query);
  const allGroups = library.getAllGroupNames();
  renderImportGroupOptions();

  const frag = document.createDocumentFragment();

  if (favorites.length > 0) {
    frag.appendChild(buildGroupElement('★ Favorites', favorites, {
      isFavorites: true,
      collapsed: false,
      allGroups,
    }));
  }

  for (const grp of groups) {
    frag.appendChild(buildGroupElement(grp.name, grp.items, {
      isFavorites: false,
      collapsed: grp.collapsed,
      allGroups,
    }));
  }

  dom.libraryList.innerHTML = '';
  dom.libraryList.appendChild(frag);
}

function buildGroupElement(title, items, { isFavorites, collapsed, allGroups }) {
  const block = document.createElement('div');
  block.className = 'group-block';

  const header = document.createElement('div');
  header.className = 'group-header';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'group-toggle';
  toggleBtn.innerHTML = isFavorites
    ? `<span>${escapeHtml(title)}</span>`
    : `<span>${collapsed ? '▸' : '▾'}</span><span>${escapeHtml(title)}</span>`;

  if (!isFavorites) {
    toggleBtn.addEventListener('click', () => {
      library.toggleGroupCollapsed(title);
      renderLibraryDrawer();
    });
  }

  const actions = document.createElement('div');
  actions.className = 'group-actions';
  const countSpan = document.createElement('span');
  countSpan.className = 'group-count';
  countSpan.textContent = String(items.length);
  actions.appendChild(countSpan);

  if (!isFavorites) {
    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'group-mini-btn';
    renameBtn.textContent = 'Rename';
    renameBtn.addEventListener('click', () => {
      const next = prompt(`Rename group "${title}" to:`, title);
      if (next && next.trim()) {
        library.renameGroup(title, next.trim());
        renderLibraryDrawer();
        showToast(`Renamed group to "${next.trim()}"`);
      }
    });
    actions.appendChild(renameBtn);

    if (title !== 'Library') {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'group-mini-btn';
      delBtn.textContent = '✕';
      delBtn.title = 'Remove group (scores move to Library)';
      delBtn.addEventListener('click', () => {
        library.deleteGroup(title);
        renderLibraryDrawer();
        showToast(`Removed group "${title}"`);
      });
      actions.appendChild(delBtn);
    }
  }

  header.appendChild(toggleBtn);
  header.appendChild(actions);
  block.appendChild(header);

  if (!collapsed) {
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'font-size:11px;color:#9EA39A;padding:4px 8px;';
      empty.textContent = 'No scores in this group yet';
      block.appendChild(empty);
    }

    for (const item of items) {
      const isActive = item.id === state.activeSongId;
      const card = document.createElement('div');
      card.className = `song-card${isActive ? ' active' : ''}`;

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'song-card-main';
      mainBtn.innerHTML = `
        <div class="song-card-title">${escapeHtml(item.title)}</div>
        <div class="song-card-sub">${escapeHtml([item.artist, item.difficulty].filter(Boolean).join(' · '))}</div>
      `;
      mainBtn.addEventListener('click', () => {
        openScore(item.id);
        closeDrawer();
      });

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = `card-icon-btn${item.isFavorite ? ' fav-on' : ''}`;
      favBtn.textContent = item.isFavorite ? '★' : '☆';
      favBtn.title = 'Toggle Favorite';
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        library.toggleFavorite(item.id);
        renderLibraryDrawer();
      });

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'card-icon-btn';
      moreBtn.textContent = '⋯';
      moreBtn.title = 'Organize score';
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.expandedToolId = state.expandedToolId === item.id ? null : item.id;
        renderLibraryDrawer();
      });

      card.appendChild(mainBtn);
      card.appendChild(favBtn);
      card.appendChild(moreBtn);
      block.appendChild(card);

      // Expanded inline organizer bar (Move group / Export / Delete)
      if (!isFavorites && state.expandedToolId === item.id) {
        const tools = document.createElement('div');
        tools.className = 'song-card-tools';

        const moveSelect = document.createElement('select');
        moveSelect.innerHTML = allGroups
          .map(g => `<option value="${escapeHtml(g)}"${g === item.group ? ' selected' : ''}>Group: ${escapeHtml(g)}</option>`)
          .join('');
        moveSelect.addEventListener('change', () => {
          library.moveScoreToGroup(item.id, moveSelect.value);
          state.expandedToolId = null;
          renderLibraryDrawer();
          showToast(`Moved "${item.title}" to ${moveSelect.value}`);
        });
        tools.appendChild(moveSelect);

        const expBtn = document.createElement('button');
        expBtn.type = 'button';
        expBtn.className = 'mini-btn';
        expBtn.textContent = 'Export';
        expBtn.addEventListener('click', async () => {
          let raw = library.exportScoreJson(item.id);
          if (!raw) {
            const loaded = await library.loadCompiledScore(item.id);
            raw = loaded.raw;
          }
          downloadJson(raw, `${item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.json`);
        });
        tools.appendChild(expBtn);

        if (item.isCustom) {
          const delScoreBtn = document.createElement('button');
          delScoreBtn.type = 'button';
          delScoreBtn.className = 'mini-btn danger';
          delScoreBtn.textContent = 'Delete';
          delScoreBtn.addEventListener('click', () => {
            library.deleteCustomScore(item.id);
            state.expandedToolId = null;
            renderLibraryDrawer();
            showToast(`Deleted "${item.title}"`);
            if (state.activeSongId === item.id) {
              const first = library.getAllItems()[0];
              if (first) openScore(first.id);
            }
          });
          tools.appendChild(delScoreBtn);
        }

        block.appendChild(tools);
      }
    }
  }

  return block;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ==========================================================================
   Finger Colorblind-Safe Swatch Customizer
   ========================================================================== */

function renderFingerSwatches() {
  const colors = library.getPrefs().fingerColors;
  dom.fingerSwatches.innerHTML = '';

  for (let f = 1; f <= 5; f++) {
    const info = colors[f] || DEFAULT_FINGER_COLORS[f];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `swatch-pill${state.swapFingerSelection === f ? ' selected' : ''}`;
    btn.innerHTML = `
      <span class="swatch-dot" style="background:${info.hex}">${f}</span>
      <span>${escapeHtml(info.label)}</span>
    `;
    btn.addEventListener('click', () => {
      if (state.swapFingerSelection === null) {
        state.swapFingerSelection = f;
      } else if (state.swapFingerSelection === f) {
        state.swapFingerSelection = null;
      } else {
        const next = structuredClone(library.getPrefs().fingerColors);
        const tmp = next[state.swapFingerSelection];
        next[state.swapFingerSelection] = next[f];
        next[f] = tmp;
        library.updatePrefs({ fingerColors: next });
        renderer.setFingerColors(next);
        state.swapFingerSelection = null;
      }
      renderFingerSwatches();
    });
    dom.fingerSwatches.appendChild(btn);
  }
}

/* ==========================================================================
   Import Helpers (File / Paste / Drag & Drop)
   ========================================================================== */

function handleImportText(text, targetGroup = null) {
  dom.importError.classList.add('hidden');
  try {
    const parsed = JSON.parse(text);
    const { id, compiled } = library.importScoreJson(parsed, targetGroup);
    dom.pasteJsonInput.value = '';
    dom.importPanel.classList.add('hidden');
    openScore(id);
    closeDrawer();
    showToast(`Imported "${compiled.meta.title}"`);
  } catch (err) {
    dom.importError.textContent = err.message || 'Invalid JSON score file.';
    dom.importError.classList.remove('hidden');
  }
}

/* ==========================================================================
   Wire Events & Interactions
   ========================================================================== */

function bindEvents() {
  // Top bar
  dom.libraryTrigger.addEventListener('click', openDrawer);
  dom.closeDrawerBtn.addEventListener('click', closeDrawer);
  dom.backdrop.addEventListener('click', () => {
    closeDrawer();
    closeSettings();
  });

  dom.playBtn.addEventListener('click', togglePlay);
  dom.restartBtn.addEventListener('click', () => {
    resetPlaybackState();
  });

  dom.tempoPillBtn.addEventListener('click', () => {
    if (dom.settingsPopover.classList.contains('hidden')) openSettings();
    else closeSettings();
  });

  // Search & Import inside Drawer
  dom.searchInput.addEventListener('input', () => renderLibraryDrawer());

  dom.openImportBtn.addEventListener('click', () => {
    renderImportGroupOptions();
    dom.importError.classList.add('hidden');
    dom.importPanel.classList.toggle('hidden');
  });
  dom.closeImportBtn.addEventListener('click', () => {
    dom.importPanel.classList.add('hidden');
  });

  dom.fileImportInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    handleImportText(text, dom.importGroupSelect.value);
    dom.fileImportInput.value = '';
  });

  dom.pasteImportBtn.addEventListener('click', () => {
    const text = dom.pasteJsonInput.value.trim();
    if (!text) return;
    handleImportText(text, dom.importGroupSelect.value);
  });

  dom.newGroupForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = dom.newGroupInput.value.trim();
    if (!name) return;
    library.createGroup(name);
    dom.newGroupInput.value = '';
    renderLibraryDrawer();
    showToast(`Created group "${name}"`);
  });

  // Settings popover controls
  dom.tempoSlider.addEventListener('input', () => {
    state.tempoScale = Number(dom.tempoSlider.value) / 100;
    library.updatePrefs({ tempoScale: state.tempoScale });
    updateTempoUI();
    updateScrubberUI();
  });

  dom.tempoResetBtn.addEventListener('click', () => {
    state.tempoScale = 1.0;
    library.updatePrefs({ tempoScale: 1.0 });
    updateTempoUI();
    updateScrubberUI();
  });

  dom.loopApplyBtn.addEventListener('click', () => {
    if (!state.score) return;
    const i1 = Number(dom.loopStartSelect.value);
    const i2 = Number(dom.loopEndSelect.value);
    const startIdx = Math.min(i1, i2);
    const endIdx = Math.max(i1, i2);
    const mStart = state.score.measures[startIdx];
    const mEnd = state.score.measures[endIdx];
    if (!mStart || !mEnd) return;
    state.loopRange = {
      startMeasureIdx: startIdx,
      endMeasureIdx: endIdx,
      startBeat: mStart.startBeat,
      endBeat: mEnd.endBeat,
    };
    syncLoopIndicators();
    resetPlaybackState(mStart.startBeat);
    showToast(`Looping Bar ${mStart.number}–${mEnd.number}`);
  });

  dom.loopClearBtn.addEventListener('click', () => {
    state.loopRange = null;
    syncLoopIndicators();
    showToast('Loop cleared');
  });

  dom.optGuideAudio.addEventListener('change', () => {
    synth.enabled = dom.optGuideAudio.checked;
    library.updatePrefs({ guideAudio: synth.enabled });
  });

  dom.optMetronome.addEventListener('change', () => {
    synth.metronomeEnabled = dom.optMetronome.checked;
    library.updatePrefs({ metronome: synth.metronomeEnabled });
  });

  dom.optFingerDigits.addEventListener('change', () => {
    renderer.showFingerDigits = dom.optFingerDigits.checked;
    library.updatePrefs({ showFingerDigits: renderer.showFingerDigits });
  });

  dom.optSustainBars.addEventListener('change', () => {
    renderer.showSustainBars = dom.optSustainBars.checked;
    library.updatePrefs({ showSustainBars: renderer.showSustainBars });
  });

  dom.optColorByFinger.addEventListener('change', () => {
    renderer.colorByFinger = dom.optColorByFinger.checked;
    library.updatePrefs({ colorByFinger: renderer.colorByFinger });
  });

  dom.optTapTest.addEventListener('change', () => {
    setTapTestMode(dom.optTapTest.checked);
  });

  dom.exitTapTestBtn.addEventListener('click', () => {
    dom.optTapTest.checked = false;
    setTapTestMode(false);
  });

  dom.resetColorsBtn.addEventListener('click', () => {
    const fresh = structuredClone(DEFAULT_FINGER_COLORS);
    library.updatePrefs({ fingerColors: fresh });
    renderer.setFingerColors(fresh);
    state.swapFingerSelection = null;
    renderFingerSwatches();
    showToast('Finger colors reset');
  });

  // Scrubber pointer drag
  let scrubbing = false;
  const scrubToClientX = (clientX) => {
    if (!state.score) return;
    const rect = dom.scrubberTrack.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const beat = frac * state.score.totalBeats;
    state.currentBeat = beat;
    state.lastBeat = beat - 0.001;
    state.judgedIds.clear();
    renderer.resetFeedback();
    updateScrubberUI();
  };

  dom.scrubberTrack.addEventListener('pointerdown', (e) => {
    scrubbing = true;
    dom.scrubberTrack.setPointerCapture(e.pointerId);
    scrubToClientX(e.clientX);
  });
  dom.scrubberTrack.addEventListener('pointermove', (e) => {
    if (scrubbing) scrubToClientX(e.clientX);
  });
  dom.scrubberTrack.addEventListener('pointerup', () => { scrubbing = false; });
  dom.scrubberTrack.addEventListener('pointercancel', () => { scrubbing = false; });

  // Canvas drag-to-scrub (when paused) OR tap-to-judge (in Tap Rhythm Test mode)
  let draggingCanvas = false;
  let dragStartX = 0;
  let dragStartBeat = 0;

  dom.canvas.addEventListener('pointerdown', (e) => {
    if (state.tapTestMode && state.playing) {
      handleUserTapTest(performance.now() / 1000);
      return;
    }
    draggingCanvas = true;
    dragStartX = e.clientX;
    dragStartBeat = state.currentBeat;
    dom.canvas.setPointerCapture(e.pointerId);
  });

  dom.canvas.addEventListener('pointermove', (e) => {
    if (!draggingCanvas || !state.score) return;
    const dx = e.clientX - dragStartX;
    const pxPerBeat = Math.max(40, renderer.metrics.pxPerBeat);
    const nextBeat = Math.max(0, Math.min(state.score.totalBeats, dragStartBeat - dx / pxPerBeat));
    state.currentBeat = nextBeat;
    state.lastBeat = nextBeat - 0.001;
    state.judgedIds.clear();
    renderer.resetFeedback();
    updateScrubberUI();
  });

  dom.canvas.addEventListener('pointerup', () => { draggingCanvas = false; });
  dom.canvas.addEventListener('pointercancel', () => { draggingCanvas = false; });

  // Global keyboard shortcuts (Space, R, Esc, Left/Right arrows)
  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (state.tapTestMode && state.playing) {
        handleUserTapTest(performance.now() / 1000);
      } else {
        togglePlay();
      }
    } else if (e.key === 'r' || e.key === 'R') {
      resetPlaybackState();
    } else if (e.key === 'Escape') {
      closeDrawer();
      closeSettings();
    } else if (e.key === 'ArrowRight' && state.score) {
      state.currentBeat = Math.min(state.score.totalBeats, state.currentBeat + 1);
      state.lastBeat = state.currentBeat - 0.001;
      updateScrubberUI();
    } else if (e.key === 'ArrowLeft' && state.score) {
      state.currentBeat = Math.max(0, state.currentBeat - 1);
      state.lastBeat = state.currentBeat - 0.001;
      updateScrubberUI();
    }
  });

  // Drag-and-drop .json anywhere onto the app
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dom.dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dom.dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    dom.dropOverlay.classList.add('hidden');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const text = await file.text();
    try {
      const parsed = JSON.parse(text);
      const { id, compiled } = library.importScoreJson(parsed);
      openScore(id);
      showToast(`Imported "${compiled.meta.title}"`);
    } catch (err) {
      showToast(`Import failed: ${err.message}`);
    }
  });
}

function setTapTestMode(enabled) {
  state.tapTestMode = enabled;
  dom.tapTestBadge.classList.toggle('hidden', !enabled);
  resetPlaybackState();
  if (enabled) {
    showToast('Tap Rhythm Test active — press Play & tap on the beat');
  }
}

/* ==========================================================================
   Boot Application & Register PWA Service Worker
   ========================================================================== */

async function boot() {
  // Apply saved preferences
  const prefs = library.getPrefs();
  renderer.setFingerColors(prefs.fingerColors);
  renderer.showFingerDigits = prefs.showFingerDigits;
  renderer.showSustainBars = prefs.showSustainBars;
  renderer.colorByFinger = prefs.colorByFinger;
  synth.enabled = prefs.guideAudio;
  synth.metronomeEnabled = prefs.metronome;
  state.tempoScale = prefs.tempoScale || 1.0;

  dom.optGuideAudio.checked = synth.enabled;
  dom.optMetronome.checked = synth.metronomeEnabled;
  dom.optFingerDigits.checked = renderer.showFingerDigits;
  dom.optSustainBars.checked = renderer.showSustainBars;
  dom.optColorByFinger.checked = renderer.colorByFinger;

  bindEvents();
  const items = await library.init();
  const initialId = (library.state.lastSongId && items.some(i => i.id === library.state.lastSongId))
    ? library.state.lastSongId
    : items[0]?.id;

  if (initialId) {
    await openScore(initialId);
  }
  renderLibraryDrawer();

  // Register Service Worker for offline tablet PWA support
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  requestAnimationFrame(animationLoop);
}

boot();
