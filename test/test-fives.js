// Headless tests for the Fives spinner engine + AI.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const base = path.join(__dirname, '..', 'js');
const ctx = { console, Math, Date };
vm.createContext(ctx);
for (const f of ['game.js', 'ai.js']) {
  vm.runInContext(fs.readFileSync(path.join(base, f), 'utf8'), ctx, { filename: f });
}
vm.runInContext('globalThis.__x = { FivesGame, Layout, chooseMove, hintFor, mctsChoose, evaluateMove };', ctx);
const { FivesGame, Layout, chooseMove, hintFor, mctsChoose } = ctx.__x;

let failures = 0;
function check(name, cond) {
  if (cond) console.log(`  ok  ${name}`);
  else { failures++; console.log(`FAIL  ${name}`); }
}
const endsOf = l => l.openEnds().map(e => `${e.node.id}:${e.edge}=${e.value}`).sort();

// ---- spinner mechanics (mirrors pagat's All Fives example) ----
{
  const L = new Layout();
  let r;
  r = L.add([5, 5], null, null); // lead double -> spinner
  const sp = r.node;
  check('lead [5|5] is a spinner', sp.spinner === true);
  check('lead [5|5] totals 10 (both halves)', L.scoreTotal() === 10);
  check('lead spinner: only its two sides are playable at first', endsOf(L).length === 2 && endsOf(L).every(s => s.endsWith('=5')));

  r = L.add([3, 5], sp, 's0'); // fill one side
  check('after 1 side: total 13 (spinner still counts)', L.scoreTotal() === 13);
  const e1 = endsOf(L);
  check('ends locked until both sides filled', e1.some(s => s.endsWith(':s1=5')) && !e1.some(s => s.includes(':e0') || s.includes(':e1')));

  r = L.add([2, 5], sp, 's1'); // fill second side
  check('after both sides: spinner stops counting (total 3+2=5)', L.scoreTotal() === 5);
  check('spinner ends now open but contribute nothing', endsOf(L).some(s => s.startsWith(sp.id + ':e0')) && endsOf(L).some(s => s.startsWith(sp.id + ':e1')));

  r = L.add([0, 5], sp, 'e0'); // extend an end arm: free half 0
  check('extending e0 with [0|5]: total 3+2+0=5 -> scores', L.scoreTotal() === 5);
}

// ---- non-spinner double: T-shape, one continuation, counts both halves ----
{
  const L = new Layout();
  let r;
  r = L.add([3, 4], null, null); // lead simple (stored [4|3])
  check('lead [3|4] totals 7', L.scoreTotal() === 7);
  r = L.add([4, 4], r.node, 'h0'); // double on the 4-end -> T-shape
  const dId = r.node.id;
  check('T-shaped [4|4] counts both halves: 3+8=11', L.scoreTotal() === 11);
  check('non-spinner double has exactly one open point (free side)', endsOf(L).length === 2 && endsOf(L).filter(s => s.startsWith(dId + ':')).length === 1);
  r = L.add([4, 2], L.nodes.get(dId), 's1'); // extend through it
  check('after extension double stops counting: 3+2=5', L.scoreTotal() === 5);
}

// ---- clone round-trip ----
{
  const L = new Layout();
  let r;
  r = L.add([6, 1], null, null);
  r = L.add([1, 1], L.nodes.get(r.node.id), 'h1'); // spinner mid-game
  r = L.add([5, 2], L.nodes.get(r.node.id), 's0');
  const C = L.clone();
  check('clone preserves score total', C.scoreTotal() === L.scoreTotal());
  check('clone preserves open ends (values)', JSON.stringify(C.openEnds().map(e => e.value).sort()) === JSON.stringify(L.openEnds().map(e => e.value).sort()));
}

// ---- full games, all difficulties ----
function playFullGame(difficulty, numPlayers, maxHands) {
  const g = new FivesGame({ numPlayers, targetScore: 100 });
  let hands = 0;
  while (!g.gameOver && hands < maxHands) {
    hands++;
    let guard = 0;
    while (!g.handOver && !g.gameOver && guard++ < 500) {
      const m = chooseMove(g, difficulty);
      if (m) g.play(m.tile, m.node, m.edge);
      else g.resolveDrawTurn();
    }
    check(`tile conservation hand ${hands} (${numPlayers}p/${difficulty})`,
      g.players.reduce((s, pl) => s + pl.hand.length, 0) + g.boneyard.length + g.layout.nodes.size === 28);
    if (!g.gameOver && !g.handOver) throw new Error('hand did not terminate');
    if (!g.gameOver) g.startNextHand();
  }
  return { hands, winner: g.winner, scores: g.players.map(p => p.score) };
}

for (const difficulty of ['easy', 'medium', 'hard']) {
  for (const numPlayers of [2, 3, 4]) {
    const t0 = Date.now();
    const r = playFullGame(difficulty, numPlayers, 60);
    console.log(`  game ${difficulty} ${numPlayers}p: hands=${r.hands} winner=${r.winner} scores=[${r.scores}] (${Date.now() - t0}ms)`);
    check(`${difficulty}/${numPlayers}p terminates with a winner`, r.winner != null && r.scores[r.winner] >= 100);
  }
}

// ---- MCTS timing + legality ----
{
  const g = new FivesGame({ numPlayers: 3, targetScore: 100 });
  check('leader has legal moves', g.legalMoves().length > 0);
  const t0 = Date.now();
  const mv = mctsChoose(g, 1200, 900);
  console.log(`  MCTS one move: ${Date.now() - t0}ms`);
  check('MCTS returns a legal move', !!mv && g.legalMoves().some(l => l.tile[0] === mv.tile[0] && l.tile[1] === mv.tile[1]));
}

// ---- hint API smoke test ----
{
  const g = new FivesGame({ numPlayers: 3, targetScore: 100 });
  const h = hintFor(g);
  check('hint returns play or draw', h.type === 'play' || h.type === 'draw');
  if (h.type === 'play') {
    check('hint best move is legal', g.legalMoves().some(l => l.tile[0] === h.best.m.tile[0] && l.tile[1] === h.best.m.tile[1]));
    console.log(`  hint: ${JSON.stringify(h.best.m.tile)} — ${h.best.reasons.join(' / ')}`);
  }
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
