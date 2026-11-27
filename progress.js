(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GlowProgress = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'glowout.v2';
  const LEGACY_KEY = 'glowout.v1';
  const MAX_LEVEL = 25;

  function defaultState() {
    return {
      version: 2,
      muted: false,
      modes: {
        '4': { unlocked: 1, levels: {} },
        '5': { unlocked: 1, levels: {} },
      },
    };
  }

  function safeInt(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min;
    const integer = Math.floor(number);
    return Math.min(max, Math.max(min, integer));
  }

  function safeMs(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
  }

  function normalize(raw) {
    const state = defaultState();
    if (!raw || typeof raw !== 'object') return state;
    state.muted = Boolean(raw.muted);

    for (const size of ['4', '5']) {
      const mode = raw.modes && raw.modes[size];
      if (!mode || typeof mode !== 'object') continue;

      state.modes[size].unlocked = safeInt(mode.unlocked, 1, MAX_LEVEL);
      const levels = mode.levels && typeof mode.levels === 'object' ? mode.levels : {};

      for (const key of Object.keys(levels)) {
        const level = Number(key);
        if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) continue;
        const record = levels[key] || {};
        const stars = safeInt(record.stars, 0, 3);
        if (stars <= 0) continue;
        state.modes[size].levels[String(level)] = {
          stars,
          bestTimeMs: safeMs(record.bestTimeMs),
          bestMoves: safeInt(record.bestMoves, 0, 9999),
        };
      }
    }

    for (const size of ['4', '5']) {
      const completed = Object.keys(state.modes[size].levels).map(Number);
      const highest = completed.length ? Math.max.apply(null, completed) : 0;
      state.modes[size].unlocked = Math.max(
        1,
        Math.min(MAX_LEVEL, Math.max(state.modes[size].unlocked, highest + 1))
      );
    }

    return state;
  }

  function load(storage) {
    try {
      if (storage) {
        const raw = storage.getItem(STORAGE_KEY);
        if (raw) return normalize(JSON.parse(raw));
        const legacyRaw = storage.getItem(LEGACY_KEY);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw);
          const state = defaultState();
          state.muted = Boolean(legacy && legacy.muted);
          return state;
        }
      }
    } catch (error) {
      /* corrupted or blocked storage */
    }
    return defaultState();
  }

  function save(storage, state) {
    try {
      if (!storage) return false;
      if (!state || typeof state !== 'object') return false;
      const json = JSON.stringify(state);
      if (typeof json !== 'string') return false;
      storage.setItem(STORAGE_KEY, json);
      return true;
    } catch (error) {
      return false;
    }
  }

  function starsForHints(hintsUsed) {
    if (hintsUsed <= 0) return 3;
    if (hintsUsed <= 2) return 2;
    return 1;
  }

  function cloneState(state) {
    return JSON.parse(JSON.stringify(state));
  }

  function recordWin(state, size, level, result) {
    const next = cloneState(state);
    const mode = next.modes[String(size)];
    const numericLevel = Number(level);
    const lvl = Math.trunc(numericLevel);
    if (!mode || !Number.isInteger(numericLevel) || lvl < 1 || lvl > MAX_LEVEL || !result || typeof result !== 'object') {
      return { state, stars: 0, newBestTime: false, newlyUnlocked: 0, campaignComplete: false };
    }

    const key = String(lvl);
    const previous = mode.levels[key] || null;

    const earnedStars = safeInt(result.stars, 1, 3);
    const timeMs = safeMs(result.timeMs);
    const moves = safeInt(result.moves, 0, 9999);

    const storedStars = previous ? Math.max(previous.stars, earnedStars) : earnedStars;
    let bestTimeMs = previous ? previous.bestTimeMs : 0;
    let bestMoves = previous ? previous.bestMoves : 0;
    let newBestTime = false;

    if (!previous || timeMs < previous.bestTimeMs) {
      bestTimeMs = timeMs;
      bestMoves = moves;
      newBestTime = true;
    }

    mode.levels[key] = { stars: storedStars, bestTimeMs, bestMoves };

    let newlyUnlocked = 0;
    const target = Math.min(MAX_LEVEL, lvl + 1);
    if (lvl < MAX_LEVEL && mode.unlocked < target) {
      mode.unlocked = target;
      newlyUnlocked = target;
    }

    return {
      state: next,
      stars: earnedStars,
      newBestTime,
      newlyUnlocked,
      campaignComplete: lvl === MAX_LEVEL,
    };
  }

  function getLevel(state, size, level) {
    const mode = state.modes[String(size)];
    const record = mode && mode.levels[String(level)];
    return record
      ? { stars: record.stars, bestTimeMs: record.bestTimeMs, bestMoves: record.bestMoves }
      : null;
  }

  function totalStars(state, size) {
    const mode = state.modes[String(size)];
    if (!mode) return 0;
    return Object.keys(mode.levels).reduce(function (sum, key) {
      return sum + mode.levels[key].stars;
    }, 0);
  }

  function clearedCount(state, size) {
    const mode = state.modes[String(size)];
    return mode ? Object.keys(mode.levels).length : 0;
  }

  return {
    STORAGE_KEY,
    LEGACY_KEY,
    MAX_LEVEL,
    defaultState,
    normalize,
    load,
    save,
    starsForHints,
    recordWin,
    getLevel,
    totalStars,
    clearedCount,
  };
});
