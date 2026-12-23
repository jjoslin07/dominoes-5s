/* Fives ("Five Up" / All Fives spinner variant) — rules engine.
 *
 * Rules implemented (pagat.com "All Fives" + gamefarm.jp Five Up placement):
 *  - Double-six set, 28 tiles. Everyone is dealt 7 tiles; the rest form the
 *    boneyard (with 4 players there is none — you just pass when stuck).
 *  - First player by lot (each draws one tile; highest pip total leads).
 *    Next hand is led by the previous winner (random if blocked).
 *  - The layout is a TREE of tiles. Normal tiles connect half-to-half and an
 *    arm may bend 90 degrees at any time for space.
 *  - Doubles are played crosswise (T-shaped) on the arm they attach to. A
 *    non-spinner double has exactly one open continuation: its free side,
 *    which continues the arm in a straight line.
 *  - The FIRST double played in a hand is the SPINNER. It opens up to four
 *    arms (two sides + two ends). Its two SIDES must be filled before its
 *    ENDS become playable; afterwards all open arm ends are playable.
 *  - Scoring: after every play, ALL open arm ends are totaled. A double at
 *    the end of an arm counts BOTH halves while it sits there T-shaped with
 *    no tile on its free side (a [5|5] end is worth 10). The spinner counts
 *    both halves until tiles have been played against both of its sides;
 *    after that it contributes nothing. If the total is a multiple of 5,
 *    the player who just moved scores that number.
 *  - No playable tile? Draw from the boneyard until you can play or it is
 *    empty; a drawn playable tile must be played immediately. Empty
 *    boneyard and still stuck => pass. Hand ends when everyone has passed
 *    in a row (blocked) or someone plays their last tile ("dominoes").
 *  - End of hand: the winner scores the sum of pips left in opponents'
 *    hands, rounded to the nearest multiple of 5 (1-2 rounds down, 3-4 up).
 *    Blocked hand: fewest-pip player wins; tie => no one scores.
 *  - Game = repeated hands until someone reaches the target score.
 */
'use strict';

const FULL_SET = (() => {
  const t = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) t.push([a, b]);
  return t; // 28 tiles
})();

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pipsOf = t => t[0] + t[1];
const tileKey = t => t[0] <= t[1] ? `${t[0]}-${t[1]}` : `${t[1]}-${t[0]}`;
const sameTile = (a, b) => a[0] === b[0] && a[1] === b[1];

function roundToFive(n) { // 1-2 down, 3-4 up
  const r = n % 5;
  return r <= 2 ? n - r : n + (5 - r);
}

// ---------- layout tree ----------
//
// Coordinates are grid units (1/4 of a tile's long side). A tile occupies a
// 4x2 or 2x4 grid block, so a crosswise double can be centered exactly on an
// arm's centerline or on another double's center — as in the physical game.
//
// Each placed tile is a node:
//   { id, tile:[a,b], double, spinner,
//     parent: parentId|null, attachEdge: this node's own consumed edge
//       ('h0'/'h1' for simple children — the half that faces the parent;
//       's0' for doubles — one side is consumed by convention),
//     parentEdge: the parent's edge this child filled (the move target),
//     orient: 'H','V' or crosswise 'XH'/'XV',
//     x,y: H/XH — top-left of the 4x2 block; V/XV — bottom-left of the 2x4
//          block (tile[0] is the left/bottom half),
//     sideGeom: doubles only — {s0:'W'|'E'|'N'|'S', s1:<other>} }
//
// A node's open attachment points are derived on demand by openEnds():
//   - normal tile: its free half (value = that half).
//   - non-spinner double: its free side only (continues the arm straight);
//     value v.
//   - spinner double: up to 4 points — sides 's0'/'s1' and ends 'e0'/'e1',
//     each value v. Ends are locked until both sides are filled (a side
//     already occupied by the arm counts as filled).

class Layout {
  constructor() {
    this.nodes = new Map();
    this.order = [];      // node ids in play order (parents always precede children)
    this.rootId = null;
    this.spinnerId = null; // first double played in the hand
    this.cells = new Map(); // "x,y" -> nodeId, for collision-aware placement
  }

  cellKey(x, y) { return x + ',' + y; }

  // Add a tile attached to parentNode's open `edge` (or as the lead tile).
  // Arms continue straight; doubles sit crosswise in a T-shape. Returns
  // { node, placed } where `placed` is the tile oriented in layout coords.
  add(tile, parentNode, edge) {
    const id = this.nodes.size + 1;
    const node = {
      id, tile: null, double: tile[0] === tile[1], spinner: false,
      parent: parentNode ? parentNode.id : null,
      attachEdge: null, parentEdge: edge || null,
      orient: 'H', x: 0, y: 0, sideGeom: null,
    };
    this.nodes.set(id, node);
    this.order.push(id);

    if (!this.rootId) {
      this.rootId = id;
      // Lead tile: simple lies horizontal (larger half to the right); a lead
      // double is crosswise and becomes the spinner.
      if (node.double) {
        node.orient = 'XV';
        node.spinner = true;
        this.spinnerId = id;
        node.sideGeom = { s0: 'W', s1: 'E' };
        node.tile = tile.slice();
        this.placeCells(node, 0, 0);
      } else {
        node.tile = tile[0] >= tile[1] ? [tile[0], tile[1]] : [tile[1], tile[0]];
        this.placeCells(node, 0, 0);
      }
      return { node, placed: node.tile };
    }

    const p = parentNode;
    if (!p) throw new Error('bad parent');
    const need = this.endValue(p, edge);

    // Placement table: (parent orient, filled edge) -> child position and the
    // child half that faces the parent. Coordinates are y-up. Blocks:
    //   H/XH: 4 wide x 2 tall, (x,y) = top-left
    //   V/XV: 2 wide x 4 tall, (x,y) = bottom-left
    // Arms continue straight; a double always sits centered — on the arm's
    // centerline (straddling it) or on another double's center.
    let orient, x, y, facing;
    if (p.orient === 'H') {
      // p block: x∈[p.x, p.x+4), y∈[p.y, p.y+2); centerline y = p.y+1
      if (edge === 'h1') {
        if (node.double) { orient = 'XV'; x = p.x + 4; y = p.y - 1; facing = 0; }
        else             { orient = 'H';  x = p.x + 4; y = p.y;     facing = 0; }
      } else {
        if (node.double) { orient = 'XV'; x = p.x - 2; y = p.y - 1; facing = 1; }
        else             { orient = 'H';  x = p.x - 4; y = p.y;     facing = 1; }
      }
    } else if (p.orient === 'V') {
      // p block: x∈[p.x, p.x+2), y∈[p.y, p.y+4); centerline x = p.x+1
      if (edge === 'h1') {
        if (node.double) { orient = 'XH'; x = p.x - 1; y = p.y + 4; facing = 0; }
        else             { orient = 'V';  x = p.x;     y = p.y + 4; facing = 0; }
      } else {
        if (node.double) { orient = 'XH'; x = p.x - 1; y = p.y - 2; facing = 1; }
        else             { orient = 'V';  x = p.x;     y = p.y - 4; facing = 1; }
      }
    } else if (p.orient === 'XV') {
      // p block: x∈[p.x, p.x+2), y∈[p.y, p.y+4); center (p.x+1, p.y+2)
      const d = p.sideGeom[edge];
      if (edge === 's0' || edge === 's1') {
        if (d === 'E') {
          if (node.double) { orient = 'XV'; x = p.x + 2; y = p.y;     facing = 0; } // side by side
          else             { orient = 'H';  x = p.x + 2; y = p.y + 1; facing = 0; } // centered on p
        } else { // W
          if (node.double) { orient = 'XV'; x = p.x - 2; y = p.y;     facing = 1; }
          else             { orient = 'H';  x = p.x - 4; y = p.y + 1; facing = 1; }
        }
      } else if (edge === 'e1') {
        if (node.double) { orient = 'XH'; x = p.x - 1; y = p.y + 4; facing = 0; }
        else             { orient = 'V';  x = p.x;     y = p.y + 4; facing = 0; }
      } else { // e0
        if (node.double) { orient = 'XH'; x = p.x - 1; y = p.y - 2; facing = 1; }
        else             { orient = 'V';  x = p.x;     y = p.y - 4; facing = 1; }
      }
    } else { // XH
      // p block: x∈[p.x, p.x+4), y∈[p.y, p.y+2); center (p.x+2, p.y+1)
      const d = p.sideGeom[edge];
      if (edge === 's0' || edge === 's1') {
        if (d === 'N') {
          if (node.double) { orient = 'XH'; x = p.x;     y = p.y + 2; facing = 0; } // side by side
          else             { orient = 'V';  x = p.x + 1; y = p.y + 2; facing = 0; } // centered on p
        } else { // S
          if (node.double) { orient = 'XH'; x = p.x;     y = p.y - 2; facing = 1; }
          else             { orient = 'V';  x = p.x + 1; y = p.y - 4; facing = 1; } // V block is 4 tall: top edge lands on p's bottom edge
        }
      } else if (edge === 'e1') {
        if (node.double) { orient = 'XV'; x = p.x + 4; y = p.y - 1; facing = 0; }
        else             { orient = 'H';  x = p.x + 4; y = p.y;     facing = 0; }
      } else { // e0
        if (node.double) { orient = 'XV'; x = p.x - 2; y = p.y - 1; facing = 1; }
        else             { orient = 'H';  x = p.x - 4; y = p.y;     facing = 1; }
      }
    }

    // Orient the tile so half `facing` carries the matching value.
    const t = tile.slice();
    if (t[facing] !== need && t[1 - facing] === need) node.tile = [t[1], t[0]];
    else node.tile = t;

    node.orient = orient;
    this.placeCells(node, x, y);

    if (node.double) {
      // One side is consumed by the attachment; record which one faces p.
      // (toward must be on the child's own axis: E/W for XV, N/S for XH.)
      node.attachEdge = 's0';
      let toward;
      if (p.orient === 'H') toward = (edge === 'h1') ? 'W' : 'E';
      else if (p.orient === 'V') toward = (edge === 'h1') ? 'S' : 'N';
      else if (p.orient === 'XV') {
        if (edge === 's0' || edge === 's1') toward = p.sideGeom[edge] === 'E' ? 'W' : 'E';
        else toward = (edge === 'e1') ? 'S' : 'N';
      } else { // XH
        if (edge === 's0' || edge === 's1') toward = p.sideGeom[edge] === 'N' ? 'S' : 'N';
        else toward = (edge === 'e1') ? 'W' : 'E';
      }
      const other = { W: 'E', E: 'W', N: 'S', S: 'N' }[toward];
      node.sideGeom = { s0: toward, s1: other };
      if (!this.spinnerId) { this.spinnerId = id; node.spinner = true; }
    } else {
      node.attachEdge = facing === 0 ? 'h0' : 'h1';
    }
    return { node, placed: node.tile };
  }

  // Value exposed by edge `edge` of node p.
  endValue(p, edge) {
    if (!p.double) return p.tile[edge === 'h0' ? 0 : 1];
    return p.tile[0]; // every edge of a double carries its value
  }

  placeCells(node, x, y) {
    node.x = x; node.y = y;
    // Mark the tile's full grid block (4x2 or 2x4) for collision checking.
    const horiz = node.orient === 'H' || node.orient === 'XH';
    const w = horiz ? 4 : 2, h = horiz ? 2 : 4;
    for (let cx = 0; cx < w; cx++) for (let cy = 0; cy < h; cy++) {
      this.cells.set(this.cellKey(x + cx, y + cy), node.id);
    }
  }

  // Center point (continuous coords, grid units) of an open edge — used by
  // the UI to position drop markers.
  endPoint(node, edge) {
    const p = node;
    if (p.orient === 'H') return { x: p.x + (edge === 'h1' ? 4 : 0), y: p.y + 1 };
    if (p.orient === 'V') return { x: p.x + 1, y: p.y + (edge === 'h1' ? 4 : 0) };
    const g = p.sideGeom || {};
    if (edge === 's0' || edge === 's1') {
      const d = g[edge];
      if (p.orient === 'XV') return { x: p.x + (d === 'E' ? 2 : 0), y: p.y + 2 };
      return { x: p.x + 2, y: p.y + (d === 'N' ? 2 : 0) }; // XH
    }
    if (p.orient === 'XV') {
      return edge === 'e1' ? { x: p.x + 1, y: p.y + 4 } : { x: p.x + 1, y: p.y };
    }
    return edge === 'e1' ? { x: p.x + 4, y: p.y + 1 } : { x: p.x, y: p.y + 1 }; // XH ends
  }

  childrenOf(id) {
    const out = [];
    for (const n of this.nodes.values()) if (n.parent === id) out.push(n);
    return out;
  }

  // All currently open attachment points: [{ node, edge, value }]
  openEnds() {
    const ends = [];
    for (const n of this.nodes.values()) {
      if (!n.double) {
        const used = new Set();
        if (n.parent) used.add(n.attachEdge);
        for (const c of this.childrenOf(n.id)) used.add(c.parentEdge);
        for (const e of ['h0', 'h1']) {
          if (!used.has(e)) ends.push({ node: n, edge: e, value: n.tile[e === 'h0' ? 0 : 1] });
        }
      } else if (n.spinner) {
        const usedS = new Set(), usedE = new Set();
        if (n.parent) usedS.add(n.attachEdge); // the arm's side counts as filled
        for (const c of this.childrenOf(n.id)) {
          if (c.parentEdge.startsWith('s')) usedS.add(c.parentEdge); else usedE.add(c.parentEdge);
        }
        const v = n.tile[0];
        for (const e of ['s0', 's1']) if (!usedS.has(e)) ends.push({ node: n, edge: e, value: v });
        if (usedS.size >= 2) {
          for (const e of ['e0', 'e1']) if (!usedE.has(e)) ends.push({ node: n, edge: e, value: v });
        }
      } else {
        // Non-spinner double: only the free side is open (continues the arm).
        const usedS = new Set();
        if (n.parent) usedS.add(n.attachEdge);
        for (const c of this.childrenOf(n.id)) if (c.parentEdge.startsWith('s')) usedS.add(c.parentEdge);
        const v = n.tile[0];
        for (const e of ['s0', 's1']) if (!usedS.has(e)) ends.push({ node: n, edge: e, value: v });
      }
    }
    return ends;
  }

  // Scoring total over all open arm ends. A T-shaped double at the end of an
  // arm counts both halves while its free side is unextended; the spinner
  // stops counting once both of its sides are filled.
  scoreTotal() {
    let total = 0;
    for (const n of this.nodes.values()) {
      if (!n.double) {
        const used = new Set();
        if (n.parent) used.add(n.attachEdge);
        for (const c of this.childrenOf(n.id)) used.add(c.parentEdge);
        for (const e of ['h0', 'h1']) if (!used.has(e)) total += n.tile[e === 'h0' ? 0 : 1];
      } else {
        const usedS = new Set();
        if (n.parent) usedS.add(n.attachEdge);
        for (const c of this.childrenOf(n.id)) if (c.parentEdge.startsWith('s')) usedS.add(c.parentEdge);
        // A T-shaped double counts both halves while its free side is open;
        // the spinner keeps counting until BOTH sides are filled.
        if (!n.spinner ? usedS.size <= 1 : usedS.size < 2) total += n.tile[0] * 2;
      }
    }
    return total;
  }

  // Depth-first walk from the root, yielding nodes in placement order.
  *walk() {
    if (!this.rootId) return;
    const stack = [this.nodes.get(this.rootId)];
    while (stack.length) {
      const n = stack.pop();
      yield n;
      for (const c of this.childrenOf(n.id)) stack.push(c);
    }
  }

  clone() {
    // Rebuild in play order so the spinner flag and orientations are
    // re-derived identically.
    const l = new Layout();
    const idMap = new Map();
    for (const id of this.order) {
      const n = this.nodes.get(id);
      const parentNode = n.parent ? l.nodes.get(idMap.get(n.parent)) : null;
      const r = l.add(n.tile, parentNode, n.parentEdge);
      idMap.set(id, r.node.id);
    }
    return l;
  }
}

// ---------- game ----------

class FivesGame {
  constructor(opts = {}) {
    this.numPlayers = Math.min(4, Math.max(2, opts.numPlayers || 3));
    this.names = opts.names || null;
    this.targetScore = opts.targetScore || 100;
    this.players = []; // {name, human, hand:[tiles], score}
    this.boneyard = [];
    this.layout = new Layout();
    this.turn = 0;
    this.passesSincePlay = 0;
    this.handOver = false;
    this.gameOver = false;
    this.winner = null;
    this.events = [];      // log entries for the UI
    this.roundNum = 1;
    this.deal();
  }

  log(msg) { this.events.push({ round: this.roundNum, msg }); }

  deal() {
    const handSize = 7; // everyone starts with 7 tiles
    let bag = shuffle(FULL_SET);
    // Lot for the lead.
    let starter = 0, best = -1;
    for (let i = 0; i < this.numPlayers; i++) {
      const t = bag[i];
      const v = pipsOf(t) * 10 + Math.max(...t); // pip total, tiebreak high single
      if (v > best) { best = v; starter = i; }
    }
    bag = shuffle(bag); // lot tiles go back into the stock; reshuffle
    this.players = [];
    for (let i = 0; i < this.numPlayers; i++) {
      const hand = bag.splice(0, handSize).map(t => t.slice());
      const name = (this.names && this.names[i]) || `Bot ${i + 1}`;
      this.players.push({ name, human: false, hand, score: 0 });
    }
    this.boneyard = bag;
    this.layout = new Layout();
    this.turn = starter;
    this.passesSincePlay = 0;
    this.handOver = false;
    this.log(`Round ${this.roundNum}: ${this.players[this.turn].name} leads (won the lot).`);
  }

  startNextHand() {
    const prevWinner = this.winner; // index or null
    this.roundNum++;
    this.boneyard = shuffle(FULL_SET);
    for (const p of this.players) p.hand = [];
    this.layout = new Layout();
    this.passesSincePlay = 0;
    this.handOver = false;
    const handSize = 7; // everyone starts with 7 tiles
    for (let i = 0; i < this.numPlayers; i++) {
      this.players[i].hand = this.boneyard.splice(0, handSize).map(t => t.slice());
    }
    if (prevWinner != null) {
      this.turn = prevWinner;
      this.log(`Round ${this.roundNum}: ${this.players[prevWinner].name} leads (won the last hand).`);
    } else {
      this.turn = Math.floor(Math.random() * this.numPlayers);
      this.log(`Round ${this.roundNum}: ${this.players[this.turn].name} leads (lot).`);
    }
  }

  // Legal moves: [{ tile, node, edge }] — every open end that matches a hand
  // tile. With an empty layout any tile may be played as the lead.
  legalMoves() {
    const p = this.players[this.turn];
    const moves = [];
    if (this.layout.nodes.size === 0) {
      for (const t of p.hand) moves.push({ tile: t, node: null, edge: null });
      return moves;
    }
    for (const end of this.layout.openEnds()) {
      for (const t of p.hand) {
        if (t[0] === end.value || t[1] === end.value) moves.push({ tile: t, node: end.node, edge: end.edge });
      }
    }
    return moves;
  }

  // Apply a play. Returns { scored, total, dominoed }.
  play(tile, node, edge) {
    const p = this.players[this.turn];
    const idx = p.hand.findIndex(t => sameTile(t, tile));
    if (idx < 0) throw new Error('tile not in hand');
    p.hand.splice(idx, 1);

    const { placed } = this.layout.add(tile, node || null, edge);
    this.passesSincePlay = 0;

    const total = this.layout.scoreTotal();
    let scored = 0;
    if (total % 5 === 0) {
      scored = total;
      p.score += total;
      this.log(`${p.name} played [${placed[0]}|${placed[1]}] — open ends total ${total}, scores ${scored}.`);
    } else {
      this.log(`${p.name} played [${placed[0]}|${placed[1]}]. Open ends total ${total}.`);
    }

    const dominoed = p.hand.length === 0;
    if (dominoed) this.finishHand(p, 'domino');
    else if (this.checkGameOver()) return { scored, total, dominoed };
    this.advanceTurn();
    return { scored, total, dominoed };
  }

  // Draw one tile. Returns the drawn tile or null when boneyard is empty.
  draw() {
    const p = this.players[this.turn];
    if (this.boneyard.length === 0) return null;
    const t = this.boneyard.pop();
    p.hand.push(t);
    return t;
  }

  // Full turn for a player who has no playable tile: draw until playable or
  // boneyard empty, then play the drawn tile immediately (with scoring).
  resolveDrawTurn() {
    const p = this.players[this.turn];
    while (this.boneyard.length > 0) {
      const t = this.draw();
      if (this.legalMoves().length > 0) {
        // Must play the drawn tile now; pick a matching open end for it.
        const moves = this.legalMoves().filter(m => sameTile(m.tile, t));
        const m = moves[0];
        this.log(`${p.name} drew [${t[0]}|${t[1]}] and plays it.`);
        return this.play(t, m.node, m.edge);
      }
      this.log(`${p.name} drew [${t[0]}|${t[1]}] — still no playable tile.`);
    }
    // Boneyard empty and still stuck: pass.
    this.passesSincePlay++;
    this.log(`${p.name} has no playable tile — passes.`);
    if (this.passesSincePlay >= this.numPlayers) {
      this.finishHand(null, 'blocked');
    } else {
      this.advanceTurn();
    }
    return null;
  }

  advanceTurn() {
    this.turn = (this.turn + 1) % this.numPlayers;
  }

  checkGameOver() {
    const w = this.players.find(pl => pl.score >= this.targetScore);
    if (w) {
      this.gameOver = true;
      this.winner = this.players.indexOf(w);
      this.log(`${w.name} reaches ${this.targetScore} and wins the game!`);
    }
    return !!w;
  }

  finishHand(winnerPlayer, how) {
    this.handOver = true;
    const hands = this.players.map(p => pipsOfTotal(p.hand));
    let bonusWinner = null, bonusPts = 0;
    if (how === 'domino' && winnerPlayer) {
      // Winner scores opponents' remaining pips, rounded to nearest 5.
      const wi = this.players.indexOf(winnerPlayer);
      const oppPips = hands.reduce((s, h, i) => i === wi ? s : s + h, 0);
      bonusPts = roundToFive(oppPips);
      winnerPlayer.score += bonusPts;
      bonusWinner = winnerPlayer;
      this.log(`${winnerPlayer.name} dominoes! Opponents hold ${oppPips} pips → +${bonusPts}.`);
    } else {
      // Blocked: fewest pips wins the bonus.
      const min = Math.min(...hands);
      if (hands.filter(h => h === min).length === 1) {
        const wi = hands.indexOf(min);
        const w = this.players[wi];
        const oppPips = hands.reduce((s, h, i) => i === wi ? s : s + h, 0);
        bonusPts = roundToFive(oppPips - min);
        w.score += bonusPts;
        bonusWinner = w;
        this.log(`Hand blocked. ${w.name} has the fewest pips (${min}) → +${bonusPts}.`);
      } else {
        this.log('Hand blocked with a tie for fewest pips — no one scores.');
      }
    }
    if (!this.checkGameOver()) {
      this.winner = bonusWinner ? this.players.indexOf(bonusWinner) : null;
    }
  }

  // True when the current player must draw (no playable tile).
  mustDraw() { return !this.handOver && !this.gameOver && this.legalMoves().length === 0; }
}

function pipsOfTotal(hand) { return hand.reduce((s, t) => s + pipsOf(t), 0); }
