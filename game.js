(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GameEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONFIG = {
    4: { size: 4, scrambleMin: 6, scrambleMax: 9, minWeight: 5 },
    5: { size: 5, scrambleMin: 8, scrambleMax: 12, minWeight: 6 },
  };

  const systems = new Map();

  function emptyBoard(size) {
    return new Uint8Array(size * size);
  }

  function cloneBoard(board) {
    return Uint8Array.from(board);
  }

  function affected(size, index) {
    const row = Math.floor(index / size);
    const col = index % size;
    const cells = [index];
    if (row > 0) cells.push(index - size);
    if (row < size - 1) cells.push(index + size);
    if (col > 0) cells.push(index - 1);
    if (col < size - 1) cells.push(index + 1);
    return cells;
  }

  function applyMove(board, size, index) {
    const next = cloneBoard(board);
    for (const cell of affected(size, index)) next[cell] ^= 1;
    return next;
  }

  function applyMoves(board, size, moves) {
    let next = cloneBoard(board);
    for (const move of moves) next = applyMove(next, size, move);
    return next;
  }

  function isSolved(board, goal, size) {
    if (board.length !== size * size || goal.length !== board.length) return false;
    for (let i = 0; i < board.length; i++) {
      if (board[i] !== goal[i]) return false;
    }
    return true;
  }

  function buildSystem(size) {
    if (systems.has(size)) return systems.get(size);
    const n = size * size;
    const rows = [];
    for (let i = 0; i < n; i++) {
      const row = new Uint8Array(n + 1);
      for (const cell of affected(size, i)) row[cell] = 1;
      rows.push(row);
    }
    const system = { n, rows };
    systems.set(size, system);
    return system;
  }

  function analyze(size, target) {
    const system = buildSystem(size);
    const n = system.n;
    const matrix = system.rows.map(function (row) { return Uint8Array.from(row); });
    if (target) {
      for (let i = 0; i < n; i++) matrix[i][n] = target[i];
    }

    const pivotOfCol = new Int32Array(n).fill(-1);
    let row = 0;

    for (let col = 0; col < n && row < n; col++) {
      let selected = row;
      while (selected < n && matrix[selected][col] === 0) selected += 1;
      if (selected === n) continue;

      if (selected !== row) {
        const swap = matrix[row];
        matrix[row] = matrix[selected];
        matrix[selected] = swap;
      }

      for (let i = 0; i < n; i++) {
        if (i !== row && matrix[i][col]) {
          for (let j = col; j <= n; j++) matrix[i][j] ^= matrix[row][j];
        }
      }

      pivotOfCol[col] = row;
      row += 1;
    }

    let consistent = true;
    for (let i = row; i < n; i++) {
      let allZero = true;
      for (let j = 0; j < n; j++) {
        if (matrix[i][j]) {
          allZero = false;
          break;
        }
      }
      if (allZero && matrix[i][n]) {
        consistent = false;
        break;
      }
    }

    const pivotCols = [];
    const freeCols = [];
    for (let col = 0; col < n; col++) {
      if (pivotOfCol[col] === -1) freeCols.push(col);
      else pivotCols.push(col);
    }

    return { n, matrix, pivotOfCol, pivotCols, freeCols, consistent };
  }

  function weightOf(vector) {
    let weight = 0;
    for (let i = 0; i < vector.length; i++) weight += vector[i];
    return weight;
  }

  function solve(board, goal, size) {
    const n = size * size;
    const target = new Uint8Array(n);
    for (let i = 0; i < n; i++) target[i] = board[i] ^ goal[i];

    const system = analyze(size, target);
    if (!system.consistent) return { moves: [], weight: 0, consistent: false };

    const particular = new Uint8Array(n);
    for (const col of system.pivotCols) {
      particular[col] = system.matrix[system.pivotOfCol[col]][n];
    }

    let best = particular;
    let bestWeight = weightOf(particular);

    if (system.freeCols.length > 0 && system.freeCols.length <= 15) {
      const basis = system.freeCols.map(function (free) {
        const vector = new Uint8Array(n);
        vector[free] = 1;
        for (const col of system.pivotCols) {
          vector[col] = system.matrix[system.pivotOfCol[col]][free];
        }
        return vector;
      });

      const combinations = 1 << basis.length;
      for (let mask = 1; mask < combinations; mask++) {
        const candidate = Uint8Array.from(particular);
        for (let k = 0; k < basis.length; k++) {
          if (mask & (1 << k)) {
            const vector = basis[k];
            for (let i = 0; i < n; i++) candidate[i] ^= vector[i];
          }
        }
        const weight = weightOf(candidate);
        if (weight < bestWeight) {
          best = candidate;
          bestWeight = weight;
        }
      }
    }

    const moves = [];
    for (let i = 0; i < n; i++) {
      if (best[i]) moves.push(i);
    }
    return { moves, weight: bestWeight, consistent: true };
  }

  function nullity(size) {
    return analyze(size, null).freeCols.length;
  }

  function randomInt(random, maxExclusive) {
    const value = Math.min(Math.max(random(), 0), 1 - Number.EPSILON);
    return Math.floor(value * maxExclusive);
  }

  function generatePuzzle(size, rng) {
    const random = rng || Math.random;
    if (!Object.hasOwn(CONFIG, size)) throw new Error('Unsupported board size: ' + size);
    const config = CONFIG[size];

    const n = size * size;
    let best = null;

    for (let attempt = 0; attempt < 50; attempt++) {
      const goal = new Uint8Array(n);
      for (let i = 0; i < n; i++) goal[i] = random() < 0.5 ? 1 : 0;

      let current = Uint8Array.from(goal);
      const scramble = config.scrambleMin
        + randomInt(random, config.scrambleMax - config.scrambleMin + 1);
      for (let step = 0; step < scramble; step++) {
        current = applyMove(current, size, randomInt(random, n));
      }

      const result = solve(current, goal, size);
      if (!result.consistent) continue;

      const puzzle = {
        goal,
        current,
        solution: result.moves,
        optimalWeight: result.weight,
      };

      if (!best || puzzle.optimalWeight > best.optimalWeight) best = puzzle;
      if (puzzle.optimalWeight >= config.minWeight) return puzzle;
    }

    if (best) return best;

    const goal = new Uint8Array(n);
    const current = applyMove(goal, size, 0);
    const result = solve(current, goal, size);
    return { goal, current, solution: result.moves, optimalWeight: result.weight };
  }

  return {
    CONFIG,
    emptyBoard,
    cloneBoard,
    affected,
    applyMove,
    applyMoves,
    isSolved,
    analyze,
    solve,
    nullity,
    generatePuzzle,
  };
});
