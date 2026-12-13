/**
 * Organized Scores Library & Preferences Store for nanaka-piano-app.
 * Merges repository-hosted songs (songs/index.json) with user-imported custom JSON
 * scores, custom groups/folders, favorites, sorting, filtering, custom ordering,
 * and colorblind-safe palette & practice preferences.
 */

import { compileScore, normalizeScoreInput } from './scoreEngine.js?v=13';
import { DEFAULT_FINGER_COLORS } from './renderer.js?v=14';

const STORAGE_KEY = 'nanaka_piano_library_v1';

const DIFFICULTY_RANK = {
  beginner: 1,
  easy: 1,
  intermediate: 2,
  medium: 2,
  advanced: 3,
  hard: 3,
};

function createDefaultState() {
  return {
    customGroups: [],          // Extra user-created group names
    groupOrder: [],            // Explicit group ordering
    scoreOrder: [],            // Explicit score ID ordering (used when sortBy === 'custom')
    collapsedGroups: [],       // Group names currently collapsed in drawer
    favorites: [],             // Score IDs marked ★
    groupOverrides: {},        // scoreId -> groupName (lets user reorganize built-in songs too)
    userSongs: [],             // Array of { id, raw, addedAt }
    sortBy: 'custom',          // 'custom' | 'title' | 'difficulty' | 'recent'
    filterBy: 'all',           // 'all' | 'favorites' | 'beginner' | 'intermediate' | 'custom'
    lastSongId: null,
    prefs: {
      fingerColors: structuredClone(DEFAULT_FINGER_COLORS),
      mirrorLhColors: true,
      showFingerDigits: true,
      showSustainBars: true,
      colorByFinger: true,
      guideAudio: true,
      metronome: false,
      tempoScale: 1.0,
      scoreSize: 'compact',    // 'small' | 'compact' | 'medium' | 'large'
      countInBeats: 5,         // 0 | 3 | 5
      handMode: 'both',        // 'both' | 'rh' | 'lh'
      micSensitivity: 0.55,    // 0..1
      micOffsetMs: null,       // -100..350 ms (null = auto Android +120ms / iOS +40ms)
      micStrictness: 'normal', // 'strict' | 'normal' | 'easy'
    },
  };
}

export class ScoreLibrary {
  constructor() {
    this.state = this.loadState();
    this.builtInCatalog = []; // [{ id, title, artist, group, difficulty, file }]
    this.rawCache = new Map(); // id -> raw JSON
  }

  loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      const base = createDefaultState();
      const mergedColors = {};
      for (let slot = 1; slot <= 5; slot++) {
        mergedColors[slot] = {
          ...DEFAULT_FINGER_COLORS[slot],
          ...(parsed.prefs?.fingerColors?.[slot] || {}),
        };
      }
      return {
        ...base,
        ...parsed,
        prefs: {
          ...base.prefs,
          ...(parsed.prefs || {}),
          fingerColors: mergedColors,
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
    this.syncOrderArrays();
    return this.getAllItems();
  }

  /**
   * Ensure every known group and score ID appears in groupOrder / scoreOrder
   * so custom up/down and drag reordering work seamlessly on first tap.
   */
  syncOrderArrays() {
    const items = this.getAllItems();
    const itemIds = new Set(items.map(i => i.id));
    const cleanedScoreOrder = (this.state.scoreOrder || []).filter(id => itemIds.has(id));
    for (const item of items) {
      if (!cleanedScoreOrder.includes(item.id)) cleanedScoreOrder.push(item.id);
    }
    this.state.scoreOrder = cleanedScoreOrder;

    const allGroups = new Set(this.state.customGroups || []);
    for (const item of items) {
      if (item.group) allGroups.add(item.group);
    }
    if (allGroups.size === 0) allGroups.add('Library');

    const cleanedGroupOrder = (this.state.groupOrder || []).filter(g => allGroups.has(g));
    for (const g of allGroups) {
      if (!cleanedGroupOrder.includes(g)) cleanedGroupOrder.push(g);
    }
    this.state.groupOrder = cleanedGroupOrder;
  }

  getPrefs() {
    return this.state.prefs;
  }

  updatePrefs(partial) {
    this.state.prefs = { ...this.state.prefs, ...partial };
    this.saveState();
    return this.state.prefs;
  }

  getSortBy() {
    return this.state.sortBy || 'custom';
  }

  setSortBy(mode) {
    this.state.sortBy = mode;
    this.saveState();
  }

  getFilterBy() {
    return this.state.filterBy || 'all';
  }

  setFilterBy(mode) {
    this.state.filterBy = mode;
    this.saveState();
  }

  /**
   * Return unified metadata list for all built-in + user-imported scores.
   */
  getAllItems() {
    const builtIns = this.builtInCatalog.map((item, idx) => ({
      id: item.id,
      title: item.title,
      artist: item.artist || '',
      difficulty: item.difficulty || 'beginner',
      group: this.state.groupOverrides[item.id] || item.group || 'Library',
      isFavorite: this.state.favorites.includes(item.id),
      isCustom: false,
      file: item.file,
      addedAt: `2026-01-01T00:00:${String(idx).padStart(2, '0')}Z`,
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
        addedAt: entry.addedAt || '2026-01-02T00:00:00Z',
      };
    });

    return [...builtIns, ...customs];
  }

  /**
   * Return ordered unique list of all group names.
   */
  getAllGroupNames() {
    this.syncOrderArrays();
    return [...this.state.groupOrder];
  }

  sortItems(items) {
    const mode = this.getSortBy();
    const arr = [...items];
    if (mode === 'title') {
      arr.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
    } else if (mode === 'difficulty') {
      arr.sort((a, b) => {
        const ra = DIFFICULTY_RANK[a.difficulty.toLowerCase()] ?? 9;
        const rb = DIFFICULTY_RANK[b.difficulty.toLowerCase()] ?? 9;
        if (ra !== rb) return ra - rb;
        return a.title.localeCompare(b.title);
      });
    } else if (mode === 'recent') {
      arr.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
    } else {
      // Custom order
      const idxMap = new Map(this.state.scoreOrder.map((id, i) => [id, i]));
      arr.sort((a, b) => (idxMap.get(a.id) ?? 9999) - (idxMap.get(b.id) ?? 9999));
    }
    return arr;
  }

  /**
   * Return grouped structure for rendering in the Scores Library drawer,
   * applying search query, quick filter chip, sort mode, and custom group/score order.
   */
  getGroupedCatalog(searchQuery = '') {
    this.syncOrderArrays();
    const q = searchQuery.trim().toLowerCase();
    const filter = this.getFilterBy();

    const filtered = this.getAllItems().filter(item => {
      if (filter === 'favorites' && !item.isFavorite) return false;
      if (filter === 'beginner' && item.difficulty.toLowerCase() !== 'beginner') return false;
      if (filter === 'intermediate' && item.difficulty.toLowerCase() !== 'intermediate') return false;
      if (filter === 'advanced' && item.difficulty.toLowerCase() !== 'advanced') return false;
      if (filter === 'custom' && !item.isCustom) return false;

      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.artist.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.difficulty.toLowerCase().includes(q)
      );
    });

    const sortedAll = this.sortItems(filtered);
    const hasFilterOrSearch = Boolean(q) || filter !== 'all';

    // Show pinned Favorites block unless user is already filtering strictly by Favorites
    const favorites = filter === 'favorites' ? [] : sortedAll.filter(item => item.isFavorite);
    const groupNames = this.getAllGroupNames();

    const groups = groupNames.map(name => ({
      name,
      collapsed: this.state.collapsedGroups.includes(name) && !hasFilterOrSearch,
      items: sortedAll.filter(item => item.group === name),
      isCustomGroup: this.state.customGroups.includes(name),
    })).filter(g => !hasFilterOrSearch || g.items.length > 0);

    return { favorites, groups, totalCount: sortedAll.length };
  }

  /**
   * Move a score up (-1) or down (+1) within its current group in custom order.
   */
  moveScoreInGroup(id, direction) {
    this.syncOrderArrays();
    const allItems = this.getAllItems();
    const target = allItems.find(i => i.id === id);
    if (!target) return false;

    // Preserve currently visible order first if switching from another sort mode
    if (this.state.sortBy !== 'custom') {
      const sorted = this.sortItems(allItems);
      this.state.scoreOrder = sorted.map(i => i.id);
      this.state.sortBy = 'custom';
    }

    const groupIds = this.state.scoreOrder.filter(sid => {
      const it = allItems.find(x => x.id === sid);
      return it && it.group === target.group;
    });

    const pos = groupIds.indexOf(id);
    const swapPos = pos + direction;
    if (pos < 0 || swapPos < 0 || swapPos >= groupIds.length) return false;

    const otherId = groupIds[swapPos];
    const idxA = this.state.scoreOrder.indexOf(id);
    const idxB = this.state.scoreOrder.indexOf(otherId);
    if (idxA < 0 || idxB < 0) return false;

    [this.state.scoreOrder[idxA], this.state.scoreOrder[idxB]] = [
      this.state.scoreOrder[idxB],
      this.state.scoreOrder[idxA],
    ];
    this.saveState();
    return true;
  }

  /**
   * Drag-and-drop reorder: place dragId immediately before targetId (and into targetGroup).
   */
  reorderScoreBefore(dragId, targetId, targetGroup = null) {
    if (!dragId || dragId === targetId) return false;
    this.syncOrderArrays();

    if (this.state.sortBy !== 'custom') {
      const sorted = this.sortItems(this.getAllItems());
      this.state.scoreOrder = sorted.map(i => i.id);
      this.state.sortBy = 'custom';
    }

    if (targetGroup) {
      this.state.groupOverrides[dragId] = targetGroup;
    }

    const without = this.state.scoreOrder.filter(id => id !== dragId);
    const insertIdx = targetId ? without.indexOf(targetId) : -1;
    if (insertIdx >= 0) {
      without.splice(insertIdx, 0, dragId);
    } else {
      without.push(dragId);
    }
    this.state.scoreOrder = without;
    this.saveState();
    return true;
  }

  /**
   * Move a group up (-1) or down (+1) in the drawer.
   */
  moveGroupOrder(groupName, direction) {
    this.syncOrderArrays();
    const idx = this.state.groupOrder.indexOf(groupName);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= this.state.groupOrder.length) return false;
    [this.state.groupOrder[idx], this.state.groupOrder[nextIdx]] = [
      this.state.groupOrder[nextIdx],
      this.state.groupOrder[idx],
    ];
    this.saveState();
    return true;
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
    this.state.scoreOrder.unshift(id);
    this.rawCache.set(id, normalized);
    this.state.lastSongId = id;
    this.syncOrderArrays();
    this.saveState();

    return { id, raw: normalized, compiled };
  }

  deleteCustomScore(id) {
    this.state.userSongs = this.state.userSongs.filter(s => s.id !== id);
    this.state.favorites = this.state.favorites.filter(f => f !== id);
    this.state.scoreOrder = this.state.scoreOrder.filter(s => s !== id);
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
    this.syncOrderArrays();
    this.saveState();
  }

  createGroup(name) {
    const trimmed = name.trim();
    if (!trimmed) return false;
    if (!this.getAllGroupNames().includes(trimmed)) {
      this.state.customGroups.push(trimmed);
      this.state.groupOrder.push(trimmed);
      this.saveState();
    }
    return true;
  }

  renameGroup(oldName, newName) {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return false;

    const idx = this.state.customGroups.indexOf(oldName);
    if (idx >= 0) this.state.customGroups[idx] = trimmed;
    else if (!this.state.customGroups.includes(trimmed)) this.state.customGroups.push(trimmed);

    const oIdx = this.state.groupOrder.indexOf(oldName);
    if (oIdx >= 0) this.state.groupOrder[oIdx] = trimmed;

    for (const item of this.getAllItems()) {
      if (item.group === oldName) {
        this.state.groupOverrides[item.id] = trimmed;
      }
    }

    const cIdx = this.state.collapsedGroups.indexOf(oldName);
    if (cIdx >= 0) this.state.collapsedGroups[cIdx] = trimmed;

    this.saveState();
    return true;
  }

  deleteGroup(name) {
    for (const item of this.getAllItems()) {
      if (item.group === name) {
        this.state.groupOverrides[item.id] = 'Library';
      }
    }
    this.state.customGroups = this.state.customGroups.filter(g => g !== name);
    this.state.groupOrder = this.state.groupOrder.filter(g => g !== name);
    this.state.collapsedGroups = this.state.collapsedGroups.filter(g => g !== name);
    this.syncOrderArrays();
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

  /**
   * Return the next score inside the same group (respecting the current sort/custom order).
   * Returns { item, groupName, wrapped } or null if this is the only score in the group.
   */
  getNextScoreInGroup(currentId) {
    if (!currentId) return null;
    this.syncOrderArrays();
    const all = this.getAllItems();
    const current = all.find(i => i.id === currentId);
    if (!current) return null;

    const groupItems = this.sortItems(all.filter(i => i.group === current.group));
    if (groupItems.length <= 1) return null;

    const idx = groupItems.findIndex(i => i.id === currentId);
    const nextIdx = (idx + 1) % groupItems.length;
    return {
      item: groupItems[nextIdx],
      groupName: current.group,
      wrapped: nextIdx === 0,
    };
  }
}
