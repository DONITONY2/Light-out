(function () {
  'use strict';

  const E = window.GameEngine;
  const Progress = window.GlowProgress;
  const Levels = window.GlowLevels;
  const $ = function (id) { return document.getElementById(id); };

  const screens = {
    menu: $('screen-menu'),
    levels: $('screen-levels'),
    game: $('screen-game'),
    paused: $('screen-paused'),
    won: $('screen-won'),
  };

  const DIALOG_BUTTONS = [
    'btn-resume',
    'btn-restart',
    'btn-levels-from-pause',
    'btn-next-level',
    'btn-replay',
    'btn-levels-from-won',
    'sound-toggle',
  ];

  const AD_TIMEOUT_MS = 15000;

  const sound = (function () {
    let context = null;
    let muted = false;

    function ensureContext() {
      try {
        if (!context) {
          const AudioCtor = window.AudioContext || window.webkitAudioContext;
          if (AudioCtor) context = new AudioCtor();
        }
        if (context && context.state === 'suspended') {
          const resumed = context.resume();
          if (resumed && typeof resumed.catch === 'function') resumed.catch(function () {});
        }
      } catch (error) {
        context = null;
      }
      return context;
    }

    function tone(frequency, duration, type, volume, delay) {
      if (muted) return;
      const ctx = ensureContext();
      if (!ctx) return;
      try {
        const startAt = ctx.currentTime + (delay || 0);
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = type || 'sine';
        oscillator.frequency.setValueAtTime(frequency, startAt);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(volume || 0.05, startAt + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + duration + 0.02);
      } catch (error) {
        /* audio unavailable */
      }
    }

    return {
      flip: function () { tone(420, 0.08, 'triangle', 0.04); },
      hint: function () { tone(660, 0.1, 'sine', 0.05); tone(880, 0.12, 'sine', 0.04, 0.08); },
      win: function () {
        [523, 659, 784, 1047].forEach(function (frequency, index) {
          tone(frequency, 0.18, 'sine', 0.05, index * 0.1);
        });
      },
      setMuted: function (value) { muted = Boolean(value); },
      isMuted: function () { return muted; },
      unlock: function () { ensureContext(); },
    };
  })();

  const poki = (function () {
    let ready = false;
    let pendingEvent = 'stop';
    let lastEvent = 'stop';
    const queue = [];

    function available() {
      return typeof window.PokiSDK !== 'undefined';
    }

    function call(name) {
      if (!available()) return Promise.resolve();
      try {
        const fn = window.PokiSDK[name];
        return typeof fn === 'function'
          ? Promise.resolve(fn.call(window.PokiSDK)).catch(function () {})
          : Promise.resolve();
      } catch (error) {
        return Promise.resolve();
      }
    }

    function flush() {
      ready = true;
      const pending = queue.splice(0);
      pending.forEach(function (kind) {
        if (lastEvent === kind) return;
        lastEvent = kind;
        call(kind === 'start' ? 'gameplayStart' : 'gameplayStop');
      });
      pendingEvent = lastEvent;
    }

    function dispatch(kind) {
      if (pendingEvent === kind) return;
      pendingEvent = kind;
      if (!ready) {
        queue.push(kind);
        return;
      }
      if (lastEvent === kind) return;
      lastEvent = kind;
      call(kind === 'start' ? 'gameplayStart' : 'gameplayStop');
    }

    return {
      init: function () {
        if (!available() || typeof window.PokiSDK.init !== 'function') {
          flush();
          return Promise.resolve();
        }
        let booted;
        try {
          booted = Promise.resolve(window.PokiSDK.init());
        } catch (error) {
          booted = Promise.reject(error);
        }
        return booted
          .then(function () { return call('gameLoadingFinished'); })
          .catch(function () {})
          .then(flush);
      },
      gameplayStart: function () { dispatch('start'); },
      gameplayStop: function () { dispatch('stop'); },
      commercialBreak: function () {
        if (!available() || !ready) return Promise.resolve();
        const wasMuted = sound.isMuted();
        sound.setMuted(true);
        return call('commercialBreak').then(function () {
          sound.setMuted(wasMuted);
        }, function () {
          sound.setMuted(wasMuted);
        });
      },
    };
  })();

  const state = {
    screen: 'menu',
    size: 4,
    level: 1,
    levelData: null,
    goal: null,
    board: null,
    solution: [],
    history: [],
    moves: 0,
    hintsLeft: 3,
    hintsUsed: 0,
    elapsedMs: 0,
    runningSince: 0,
    timerId: null,
    busy: false,
    adPending: false,
    started: false,
    coachTimer: null,
    hintedTile: null,
    winning: false,
    winTimer: null,
    progress: null,
  };

  function currentElapsed() {
    return state.runningSince
      ? state.elapsedMs + (performance.now() - state.runningSince)
      : state.elapsedMs;
  }

  function updateTimerDisplay() {
    $('hud-time').textContent = (currentElapsed() / 1000).toFixed(1);
  }

  function startTimer() {
    if (state.runningSince) return;
    state.runningSince = performance.now();
    state.timerId = window.setInterval(updateTimerDisplay, 100);
  }

  function stopTimer() {
    if (state.runningSince) {
      state.elapsedMs += performance.now() - state.runningSince;
      state.runningSince = 0;
    }
    if (state.timerId) {
      window.clearInterval(state.timerId);
      state.timerId = null;
    }
    updateTimerDisplay();
  }

  function formatTime(ms) {
    const seconds = ms / 1000;
    if (seconds < 60) return seconds.toFixed(1) + 's';
    const minutes = Math.floor(seconds / 60);
    const rest = (seconds - minutes * 60).toFixed(1);
    return minutes + ':' + (Number(rest) < 10 ? '0' : '') + rest;
  }

  function starWord(count) {
    return count === 1 ? 'star' : 'stars';
  }

  function showScreen(name) {
    state.screen = name;
    Object.keys(screens).forEach(function (key) {
      screens[key].hidden = key !== name;
    });
  }

  function focusBoard() {
    const first = $('board').children[0];
    if (first) first.focus();
  }

  function getStorage() {
    try {
      return window.localStorage;
    } catch (error) {
      return null;
    }
  }

  function saveProgress() {
    Progress.save(getStorage(), state.progress);
  }

  function refreshMenu() {
    for (const size of ['4', '5']) {
      const label = document.querySelector('[data-progress="' + size + '"]');
      if (label) {
        label.textContent =
          '★ ' + Progress.totalStars(state.progress, size) + '/75 · ' +
          Progress.clearedCount(state.progress, size) + '/25 cleared';
      }
    }
    const toggle = $('sound-toggle');
    toggle.textContent = state.progress.muted ? 'Sound: Off' : 'Sound: On';
    toggle.setAttribute('aria-pressed', String(!state.progress.muted));
    sound.setMuted(state.progress.muted);
  }

  function renderLevelSelect() {
    const size = state.size;
    const mode = state.progress.modes[String(size)];
    $('levels-title').textContent = size + '×' + size + (size === 4 ? ' · Classic' : ' · Challenge');
    $('levels-stars').textContent = '★ ' + Progress.totalStars(state.progress, size) + '/75';

    const grid = $('level-grid');
    grid.innerHTML = '';

    let nextLevel = 0;
    for (let level = 1; level <= mode.unlocked; level++) {
      if (!Progress.getLevel(state.progress, size, level)) {
        nextLevel = level;
        break;
      }
    }

    for (let level = 1; level <= Progress.MAX_LEVEL; level++) {
      const record = Progress.getLevel(state.progress, size, level);
      const unlocked = level <= mode.unlocked;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'level-btn';
      let isNext = false;

      if (unlocked) {
        button.addEventListener('click', startLevel.bind(null, level));
        if (level === nextLevel) {
          button.classList.add('next');
          isNext = true;
        }
      } else {
        button.disabled = true;
      }

      const number = document.createElement('span');
      number.className = 'level-num';
      number.textContent = String(level);
      button.appendChild(number);

      const starRow = document.createElement('span');
      starRow.className = 'level-stars';
      if (unlocked) {
        for (let i = 0; i < 3; i++) {
          const star = document.createElement('span');
          star.textContent = '★';
          if (record && i < record.stars) star.className = 'filled';
          starRow.appendChild(star);
        }
      } else {
        const lock = document.createElement('span');
        lock.className = 'level-lock';
        lock.textContent = '🔒';
        starRow.appendChild(lock);
      }
      button.appendChild(starRow);

      button.setAttribute(
        'aria-label',
        'Level ' + level + (isNext ? ', next level' : '') + (unlocked
          ? (record ? ', ' + record.stars + ' ' + starWord(record.stars) : ', not completed')
          : ', locked')
      );
      grid.appendChild(button);
    }
  }

  function showLevelSelect(size) {
    state.size = size;
    renderLevelSelect();
    showScreen('levels');
    const grid = $('level-grid');
    const target = grid.querySelector('.level-btn.next') || grid.querySelector('.level-btn:not(:disabled)');
    if (target) target.focus();
  }

  function returnToMenu() {
    showScreen('menu');
    refreshMenu();
    const firstCard = document.querySelector('.mode-card');
    if (firstCard) firstCard.focus();
  }

  function returnToLevels() {
    if (state.busy || state.adPending) return;
    stopTimer();
    showScreen('levels');
    renderLevelSelect();
    const grid = $('level-grid');
    const target = grid.querySelector('.level-btn.next') || grid.querySelector('.level-btn:not(:disabled)');
    if (target) target.focus();
  }

  function buildBoard() {
    const boardEl = $('board');
    boardEl.innerHTML = '';
    boardEl.style.setProperty('--size', String(state.size));
    const count = state.size * state.size;
    for (let i = 0; i < count; i++) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile';
      tile.addEventListener('click', onTileClick.bind(null, i));
      boardEl.appendChild(tile);
    }
  }

  function renderBoard(flipIndices) {
    const tiles = $('board').children;
    for (let i = 0; i < tiles.length; i++) {
      const lit = state.board[i] === 1;
      const hinted = i === state.hintedTile;
      tiles[i].classList.toggle('lit', lit);
      tiles[i].classList.toggle('hint-target', hinted);
      const row = Math.floor(i / state.size) + 1;
      const col = (i % state.size) + 1;
      tiles[i].setAttribute(
        'aria-label',
        'Row ' + row + ' column ' + col + ', ' + (lit ? 'lit' : 'dark') + (hinted ? ', hinted' : '')
      );
    }
    (flipIndices || []).forEach(function (index) {
      const tile = tiles[index];
      tile.classList.add('flip');
      window.setTimeout(function () { tile.classList.remove('flip'); }, 160);
    });
  }

  function renderGoal() {
    const goalEl = $('goal');
    goalEl.innerHTML = '';
    goalEl.style.setProperty('--size', String(state.size));
    for (let i = 0; i < state.goal.length; i++) {
      const tile = document.createElement('div');
      tile.className = state.goal[i] ? 'goal-tile lit' : 'goal-tile';
      goalEl.appendChild(tile);
    }

    const lit = [];
    for (let i = 0; i < state.goal.length; i++) {
      if (state.goal[i]) {
        lit.push('row ' + (Math.floor(i / state.size) + 1) + ' column ' + (i % state.size + 1));
      }
    }
    goalEl.setAttribute(
      'aria-label',
      lit.length ? 'Target pattern, lit: ' + lit.join('; ') : 'Target pattern, all dark'
    );
  }

  function updateHUD() {
    $('hud-mode').textContent = state.size + '×' + state.size;
    $('hud-level').textContent = 'Level ' + state.level + '/' + Progress.MAX_LEVEL;
    $('hud-moves').textContent = String(state.moves);
    $('hint-count').textContent = String(state.hintsLeft);
    $('btn-hint').disabled = state.hintsLeft === 0 || state.hintedTile !== null;
    updateTimerDisplay();
  }

  function hideCoachBanner() {
    const coach = $('coach');
    if (coach) coach.hidden = true;
    if (state.coachTimer) {
      window.clearTimeout(state.coachTimer);
      state.coachTimer = null;
    }
  }

  function clearTeachingPulse() {
    const tiles = $('board').children;
    for (let i = 0; i < tiles.length; i++) tiles[i].classList.remove('pulse');
  }

  function pulseOptimal() {
    if (!state.levelData || !state.levelData.pulse) return;
    clearTeachingPulse();
    const solved = E.solve(state.board, state.goal, state.size);
    if (solved.moves.length > 0) {
      const tile = $('board').children[solved.moves[0]];
      if (tile) tile.classList.add('pulse');
    }
  }

  function showCoach() {
    const coach = $('coach');
    if (!state.levelData || !state.levelData.coach) {
      coach.hidden = true;
      coach.textContent = '';
      return;
    }
    coach.textContent = state.levelData.coach;
    coach.hidden = false;
    if (state.coachTimer) window.clearTimeout(state.coachTimer);
    state.coachTimer = window.setTimeout(hideCoachBanner, 6000);
    pulseOptimal();
  }

  function loadLevel(level) {
    const size = state.size;
    const data = Levels[String(size)][level - 1];
    if (!data) throw new Error('Missing level ' + size + 'x' + size + ' #' + level);

    const goal = Uint8Array.from(data.goal.split('').map(Number));

    state.level = level;
    state.levelData = data;
    state.goal = goal;
    state.board = E.applyMoves(goal, size, data.moves);
    state.solution = data.moves.slice();
    state.history = [];
    state.moves = 0;
    state.hintsLeft = 3;
    state.hintsUsed = 0;
    state.elapsedMs = 0;
    state.runningSince = 0;
    state.started = false;
    state.busy = false;
    state.hintedTile = null;
    state.winning = false;
    $('btn-undo').disabled = false;
    $('btn-pause').disabled = false;
    $('board').removeAttribute('aria-busy');
    if (state.winTimer) {
      window.clearTimeout(state.winTimer);
      state.winTimer = null;
    }
    const burst = $('star-burst');
    if (burst) {
      burst.hidden = true;
      burst.textContent = '';
      burst.classList.remove('static');
    }

    hideCoachBanner();
    clearTeachingPulse();
    stopTimer();
    updateTimerDisplay();
    buildBoard();
    renderBoard();
    renderGoal();
    updateHUD();
    showCoach();
  }

  function startLevel(level) {
    loadLevel(level);
    showScreen('game');
    focusBoard();
  }

  function updateSolution() {
    state.solution = E.solve(state.board, state.goal, state.size).moves;
  }

  function beginPlay() {
    if (state.started) return;
    state.started = true;
    startTimer();
    poki.gameplayStart();
  }

  function onTileClick(index) {
    if (state.screen !== 'game' || state.busy) return;
    beginPlay();
    hideCoachBanner();
    state.hintedTile = null;
    state.history.push({ board: E.cloneBoard(state.board), moves: state.moves });
    state.board = E.applyMove(state.board, state.size, index);
    state.moves += 1;
    sound.flip();
    renderBoard(E.affected(state.size, index));
    updateSolution();
    updateHUD();
    pulseOptimal();
    checkWin();
  }

  function onHint() {
    if (state.screen !== 'game' || state.busy || state.hintsLeft <= 0 || state.hintedTile !== null) return;
    updateSolution();
    if (state.solution.length === 0) return;
    beginPlay();
    hideCoachBanner();

    state.hintsLeft -= 1;
    state.hintsUsed += 1;
    state.hintedTile = state.solution[0];
    sound.hint();
    renderBoard();
    updateHUD();

    const row = Math.floor(state.hintedTile / state.size) + 1;
    const col = (state.hintedTile % state.size) + 1;
    $('live-status').textContent = 'Hint: tap row ' + row + ' column ' + col + '.';
  }

  function onUndo() {
    if (state.screen !== 'game' || state.busy) return;
    const hadHint = state.hintedTile !== null;
    state.hintedTile = null;
    const previous = state.history.pop();
    if (!previous) {
      if (hadHint) {
        renderBoard();
        updateHUD();
      }
      return;
    }
    state.board = previous.board;
    state.moves = previous.moves;
    updateSolution();
    renderBoard();
    updateHUD();
    pulseOptimal();
  }

  function renderResultStars(stars) {
    const container = $('result-stars');
    container.textContent = '';
    for (let i = 0; i < 3; i++) {
      const star = document.createElement('span');
      star.className = 'star' + (i < stars ? ' filled' : '');
      star.textContent = '★';
      container.appendChild(star);
    }
    container.setAttribute('aria-label', stars + ' of 3 stars');
  }

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (error) {
      return true;
    }
  }

  function spawnStarBurst(staticMode) {
    const burst = $('star-burst');
    if (!burst) return;
    burst.textContent = '';
    burst.classList.toggle('static', Boolean(staticMode));
    const rect = $('board').getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    burst.style.setProperty('--cx', centerX + 'px');
    burst.style.setProperty('--cy', centerY + 'px');
    for (let i = 0; i < 24; i++) {
      const star = document.createElement('span');
      star.className = 'burst-star';
      star.textContent = '★';
      const angle = (Math.PI * 2 * i) / 24 + Math.random() * 0.4;
      const distance = 120 + Math.random() * 180;
      star.style.setProperty('--x', centerX + 'px');
      star.style.setProperty('--y', centerY + 'px');
      star.style.setProperty('--dx', (Math.cos(angle) * distance).toFixed(0) + 'px');
      star.style.setProperty('--dy', (Math.sin(angle) * distance - 60).toFixed(0) + 'px');
      star.style.setProperty('--rot', (Math.random() * 360 - 180).toFixed(0) + 'deg');
      star.style.setProperty('--scale', (0.8 + Math.random() * 1.1).toFixed(2));
      star.style.setProperty('--size', (20 + Math.random() * 26).toFixed(0) + 'px');
      star.style.setProperty('--delay', (Math.random() * 0.05).toFixed(2) + 's');
      burst.appendChild(star);
    }
    burst.hidden = false;
  }

  function revealWin(message) {
    const burst = $('star-burst');
    if (burst) {
      burst.hidden = true;
      burst.textContent = '';
      burst.classList.remove('static');
    }
    showScreen('won');
    ($('btn-next-level').hidden ? $('btn-levels-from-won') : $('btn-next-level')).focus();
    $('live-status').textContent = message;
  }

  function checkWin() {
    if (!E.isSolved(state.board, state.goal, state.size)) return;
    if (state.winning) return;

    stopTimer();
    state.busy = true;
    state.winning = true;
    state.hintedTile = null;
    hideCoachBanner();
    clearTeachingPulse();

    const timeMs = Math.round(state.elapsedMs);
    const stars = Progress.starsForHints(state.hintsUsed);
    const result = Progress.recordWin(state.progress, state.size, state.level, {
      stars,
      timeMs,
      moves: state.moves,
    });
    state.progress = result.state;
    saveProgress();

    const complete = result.campaignComplete;
    $('won-title').textContent = complete ? 'Campaign complete!' : 'Solved!';
    renderResultStars(result.stars);
    $('result-time').textContent = formatTime(timeMs);
    $('result-moves').textContent = String(state.moves);
    $('result-hints').textContent = String(state.hintsUsed);

    const record = Progress.getLevel(state.progress, state.size, state.level);
    $('result-best').textContent = record
      ? 'Best ' + formatTime(record.bestTimeMs) + ' · ' + record.bestMoves + ' moves' + (result.newBestTime ? ' — new!' : '')
      : '';

    const badges = $('result-badges');
    badges.textContent = '';
    if (result.newlyUnlocked) {
      const badge = document.createElement('span');
      badge.className = 'badge best';
      badge.textContent = 'Level ' + result.newlyUnlocked + ' unlocked!';
      badges.appendChild(badge);
    }

    $('btn-next-level').hidden = complete;
    $('btn-hint').disabled = true;
    $('btn-undo').disabled = true;
    $('btn-pause').disabled = true;
    $('board').setAttribute('aria-busy', 'true');
    poki.gameplayStop();
    sound.win();

    const message =
      'Level ' + state.level + ' solved with ' + result.stars + ' ' + starWord(result.stars) + '.' +
      (result.newlyUnlocked ? ' Level ' + result.newlyUnlocked + ' unlocked.' : '') +
      (complete ? ' Campaign complete!' : '');

    const reduced = prefersReducedMotion();
    spawnStarBurst(reduced);
    state.winTimer = window.setTimeout(function () {
      state.winTimer = null;
      state.winning = false;
      state.busy = false;
      revealWin(message);
    }, reduced ? 600 : 1100);
  }

  function setDialogDisabled(disabled) {
    DIALOG_BUTTONS.forEach(function (id) { $(id).disabled = disabled; });
  }

  function beginAd() {
    state.adPending = true;
    state.busy = true;
    setDialogDisabled(true);
  }

  function endAd() {
    state.adPending = false;
    state.busy = false;
    setDialogDisabled(false);
    sound.setMuted(state.progress.muted);
  }

  function runCommercialBreak(continuation) {
    let finished = false;
    let timeoutId = 0;

    function finish() {
      if (finished) return;
      finished = true;
      window.clearTimeout(timeoutId);
      if (!state.adPending) return;
      endAd();
      continuation();
    }

    poki.commercialBreak().then(finish, finish);
    timeoutId = window.setTimeout(finish, AD_TIMEOUT_MS);
  }

  function pauseGame(force) {
    if (state.screen !== 'game' || state.winning) return;
    if (state.busy && force !== true) return;
    if (state.hintedTile !== null) {
      state.hintedTile = null;
      renderBoard();
      updateHUD();
    }
    stopTimer();
    poki.gameplayStop();
    showScreen('paused');
    $('btn-resume').focus();
  }

  function resumeFromPause() {
    if (state.screen !== 'paused' || state.busy) return;
    beginAd();
    runCommercialBreak(function () {
      showScreen('game');
      if (state.started) {
        poki.gameplayStart();
        startTimer();
      }
      focusBoard();
    });
  }

  function startLevelWithAd(level) {
    if (state.busy || state.adPending) return;
    beginAd();
    runCommercialBreak(function () {
      startLevel(level);
    });
  }

  function restartLevel() {
    startLevelWithAd(state.level);
  }

  function replayLevel() {
    startLevelWithAd(state.level);
  }

  function nextLevel() {
    if (state.level >= Progress.MAX_LEVEL) return;
    startLevelWithAd(state.level + 1);
  }

  function bindEvents() {
    document.querySelectorAll('.mode-card').forEach(function (card) {
      card.addEventListener('click', function () {
        if (state.adPending) return;
        showLevelSelect(Number(card.dataset.size));
      });
    });

    $('btn-levels-back').addEventListener('click', returnToMenu);
    $('btn-pause').addEventListener('click', function () { pauseGame(); });
    $('btn-hint').addEventListener('click', onHint);
    $('btn-undo').addEventListener('click', onUndo);
    $('btn-resume').addEventListener('click', resumeFromPause);
    $('btn-restart').addEventListener('click', restartLevel);
    $('btn-levels-from-pause').addEventListener('click', returnToLevels);
    $('btn-next-level').addEventListener('click', nextLevel);
    $('btn-replay').addEventListener('click', replayLevel);
    $('btn-levels-from-won').addEventListener('click', returnToLevels);

    $('sound-toggle').addEventListener('click', function () {
      state.progress.muted = !state.progress.muted;
      saveProgress();
      refreshMenu();
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pauseGame(true);
    });

    document.addEventListener('pointerdown', function () {
      sound.unlock();
    }, { once: true });
  }

  function init() {
    state.progress = Progress.load(getStorage());
    bindEvents();
    refreshMenu();
    showScreen('menu');
    poki.init();
  }

  init();
})();
