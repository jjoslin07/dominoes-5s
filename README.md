# Fives — Domino Trainer

A browser game of [Fives](https://www.pagat.com/domino/fives_family.html) ("Five Up") dominoes with AI opponents and a built-in teaching mode. Doubles play crosswise, and the first double of each hand becomes the **spinner**, which can grow up to four arms.

## Run it

No build step and no dependencies — open `index.html`, or:

```sh
python3 -m http.server 8080
# → http://localhost:8080
```

## Features

- 2–4 players (you + AI bots), 7 tiles each, play to a target score (50 / 100 / 150)
- AI difficulty: Easy (random-ish), Medium (heuristic), Hard (Monte Carlo tree search)
- Teaching mode: the **Hint** button shows the best move *and explains why* (immediate scores, setting up future scores, spinner/arm control, pip-count management). The AI coach panel also narrates what every bot did and why — toggle it on/off with the Coach switch in the header (your choice is remembered).
- Drag a tile onto any open end to play it (tap/click works too, with a picker when a tile fits several ends). Open-end dots stay full-size at any zoom, the drop target is forgiving, and a drop between two ends always asks which one you meant instead of guessing
- Auto-zoom: the table is a fixed viewport and the whole line scales down as it grows, so the entire playing field is always visible without scrolling
- Boneyard with draw animation: when you can't play, face-down tiles sit off to the side of your hand — click to draw them one at a time, each flips over in your hand; a drawn tile that fits must be played, an empty boneyard means you pass
- Full spinner rules: T-shaped doubles, sides-must-fill-before-ends, scoring of all open arm ends

## Rules implemented

Per the [All Fives](https://www.pagat.com/domino/cross/all_fives.html) and [Five Up](https://gamefarm.jp/rule/fiveup.html) placement rules:

- After every play, **all open arm ends are totaled**; if the total is a multiple of 5, the player who just moved scores it.
- Doubles are played crosswise (T-shaped). A double at the end of an arm counts **both halves** until it is extended; the arm then runs straight through it.
- The **first double played in a hand is the spinner**: it can grow up to four arms, its two *sides* must be filled before its *ends* become playable, it counts both halves while its sides are open, and contributes nothing after that (its ends only count once extended).
- No playable tile → draw from the boneyard until one fits (or it runs out); a drawn playable tile must be played immediately. Empty boneyard and still stuck → pass.
- A hand ends when someone plays their last tile ("dominoes") or everyone passes (blocked). The winner scores opponents' remaining pips rounded to the nearest multiple of 5; blocked hands are won by the fewest-pip player (ties score nothing).
- First hand is led by lot (highest pip total); afterwards the hand's winner leads.

## Project structure

```
index.html        UI markup
style.css         styling (ivory tiles, felt table)
js/game.js        rules engine + layout tree (pure, no DOM)
js/ai.js          heuristic + MCTS AI and move explanations
js/app.js         UI wiring, drag & drop, rendering
test/             headless Node tests (no framework)
```

## Tests

```sh
node test/test-fives.js        # rules, scoring, full games, MCTS
node test/test-collisions.js   # verifies tile placement never overlaps
node test/test-drag.js         # drag & drop through the real UI code + auto-zoom
```
