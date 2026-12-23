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
    humanTurnActive, legalMovesForTile,
    startDrag, onDragMove, onDragUp, renderLine,
    same: (a, b) => sameTile(a, b),
  };
`, ctx);
const app = ctx.__app;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitForHumanTurn() {
  for (let i = 0; i < 100; i++) {
    const g = app.game;
    if (g && app.humanTurnActive() && g.legalMoves().length > 0) return g;
    await sleep(100);
  }
  throw new Error('never reached a playable human turn');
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

  // The user's exact complaint: no floating clone left behind after a drop.
  check('no drag clone left in the DOM', documentStub.body.children.filter(e => e._classes.has('drag-clone')).length === 0);

  console.log(failures === 0 ? '\nDRAG TESTS PASSED' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
