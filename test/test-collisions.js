'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const base = path.join(__dirname, '..', 'js');
const ctx = { console, Math, Date }; vm.createContext(ctx);
for (const f of ['game.js', 'ai.js']) vm.runInContext(fs.readFileSync(path.join(base, f), 'utf8'), ctx, { filename: f });
vm.runInContext('globalThis.__x = { FivesGame, chooseMove };', ctx);
const { FivesGame, chooseMove } = ctx.__x;

let collisions = 0, movesChecked = 0;
function checkLayout(L) {
  const seen = new Map();
  for (const n of L.nodes.values()) {
    // A tile occupies a 4x2 or 2x4 grid block (grid unit = 1/4 tile long side).
    const vert = n.orient === 'V' || n.orient === 'XV';
    const w = vert ? 2 : 4, h = vert ? 4 : 2;
    for (let cx = 0; cx < w; cx++) {
      for (let cy = 0; cy < h; cy++) {
        const k = (n.x + cx) + ',' + (n.y + cy);
        if (seen.has(k)) { collisions++; console.log(`OVERLAP at ${k}: node ${seen.get(k)} vs node ${n.id} (${JSON.stringify(n.tile)})`); }
        seen.set(k, n.id);
      }
    }
  }
}

for (let g = 0; g < 30; g++) {
  const game = new FivesGame({ numPlayers: 4, targetScore: 100 });
  let hands = 0;
  while (!game.gameOver && hands++ < 8) {
    let guard = 0;
    while (!game.handOver && !game.gameOver && guard++ < 500) {
      const m = chooseMove(game, 'medium');
      if (m) game.play(m.tile, m.node, m.edge); else game.resolveDrawTurn();
      movesChecked++;
      checkLayout(game.layout);
    }
    if (!game.gameOver) game.startNextHand();
  }
}
console.log(collisions === 0 ? `NO COLLISIONS across ${movesChecked} moves` : `${collisions} collisions in ${movesChecked} moves`);
process.exit(collisions === 0 ? 0 : 1);
