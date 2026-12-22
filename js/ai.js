/* AI opponents and move explanations for Fives (spinner variant).
 *
 * Difficulty levels:
 *  - easy:   mostly random, sometimes takes an immediate score.
 *  - medium: hand-crafted heuristic (score now, set up future scores,
 *            spinner control, shed pips, hold doubles).
 *  - hard:   Monte Carlo Tree Search over full hands, with the heuristic
 *            as a fallback if time runs out.
 *
 * explainMove() produces plain-English reasons for any move — used both by
 * the Hint button (teaching mode) and to narrate what each bot did.
 */
'use strict';

// Simulate playing `tile` on open end {node, edge} of a layout; returns the
// resulting score total without mutating anything.
function totalAfterMove(layout, tile, node, edge) {
  const c = layout.clone();
  c.add(tile, node, edge);
  return c.scoreTotal();
}

// ---------- heuristic evaluation + explanations ----------

function evaluateMove(game, m) {
  const p = game.players[game.turn];
  let score = 0;
  const reasons = [];

  // 1. Immediate scoring is king in Fives.
  const totalAfter = totalAfterMove(game.layout, m.tile, m.node, m.edge);
  const scoresNow = totalAfter % 5 === 0 && totalAfter > 0;
  if (scoresNow) {
    score += totalAfter * 3;
    reasons.push(`Scores ${totalAfter} points — all open ends would total exactly ${totalAfter}.`);
  }

  // 2. Spinner control: the first double played becomes the spinner and its
  //    arms can be steered. Big deal if no spinner exists yet.
  const createsSpinner = m.tile[0] === m.tile[1] && !game.layout.spinnerId;
  if (createsSpinner) {
    score += 8;
    reasons.push('This would become the SPINNER — its sides must be filled before its ends open, so you get control over which arms grow.');
  }

  // 3. Setups: tiles I still hold that could be played later to hit a multiple of 5.
  const simLayout = game.layout.clone();
  simLayout.add(m.tile, m.node, m.edge);
  let setups = 0;
  let setupExample = null;
  for (const t of p.hand) {
    if (sameTile(t, m.tile)) continue;
    for (const end of simLayout.openEnds()) {
      if (t[0] === end.value || t[1] === end.value) {
        const l2 = simLayout.clone();
        l2.add(t, end.node, end.edge);
        const tot = l2.scoreTotal();
        if (tot % 5 === 0 && tot > 0) {
          setups++;
          setupExample = { tile: t, tot };
          break;
        }
      }
    }
  }
  if (setups) {
    score += Math.min(setups, 3) * 6;
    reasons.push(`Sets up a future score — your [${setupExample.tile[0]}|${setupExample.tile[1]}] could be played later to make the ends total ${setupExample.tot}.`);
  }

  // 4. Shed pips: low pip counts win blocked hands and shrink end-of-hand penalties.
  const pp = pipsOf(m.tile);
  score += pp * 0.7;
  if (pp >= 8 && !scoresNow) {
    reasons.push(`Sheds ${pp} pips from your hand — keeping your pip count low matters when the hand gets blocked.`);
  }

  // 5. Doubles are weapons: T-shaped end doubles count both halves, and they block opponents.
  if (m.tile[0] === m.tile[1] && !createsSpinner) {
    score -= 4;
    reasons.push('Holding this double keeps it as a scoring weapon — a double sitting on an open arm counts both of its halves.');
  }

  return { score, reasons };
}

function hintFor(game) {
  const moves = game.legalMoves();
  if (moves.length === 0) {
    return {
      type: 'draw',
      text: 'You have no playable tile. In Fives you must draw from the boneyard until you get a tile that fits — or it runs out, in which case you pass.',
    };
  }
  const evals = moves.map(m => ({ m, ...evaluateMove(game, m) }))
    .sort((a, b) => b.score - a.score);
  return { type: 'play', best: evals[0], second: evals.length > 1 ? evals[1] : null };
}

// ---------- move selection per difficulty ----------

function chooseMove(game, difficulty) {
  const moves = game.legalMoves();
  if (moves.length === 0) return null; // caller handles draw/pass

  if (difficulty === 'easy') {
    const scoring = moves.filter(m => totalAfterMove(game.layout, m.tile, m.node, m.edge) % 5 === 0);
    if (scoring.length && Math.random() < 0.6) return scoring[Math.floor(Math.random() * scoring.length)];
    return moves[Math.floor(Math.random() * moves.length)];
  }

  const ranked = moves.map(m => ({ m, ...evaluateMove(game, m) })).sort((a, b) => b.score - a.score);
  if (difficulty === 'medium') {
    // Pick among near-ties for variety.
    const top = ranked.filter(r => r.score >= ranked[0].score - 1.5);
    return top[Math.floor(Math.random() * top.length)].m;
  }

  // hard: MCTS, heuristic fallback on timeout/error.
  try {
    const m = mctsChoose(game, 1200, 900);
    if (m) return m;
  } catch (e) { /* fall through */ }
  return ranked[0].m;
}

// ---------- Monte Carlo Tree Search ----------

class SimState {
  constructor(game) {
    this.hands = game.players.map(p => p.hand.map(t => t.slice()));
    this.boneyard = game.boneyard.slice();
    this.layout = game.layout.clone();
    this.turn = game.turn;
    this.n = game.numPlayers;
    this.deltas = new Array(this.n).fill(0); // score changes during the hand
    this.passes = 0;
  }

  legalMoves() {
    const h = this.hands[this.turn];
    const moves = [];
    if (this.layout.nodes.size === 0) {
      for (const t of h) moves.push({ tile: t, node: null, edge: null });
      return moves;
    }
    for (const end of this.layout.openEnds()) {
      for (const t of h) {
        if (t[0] === end.value || t[1] === end.value) moves.push({ tile: t, node: end.node, edge: end.edge });
      }
    }
    return moves;
  }

  play(tile, node, edge) {
    const h = this.hands[this.turn];
    const idx = h.findIndex(t => sameTile(t, tile));
    if (idx < 0) throw new Error('sim: tile not in hand');
    this.layout.add(tile, node, edge);
    h.splice(idx, 1);
    this.passes = 0;
    const total = this.layout.scoreTotal();
    if (total % 5 === 0) this.deltas[this.turn] += total;
    if (h.length === 0) { // dominoed: bonus for opponents' pips, rounded to 5
      let opp = 0;
      for (let i = 0; i < this.n; i++) if (i !== this.turn) opp += pipsOfTotal(this.hands[i]);
      this.deltas[this.turn] += roundToFive(opp);
      return true; // hand over
    }
    this.turn = (this.turn + 1) % this.n;
    return false;
  }

  // One "action" for the current player: play a legal move, or resolve the
  // forced draw sequence and pass if stuck. Returns true when the hand ends.
  step(greedyBias) {
    let moves = this.legalMoves();
    if (moves.length === 0) {
      while (this.boneyard.length > 0) {
        const i = Math.floor(Math.random() * this.boneyard.length);
        const t = this.boneyard.splice(i, 1)[0];
        this.hands[this.turn].push(t);
        moves = this.legalMoves();
        if (moves.length > 0) break;
      }
      if (moves.length === 0) { // pass
        this.passes++;
        if (this.passes >= this.n) return this.finishBlocked();
        this.turn = (this.turn + 1) % this.n;
        return false;
      }
    }
    // Pure-random playouts keep simulations cheap enough for many iterations.
    const chosen = moves[Math.floor(Math.random() * moves.length)];
    return this.play(chosen.tile, chosen.node, chosen.edge);
  }

  finishBlocked() {
    const totals = this.hands.map(pipsOfTotal);
    const min = Math.min(...totals);
    if (totals.filter(x => x === min).length === 1) {
      const wi = totals.indexOf(min);
      let opp = 0;
      for (let i = 0; i < this.n; i++) if (i !== wi) opp += totals[i];
      this.deltas[wi] += roundToFive(opp - min);
    }
    return true;
  }
}

function mctsChoose(game, iterations, timeLimitMs) {
  const rootMoves = game.legalMoves();
  if (rootMoves.length === 0) return null;
  const children = rootMoves.map(m => ({ m, visits: 0, value: 0 }));
  const me = game.turn;
  const t0 = Date.now();
  let iters = 0;

  while (iters < iterations && Date.now() - t0 < timeLimitMs) {
    // UCB1 selection.
    let best = null, bestUcb = -Infinity;
    for (const c of children) {
      const ucb = c.visits === 0 ? Infinity : c.value / c.visits + 1.4 * Math.sqrt(Math.log(iters + 1) / c.visits);
      if (ucb > bestUcb) { bestUcb = ucb; best = c; }
    }
    // Expand + simulate a full hand from that move.
    const st = new SimState(game);
    let over = st.play(best.m.tile, best.m.node, best.m.edge);
    let guard = 0;
    while (!over && guard++ < 200) over = st.step(0.5);
    // Value: my gain minus opponents' average gain this hand.
    let v = st.deltas[me];
    for (let i = 0; i < st.n; i++) if (i !== me) v -= st.deltas[i] / (st.n - 1);
    best.visits++;
    best.value += v;
    iters++;
  }

  children.sort((a, b) => (b.visits - a.visits) || ((b.value / Math.max(1, b.visits)) - (a.value / Math.max(1, a.visits))));
  return children[0].m;
}
