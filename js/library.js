/**
 * Organized Scores Library & Preferences Store for nanaka-piano-app.
 * Merges repository-hosted songs (songs/index.json) with user-imported custom JSON
 * scores, custom groups/folders, favorites, and colorblind-safe palette overrides.
 */

import { compileScore, normalizeScoreInput } from './scoreEngine.js';
import { DEFAULT_FINGER_COLORS } from './renderer.js';

const STORAGE_KEY = 'nanaka_piano_library_v1';

function createDefaultState() {
  return {
    customGroups: [],          // Extra user-created group names
    collapsedGroups: [],       // Group names currently collapsed in drawer
    favorites: [],             // Score IDs marked ★
    groupOverrides: {},        // scoreId -> groupName (lets user reorganize built-in songs too)
    userSongs: [],             // Array of { id, raw, addedAt }
    lastSongId: null,
    prefs: {
      fingerColors: structuredClone(DEFAULT_FINGER_COLORS),
      showFingerDigits: true,
      showSustainBars: true,
      colorByFinger: true,
      guideAudio: true,
      metronome: false,
      tempoScale: 1.0,
    },
  };
}

export class ScoreLibrary {
  constructor() {
    this.state = this.loadState();
    this.builtInCatalog = []; // [{ id, title, artist, group, difficulty, file, raw? }]
    this.rawCache = new Map(); // id -> raw JSON
  }

  loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      const base = createDefaultState();
      return {
        ...base,
        ...parsed,
        prefs: {
          ...base.prefs,
          ...(parsed.prefs || {}),
          fingerColors: {
            ...DEFAULT_FINGER_COLORS,
            ...(parsed.prefs?.fingerColors || {}),
          },
        },
      };
    } catch {
      return createDefaultState();
    }
  }

  saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch (err) {
      console.warn('Could not save library state:', err);
    }
  }

  async init() {
    try {
      const res = await fetch('./songs/index.json', { cache: 'no-cache' });
      if (res.ok) {
        const data = await res.json();
        this.builtInCatalog = Array.isArray(data.songs) ? data.songs : [];
      }
    } catch (err) {
      console.warn('Could not load songs/index.json:', err);
      this.builtInCatalog = [];
    }
    return this.getAllItems();
  }

  getPrefs() {
    return this.state.prefs;
  }

  updatePrefs(partial) {
    this.state.prefs = { ...this.state.prefs, ...partial };
    this.saveState();
    return this.state.prefs;
  }

  /**
   * Return unified metadata list for all built-in + user-imported scores.
   */
  getAllItems() {
    const builtIns = this.builtInCatalog.map(item => ({
      id: item.id,
      title: item.title,
      artist: item.artist || '',
      difficulty: item.difficulty || 'beginner',
      group: this.state.groupOverrides[item.id] || item.group || 'Library',
      isFavorite: this.state.favorites.includes(item.id),
      isCustom: false,
      file: item.file,
    }));

    const customs = this.state.userSongs.map(entry => {
      const meta = entry.raw?.meta || entry.raw || {};
      return {
        id: entry.id,
        title: meta.title || 'Untitled Score',
        artist: meta.artist || '',
        difficulty: meta.difficulty || 'beginner',
        group: this.state.groupOverrides[entry.id] || meta.group || 'Imported',
        isFavorite: this.state.favorites.includes(entry.id),
        isCustom: true,
        addedAt: entry.addedAt,
      };
    });

    return [...builtIns, ...customs];
  }

  /**
   * Return sorted unique list of all group names (from songs + user-created groups).
   */
  getAllGroupNames() {
    const names = new Set(this.state.customGroups);
    for (const item of this.getAllItems()) {
      if (item.group) names.add(item.group);
    }
    if (names.size === 0) names.add('Library');
    return Array.from(names);
  }

  /**
   * Return grouped structure for rendering in the Scores Library drawer.
   */
  getGroupedCatalog(searchQuery = '') {
    const q = searchQuery.trim().toLowerCase();
    const all = this.getAllItems().filter(item => {
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.artist.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.difficulty.toLowerCase().includes(q)
      );
    });

    const favorites = all.filter(item => item.isFavorite);
    const groupNames = this.getAllGroupNames();
    const groups = groupNames.map(name => ({
      name,
      collapsed: this.state.collapsedGroups.includes(name) && !q,
      items: all.filter(item => item.group === name),
      isCustomGroup: this.state.customGroups.includes(name),
    })).filter(g => !q || g.items.length > 0);

    return { favorites, groups, totalCount: all.length };
  }

  async loadCompiledScore(id) {
    let raw = this.rawCache.get(id);
    if (!raw) {
      const custom = this.state.userSongs.find(s => s.id === id);
      if (custom) {
        raw = custom.raw;
      } else {
        const builtIn = this.builtInCatalog.find(s => s.id === id);
        if (!builtIn) throw new Error(`Score not found: ${id}`);
        const res = await fetch(`./songs/${builtIn.file}`, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`Failed to fetch ./songs/${builtIn.file}`);
        raw = await res.json();
      }
      this.rawCache.set(id, raw);
    }
    const compiled = compileScore(raw);
    this.state.lastSongId = id;
    this.saveState();
    return { id, raw, compiled };
  }

  /**
   * Validate, normalize, and store a custom JSON score (supports both nanaka-score v1 and legacy keycraft).
   */
  importScoreJson(rawInput, targetGroup = null) {
    const normalized = normalizeScoreInput(rawInput);
    // Validate full compilation before saving
    const compiled = compileScore(normalized);

    if (targetGroup && targetGroup.trim()) {
      normalized.meta.group = targetGroup.trim();
    } else if (!normalized.meta.group) {
      normalized.meta.group = 'Imported';
    }

    const slug = normalized.meta.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 32) || 'score';
    const id = `user-${slug}-${Date.now().toString(36)}`;

    this.state.userSongs.unshift({
      id,
      raw: normalized,
      addedAt: new Date().toISOString(),
    });
    this.rawCache.set(id, normalized);
    this.state.lastSongId = id;
    this.saveState();

    return { id, raw: normalized, compiled };
  }

  deleteCustomScore(id) {
    this.state.userSongs = this.state.userSongs.filter(s => s.id !== id);
    this.state.favorites = this.state.favorites.filter(f => f !== id);
    delete this.state.groupOverrides[id];
    this.rawCache.delete(id);
    if (this.state.lastSongId === id) this.state.lastSongId = null;
    this.saveState();
  }

  toggleFavorite(id) {
    const idx = this.state.favorites.indexOf(id);
    if (idx >= 0) this.state.favorites.splice(idx, 1);
    else this.state.favorites.push(id);
    this.saveState();
    return idx < 0;
  }

  moveScoreToGroup(id, groupName) {
    const trimmed = groupName.trim();
    if (!trimmed) return;
    this.state.groupOverrides[id] = trimmed;
    if (!this.state.customGroups.includes(trimmed)) {
      this.state.customGroups.push(trimmed);
    }
    this.saveState();
  }

  createGroup(name) {
    const trimmed = name.trim();
    if (!trimmed) return false;
    if (!this.getAllGroupNames().includes(trimmed)) {
      this.state.customGroups.push(trimmed);
      this.saveState();
    }
    return true;
  }

  renameGroup(oldName, newName) {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return false;

    // Update customGroups list
    const idx = this.state.customGroups.indexOf(oldName);
    if (idx >= 0) this.state.customGroups[idx] = trimmed;
    else if (!this.state.customGroups.includes(trimmed)) this.state.customGroups.push(trimmed);

    // Move all scores currently in oldName to newName
    for (const item of this.getAllItems()) {
      if (item.group === oldName) {
        this.state.groupOverrides[item.id] = trimmed;
      }
    }

    // Update collapsed tracking
    const cIdx = this.state.collapsedGroups.indexOf(oldName);
    if (cIdx >= 0) this.state.collapsedGroups[cIdx] = trimmed;

    this.saveState();
    return true;
  }

  deleteGroup(name) {
    // Reassign any scores in that group to "Library"
    for (const item of this.getAllItems()) {
      if (item.group === name) {
        this.state.groupOverrides[item.id] = 'Library';
      }
    }
    this.state.customGroups = this.state.customGroups.filter(g => g !== name);
    this.state.collapsedGroups = this.state.collapsedGroups.filter(g => g !== name);
    this.saveState();
  }

  toggleGroupCollapsed(name) {
    const idx = this.state.collapsedGroups.indexOf(name);
    if (idx >= 0) this.state.collapsedGroups.splice(idx, 1);
    else this.state.collapsedGroups.push(name);
    this.saveState();
  }

  exportScoreJson(id) {
    const custom = this.state.userSongs.find(s => s.id === id);
    if (custom) return custom.raw;
    return this.rawCache.get(id) || null;
  }
}
