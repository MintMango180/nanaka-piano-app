/**
 * Nanaka Piano — Main Single-Screen Application Controller (Phase 2).
 * Coordinates the Universal Score Engine, Zen Concert v4 Canvas Renderer,
 * Acoustic Upright Piano MicEngine + RhythmJudge, One-Hand Practice Filter,
 * Grouped Scores Library (with sort/filter/reorder), 5-Count Countdown,
 * Gentle Audio Preview, Scrubber, Tap Test, and End-of-Song Completion Card.
 */

import {
  ScoreRenderer,
  DEFAULT_FINGER_COLORS,
  darkenHex,
  relativeLuminance,
} from './renderer.js?v=15';
import { ScoreLibrary } from './library.js?v=15';
import { PianoSynth } from './synth.js?v=15';
import { MicEngine } from './micEngine.js?v=15';
import { RhythmJudge, getHandChordGroups, pickWorseQuality } from './rhythmJudge.js?v=15';

function getDefaultOffsetMs() {
  return /Android/i.test(navigator.userAgent || '') ? 120 : 40;
}

const dom = {
  songTitle: document.getElementById('songTitle'),
  songMeta: document.getElementById('songMeta'),
  hudJudge: document.getElementById('hudJudge'),
  hudHands: document.getElementById('hudHands'),
  hudSlotLh: document.getElementById('hudSlotLh'),
  hudSlotRh: document.getElementById('hudSlotRh'),
  hudHandSep: document.getElementById('hudHandSep'),
  hudJudgeLh: document.getElementById('hudJudgeLh'),
  hudJudgeRh: document.getElementById('hudJudgeRh'),
  hudCombo: document.getElementById('hudCombo'),
  micBtn: document.getElementById('micBtn'),
  micBtnLabel: document.getElementById('micBtnLabel'),
  micHeaderDot: document.getElementById('micHeaderDot'),
  playBtn: document.getElementById('playBtn'),
  playBtnIcon: document.getElementById('playBtnIcon'),
  playBtnLabel: document.getElementById('playBtnLabel'),
  restartBtn: document.getElementById('restartBtn'),
  tempoPillBtn: document.getElementById('tempoPillBtn'),
  loopDot: document.getElementById('loopDot'),

  stage: document.getElementById('stage'),
  canvas: document.getElementById('scoreCanvas'),
  tapTestBadge: document.getElementById('tapTestBadge'),
  exitTapTestBtn: document.getElementById('exitTapTestBtn'),
  dropOverlay: document.getElementById('dropOverlay'),

  completeOverlay: document.getElementById('completeOverlay'),
  closeCompleteBtn: document.getElementById('closeCompleteBtn'),
  completeHeadline: document.getElementById('completeHeadline'),
  completeSongName: document.getElementById('completeSongName'),
  completeStats: document.getElementById('completeStats'),
  completeBreakdown: document.getElementById('completeBreakdown'),
  completeHandBreakdown: document.getElementById('completeHandBreakdown'),
  statHandLh: document.getElementById('statHandLh'),
  statHandRh: document.getElementById('statHandRh'),
  statAccuracy: document.getElementById('statAccuracy'),
  statMaxCombo: document.getElementById('statMaxCombo'),
  statPerfect: document.getElementById('statPerfect'),
  statGood: document.getElementById('statGood'),
  statMiss: document.getElementById('statMiss'),
  completeReplayBtn: document.getElementById('completeReplayBtn'),
  completeNextBtn: document.getElementById('completeNextBtn'),
  completeNextMain: document.getElementById('completeNextMain'),
  completeNextSub: document.getElementById('completeNextSub'),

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
  filterChips: document.getElementById('filterChips'),
  sortSelect: document.getElementById('sortSelect'),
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
  tempoMinusBtn: document.getElementById('tempoMinusBtn'),
  tempoPlusBtn: document.getElementById('tempoPlusBtn'),
  tempoResetBtn: document.getElementById('tempoResetBtn'),
  handModeGroup: document.getElementById('handModeGroup'),
  countInGroup: document.getElementById('countInGroup'),
  scoreSizeGroup: document.getElementById('scoreSizeGroup'),

  micCalibrateBtn: document.getElementById('micCalibrateBtn'),
  micMonitorText: document.getElementById('micMonitorText'),
  micMonitorNote: document.getElementById('micMonitorNote'),
  micMeterFill: document.getElementById('micMeterFill'),
  micSensSlider: document.getElementById('micSensSlider'),
  micSensVal: document.getElementById('micSensVal'),
  micOffsetSlider: document.getElementById('micOffsetSlider'),
  micOffsetVal: document.getElementById('micOffsetVal'),
  micOffsetResetBtn: document.getElementById('micOffsetResetBtn'),
  micSyncBtn: document.getElementById('micSyncBtn'),
  micSyncBox: document.getElementById('micSyncBox'),
  micSyncText: document.getElementById('micSyncText'),
  micSyncCount: document.getElementById('micSyncCount'),
  micSyncCursor: document.getElementById('micSyncCursor'),
  strictnessGroup: document.getElementById('strictnessGroup'),

  loopStartSelect: document.getElementById('loopStartSelect'),
  loopEndSelect: document.getElementById('loopEndSelect'),
  loopApplyBtn: document.getElementById('loopApplyBtn'),
  loopClearBtn: document.getElementById('loopClearBtn'),
  optGuideAudio: document.getElementById('optGuideAudio'),
  optMetronome: document.getElementById('optMetronome'),
  optFingerDigits: document.getElementById('optFingerDigits'),
  optSustainBars: document.getElementById('optSustainBars'),
  optColorByFinger: document.getElementById('optColorByFinger'),
  optMirrorLhColors: document.getElementById('optMirrorLhColors'),
  optTapTest: document.getElementById('optTapTest'),
  fingerSwatches: document.getElementById('fingerSwatches'),
  resetColorsBtn: document.getElementById('resetColorsBtn'),
  toast: document.getElementById('toast'),
};

const renderer = new ScoreRenderer(dom.canvas);
const library = new ScoreLibrary();
const synth = new PianoSynth();
const mic = new MicEngine();
const judge = new RhythmJudge();

const state = {
  activeSongId: null,
  score: null,
  playing: false,
  currentBeat: 0,
  lastBeat: -0.001,
  playOriginBeat: 0,
  countInBeats: 5,
  tempoScale: 1.0,
  handMode: 'both',        // 'both' | 'rh' | 'lh'
  loopRange: null,         // { startMeasureIdx, endMeasureIdx, startBeat, endBeat }
  tapTestMode: false,
  micActive: false,
  guideAudioBeforeMic: null,
  previewCombo: 0,
  previewTriggeredIds: new Set(),
  lastPulseKey: null,
  lastCountInNum: null,
  expandedToolId: null,
  swapFingerSelection: null,
  dragScoreId: null,
  nextInGroup: null,
  toastTimer: null,
  syncSession: null,       // Active 4-beat latency sync calibration state
};

/* ==========================================================================
   Toast & Fixed Per-Hand Judgment HUD Helpers
   ========================================================================== */

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.remove('hidden');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.classList.add('hidden');
  }, 2500);
}

function syncHandHudVisibility() {
  const showLh = state.handMode === 'both' || state.handMode === 'lh';
  const showRh = state.handMode === 'both' || state.handMode === 'rh';
  dom.hudSlotLh.classList.toggle('hidden', !showLh);
  dom.hudSlotRh.classList.toggle('hidden', !showRh);
  dom.hudHandSep.classList.toggle('hidden', !(showLh && showRh));
}

function setHudStatus(stateKey, text, comboVal = 0) {
  dom.hudHands.classList.add('hidden');
  dom.hudJudge.classList.remove('hidden');
  dom.hudJudge.dataset.state = stateKey;
  dom.hudJudge.textContent = text;
  dom.hudJudge.classList.remove('pop');
  if (stateKey !== 'idle') {
    void dom.hudJudge.offsetWidth;
    dom.hudJudge.classList.add('pop');
  }
  dom.hudCombo.textContent = comboVal > 0 ? `${comboVal} COMBO` : '—';
}

function showPerHandHud(comboVal = 0, { clearValues = false } = {}) {
  syncHandHudVisibility();
  dom.hudJudge.classList.add('hidden');
  dom.hudHands.classList.remove('hidden');
  if (clearValues) {
    dom.hudJudgeLh.dataset.state = 'idle';
    dom.hudJudgeLh.textContent = '—';
    dom.hudJudgeRh.dataset.state = 'idle';
    dom.hudJudgeRh.textContent = '—';
  }
  dom.hudCombo.textContent = comboVal > 0 ? `${comboVal} COMBO` : '—';
}

function setHandHud(hand, quality, comboVal = 0) {
  syncHandHudVisibility();
  dom.hudJudge.classList.add('hidden');
  dom.hudHands.classList.remove('hidden');

  const el = hand === 'lh' ? dom.hudJudgeLh : dom.hudJudgeRh;
  const label = quality === 'perfect' ? 'PERFECT' : (quality === 'good' ? 'GOOD' : 'MISS');
  el.dataset.state = quality;
  el.textContent = label;
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');

  dom.hudCombo.textContent = comboVal > 0 ? `${comboVal} COMBO` : '—';
}

function getStartOriginBeat() {
  return state.loopRange ? state.loopRange.startBeat : 0;
}

function hideCompletionCard() {
  dom.completeOverlay.classList.add('hidden');
}

function showCompletionCard() {
  if (!state.score) return;
  const isScoredMode = state.micActive || state.tapTestMode;
  const summary = judge.getSummary();

  dom.completeSongName.textContent = state.score.meta.title;
  if (isScoredMode && summary.total > 0) {
    dom.completeHeadline.textContent = summary.label;
    dom.statAccuracy.textContent = `${summary.accuracy}%`;
    dom.statMaxCombo.textContent = String(summary.maxCombo);
    dom.statPerfect.textContent = String(summary.perfect);
    dom.statGood.textContent = String(summary.good);
    dom.statMiss.textContent = String(summary.miss);
    dom.completeStats.classList.remove('hidden');
    dom.completeBreakdown.classList.remove('hidden');

    const { lh, rh } = summary.hands;
    if (state.handMode === 'both' && lh.total > 0 && rh.total > 0) {
      dom.statHandLh.innerHTML = `<strong>LH</strong> ${lh.perfect}P · ${lh.good}G · ${lh.miss}M`;
      dom.statHandRh.innerHTML = `<strong>RH</strong> ${rh.perfect}P · ${rh.good}G · ${rh.miss}M`;
      dom.completeHandBreakdown.classList.remove('hidden');
    } else {
      dom.completeHandBreakdown.classList.add('hidden');
    }
  } else {
    dom.completeHeadline.textContent = 'Score Complete';
    dom.completeStats.classList.add('hidden');
    dom.completeBreakdown.classList.add('hidden');
    dom.completeHandBreakdown.classList.add('hidden');
  }

  // Configure big "Next Song in Group" button
  state.nextInGroup = library.getNextScoreInGroup(state.activeSongId);
  const actionsWrap = dom.completeReplayBtn.parentElement;
  if (state.nextInGroup) {
    dom.completeNextBtn.classList.remove('hidden');
    actionsWrap.classList.remove('single-col');
    dom.completeNextMain.textContent = state.nextInGroup.item.title;
    dom.completeNextSub.textContent = state.nextInGroup.wrapped
      ? `First in ${state.nextInGroup.groupName}`
      : `Next in ${state.nextInGroup.groupName}`;
  } else {
    dom.completeNextBtn.classList.add('hidden');
    actionsWrap.classList.add('single-col');
  }

  dom.completeOverlay.classList.remove('hidden');
}

function resetPlaybackState(beat = null) {
  hideCompletionCard();
  const targetBeat = beat !== null ? beat : getStartOriginBeat();
  state.playOriginBeat = targetBeat;
  state.currentBeat = targetBeat;
  state.lastBeat = targetBeat - 0.001;
  state.previewCombo = 0;
  state.previewTriggeredIds.clear();
  state.lastPulseKey = null;
  state.lastCountInNum = null;
  judge.reset();
  mic.resetTriggers();
  renderer.resetFeedback();

  const idleText = state.micActive
    ? 'PLAY PIANO'
    : (state.tapTestMode ? 'TAP ON BEAT' : 'READY');
  setHudStatus('idle', idleText, 0);
  updateScrubberUI();
}

function startWithCountIn(targetBeat, { resetStats = true } = {}) {
  stopSyncCalibration();
  hideCompletionCard();
  const countIn = state.countInBeats;
  state.playOriginBeat = targetBeat;
  state.currentBeat = targetBeat - countIn;
  state.lastBeat = state.currentBeat - 0.001;
  state.previewTriggeredIds.clear();
  state.lastPulseKey = null;
  state.lastCountInNum = null;
  if (resetStats) {
    state.previewCombo = 0;
    judge.reset();
  } else {
    // Looping preserves combo/stats while re-opening notes in the loop window
    judge.resetLoopWindow();
  }
  mic.resetTriggers();
  renderer.resetFeedback();
  state.playing = true;
  updatePlayButton();

  const comboDisplay = (state.micActive || state.tapTestMode) ? judge.combo : state.previewCombo;
  if (countIn > 0) {
    state.lastCountInNum = countIn;
    setHudStatus('countin', String(countIn), comboDisplay);
    if (synth.playCountInClick(countIn === 1) && state.micActive) {
      mic.suppressFor(80);
    }
  } else {
    showPerHandHud(comboDisplay, { clearValues: true });
  }
  updateScrubberUI();
}

function handleRestart() {
  if (!state.score) return;
  const origin = getStartOriginBeat();
  if (state.playing) {
    synth.ensureContext();
    mic.resumeIfNeeded();
    startWithCountIn(origin, { resetStats: true });
  } else {
    resetPlaybackState(origin);
  }
}

/* ==========================================================================
   Microphone Toggle, Room Calibration & 4-Beat Piano Latency Sync
   ========================================================================== */

function syncMicButtonUI(liveNoteName = null) {
  const isBusy = mic.starting || (state.micActive && mic.calibrating);
  dom.micBtn.classList.toggle('active', state.micActive && !isBusy);
  dom.micBtn.classList.toggle('calibrating', isBusy);
  dom.micBtn.setAttribute('aria-pressed', state.micActive ? 'true' : 'false');
  if (dom.micHeaderDot) {
    dom.micHeaderDot.classList.toggle('hidden', !state.micActive);
  }

  if (mic.starting) {
    dom.micBtnLabel.textContent = 'Asking…';
    dom.micMonitorText.textContent = 'Waiting for microphone permission…';
    dom.micMonitorNote.textContent = '…';
  } else if (!state.micActive) {
    dom.micBtnLabel.textContent = 'Mic Off';
    dom.micMonitorText.textContent = 'Mic off — tap Mic button above to listen';
    dom.micMonitorNote.textContent = '—';
    dom.micMeterFill.style.width = '0%';
  } else if (mic.calibrating) {
    dom.micBtnLabel.textContent = 'Calib…';
    dom.micMonitorText.textContent = 'Calibrating quiet room noise…';
    dom.micMonitorNote.textContent = '…';
  } else {
    dom.micBtnLabel.textContent = liveNoteName ? `Live · ${liveNoteName}` : 'Live';
  }
}

async function toggleMic({ onReady = null } = {}) {
  if (mic.starting) return false;

  if (state.micActive) {
    stopSyncCalibration();
    mic.stop();
    state.micActive = false;
    if (state.guideAudioBeforeMic !== null) {
      synth.enabled = state.guideAudioBeforeMic;
      dom.optGuideAudio.checked = synth.enabled;
      state.guideAudioBeforeMic = null;
    }
    syncMicButtonUI();
    resetPlaybackState();
    showToast('Mic off · Preview mode');
    return false;
  }

  // Immediate synchronous feedback on frame 1 so Xiaomi/iPad users see tap registered
  dom.micBtn.classList.add('calibrating');
  dom.micBtnLabel.textContent = 'Asking…';
  showToast('Requesting microphone access…');

  try {
    synth.ensureContext();
    await mic.start();
    state.micActive = true;

    if (state.tapTestMode) {
      state.tapTestMode = false;
      dom.optTapTest.checked = false;
      dom.tapTestBadge.classList.add('hidden');
    }

    // Auto-mute Guide Piano Sound to prevent speaker->mic feedback loop
    if (synth.enabled) {
      state.guideAudioBeforeMic = true;
      synth.enabled = false;
      dom.optGuideAudio.checked = false;
    } else {
      state.guideAudioBeforeMic = false;
    }

    syncMicButtonUI();
    showToast('Calibrating room noise… stay quiet for 1 sec');

    mic.startCalibration(850, () => {
      syncMicButtonUI();
      if (typeof onReady === 'function') {
        onReady();
      } else {
        showToast('Mic ready · Strike any key to see Live note');
      }
      if (!state.playing) setHudStatus('idle', 'PLAY PIANO', 0);
    });
    syncMicButtonUI();
    return true;
  } catch (err) {
    console.error('Mic error:', err);
    state.micActive = false;
    dom.micBtn.classList.remove('calibrating', 'active');
    syncMicButtonUI();
    showToast(err?.message || 'Could not access microphone');
    return false;
  }
}

function triggerManualCalibration() {
  stopSyncCalibration();
  if (!state.micActive) {
    toggleMic();
    return;
  }
  mic.startCalibration(850, () => {
    syncMicButtonUI();
    showToast('Room noise calibrated');
  });
  syncMicButtonUI();
  showToast('Calibrating room noise…');
}

function stopSyncCalibration() {
  if (!state.syncSession) return;
  state.syncSession = null;
  mic.setSyncMode(false);
  dom.micSyncBox.classList.add('hidden');
  dom.micSyncBtn.textContent = 'Sync';
  dom.micSyncBtn.classList.add('accent');
  dom.micSyncCursor.classList.remove('flash');
}

function beginSyncBeats() {
  if (!state.micActive || mic.calibrating) return;
  if (state.playing) {
    state.playing = false;
    updatePlayButton();
  }
  synth.ensureContext();
  mic.resumeIfNeeded();
  mic.setSyncMode(true);

  const periodMs = 820; // ~73 BPM steady visual + high-band click
  const now = performance.now();
  const startMs = now + 450;
  // 2 lead-in beats (indices 0, 1) + 4 measured beats (indices 2, 3, 4, 5)
  const beatTimes = Array.from({ length: 6 }, (_, i) => startMs + i * periodMs);

  state.syncSession = {
    periodMs,
    beatTimes,
    lastClickedIdx: -1,
    capturedByBeat: new Map(), // beatIdx (2..5) -> rawOffsetMs
    flashUntilMs: 0,
  };

  dom.micSyncBox.classList.remove('hidden');
  dom.micSyncText.textContent = 'Listen to 2 clicks, then strike any key on the line…';
  dom.micSyncCount.textContent = '0/4';
  dom.micSyncBtn.textContent = 'Stop';
  dom.micSyncBtn.classList.remove('accent');
}

function toggleSyncCalibration() {
  if (state.syncSession) {
    stopSyncCalibration();
    showToast('Sync canceled');
    return;
  }
  if (!state.micActive) {
    toggleMic({ onReady: () => beginSyncBeats() });
    return;
  }
  if (mic.calibrating) {
    showToast('Wait 1 sec for room calibration to finish…');
    return;
  }
  beginSyncBeats();
}

function stepSyncCalibration(nowMs) {
  const s = state.syncSession;
  if (!s) return;

  // Trigger high-band soft clicks exactly on each scheduled beat
  for (let i = s.lastClickedIdx + 1; i < s.beatTimes.length; i++) {
    if (nowMs >= s.beatTimes[i]) {
      s.lastClickedIdx = i;
      const isLeadIn = i < 2;
      synth.playSyncClick(isLeadIn);
      if (isLeadIn) {
        dom.micSyncText.textContent = `Listen… (${i + 1}/2)`;
      } else {
        dom.micSyncText.textContent = 'Strike any piano key on the line!';
      }
    }
  }

  // Smooth visual dot sweeping right -> left onto the target line (22%)
  let nextIdx = s.beatTimes.findIndex(t => t >= nowMs);
  if (nextIdx === -1) nextIdx = s.beatTimes.length - 1;
  const distMs = s.beatTimes[nextIdx] - nowMs;
  const frac = distMs / s.periodMs; // 1.0 -> 0.0 as dot approaches target line
  const leftPct = Math.max(4, Math.min(98, 22 + frac * 76));
  dom.micSyncCursor.style.left = `${leftPct}%`;
  dom.micSyncCursor.classList.toggle('flash', nowMs < s.flashUntilMs);

  // Check for confirmed low-band piano strike
  const strike = mic.consumeSyncStrike();
  if (strike) {
    // Match against closest measured beat (indices 2..5) within [-180, +420] ms
    let bestBeat = -1;
    let bestErr = Infinity;
    for (let i = 2; i < s.beatTimes.length; i++) {
      if (s.capturedByBeat.has(i)) continue;
      const diff = strike.timeMs - s.beatTimes[i];
      if (diff >= -180 && diff <= 420 && Math.abs(diff) < Math.abs(bestErr)) {
        bestErr = diff;
        bestBeat = i;
      }
    }
    if (bestBeat !== -1) {
      s.capturedByBeat.set(bestBeat, bestErr);
      s.flashUntilMs = nowMs + 180;
      const n = s.capturedByBeat.size;
      dom.micSyncCount.textContent = `${n}/4`;
      dom.micSyncText.textContent = `Heard ${strike.noteName} (${bestErr >= 0 ? '+' : ''}${Math.round(bestErr)} ms)`;
    }
  }

  // Finish once all 4 beats captured OR 480ms after the last beat
  const endDeadline = s.beatTimes[s.beatTimes.length - 1] + 480;
  if (s.capturedByBeat.size >= 4 || nowMs >= endDeadline) {
    const samples = [...s.capturedByBeat.values()].sort((a, b) => a - b);
    stopSyncCalibration();
    if (samples.length >= 2) {
      const mid = Math.floor(samples.length / 2);
      const median = samples.length % 2 === 1
        ? samples[mid]
        : (samples[mid - 1] + samples[mid]) * 0.5;
      const rounded = Math.max(-100, Math.min(350, Math.round(median / 5) * 5));
      judge.configure({ offsetMs: rounded });
      library.updatePrefs({ micOffsetMs: rounded });
      syncMicSettingsUI();
      showToast(`Synced! Timing Offset set to ${rounded >= 0 ? '+' : ''}${rounded} ms`);
    } else {
      showToast('Could not hear 4 piano strikes — play firmer and retry Sync');
    }
  }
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
  if (state.handMode === 'rh') parts.push('RH Only');
  if (state.handMode === 'lh') parts.push('LH Only');
  dom.songMeta.textContent = parts.join(' · ');
  updateTempoUI();
}

function updateTempoUI() {
  const pct = Math.round(state.tempoScale * 100);
  dom.tempoSlider.value = String(pct);
  const activeM = state.score?.getMeasureAtBeat(Math.max(0, state.currentBeat));
  const baseBpm = activeM?.bpm || state.score?.meta.bpm || 80;
  const effBpm = Math.round(baseBpm * state.tempoScale);
  dom.tempoDetail.textContent = `${pct}% · ${effBpm} BPM`;
}

function syncSegmentedButtons() {
  dom.handModeGroup.querySelectorAll('.seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.hand === state.handMode);
  });
  dom.countInGroup.querySelectorAll('.seg-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.dataset.countin) === state.countInBeats);
  });
  dom.scoreSizeGroup.querySelectorAll('.seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.size === renderer.scoreSize);
  });
  dom.strictnessGroup.querySelectorAll('.seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.strict === judge.strictness);
  });
}

function syncMicSettingsUI() {
  const sensPct = Math.round(mic.sensitivity01 * 100);
  dom.micSensSlider.value = String(sensPct);
  dom.micSensVal.textContent = `${sensPct}%`;

  const off = Math.round(judge.offsetMs);
  dom.micOffsetSlider.value = String(off);
  dom.micOffsetVal.textContent = `${off >= 0 ? '+' : ''}${off} ms`;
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
  dom.loopApplyBtn.classList.toggle('loop-on', hasLoop);
  dom.loopApplyBtn.textContent = hasLoop ? 'On' : 'Set';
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
  const clampedB = Math.max(
    0,
    Math.min(totalB, state.currentBeat < state.playOriginBeat ? state.playOriginBeat : state.currentBeat)
  );
  const pct = (clampedB / totalB) * 100;

  dom.scrubberFill.style.width = `${pct}%`;
  dom.scrubberThumb.style.left = `${pct}%`;
  dom.scrubberTrack.setAttribute('aria-valuenow', String(Math.round(pct)));

  const m = state.score.getMeasureAtBeat(clampedB);
  const lastNum = state.score.measures[state.score.measures.length - 1]?.number ?? 1;
  dom.measureReadout.textContent = m?.pickup ? `Pickup / ${lastNum}` : `Bar ${m?.number ?? 1} / ${lastNum}`;

  const activeBaseBpm = m?.bpm || state.score.meta.bpm || 80;
  if (activeBaseBpm !== state.lastDisplayBpm) {
    state.lastDisplayBpm = activeBaseBpm;
    updateTempoUI();
  }

  const curSec = state.score.beatToSec(clampedB, state.tempoScale);
  const totSec = state.score.beatToSec(totalB, state.tempoScale);
  dom.timeReadout.textContent = `${formatSec(curSec)} / ${formatSec(totSec)}`;
}

/* ==========================================================================
   Playback, Count-In, Live Mic Judge, Auto-Preview & Tap Test Engine
   ========================================================================== */

function togglePlay() {
  if (!state.score) return;
  stopSyncCalibration();
  synth.ensureContext();
  mic.resumeIfNeeded();
  hideCompletionCard();

  if (!state.playing) {
    const startOrigin = getStartOriginBeat();
    const endLimit = state.loopRange ? state.loopRange.endBeat : state.score.totalBeats;

    if (state.currentBeat >= endLimit - 0.05 || Math.abs(state.currentBeat - startOrigin) < 0.05) {
      startWithCountIn(startOrigin, { resetStats: true });
      return;
    }

    state.playing = true;
    updatePlayButton();
    const comboDisplay = (state.micActive || state.tapTestMode) ? judge.combo : state.previewCombo;
    showPerHandHud(comboDisplay);
  } else {
    state.playing = false;
    updatePlayButton();
  }
}

function handleUserTapTest(nowSec) {
  if (!state.score || !state.playing) return;
  if (state.currentBeat < state.playOriginBeat - 0.25) return;

  const activeM = state.score.getMeasureAtBeat(Math.max(0, state.currentBeat));
  const bpm = (activeM?.bpm || 80) * state.tempoScale;
  const beatPerSec = bpm / 60;

  const { perfectMs, goodMs } = judge.getWindowsMs(null);
  const perfectBeats = (perfectMs / 1000) * beatPerSec;
  const goodBeats = (goodMs / 1000) * beatPerSec;

  const groups = getHandChordGroups(state.score);
  let bestDelta = Infinity;
  let targetBeat = null;

  for (const g of groups) {
    if (g.startBeat < state.playOriginBeat - 1e-4) continue;
    if (!judge.isHandActive(g.hand)) continue;
    if (judge.resolvedGroups.has(g.id)) continue;
    const delta = Math.abs(g.startBeat - state.currentBeat);
    if (delta <= goodBeats && delta < bestDelta) {
      bestDelta = delta;
      targetBeat = g.startBeat;
    }
  }

  if (targetBeat === null) return;

  const matchedGroups = groups.filter(
    g => g.startBeat >= state.playOriginBeat - 1e-4
      && judge.isHandActive(g.hand)
      && !judge.resolvedGroups.has(g.id)
      && Math.abs(g.startBeat - targetBeat) <= 0.01
  );
  const quality = bestDelta <= perfectBeats ? 'perfect' : 'good';

  for (const g of matchedGroups) {
    judge.recordManualGroupOutcome(g, quality);
    for (const n of g.notes) {
      renderer.triggerHit(n, nowSec, quality);
      const holdSec = Math.max(0.18, (n.holdDurBeats * 60) / bpm);
      synth.playNote(n.midi, holdSec, 0.72);
    }
    setHandHud(g.hand, quality, judge.combo);
  }
  synth.playHitTick();
}

let lastFrameTs = performance.now();

function animationLoop(ts) {
  const rawDt = (ts - lastFrameTs) / 1000;
  const dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(0.05, rawDt)) : 0.016;
  lastFrameTs = ts;
  const nowSec = ts / 1000;
  const nowMs = performance.now();

  try {
    if (!Number.isFinite(state.currentBeat)) state.currentBeat = 0;

    // Sample microphone every frame when active (updates top-bar Live · C4 pill, Settings monitor, & Sync)
    if (state.micActive) {
      const telemetry = mic.sample(nowMs);
      const heardName = telemetry.monitorNote?.name || null;
      if (!telemetry.calibrating) {
        syncMicButtonUI(heardName);
      }
      if (state.syncSession) {
        stepSyncCalibration(nowMs);
      }
      const popoverOpen = !dom.settingsPopover.classList.contains('hidden');
      if (popoverOpen) {
        dom.micMeterFill.style.width = `${Math.round(telemetry.level01 * 100)}%`;
        if (telemetry.calibrating) {
          dom.micMonitorText.textContent = 'Calibrating quiet room noise…';
          dom.micMonitorNote.textContent = '…';
        } else if (heardName) {
          dom.micMonitorText.textContent = 'Listening · Piano heard';
          dom.micMonitorNote.textContent = heardName;
        } else {
          dom.micMonitorText.textContent = 'Listening · Quiet (play a key)';
          dom.micMonitorNote.textContent = '—';
        }
      }
    }

    if (state.score && state.playing) {
      state.lastBeat = state.currentBeat;
      if (state.currentBeat < state.playOriginBeat) {
        const originM = state.score.getMeasureAtBeat(Math.max(0, state.playOriginBeat));
        const originBpm = originM?.bpm || state.score.meta.bpm || 80;
        const nextBeat = state.currentBeat + (dt * originBpm * state.tempoScale) / 60;
        if (nextBeat > state.playOriginBeat) {
          const dtBefore = ((state.playOriginBeat - state.currentBeat) * 60) / (originBpm * state.tempoScale);
          const dtAfter = Math.max(0, dt - dtBefore);
          const originSec = state.score.beatToSecUnclamped(state.playOriginBeat, 1);
          state.currentBeat = state.score.secToBeatUnclamped(originSec + dtAfter * state.tempoScale, 1);
        } else {
          state.currentBeat = nextBeat;
        }
      } else {
        const curSongSec = state.score.beatToSecUnclamped(state.currentBeat, 1);
        state.currentBeat = state.score.secToBeatUnclamped(curSongSec + dt * state.tempoScale, 1);
      }

      const tempoMeasureBeat = Math.max(0, Math.max(state.currentBeat, state.playOriginBeat));
      const m = state.score.getMeasureAtBeat(tempoMeasureBeat);
      const activeBaseBpm = m?.bpm || state.score.meta.bpm || 80;
      if (activeBaseBpm !== state.lastDisplayBpm) {
        state.lastDisplayBpm = activeBaseBpm;
        updateTempoUI();
      }
      const effectiveBpm = activeBaseBpm * state.tempoScale;

      const inCountIn = state.currentBeat < state.playOriginBeat;

      if (inCountIn) {
        const remaining = Math.min(state.countInBeats, Math.ceil(state.playOriginBeat - state.currentBeat));
        if (remaining >= 1 && remaining !== state.lastCountInNum) {
          state.lastCountInNum = remaining;
          const comboVal = (state.micActive || state.tapTestMode) ? judge.combo : state.previewCombo;
          setHudStatus('countin', String(remaining), comboVal);
          if (synth.playCountInClick(remaining === 1) && state.micActive) {
            mic.suppressFor(80);
          }
        }
      } else {
        if (state.lastCountInNum !== null) {
          state.lastCountInNum = null;
          if (state.micActive) mic.resetTriggers();
          const comboVal = (state.micActive || state.tapTestMode) ? judge.combo : state.previewCombo;
          showPerHandHud(comboVal, { clearValues: true });
        }

        // High-band gentle metronome clicks (no long mic blindfold during live playing!)
        if (synth.metronomeEnabled && m) {
          const pulseUnit = m.timeSig.pulseBeats || 1;
          const localPulse = Math.floor((state.currentBeat - m.startBeat + 1e-4) / pulseUnit);
          const key = `${m.index}:${localPulse}`;
          if (key !== state.lastPulseKey) {
            state.lastPulseKey = key;
            synth.playMetronomeClick(localPulse === 0);
          }
        }

        if (state.micActive) {
          // === LIVE ACOUSTIC PIANO PER-HAND MICROPHONE JUDGMENT ===
          const { handEvents } = judge.evaluateMicFrame({
            score: state.score,
            currentBeat: state.currentBeat,
            playOriginBeat: state.playOriginBeat,
            effectiveBpm,
            checkPitchFn: (midi, opts) => mic.checkTargetPitch(midi, opts, nowMs),
            onPitchMatched: (midi) => mic.notifyMidiMatched(midi, nowMs),
          });

          if (handEvents.length > 0) {
            const frameByHand = { lh: null, rh: null };
            for (const ev of handEvents) {
              frameByHand[ev.hand] = pickWorseQuality(frameByHand[ev.hand], ev.quality);
              if (ev.quality === 'miss') {
                for (const missedNote of ev.missedNotes) {
                  renderer.triggerMiss(missedNote, nowSec);
                }
              } else {
                // Perfect fires crisp 波紋 + click snap; Good stays calm without ripple
                for (const n of ev.notes) {
                  renderer.triggerHit(n, nowSec, ev.quality);
                }
              }
            }
            if (frameByHand.lh) setHandHud('lh', frameByHand.lh, judge.combo);
            if (frameByHand.rh) setHandHud('rh', frameByHand.rh, judge.combo);
          }
        } else if (state.tapTestMode) {
          // === TAP RHYTHM TEST MODE (PER-HAND) ===
          const { goodMs } = judge.getWindowsMs(null);
          const missLagBeats = ((goodMs + 25) / 1000) * (effectiveBpm / 60);
          const missedHands = new Set();
          for (const g of getHandChordGroups(state.score)) {
            if (g.startBeat < state.playOriginBeat - 1e-4) continue;
            if (!judge.isHandActive(g.hand)) continue;
            if (!judge.resolvedGroups.has(g.id) && state.currentBeat > g.startBeat + missLagBeats) {
              judge.recordManualGroupOutcome(g, 'miss');
              for (const n of g.notes) renderer.triggerMiss(n, nowSec);
              missedHands.add(g.hand);
            }
          }
          for (const h of missedHands) {
            setHandHud(h, 'miss', 0);
          }
        } else {
          // === AUTO-PREVIEW MODE (Gentle Guide Piano + Crisp 波紋) ===
          const hitHands = new Set();
          for (const n of state.score.attackNotes) {
            if (n.startBeat < state.playOriginBeat - 1e-4) continue;
            const crossed = (state.lastBeat < state.playOriginBeat && n.startBeat >= state.playOriginBeat && n.startBeat <= state.currentBeat)
              || (n.startBeat > state.lastBeat && n.startBeat <= state.currentBeat);
            if (crossed && !state.previewTriggeredIds.has(n.id)) {
              state.previewTriggeredIds.add(n.id);
              const isActiveHand = state.handMode === 'both' || n.hand === state.handMode;
              const baseHoldSec = n.holdDurSec ?? ((n.holdDurBeats * 60) / activeBaseBpm);
              const holdSec = Math.max(0.2, baseHoldSec / Math.max(0.25, state.tempoScale));
              const vel = isActiveHand ? (n.hand === 'rh' ? 0.74 : 0.56) : 0.24;
              synth.playNote(n.midi, holdSec, vel);
              if (isActiveHand) {
                renderer.triggerHit(n, nowSec, 'perfect');
                hitHands.add(n.hand === 'lh' ? 'lh' : 'rh');
              }
            }
          }
          if (hitHands.size > 0) {
            state.previewCombo += hitHands.size;
            for (const h of hitHands) {
              setHandHud(h, 'perfect', state.previewCombo);
            }
          }
        }
      }

      // Handle A–B loop wrap-around (with full count-in!) or end-of-song completion card
      const endReached = state.score.beatToSecUnclamped(state.currentBeat, 1) >= state.score.totalSec + 0.55;
      if (state.loopRange && state.currentBeat >= state.loopRange.endBeat) {
        startWithCountIn(state.loopRange.startBeat, { resetStats: false });
      } else if (!state.loopRange && endReached) {
        // Flush any trailing unjudged hand-chord groups cleanly as misses
        if (state.micActive || state.tapTestMode) {
          const flushed = judge.flushRemainingAsMiss(state.score, state.playOriginBeat);
          for (const ev of flushed) {
            for (const missedNote of ev.missedNotes) {
              renderer.triggerMiss(missedNote, nowSec);
            }
          }
        }
        state.currentBeat = state.score.totalBeats;
        state.playing = false;
        updatePlayButton();
        setHudStatus('idle', 'COMPLETE', (state.micActive || state.tapTestMode) ? judge.maxCombo : state.previewCombo);
        showCompletionCard();
      }

      updateScrubberUI();
    }

    renderer.render(state.score, state.currentBeat, nowSec, dt, {
      loopRange: state.loopRange,
      countInBeats: state.countInBeats,
      playOriginBeat: state.playOriginBeat,
      handMode: state.handMode,
      tempoScale: state.tempoScale,
    });
  } catch (err) {
    console.error('Animation loop error:', err);
  } finally {
    requestAnimationFrame(animationLoop);
  }
}

/* ==========================================================================
   Slide-Over Grouped Scores Library UI (Sort, Filter & Reordering)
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
  syncSegmentedButtons();
  syncMicSettingsUI();
  syncMicButtonUI();
  renderFingerSwatches();
}

function closeSettings() {
  stopSyncCalibration();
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

function syncLibraryControlsUI() {
  const curFilter = library.getFilterBy();
  dom.filterChips.querySelectorAll('.chip-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === curFilter);
  });
  dom.sortSelect.value = library.getSortBy();
}

function renderLibraryDrawer() {
  syncLibraryControlsUI();
  const query = dom.searchInput.value || '';
  const { favorites, groups, totalCount } = library.getGroupedCatalog(query);
  const allGroups = library.getAllGroupNames();
  renderImportGroupOptions();

  const frag = document.createDocumentFragment();

  if (favorites.length > 0) {
    frag.appendChild(buildGroupElement('★ Favorites', favorites, {
      isFavorites: true,
      collapsed: false,
      allGroups,
      groupIndex: -1,
      groupCount: groups.length,
    }));
  }

  groups.forEach((grp, idx) => {
    frag.appendChild(buildGroupElement(grp.name, grp.items, {
      isFavorites: false,
      collapsed: grp.collapsed,
      allGroups,
      groupIndex: idx,
      groupCount: groups.length,
    }));
  });

  if (totalCount === 0) {
    const empty = document.createElement('div');
    empty.style.cssText = 'text-align:center;font-size:12px;color:#9EA39A;padding:24px 8px;';
    empty.textContent = 'No scores match this search or filter.';
    frag.appendChild(empty);
  }

  dom.libraryList.innerHTML = '';
  dom.libraryList.appendChild(frag);
}

function buildGroupElement(title, items, { isFavorites, collapsed, allGroups, groupIndex, groupCount }) {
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
    if (groupIndex > 0) {
      const upGrpBtn = document.createElement('button');
      upGrpBtn.type = 'button';
      upGrpBtn.className = 'group-mini-btn';
      upGrpBtn.textContent = '↑';
      upGrpBtn.title = 'Move group up';
      upGrpBtn.addEventListener('click', () => {
        library.moveGroupOrder(title, -1);
        renderLibraryDrawer();
      });
      actions.appendChild(upGrpBtn);
    }

    if (groupIndex >= 0 && groupIndex < groupCount - 1) {
      const dnGrpBtn = document.createElement('button');
      dnGrpBtn.type = 'button';
      dnGrpBtn.className = 'group-mini-btn';
      dnGrpBtn.textContent = '↓';
      dnGrpBtn.title = 'Move group down';
      dnGrpBtn.addEventListener('click', () => {
        library.moveGroupOrder(title, 1);
        renderLibraryDrawer();
      });
      actions.appendChild(dnGrpBtn);
    }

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

    items.forEach((item, itemIdx) => {
      const isActive = item.id === state.activeSongId;
      const card = document.createElement('div');
      card.className = `song-card${isActive ? ' active' : ''}`;

      if (!isFavorites) {
        card.draggable = true;
        card.addEventListener('dragstart', (e) => {
          state.dragScoreId = item.id;
          card.classList.add('dragging');
          e.dataTransfer?.setData('text/plain', item.id);
        });
        card.addEventListener('dragend', () => {
          state.dragScoreId = null;
          card.classList.remove('dragging');
          dom.libraryList.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
        });
        card.addEventListener('dragover', (e) => {
          if (!state.dragScoreId || state.dragScoreId === item.id) return;
          e.preventDefault();
          card.classList.add('drag-over');
        });
        card.addEventListener('dragleave', () => {
          card.classList.remove('drag-over');
        });
        card.addEventListener('drop', (e) => {
          if (!state.dragScoreId || state.dragScoreId === item.id) return;
          e.preventDefault();
          e.stopPropagation();
          card.classList.remove('drag-over');
          library.reorderScoreBefore(state.dragScoreId, item.id, title);
          state.dragScoreId = null;
          renderLibraryDrawer();
        });
      }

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
      moreBtn.title = 'Reorder or organize score';
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.expandedToolId = state.expandedToolId === item.id ? null : item.id;
        renderLibraryDrawer();
      });

      card.appendChild(mainBtn);
      card.appendChild(favBtn);
      card.appendChild(moreBtn);
      block.appendChild(card);

      if (!isFavorites && state.expandedToolId === item.id) {
        const tools = document.createElement('div');
        tools.className = 'song-card-tools';

        const reorderPair = document.createElement('div');
        reorderPair.className = 'reorder-pair';

        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'mini-btn';
        upBtn.textContent = '↑';
        upBtn.title = 'Move score up';
        upBtn.disabled = itemIdx === 0;
        upBtn.addEventListener('click', () => {
          library.moveScoreInGroup(item.id, -1);
          renderLibraryDrawer();
        });

        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'mini-btn';
        downBtn.textContent = '↓';
        downBtn.title = 'Move score down';
        downBtn.disabled = itemIdx === items.length - 1;
        downBtn.addEventListener('click', () => {
          library.moveScoreInGroup(item.id, 1);
          renderLibraryDrawer();
        });

        reorderPair.appendChild(upBtn);
        reorderPair.appendChild(downBtn);
        tools.appendChild(reorderPair);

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
    });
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
  const prefs = library.getPrefs();
  const colors = prefs.fingerColors;
  const mirrored = prefs.mirrorLhColors !== false;
  dom.fingerSwatches.innerHTML = '';

  for (let slot = 1; slot <= 5; slot++) {
    const info = colors[slot] || DEFAULT_FINGER_COLORS[slot];
    const dotText = relativeLuminance(info.hex) > 0.28 ? '#262925' : '#FFFFFF';
    const dotBorder = info.outline ? `2px solid ${darkenHex(info.hex, 0.56)}` : 'none';
    const lhFinger = mirrored ? (6 - slot) : slot;
    const mappingTag = mirrored ? `R${slot}·L${lhFinger}` : `R${slot}·L${slot}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `swatch-pill${state.swapFingerSelection === slot ? ' selected' : ''}`;
    btn.innerHTML = `
      <span class="swatch-dot" style="background:${info.hex};color:${dotText};border:${dotBorder}">${slot}</span>
      <span>${escapeHtml(info.label)}</span>
      <span class="swatch-sub">${mappingTag}</span>
    `;
    btn.addEventListener('click', () => {
      if (state.swapFingerSelection === null) {
        state.swapFingerSelection = slot;
      } else if (state.swapFingerSelection === slot) {
        state.swapFingerSelection = null;
      } else {
        const next = structuredClone(library.getPrefs().fingerColors);
        const tmp = next[state.swapFingerSelection];
        next[state.swapFingerSelection] = next[slot];
        next[slot] = tmp;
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

  dom.micBtn.addEventListener('click', toggleMic);
  dom.playBtn.addEventListener('click', togglePlay);
  dom.restartBtn.addEventListener('click', handleRestart);

  dom.tempoPillBtn.addEventListener('click', () => {
    if (dom.settingsPopover.classList.contains('hidden')) openSettings();
    else closeSettings();
  });

  // Completion card actions (Big Replay & Next Song in Group)
  dom.closeCompleteBtn.addEventListener('click', hideCompletionCard);
  dom.completeReplayBtn.addEventListener('click', () => {
    synth.ensureContext();
    startWithCountIn(getStartOriginBeat(), { resetStats: true });
  });
  dom.completeNextBtn.addEventListener('click', async () => {
    if (!state.nextInGroup) return;
    const nextItem = state.nextInGroup.item;
    hideCompletionCard();
    await openScore(nextItem.id);
    showToast(`Loaded "${nextItem.title}"`);
  });

  // Search, Filter Chips & Sort inside Drawer
  dom.searchInput.addEventListener('input', () => renderLibraryDrawer());

  dom.filterChips.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip-btn');
    if (!btn) return;
    library.setFilterBy(btn.dataset.filter);
    renderLibraryDrawer();
  });

  dom.sortSelect.addEventListener('change', () => {
    library.setSortBy(dom.sortSelect.value);
    renderLibraryDrawer();
  });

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

  // Front-page Tempo slider & +/- step controls
  const applyTempoPct = (pct) => {
    const clamped = Math.max(50, Math.min(125, Math.round(pct / 5) * 5));
    state.tempoScale = clamped / 100;
    library.updatePrefs({ tempoScale: state.tempoScale });
    updateTempoUI();
    updateScrubberUI();
  };

  dom.tempoSlider.addEventListener('input', () => {
    applyTempoPct(Number(dom.tempoSlider.value));
  });

  dom.tempoMinusBtn.addEventListener('click', () => {
    applyTempoPct(Math.round(state.tempoScale * 100) - 5);
  });

  dom.tempoPlusBtn.addEventListener('click', () => {
    applyTempoPct(Math.round(state.tempoScale * 100) + 5);
  });

  dom.tempoResetBtn.addEventListener('click', () => {
    applyTempoPct(100);
    showToast('Tempo reset to 100%');
  });

  dom.handModeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.handMode = btn.dataset.hand;
    judge.configure({ handMode: state.handMode });
    library.updatePrefs({ handMode: state.handMode });
    syncSegmentedButtons();
    syncHandHudVisibility();
    updateSongHeader();
    const labels = { both: 'Both hands active', rh: 'Right hand only', lh: 'Left hand only' };
    showToast(labels[state.handMode]);
  });

  dom.countInGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.countInBeats = Number(btn.dataset.countin);
    library.updatePrefs({ countInBeats: state.countInBeats });
    syncSegmentedButtons();
    showToast(state.countInBeats === 0 ? 'Count-in off' : `Count-in set to ${state.countInBeats} counts`);
  });

  dom.scoreSizeGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    renderer.scoreSize = btn.dataset.size;
    library.updatePrefs({ scoreSize: renderer.scoreSize });
    syncSegmentedButtons();
  });

  // Microphone settings
  dom.micCalibrateBtn.addEventListener('click', triggerManualCalibration);
  dom.micSyncBtn.addEventListener('click', toggleSyncCalibration);

  dom.micSensSlider.addEventListener('input', () => {
    const level01 = Number(dom.micSensSlider.value) / 100;
    mic.setSensitivity(level01);
    library.updatePrefs({ micSensitivity: level01 });
    syncMicSettingsUI();
  });

  dom.micOffsetSlider.addEventListener('input', () => {
    const off = Number(dom.micOffsetSlider.value);
    judge.configure({ offsetMs: off });
    library.updatePrefs({ micOffsetMs: off });
    syncMicSettingsUI();
  });

  dom.micOffsetResetBtn.addEventListener('click', () => {
    const defOff = getDefaultOffsetMs();
    judge.configure({ offsetMs: defOff });
    library.updatePrefs({ micOffsetMs: defOff });
    syncMicSettingsUI();
    showToast(`Timing Offset reset to +${defOff} ms`);
  });

  dom.strictnessGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    judge.configure({ strictness: btn.dataset.strict });
    library.updatePrefs({ micStrictness: btn.dataset.strict });
    syncSegmentedButtons();
  });

  const applyLoopFromSelectors = () => {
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
    if (state.playing) {
      startWithCountIn(mStart.startBeat, { resetStats: true });
    } else {
      resetPlaybackState(mStart.startBeat);
    }
    showToast(`Looping Bar ${mStart.number}–${mEnd.number}`);
  };

  dom.loopApplyBtn.addEventListener('click', () => {
    if (state.loopRange) {
      // One tap on "On" toggles loop off cleanly
      state.loopRange = null;
      state.playOriginBeat = 0;
      syncLoopIndicators();
      showToast('Loop off');
      return;
    }
    applyLoopFromSelectors();
  });

  dom.loopStartSelect.addEventListener('change', () => {
    if (state.loopRange) applyLoopFromSelectors();
  });
  dom.loopEndSelect.addEventListener('change', () => {
    if (state.loopRange) applyLoopFromSelectors();
  });

  dom.loopClearBtn.addEventListener('click', () => {
    state.loopRange = null;
    state.playOriginBeat = 0;
    syncLoopIndicators();
    showToast('Loop cleared');
  });

  dom.optGuideAudio.addEventListener('change', () => {
    synth.enabled = dom.optGuideAudio.checked;
    if (state.micActive && synth.enabled) {
      showToast('Tip: Use headphones so the mic only hears your piano');
    } else {
      library.updatePrefs({ guideAudio: synth.enabled });
    }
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

  dom.optMirrorLhColors.addEventListener('change', () => {
    renderer.mirrorLhColors = dom.optMirrorLhColors.checked;
    library.updatePrefs({ mirrorLhColors: renderer.mirrorLhColors });
    renderFingerSwatches();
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
    renderer.mirrorLhColors = true;
    dom.optMirrorLhColors.checked = true;
    library.updatePrefs({ fingerColors: fresh, mirrorLhColors: true });
    renderer.setFingerColors(fresh);
    state.swapFingerSelection = null;
    renderFingerSwatches();
    showToast('Finger colors reset');
  });

  // Scrubber pointer drag
  let scrubbing = false;
  const scrubToClientX = (clientX) => {
    if (!state.score) return;
    hideCompletionCard();
    const rect = dom.scrubberTrack.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const beat = frac * state.score.totalBeats;
    state.playOriginBeat = beat;
    state.currentBeat = beat;
    state.lastBeat = beat - 0.001;
    state.previewTriggeredIds.clear();
    judge.reset();
    mic.resetTriggers();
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

  // Canvas drag-to-scrub OR tap-to-judge (in Tap Rhythm Test mode)
  let draggingCanvas = false;
  let dragStartX = 0;
  let dragStartBeat = 0;

  dom.canvas.addEventListener('pointerdown', (e) => {
    if (state.tapTestMode && state.playing) {
      handleUserTapTest(performance.now() / 1000);
      return;
    }
    hideCompletionCard();
    draggingCanvas = true;
    dragStartX = e.clientX;
    dragStartBeat = Math.max(0, state.currentBeat);
    dom.canvas.setPointerCapture(e.pointerId);
  });

  dom.canvas.addEventListener('pointermove', (e) => {
    if (!draggingCanvas || !state.score) return;
    const dx = e.clientX - dragStartX;
    const pxPerBeat = Math.max(40, renderer.metrics.pxPerBeat);
    const nextBeat = Math.max(0, Math.min(state.score.totalBeats, dragStartBeat - dx / pxPerBeat));
    state.playOriginBeat = nextBeat;
    state.currentBeat = nextBeat;
    state.lastBeat = nextBeat - 0.001;
    state.previewTriggeredIds.clear();
    judge.reset();
    mic.resetTriggers();
    renderer.resetFeedback();
    updateScrubberUI();
  });

  dom.canvas.addEventListener('pointerup', () => { draggingCanvas = false; });
  dom.canvas.addEventListener('pointercancel', () => { draggingCanvas = false; });

  // Global keyboard shortcuts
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
      handleRestart();
    } else if (e.key === 'm' || e.key === 'M') {
      toggleMic();
    } else if (e.key === 'Escape') {
      closeDrawer();
      closeSettings();
      hideCompletionCard();
    } else if (e.key === 'ArrowRight' && state.score) {
      hideCompletionCard();
      const next = Math.min(state.score.totalBeats, Math.max(0, state.currentBeat) + 1);
      state.playOriginBeat = next;
      state.currentBeat = next;
      state.lastBeat = next - 0.001;
      updateScrubberUI();
    } else if (e.key === 'ArrowLeft' && state.score) {
      hideCompletionCard();
      const next = Math.max(0, state.currentBeat - 1);
      state.playOriginBeat = next;
      state.currentBeat = next;
      state.lastBeat = next - 0.001;
      updateScrubberUI();
    }
  });

  // Drag-and-drop external .json files anywhere onto the app
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    dom.dropOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dom.dropOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    dragDepth = 0;
    dom.dropOverlay.classList.add('hidden');
    const file = e.dataTransfer.files[0];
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

  // Recover canvas & frame timing after Android standalone PWA background/resume or rotation
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      lastFrameTs = performance.now();
      renderer.invalidateSize();
      mic.resumeIfNeeded();
    }
  });
  window.addEventListener('resize', () => {
    renderer.invalidateSize();
  });

  // Clean up mic stream on page hide (prevents stuck iPad audioSession)
  window.addEventListener('pagehide', () => {
    if (state.micActive) mic.stop();
  });
}

function setTapTestMode(enabled) {
  if (enabled && state.micActive) {
    toggleMic();
  }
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
  // Self-heal if an installed PWA ever loaded stale cached HTML against new v12 JS
  if (!dom.hudHands || !dom.micSyncBtn || !dom.tempoMinusBtn || !dom.optMirrorLhColors) {
    window.location.reload();
    return;
  }

  let prefs = library.getPrefs();
  const migrationPatch = {};

  // One-time migration to v12 colorblind-safe High Separation palette (outlines on 1/3/5 + LH L->R order)
  if (!prefs.fingerPaletteV12) {
    migrationPatch.fingerColors = structuredClone(DEFAULT_FINGER_COLORS);
    migrationPatch.mirrorLhColors = true;
    migrationPatch.fingerPaletteV12 = true;
  }

  // One-time migrations to v6 defaults (55% sensitivity, Normal timing window, Android +120ms offset)
  let initSens = prefs.micSensitivity ?? 0.55;
  let initStrict = prefs.micStrictness || 'normal';
  let initOffset = prefs.micOffsetMs;

  if (!prefs.micEngineV5 && initSens === 0.65) {
    initSens = 0.55;
    migrationPatch.micSensitivity = 0.55;
    migrationPatch.micEngineV5 = true;
  } else if (!prefs.micEngineV5) {
    migrationPatch.micEngineV5 = true;
  }

  if (!prefs.micEngineV6) {
    if (initStrict === 'easy') {
      initStrict = 'normal';
      migrationPatch.micStrictness = 'normal';
    }
    if (initOffset === null || initOffset === undefined || initOffset === 40) {
      initOffset = getDefaultOffsetMs();
      migrationPatch.micOffsetMs = initOffset;
    }
    migrationPatch.micEngineV6 = true;
  }
  if (initOffset === null || initOffset === undefined) {
    initOffset = getDefaultOffsetMs();
  }
  if (Object.keys(migrationPatch).length > 0) {
    prefs = library.updatePrefs(migrationPatch);
  }

  renderer.setFingerColors(prefs.fingerColors);
  renderer.mirrorLhColors = prefs.mirrorLhColors !== false;
  renderer.showFingerDigits = prefs.showFingerDigits;
  renderer.showSustainBars = prefs.showSustainBars;
  renderer.colorByFinger = prefs.colorByFinger;
  renderer.scoreSize = prefs.scoreSize || 'compact';

  synth.enabled = prefs.guideAudio;
  synth.metronomeEnabled = prefs.metronome;
  state.tempoScale = prefs.tempoScale || 1.0;
  state.countInBeats = prefs.countInBeats ?? 5;
  state.handMode = prefs.handMode || 'both';

  mic.setSensitivity(initSens);
  judge.configure({
    handMode: state.handMode,
    offsetMs: initOffset,
    strictness: initStrict,
  });

  dom.optGuideAudio.checked = synth.enabled;
  dom.optMetronome.checked = synth.metronomeEnabled;
  dom.optFingerDigits.checked = renderer.showFingerDigits;
  dom.optSustainBars.checked = renderer.showSustainBars;
  dom.optColorByFinger.checked = renderer.colorByFinger;
  dom.optMirrorLhColors.checked = renderer.mirrorLhColors;
  syncSegmentedButtons();
  syncHandHudVisibility();
  syncMicSettingsUI();
  syncMicButtonUI();

  bindEvents();
  const items = await library.init();
  const initialId = (library.state.lastSongId && items.some(i => i.id === library.state.lastSongId))
    ? library.state.lastSongId
    : items[0]?.id;

  if (initialId) {
    await openScore(initialId);
  }
  renderLibraryDrawer();

  if ('serviceWorker' in navigator) {
    let refreshing = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !refreshing && !state.playing && !state.micActive) {
        refreshing = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker.register('./sw.js?v=15')
      .then(reg => reg.update().catch(() => {}))
      .catch(() => {});
  }

  requestAnimationFrame(animationLoop);
}

boot();
