# Fogtide (repo name: frontlines) — notes for Claude sessions

Browser strategy game (hex-less segment map, send troops, build, conquer), also shipped as an Electron desktop build for Steam. Plain ES modules, no bundler, no npm. Node is not installed: use Python (`python`, Playwright for Python is installed).
Product goals: muted, serious UI; no gameplay / balance changes unless asked. Balance numbers live only in `js/config.js` and `js/idle.js` (`idleCfg`).

## Module map (js/)
- `main.js`: app shell: menu, screen switching, frame loop, battle start.
- `devtools.js`: test buttons (fill, win) and the `window.__fl` hooks.
- `mapprep.js`: map worker glue (preloadMap, mapReady, workerPaint), `sliced` generator runner, `themeOf`.
- `endcard.js`: end cards: stats / score / board html, `showEnd`, `endBattle`, conquest `endStage` (perk pick).
- `config.js`: all balance numbers (rules, buildings, effects, traits, colours, themes).
- `battle.js`: the battle simulation (segments, troops, armies, routes). No drawing, runs headless.
- `ai.js`: bot brain (`think`, personalities, `pickBuilding`).
- `idle.js`: idle / campaign rules (stages, upgrades tree, generals, Fog / Mist, save). No dom.
- `idleui.js`: idle state in the browser: stage end cards, saved battle, next-stage prep, full auto.
- `shopui.js`: idle shop panel (upgrade tree, Legacy tab, War Council).
- `generals.js`: canvas portraits of the council generals.
- `expedition.js`: roguelite run (stages, perks, scoring, collapse into a capital).
- `campaign.js`: world campaign map data (regions, conquest).
- `campaignui.js`: world campaign screen and the idle start screen (cmap).
- `mapgen.js`: seeded procedural map generator (segments on a raster grid), `hops`, start spreading.
- `mapworker.js`: builds the next stage's map off the main thread (uses mapgen, outline, viewprep).
- `outline.js`: marching-squares outline tracing, no dom.
- `viewprep.js`: dom-free map view preparation (ground colours, coast, trees, island box).
- `render.js`: `MapView`, the map renderer (cached layers: under, top, fog, overlays) and re-exports.
- `rivers.js`: river footprint index (`nearRiver`, `riverInBox`) and `drawRivers`, plain functions over a MapView.
- `structures.js`: building scenes drawn inside segments, obelisk.
- `sprites.js`: foglet troop figure (`drawFoglet`) and cached unit sprites.
- `colors.js`: colour helpers (`hexToRgb`, `shade`, `css`).
- `uihelpers.js`: page rotation helpers (`pagePoint`, `pageRect`) and canvas text badges (`label`, `pill`).
- `battleinput.js`: battle camera, zoom / pan, tap and drag to select and send troops.
- `profile.js`: localStorage: settings, commander profile, cheats, one-time flags.
- `foglets.js`: menu mascot bands. `fogui.js`: fog noise texture for panels. `intro.js`: intro cutscene (`window.__intro`).
- `audio.js`: sfx + music. `analytics.js`: GoatCounter events (`track`), off on localhost.
- `tune.js`: `?tune=1` live balance sliders.

## Data flow
`config.js` numbers -> `battle.js` (sim, also used by `idle.js` / `expedition.js` / `campaign.js` for their rules) -> `main.js` frame loop calls `battle.update` and then `MapView` (`render.js`) draws it. UI modules (`*ui.js`, `battleinput.js`, `campaignui.js`) get what `main.js` owns through an `initXxx(deps)` call, so there are no import cycles with main. Sim modules never touch the dom; keep it that way (headless tests and balance sims import them).

## Window test hooks
- `window.__fl`: object at the end of `main.js` (battle, idle, campaign, expedition, startSkirmish / startBattle / startIdle, testWin, setCam, skipCountdown, buyUpgrade, ...). Tools and tests drive the game through it: do not rename or remove keys without updating `tools/*.py` (`grep -c __fl tools/*.py`).
- `window.__intro` (intro seek / end), `window.__bands` (menu band hop state), `window.__mk` (optional timing marks), `window.__tips`.
- Headless tests also `import('/js/battle.js')` etc. directly in the page.

## Tests and tools (tools/)
- `python tools/run_tests.py [-v]`: whole suite, pass / fail table, exit 1 on failure (about 6 min). `--quick` runs only the 8 fast tests (about 65 s) while developing; the full run is the gate before merge. Add new test scripts to its `tests` list. Each script serves the game on its own free port; screenshots go to `tools/shots/` (gitignored). `ERR_CONNECTION_REFUSED` (offline analytics) is ignored.
- CI: `.github/workflows/tests.yml` runs the full suite on every push / pull request (ubuntu, chromium); check with `gh run list --limit 1`.
- Perf: `python tools/perf_test.py` times the frame callback (fixed-seed big battle + idle, 600 frames) against `tools/perf_baseline.json`, fails if avg / p95 is >25% slower; `--update` rewrites the baseline (per machine, not in run_tests.py).
- Single scripts: `python tools/<name>_test.py [shot_dir]`.
- Refactors: `python tools/refactor_shots.py` (baseline into `tools/shots/baseline`, local only), then `python tools/refactor_shots.py --compare tools/shots/baseline` must show no real difference.
- Balance sims: `tools/balance.py`, `tools/idle_sim.py` (see README).
- Build stamp: `tools/pre-commit` (install: `cp tools/pre-commit .git/hooks/pre-commit`) runs `tools/stamp_version.py --stage` before each commit: writes build number + time into `index.html` and adds `?v=N` to every local css / js link and import. So import paths always carry `?v=N`; never edit the numbers by hand.
- Desktop build: `python tools/build_desktop.py` (Electron, committed files only, `desktop/` + `tools/` excluded) and `python tools/desktop_check.py`. Do not rebuild it unless asked. `sw.js` caches by `?v=N`; new files via `git ls-files` need no extra wiring.

## Conventions
- Code and comments in lowercase, short comments explaining why; plain JS, 2-space indent, single quotes.
- No new dependencies; no build step. New module = new `js/x.js` imported with `./x.js?v=N` (the stamp fixes N).
- Sim code stays deterministic given a seed (`rng(seed)` in `mapgen.js`); `Math.random` only to pick a fresh seed, never inside sim steps.
- localStorage access always in try / catch (see `profile.js`).
- Git: commit on a branch / main per the workspace workflow; the pre-commit hook changes `index.html` and the imports, that is expected.
