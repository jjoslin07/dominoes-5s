/* Fives trainer (spinner variant) — UI wiring. */
'use strict';

const PIP_MAP = { 0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
// Die-style pip positions as % of the half face (corners/edges with equal margins).
const PIP_POS = {
  0: [24, 24], 1: [50, 24], 2: [76, 24],
  3: [24, 50], 4: [50, 50], 5: [76, 50],
  6: [24, 76], 7: [50, 76], 8: [76, 76],
};
const UNIT = 23; // px per grid unit (a tile is a 4x2 or 2x4 block = 92x46px)

let game = null;
let botTimer = null;
let bannerTimer = null;
let pendingTile = null;   // tile highlighted by Hint or awaiting an end choice
let drag = null;          // { tile, srcEl, legal:Set, startX, startY, clone, over }
let endAnchors = [];      // [{ x, y, node, edge, el }] in layout-box css px
let boardScale = 1;       // current fit-to-viewport scale of the layout box
let justDrew = null;      // tile that flips over in the hand on the next render

const $ = id => document.getElementById(id);
const fmt = t => `[${t[0]}|${t[1]}]`;
const isVertOrient = o => o === 'V' || o === 'XV';

// ---------- lifecycle ----------

function newGame() {
  clearTimeout(botTimer);
  clearTimeout(bannerTimer);
  const numPlayers = parseInt($('sel-players').value, 10);
  const target = parseInt($('sel-target').value, 10);
  const names = [myName(), ...botNames(numPlayers - 1)];
  game = new FivesGame({ numPlayers, targetScore: target, names });
  game.players[0].human = true;
  pendingTile = null;
  render();
  afterTurn();
}

function startNextHand() {
  clearTimeout(bannerTimer);
  $('banner').classList.add('hidden');
  game.startNextHand();
  pendingTile = null;
  render();
  afterTurn();
}

const difficulty = () => $('sel-difficulty').value;
const coachEnabled = () => !!$('coach-toggle').checked;

// ---------- player / bot names ----------

// Domino-flavored name pool; a random subset is drawn for the bots each game.
const BOT_NAMES = ['Muggins', 'Rig', 'Pip', 'Bones', 'Niner', 'Dommo', 'Saucer', 'Jackpot'];

function botNames(count) { return shuffle(BOT_NAMES.slice()).slice(0, count); }

function myName() {
  const v = $('name-input').value.trim();
  return v || 'You';
}

// Ask for the player's name on first load; afterwards the saved value (or the
// field's current value) is used. The field can be edited at any time.
(function initName() {
  let saved = null;
  try { saved = localStorage.getItem('fives-name'); } catch (e) { /* headless */ }
  if (saved === null && typeof prompt === 'function') {
    const entered = prompt('What should we call you?', 'You');
    saved = (entered && entered.trim()) ? entered.trim().slice(0, 16) : 'You';
    try { localStorage.setItem('fives-name', saved); } catch (e) { /* ignore */ }
  }
  $('name-input').value = saved || 'You';
})();

$('name-input').addEventListener('input', () => {
  if (game && game.players[0]) { game.players[0].name = myName(); render(); }
});
$('name-input').addEventListener('change', () => {
  const v = $('name-input').value.trim();
  if (v) { try { localStorage.setItem('fives-name', v); } catch (e) { /* ignore */ } }
});

// ---------- rendering ----------

function tileEl(tile, orient) {
  const el = document.createElement('div');
  const vert = isVertOrient(orient);
  el.className = 'tile ' + (vert ? 'vert' : 'horiz');
  // DOM order top-to-bottom / left-to-right; for vertical tiles the top half
  // is tile[1] and the bottom half is tile[0].
  const order = vert ? [1, 0] : [0, 1];
  let first = true;
  for (const i of order) {
    if (!first) {
      const d = document.createElement('div');
      d.className = 'divider';
      el.appendChild(d);
    }
    first = false;
    const half = document.createElement('div');
    half.className = 'half';
    for (let k = 0; k < 9; k++) {
      if (PIP_MAP[tile[i]].includes(k)) {
        const p = document.createElement('div');
        p.className = 'pip';
        const [x, y] = PIP_POS[k];
        p.style.left = x + '%';
        p.style.top = y + '%';
        half.appendChild(p);
      }
    }
    el.appendChild(half);
  }
  return el;
}

const humanTurnActive = () => game && !game.handOver && !game.gameOver && game.turn === 0;

function render() {
  $('status-line').textContent = `Round ${game.roundNum} · target ${game.targetScore} · boneyard ${game.boneyard.length}`;
  renderLine();
  renderCount();
  renderHand();
  renderBoneyard();
  renderScores();
  renderLog();
  updateActionBar();
}

// Live Fives count: the running total of all open arm ends, shown in the
// corner of the table. Glows green when it's a multiple of 5 (a score).
function renderCount() {
  const lineEl = $('line');
  const total = game.layout.scoreTotal();
  const scoring = total % 5 === 0 && total > 0;
  const badge = document.createElement('div');
  badge.className = 'board-count' + (scoring ? ' scoring' : '');
  badge.textContent = scoring ? `Count ${total} — FIVES!` : `Count ${total}`;
  lineEl.appendChild(badge);
}

// Boneyard: a deck of face-down tiles off to the right of the hand. In draw
// mode (your turn, nothing playable) the top tile pulses — click to draw.
function renderBoneyard() {
  const el = $('boneyard');
  el.innerHTML = '';
  const n = game.boneyard.length;
  const drawMode = humanTurnActive() && game.mustDraw() && n > 0;
  if (drawMode) el.classList.add('draw-mode'); else el.classList.remove('draw-mode');
  if (n === 0) {
    const e = document.createElement('span');
    e.className = 'bone-empty';
    e.textContent = 'boneyard empty';
    el.appendChild(e);
    return;
  }
  const shown = Math.min(n, 10);
  for (let i = 0; i < shown; i++) {
    const d = document.createElement('div');
    d.className = 'tile-back' + (i === shown - 1 ? ' top' : '');
    d.style.left = (4 + i * 2.5) + 'px';
    d.style.top = (16 - i * 1.5) + 'px';
    d.style.zIndex = String(i);
    el.appendChild(d);
  }
  const badge = document.createElement('span');
  badge.className = 'bone-count';
  badge.textContent = String(n);
  el.appendChild(badge);
  if (drawMode) el.onclick = drawFromBoneyard; else el.onclick = null;
}

// One click = one draw. The tile flips over in the hand; if it fits you must
// play it now, otherwise keep drawing until the boneyard runs out (pass).
function drawFromBoneyard() {
  if (!humanTurnActive() || !game.mustDraw()) return;
  const t = game.draw();
  if (!t) return; // empty boneyard — afterTurn handles the pass
  justDrew = t;
  render();
  if (!game.mustDraw()) {
    pendingTile = t; // the drawn tile is the only playable one — it's your move
    setCoach(`You drew [${t[0]}|${t[1]}] — it fits, so you must play it now. Drag it onto the open end.`, []);
  } else {
    setCoach(`You drew [${t[0]}|${t[1]}] — it doesn't fit. Click another face-down tile.`, []);
    if (game.boneyard.length === 0) {
      // Ran out of draws: pass after a beat.
      botTimer = setTimeout(() => {
        setCoach('The boneyard is empty and nothing fits — you pass.', []);
        game.resolveDrawTurn();
        render();
        afterTurn();
      }, 900);
    }
  }
}

function layoutBounds() {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of game.layout.nodes.values()) {
    const w = isVertOrient(n.orient) ? 2 : 4;
    const h = isVertOrient(n.orient) ? 4 : 2;
    minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + w - 1);
    minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y + h - 1);
  }
  return { minX, maxX, minY, maxY };
}

function renderLine() {
  const lineEl = $('line');
  lineEl.innerHTML = '';
  endAnchors = [];
  const L = game.layout;
  if (L.nodes.size === 0) {
    lineEl.innerHTML = '<span class="empty-line">The table is empty — the leader plays any tile. The first double played becomes the SPINNER.</span>';
    return;
  }
  const b = layoutBounds();
  const boxW = (b.maxX - b.minX + 1) * UNIT;
  const boxH = (b.maxY - b.minY + 1) * UNIT;
  // Auto-zoom: the camera scale is computed first so markers can keep a
  // constant on-screen size at any zoom. The whole board scales down so the
  // entire line always fits in the visible table area — no scrolling.
  const avail = boardAvail();
  const scale = avail ? Math.min(1, avail.w / boxW, avail.h / boxH) : 1;
  boardScale = scale;
  const box = document.createElement('div');
  box.className = 'layout-box';
  box.style.width = boxW + 'px';
  box.style.height = boxH + 'px';

  for (const n of L.nodes.values()) {
    const el = tileEl(n.tile, n.orient);
    const vert = isVertOrient(n.orient);
    const left = (n.x - b.minX) * UNIT;
    const top = (b.maxY + 1 - (n.y + (vert ? 4 : 2))) * UNIT;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    if (n.spinner) {
      const badge = document.createElement('span');
      badge.className = 'spin-badge';
      badge.textContent = 'spinner';
      badge.style.fontSize = Math.max(9, 9 / scale) + 'px'; // constant screen size
      el.appendChild(badge);
    }
    box.appendChild(el);
  }

  // Open-end markers: where tiles can be attached right now. Dots are sized
  // in layout px so they keep a constant, aimable on-screen size at any zoom.
  const dotPx = Math.max(14, Math.min(48, 14 / scale));
  for (const end of L.openEnds()) {
    const pt = L.endPoint(end.node, end.edge);
    const x = (pt.x - b.minX) * UNIT;
    const y = ((b.maxY + 1) - pt.y) * UNIT;
    const dot = document.createElement('div');
    dot.className = 'end-dot';
    dot.style.left = x + 'px';
    dot.style.top = y + 'px';
    dot.style.width = dotPx + 'px';
    dot.style.height = dotPx + 'px';
    box.appendChild(dot);
    endAnchors.push({ x, y, node: end.node, edge: end.edge, el: dot });
  }

  const wrap = document.createElement('div');
  wrap.className = 'layout-scale';
  wrap.style.width = boxW * scale + 'px';
  wrap.style.height = boxH * scale + 'px';
  if (scale < 1) {
    box.style.transform = `scale(${scale})`;
    box.style.transformOrigin = 'top left';
  }
  wrap.appendChild(box);
  lineEl.appendChild(wrap);
}

// Available pixel space inside the table area for the (unscaled) board.
function boardAvail() {
  const el = $('line');
  if (!el.clientWidth || !el.clientHeight) return null; // headless stub
  const cs = getComputedStyle(el);
  const px = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const py = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  return { w: el.clientWidth - px, h: el.clientHeight - py };
}

function renderHand() {
  const handEl = $('hand');
  handEl.innerHTML = '';
  const p = game.players[0];
  const myTurn = humanTurnActive();
  $('hand-label').textContent = myTurn
    ? (game.mustDraw()
        ? (game.boneyard.length > 0
            ? 'No playable tile — click the face-down boneyard tiles to draw one at a time.'
            : 'No playable tile and the boneyard is empty — you will pass.')
        : 'Your turn — drag a glowing tile onto an open end (or tap it).')
    : `Your hand · ${pipsOfTotal(p.hand)} pips`;

  const playableKeys = new Set();
  if (myTurn) for (const m of game.legalMoves()) playableKeys.add(tileKey(m.tile));

  for (const t of p.hand) {
    const tile = tileEl(t, 'H');
    if (myTurn && playableKeys.has(tileKey(t))) tile.classList.add('playable');
    else if (myTurn) tile.classList.add('dimmed');
    if (pendingTile && sameTile(pendingTile, t)) tile.classList.add('suggested');
    let holder = tile;
    if (justDrew && sameTile(justDrew, t)) {
      // Land face-down, then flip over to reveal the pips.
      const flip = document.createElement('div');
      flip.className = 'flipper';
      const back = document.createElement('div');
      back.className = 'tile-back flip-back';
      tile.classList.add('flip-front');
      flip.appendChild(back);
      flip.appendChild(tile);
      setTimeout(() => flip.classList.add('flipped'), 40);
      holder = flip;
    }
    holder.addEventListener('pointerdown', e => startDrag(e, tile, t));
    handEl.appendChild(holder);
  }
  justDrew = null;
}

function renderScores() {
  const sb = $('scoreboard');
  sb.innerHTML = '';
  game.players.forEach((p, i) => {
    const row = document.createElement('div');
    const active = !game.handOver && !game.gameOver && game.turn === i;
    row.className = 'score-row' + (i === 0 ? ' you' : '') + (active ? ' turn' : '');
    row.innerHTML = `<span class="name">${p.name}</span>` +
      `<span>${p.score} pts<span class="pips"> · ${pipsOfTotal(p.hand)} pips</span></span>`;
    // Bots show their hand as a fan of face-down tiles (one per tile held).
    if (!p.human) {
      const hand = document.createElement('div');
      hand.className = 'bot-hand';
      for (let k = 0; k < p.hand.length; k++) {
        const t = document.createElement('span');
        t.className = 'mini-back';
        hand.appendChild(t);
      }
      row.appendChild(hand);
    }
    sb.appendChild(row);
  });
}

function renderLog() {
  const log = $('log');
  log.innerHTML = '';
  for (const e of game.events.slice(-60)) {
    const d = document.createElement('div');
    if (/scores \d+|dominoes|blocked/i.test(e.msg)) d.className = 'scored';
    d.textContent = e.msg;
    log.appendChild(d);
  }
  log.scrollTop = log.scrollHeight;
}

function updateActionBar() {
  const myTurn = humanTurnActive();
  $('btn-hint').disabled = !myTurn;
  if (!pendingTile) clearMovePicker();
}

// ---------- end labels & move picker ----------

function endLabel(node, edge) {
  if (!node.double) {
    if (isVertOrient(node.orient)) return edge === 'h0' ? 'the bottom of that arm' : 'the top of that arm';
    return edge === 'h0' ? 'the left end of the line' : 'the right end of the line';
  }
  const g = node.sideGeom || {};
  if (edge === 's0' || edge === 's1') {
    const d = (g[edge] || '?').toLowerCase();
    return `the ${d} side of the [${node.tile[0]}|${node.tile[1]}]`;
  }
  const which = node.orient === 'XV' ? (edge === 'e0' ? 'bottom' : 'top') : (edge === 'e0' ? 'left' : 'right');
  return `the ${which} end of the [${node.tile[0]}|${node.tile[1]}]`;
}

function clearMovePicker() {
  const pk = $('move-picker');
  pk.innerHTML = '';
  pk.classList.add('hidden');
}

// Show one button per legal end for a tile that fits several.
function showMovePicker(t) {
  const moves = game.legalMoves().filter(m => sameTile(m.tile, t));
  if (moves.length <= 1) return;
  const pk = $('move-picker');
  pk.innerHTML = '';
  const label = document.createElement('span');
  label.textContent = 'Play on:';
  pk.appendChild(label);
  for (const m of moves) {
    const b = document.createElement('button');
    b.textContent = endLabel(m.node, m.edge);
    b.addEventListener('click', () => doHumanMove(t, m.node, m.edge));
    pk.appendChild(b);
  }
  pk.classList.remove('hidden');
}

// ---------- drag & drop ----------

function legalMovesForTile(t) {
  return game.legalMoves().filter(m => sameTile(m.tile, t));
}

function startDrag(e, srcEl, t) {
  if (!humanTurnActive()) return;
  const moves = legalMovesForTile(t);
  if (moves.length === 0 && game.layout.nodes.size > 0) return; // not playable
  e.preventDefault();
  clearMovePicker();
  drag = {
    tile: t, srcEl, startX: e.clientX, startY: e.clientY, clone: null, over: null,
    legal: new Set(moves.map(m => m.node ? `${m.node.id}:${m.edge}` : 'lead')),
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragUp);
  window.addEventListener('pointercancel', cancelDrag);
}

function endDragListeners() {
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragUp);
  window.removeEventListener('pointercancel', cancelDrag);
}

function beginVisualDrag() {
  const clone = drag.srcEl.cloneNode(true);
  clone.className = 'tile horiz drag-clone';
  document.body.appendChild(clone);
  drag.clone = clone;
  drag.srcEl.classList.add('dragging-src');
  // Highlight the open ends this tile can legally fill.
  for (const a of endAnchors) {
    if (drag.legal.has(`${a.node.id}:${a.edge}`)) a.el.classList.add('drop-ok');
  }
}

function positionClone(x, y) {
  const r = drag.clone.getBoundingClientRect();
  drag.clone.style.left = (x - r.width / 2) + 'px';
  drag.clone.style.top = (y - r.height / 2) + 'px';
}

// Drop reach in screen px. Grows as the board zooms out so open ends stay
// easy to hit when tiles are small on screen.
function dropReach() { return Math.max(48, 30 / boardScale); }

// All legal open ends for this drag, sorted by screen distance to (x,y).
function legalEndsNear(x, y, legal) {
  const out = [];
  for (const a of endAnchors) {
    if (!legal.has(`${a.node.id}:${a.edge}`)) continue;
    const boxRect = a.el.parentElement.getBoundingClientRect();
    const ax = boxRect.left + a.x * boardScale, ay = boxRect.top + a.y * boardScale;
    out.push({ a, d: Math.hypot(x - ax, y - ay) });
  }
  out.sort((p, q) => p.d - q.d);
  return out;
}

// Nearest legal open end within reach of the pointer, or null.
function dropTargetAt(x, y, legal) {
  if (game.layout.nodes.size === 0) {
    const lr = $('line').getBoundingClientRect();
    return x >= lr.left - 40 && x <= lr.right + 40 && y >= lr.top - 40 && y <= lr.bottom + 40 ? 'lead' : null;
  }
  const near = legalEndsNear(x, y, legal).filter(p => p.d <= dropReach());
  return near.length ? near[0].a : null;
}

function updateDropHot(over) {
  for (const a of endAnchors) a.el.classList.toggle('drop-hot', a === over);
}

function cleanupDragVisuals(d) {
  if (d && d.clone) d.clone.remove();
  document.querySelectorAll('.tile.dragging-src').forEach(el => el.classList.remove('dragging-src'));
  for (const a of endAnchors) a.el.classList.remove('drop-ok', 'drop-hot');
}

function onDragMove(e) {
  if (!drag) return;
  if (!drag.clone && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 6) {
    beginVisualDrag();
    positionClone(e.clientX, e.clientY);
  }
  if (drag.clone) {
    positionClone(e.clientX, e.clientY);
    const over = dropTargetAt(e.clientX, e.clientY, drag.legal);
    if (over !== drag.over) { drag.over = over; updateDropHot(over); }
  }
}

function onDragUp(e) {
  if (!drag) return;
  endDragListeners();
  const d = drag;
  drag = null;
  cleanupDragVisuals(d);
  if (d.clone) {
    if (game.layout.nodes.size === 0) {
      if (dropTargetAt(e.clientX, e.clientY, d.legal) === 'lead') doHumanMove(d.tile, null, null);
      return;
    }
    const near = legalEndsNear(e.clientX, e.clientY, d.legal).filter(p => p.d <= dropReach());
    if (near.length === 1 || (near.length > 1 && near[1].d - near[0].d >= 12)) {
      // Clear single target — or a nearest end clearly ahead of the rest.
      doHumanMove(d.tile, near[0].a.node, near[0].a.edge);
    } else if (near.length > 1) {
      // Right between two open ends: don't guess, let the player choose.
      onTileClick(d.tile);
    } else {
      // Missed every end: forgive a near miss when the tile fits only one end.
      const all = legalEndsNear(e.clientX, e.clientY, d.legal);
      if (all.length === 1 && all[0].d <= 120) doHumanMove(d.tile, all[0].a.node, all[0].a.edge);
    }
  } else {
    onTileClick(d.tile); // simple tap → existing behavior
  }
}

function cancelDrag() {
  if (!drag) return;
  endDragListeners();
  const d = drag;
  drag = null;
  cleanupDragVisuals(d);
}

// ---------- interaction ----------

function onTileClick(t) {
  if (!humanTurnActive()) return;
  const moves = legalMovesForTile(t);
  if (moves.length === 0) return; // not playable — ignore
  pendingTile = null;
  clearMovePicker();
  if (game.layout.nodes.size === 0) { doHumanMove(t, null, null); return; } // lead
  if (moves.length === 1) doHumanMove(t, moves[0].node, moves[0].edge);
  else showMovePicker(t);
}

function doHumanMove(t, node, edge) {
  pendingTile = null;
  clearMovePicker();
  game.play(t, node, edge);
  render();
  afterTurn();
}

// ---------- turn flow ----------

function afterTurn() {
  if (game.gameOver) {
    showBanner('Game over', `${game.players[game.winner].name} wins the game!`, 'Play again', newGame);
    return;
  }
  if (game.handOver) {
    const w = game.winner != null ? game.players[game.winner] : null;
    const msg = w ? `Hand over — ${w.name} takes the end-of-hand bonus.` : 'Hand blocked with a tie — no one scores.';
    showBanner('Hand over', `${msg} Next hand starts in a few seconds…`, 'Next hand now', startNextHand);
    bannerTimer = setTimeout(startNextHand, 4500);
    return;
  }
  const cur = game.players[game.turn];
  if (!cur.human) {
    botTimer = setTimeout(botTurn, 750);
  } else if (game.mustDraw()) {
    if (game.boneyard.length === 0) {
      // Nothing left to draw — pass after a beat.
      botTimer = setTimeout(() => {
        setCoach('You have no playable tile and the boneyard is empty — you pass.', []);
        game.resolveDrawTurn();
        render();
        afterTurn();
      }, 900);
    } else {
      // Interactive draw: the player picks face-down tiles one at a time.
      setCoach(`You have no playable tile. Click the face-down boneyard tiles (right of your hand) to draw one at a time until one fits.`, []);
    }
  }
}

function botTurn() {
  if (!game || game.handOver || game.gameOver) return;
  const cur = game.players[game.turn];
  if (cur.human) return;
  const m = chooseMove(game, difficulty());
  if (!m) {
    if (coachEnabled()) setCoach(`${cur.name} has no playable tile — must draw from the boneyard until one fits (or it runs out).`, []);
    game.resolveDrawTurn();
  } else {
    if (coachEnabled()) {
      const ev = evaluateMove(game, m); // capture reasons before applying the move
      const where = m.node ? endLabel(m.node, m.edge) : 'the table (lead)';
      setCoach(`${cur.name} played ${fmt(m.tile)} on ${where}.`, ev.reasons);
    }
    game.play(m.tile, m.node, m.edge);
  }
  render();
  afterTurn();
}

// ---------- coach / hints ----------

function setCoach(text, reasons) {
  const el = $('coach-text');
  el.innerHTML = '';
  el.appendChild(document.createTextNode(text));
  if (reasons.length) {
    const ul = document.createElement('ul');
    for (const r of reasons) {
      const li = document.createElement('li');
      li.textContent = r;
      ul.appendChild(li);
    }
    el.appendChild(ul);
  }
}

function showBanner(title, msg, btnLabel, fn) {
  clearTimeout(bannerTimer);
  const b = $('banner');
  b.innerHTML = `<div class="card"><h3>${title}</h3><p>${msg}</p><button id="banner-btn">${btnLabel}</button></div>`;
  $('banner-btn').addEventListener('click', () => { b.classList.add('hidden'); fn(); });
  b.classList.remove('hidden');
}

// ---------- init ----------

// Coach on/off — hides the coach panel and stops narrating bot moves.
// The choice is remembered between sessions (Hint always keeps working).
try {
  if (localStorage.getItem('fives-coach') === '0') $('coach-toggle').checked = false;
} catch (e) { /* headless test env has no localStorage */ }
$('coach-toggle').addEventListener('change', () => {
  $('coach-panel').classList.toggle('hidden', !coachEnabled());
  try { localStorage.setItem('fives-coach', coachEnabled() ? '1' : '0'); } catch (e) { /* ignore */ }
});
$('coach-panel').classList.toggle('hidden', !coachEnabled());

// Refit the board (auto-zoom) when the window resizes.
let resizeTimer = null;
window.addEventListener('resize', () => {
  if (resizeTimer) clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (game && !drag) renderLine(); }, 120);
});

$('btn-new').addEventListener('click', newGame);
$('btn-hint').addEventListener('click', () => {
  if (!humanTurnActive()) return;
  const h = hintFor(game);
  if (h.type === 'draw') { setCoach(h.text, []); return; }
  pendingTile = h.best.m.tile; // highlight the suggested tile + its end
  render();
  // Show EVERY end the suggested tile can legally fill — the white one is the
  // recommended move, the green ones are the player's other options.
  const tileEnds = new Set(legalMovesForTile(h.best.m.tile).map(m => m.node ? `${m.node.id}:${m.edge}` : 'lead'));
  for (const a of endAnchors) {
    if (tileEnds.has(`${a.node.id}:${a.edge}`)) a.el.classList.add('drop-ok');
    if (h.best.m.node && a.node === h.best.m.node && a.edge === h.best.m.edge) a.el.classList.add('drop-ok', 'hinted');
  }
  const where = h.best.m.node ? endLabel(h.best.m.node, h.best.m.edge) : 'the table (lead)';
  setCoach(`Suggested: play ${fmt(h.best.m.tile)} on ${where}.`, h.best.reasons);
});

newGame();
