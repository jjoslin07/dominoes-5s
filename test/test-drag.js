// Regression test for drag-and-drop: simulates pointerdown/move/up through
// the real app.js code with a minimal DOM stub, and verifies that a dropped
// tile is actually played and no floating clone is left behind.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const base = path.join(__dirname, '..', 'js');

// ---- minimal DOM stub ----
function makeEl(tag) {
  const el = {
    tag, children: [], parentElement: null, style: {},
    _classes: new Set(),
    innerHTML: '', textContent: '', disabled: false, value: '',
    scrollTop: 0, scrollHeight: 0, clientWidth: 0, clientHeight: 0,
    appendChild(c) { el.children.push(c); c.parentElement = el; return c; },
    remove() {
      if (el.parentElement) {
        el.parentElement.children = el.parentElement.children.filter(x => x !== el);
        el.parentElement = null;
      }
    },
    addEventListener() {},
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    cloneNode() { return makeEl(tag); },
  };
  el.classList = {
    add: (...cs) => cs.forEach(c => el._classes.add(c)),
    remove: (...cs) => cs.forEach(c => el._classes.delete(c)),
    toggle(c, force) {
      if (force === undefined) { el._classes.has(c) ? el._classes.delete(c) : el._classes.add(c); }
      else if (force) el._classes.add(c);
      else el._classes.delete(c);
    },
    contains: c => el._classes.has(c),
  };
  Object.defineProperty(el, 'className', {
    set(v) { el._classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
    get() { return [...el._classes].join(' '); },
  });
  return el;
}

const ids = {};
const documentStub = {
  getElementById: id => ids[id] || (ids[id] = makeEl(id)),
  createElement: tag => makeEl(tag),
  createTextNode: text => ({ tag: '#text', text }),
  querySelectorAll: () => [],
  body: makeEl('body'),
};
const windowStub = { addEventListener() {}, removeEventListener() {} };

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.log(`FAIL  ${name}`); }
}

// ---- load the app ----
const ctx = {
  console, Math, Date, setTimeout, clearTimeout, document: documentStub, window: windowStub,
  getComputedStyle: () => ({ paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' }),
};
vm.createContext(ctx);
for (const f of ['game.js', 'ai.js', 'app.js']) {
  vm.runInContext(fs.readFileSync(path.join(base, f), 'utf8'), ctx, { filename: f });
}
vm.runInContext(`
  globalThis.__app = {
    get game() { return game; },
    get anchors() { return endAnchors; },
    get boardScale() { return boardScale; },
    humanTurnActive, legalMovesForTile, doHumanMove, newGame, render, drawFromBoneyard,
    startDrag, onDragMove, onDragUp, renderLine,
    legalEndsNear, dropReach,
    same: (a, b) => sameTile(a, b),
  };
`, ctx);
const app = ctx.__app;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitForHumanTurn() {
  for (let i = 0; i < 200; i++) {
    const g = app.game;
    if (g && app.humanTurnActive() && !g.mustDraw()) return g;
    // Interactive draw: pull face-down tiles until one fits (or the pass
    // auto-resolves when the boneyard runs out).
    if (g && app.humanTurnActive() && g.mustDraw() && g.boneyard.length > 0) app.drawFromBoneyard();
    await sleep(100);
  }
  throw new Error('never reached a playable human turn');
}

// Wait for a human turn where a hand tile fits 2+ different open ends.
async function waitForMultiEndTurn() {
  for (let i = 0; i < 300; i++) {
    if (app.game && app.game.gameOver) app.newGame();
    const g = app.game;
    if (g && app.humanTurnActive()) {
      if (g.mustDraw()) {
        if (g.boneyard.length > 0) app.drawFromBoneyard();
        await sleep(100);
        continue;
      }
      for (const t of g.players[0].hand) {
        const ms = app.legalMovesForTile(t).filter(m => m.node);
        if (ms.length >= 2) return { g, tile: t, moves: ms };
      }
      // Keep the game progressing.
      const any = g.legalMoves();
      if (any.length > 0) app.doHumanMove(any[0].tile, any[0].node, any[0].edge);
    }
    await sleep(100);
  }
  throw new Error('never reached a multi-end human turn');
}

function dragToAndDrop(tile, x, y) {
  const srcEl = makeEl('div');
  app.startDrag({ clientX: 5, clientY: 5, preventDefault() {} }, srcEl, tile);
  app.onDragMove({ clientX: 500, clientY: 500 }); // far away → begins visual drag
  app.onDragMove({ clientX: x, clientY: y });     // hover over the target
  app.onDragUp({ clientX: x, clientY: y });       // drop
}

(async () => {
  // Case 1: leading on an empty table (only when it is actually our turn).
  {
    const g = app.game;
    const tilesOnBoard0 = g.layout.nodes.size;
    const hand0 = g.players[0].hand.length;
    if (tilesOnBoard0 === 0 && app.humanTurnActive()) {
      const tile = g.players[0].hand[0];
      dragToAndDrop(tile, 0, 0); // drop at the center of the (stub) table
      check('lead drop plays the tile', app.game.layout.nodes.size === tilesOnBoard0 + 1);
      check('lead drop removes tile from hand', app.game.players[0].hand.length === hand0 - 1);
    }
  }

  // Case 2: dropping on a specific open end mid-game.
  {
    const g = await waitForHumanTurn();
    const move = g.legalMoves()[0];
    const anchor = app.anchors.find(a => a.node === move.node && a.edge === move.edge);
    check('open-end anchor exists for the legal move', !!anchor);
    const hand0 = g.players[0].hand.length;
    const onBoard0 = g.layout.nodes.size;
    dragToAndDrop(move.tile, anchor.x, anchor.y);
    check('end drop plays the tile on that end', app.game.layout.nodes.size === onBoard0 + 1);
    check('end drop removes tile from hand', app.game.players[0].hand.length === hand0 - 1);
  }

  // Case 3: auto-zoom — a cramped viewport must scale the board down to fit.
  {
    const line = documentStub.getElementById('line');
    line.clientWidth = 50; line.clientHeight = 30; // smaller than any single tile
    app.renderLine();
    const wrap = line.children[line.children.length - 1];
    check('layout-scale wrapper is used for the board', !!(wrap && wrap._classes.has('layout-scale')));
    const box = wrap && wrap.children[0];
    check('board is scaled down when it overflows the viewport',
      !!(box && box.style.transform && /^scale\(0\./.test(box.style.transform)));
    check('boardScale tracks the applied fit scale', app.boardScale > 0 && app.boardScale < 1);
    line.clientWidth = 0; line.clientHeight = 0; // back to headless defaults
  }

  // Case 4: the user's "it only lets me play where the hint wants" report.
  // When a drop lands BETWEEN two legal ends, the game must not guess — it
  // must let the player choose (move picker) instead of forcing one end.
  {
    const { g, tile, moves } = await waitForMultiEndTurn();
    const lineEl = documentStub.getElementById('line');
    lineEl.clientWidth = 60; lineEl.clientHeight = 60; // forces scale < 1
    app.renderLine();
    const scale = app.boardScale;
    check('ambiguous-drop test runs zoomed out', scale > 0 && scale < 1);
    const wrapEl = lineEl.children[lineEl.children.length - 1];
    const boxEl = wrapEl.children[0];
    const OX = 100, OY = 100;
    boxEl.getBoundingClientRect = () => ({ left: OX, top: OY, right: 0, bottom: 0, width: 0, height: 0 });
    const sp = a => ({ x: OX + a.x * scale, y: OY + a.y * scale });
    const opts = moves.map(m => app.anchors.find(a => a.node === m.node && a.edge === m.edge))
                      .filter(a => a);
    const legalSet = new Set(moves.map(m => `${m.node.id}:${m.edge}`));
    // Find a point that is genuinely ambiguous: within reach of two of this
    // tile's legal ends with no clear winner.
    let mid = null;
    outer:
    for (let i = 0; i < opts.length; i++) {
      for (let j = i + 1; j < opts.length; j++) {
        const p = sp(opts[i]), q = sp(opts[j]);
        const cand = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        const near = app.legalEndsNear(cand.x, cand.y, legalSet);
        const inReach = near.filter(o => o.d <= app.dropReach());
        if (inReach.length >= 2 && inReach[1].d - inReach[0].d < 12 &&
            inReach.slice(0, 2).every(o => o.a === opts[i] || o.a === opts[j])) {
          mid = cand; break outer;
        }
      }
    }
    check('an ambiguous drop position exists between two legal ends', !!mid);
    if (mid) {
      const hand0 = app.game.players[0].hand.length;
      dragToAndDrop(tile, mid.x, mid.y);
      check('ambiguous drop does not auto-play the tile', app.game.players[0].hand.length === hand0);
      const pk = documentStub.getElementById('move-picker');
      check('ambiguous drop offers the move picker', !pk.classList.contains('hidden') && pk.children.length >= 2);
      pk.children.length = 0; pk.classList.add('hidden');
    }
    lineEl.clientWidth = 0; lineEl.clientHeight = 0;
  }

  // Case 5: interactive boneyard — a stuck player draws face-down tiles one
  // at a time (with the flip animation) until one fits or the pile is empty.
  {
    const g = await waitForHumanTurn();
    // Sabotage the hand: shelve every currently playable tile so nothing fits.
    while (!g.mustDraw() && g.players[0].hand.length > 1) {
      const fit = g.legalMoves()[0];
      if (!fit) break;
      const idx = g.players[0].hand.findIndex(t => app.same(t, fit.tile));
      if (idx < 0) break;
      g.boneyard.push(g.players[0].hand.splice(idx, 1)[0]);
    }
    if (g.mustDraw() && g.boneyard.length > 0) {
      app.render();
      const boneEl = documentStub.getElementById('boneyard');
      check('boneyard renders face-down tiles', boneEl.children.some(c => c._classes.has('tile-back')));
      check('boneyard is in draw mode when stuck', boneEl.classList.contains('draw-mode'));
      const boneBefore = g.boneyard.length;
      const handBefore = g.players[0].hand.length;
      app.drawFromBoneyard();
      check('one click draws exactly one tile',
        app.game.boneyard.length === boneBefore - 1 && app.game.players[0].hand.length === handBefore + 1);
      check('drawn tile lands in the hand face-down to flip over',
        documentStub.getElementById('hand').children.some(c => c._classes.has('flipper')));
      let guard = 0;
      while (app.game.mustDraw() && app.game.boneyard.length > 0 && guard++ < 40) app.drawFromBoneyard();
      check('drawing continues until a tile fits or the boneyard empties',
        !app.game.mustDraw() || app.game.boneyard.length === 0);
    } else {
      console.log('  skip  case 5 (no stuck state available this run)');
    }
  }

  // The user's exact complaint: no floating clone left behind after a drop.
  check('no drag clone left in the DOM', documentStub.body.children.filter(e => e._classes.has('drag-clone')).length === 0);

  console.log(failures === 0 ? '\nDRAG TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
