# expedition test: the rules of js/expedition.js and the map generator that no other test asserts:
#   combineMods, stageScore, perk choices, setup() scaling of bots / camps, collapse() of a won stage,
#   run save / load, the leaderboard (saveRun), saveBest, and mapgen determinism (same seed = same map).
# runs the js modules headless inside the page (no ui).
# usage: python tools/expedition_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parent.parent
with socket.socket() as s:
    s.bind(("localhost", 0))
    port = s.getsockname()[1]
server = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)
fails, errors = [], []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        page.evaluate("localStorage.clear()")

        def run(js):
            return page.evaluate("(async () => { const X = await import('/js/expedition.js'); " + js + " })()")

        # combineMods / scoring
        r = run("""
          const m = X.combineMods([{ speed: 1.3, capitalDef: 1, loot: 0.02, fort: 2 }, { speed: 1.3, atk: 1.12, capitalDef: 1, loot: 0.02, fort: 1.5 }]);
          const win = X.stageScore(0, { won: true, stars: 3, secs: 0, killed: 100 });
          const slow = X.stageScore(0, { won: true, stars: 0, secs: 700, killed: 0 });
          const lost = X.stageScore(2, { won: false, stars: 3, secs: 10, killed: 400 });
          const late = X.stageScore(4, { won: true, stars: 1, secs: 300, killed: 0 });
          return { m, win, slow, lost, late, s: X.scoring };""")
        check("mods: multipliers multiply, capitalDef / loot add, fort takes the best",
              abs(r["m"]["speed"] - 1.69) < 1e-9 and r["m"]["capitalDef"] == 2 and abs(r["m"]["loot"] - 0.04) < 1e-9 and r["m"]["fort"] == 2 and r["m"]["atk"] == 1.12, r["m"])
        check("score: stage 1 perfect = clear + 3 stars + full speed + kills",
              r["win"] == {"clear": 500, "stars": 450, "speed": 400, "kills": 150, "total": 1500}, r["win"])
        check("score: a win after the time span earns no speed points, no stars = clear only",
              r["slow"]["speed"] == 0 and r["slow"]["stars"] == 0 and r["slow"]["total"] == 500, r["slow"])
        check("score: a lost stage scores only its kills", r["lost"]["clear"] == 0 and r["lost"]["stars"] == 0 and r["lost"]["speed"] == 0 and r["lost"]["total"] == 300, r["lost"])
        check("score: later stages count more (stage 5 = x5)", r["late"]["clear"] == 2500 and r["late"]["stars"] == 750 and r["late"]["speed"] == 5 * 200, r["late"])

        # choices
        r = run("""
          const e = new X.Expedition(5);
          const c = e.choices(), ids = c.map((p) => p.id);
          e.perks = X.perks.slice(0, 10).map((p) => p.id);
          const few = e.choices().map((p) => p.id);
          const e2 = new X.Expedition(5), e3 = new X.Expedition(5);
          return { n: c.length, uniq: new Set(ids).size, few, rest: X.perks.slice(10).map((p) => p.id), same: JSON.stringify(e2.choices().map((p) => p.id)) === JSON.stringify(e3.choices().map((p) => p.id)) };""")
        check("choices: 3 different perks", r["n"] == 3 and r["uniq"] == 3, r)
        check("choices: never offers a perk you have, fewer when the pool runs out", sorted(r["few"]) == sorted(r["rest"]), r)
        check("choices: same seed gives the same offer", r["same"])

        # setup scaling
        r = run("""
          const e = new X.Expedition(11);
          const a = e.setup(), a2 = new X.Expedition(11).setup();
          e.capital = { troops: 600, bonus: { growth: 0.2, hosp: 0.1, lab: 0, def: 0.3, atk: 0.1 } };
          e.stage = 3; e.perks = ['march', 'walls'];
          const b = e.setup();
          const sum = (o) => Object.values(o).reduce((v, x) => v + x, 0);
          return { a, same: JSON.stringify(a) === JSON.stringify(a2), b, bot: b.factions[1], sumBot: sum(b.factions[1].capital.bonus), sumMe: sum(e.capital.bonus) };""")
        check("setup: stage 1 = 1 bot, no carried capital, no camps, summer", len(r["a"]["factions"]) == 2 and r["a"]["factions"][0]["capital"] is None and r["a"]["camps"] is None and r["a"]["theme"] == "summer", r["a"]["factions"][0])
        check("setup: seeded, the same run gives the same setup", r["same"])
        check("setup: stage 4 = 3 bots, perks reach the player, desert theme for stage 4", len(r["b"]["factions"]) == 4 and r["b"]["factions"][0]["mods"]["speed"] == 1.3 and r["b"]["theme"] == "desert", r["b"]["theme"])
        check("setup: bots carry 10 + 70% of your people, same total bonus strength",
              abs(r["bot"]["capital"]["troops"] - (10 + 600 * 0.7)) < 1e-9 and abs(r["sumBot"] - r["sumMe"]) < 1e-9, r["bot"]["capital"])
        check("setup: camps scale with sqrt(carried / base), capped at 4", abs(r["b"]["camps"]["mult"] - (600 / 150) ** 0.5) < 1e-9 and r["b"]["camps"]["mult"] <= 4, r["b"]["camps"])

        # collapse of a won stage into the next capital
        r = run("""
          const { Battle } = await import('/js/battle.js');
          const { generateMap } = await import('/js/mapgen.js');
          const { rules } = await import('/js/config.js');
          const e = new X.Expedition(3);
          const s = e.setup();
          const map = generateMap({ seed: s.seed, cells: s.cells, grid: rules.grid, shape: s.shape, detail: s.detail });
          const b = new Battle(map, { seed: s.seed, factions: s.factions, relics: 0 });
          const mine = b.segs.filter((x) => x.owner === 0);
          const me = mine[0];
          for (const x of b.segs) if (x.owner < 0) { x.owner = 0; }
          const owned = b.segs.filter((x) => x.owner === 0);
          let farms = 0;
          for (const x of owned) { if (!x.capital && farms < 3) { x.building = 'farm'; farms++; } }
          for (const x of owned) x.troops = 10;
          b.factions[0].reserve = 40;
          b.armies.push({ owner: 0, n: 25, from: me.id, to: me.adj[0], t: 0, dur: 5, stopAt: 1, fight: null, done: false });
          b.time = 77;
          const n = owned.length;
          const sum = owned.reduce((v, x) => v + x.troops, 0);
          const out = e.collapse(b);
          return { out, stage: e.stage, time: e.time, n, expect: Math.round(sum + 25 + 40), cap: e.capital, shape: !!e.shape && e.shape.n === 64 && e.shape.data.length === 4096, farmGrowth: (await import('/js/config.js')).effects.farmGrowth, farms };""")
        check("collapse: moves to the next stage, adds the battle time", r["stage"] == 1 and r["time"] == 77, r)
        check("collapse: every person comes along (tiles + marching armies + reserve)", r["cap"]["troops"] == r["expect"] and r["out"]["troops"] == r["expect"], r["cap"])
        check("collapse: farms become growth bonus = effect x share of segments", abs(r["cap"]["bonus"]["growth"] - r["farmGrowth"] * r["farms"] / r["n"]) < 1e-9, r["cap"]["bonus"])
        check("collapse: island outline is kept for the next map", r["shape"])

        # save / load, leaderboard, best
        r = run("""
          const e = new X.Expedition(9);
          e.stage = 2; e.perks = ['march']; e.capital = { troops: 123, bonus: { growth: 0.1 } }; e.time = 55; e.scores = [{ total: 700 }, { total: 300 }];
          e.shape = { n: 2, data: Uint8Array.from([1, 0, 0, 1]) };
          const before = e.choices().map((p) => p.id);
          e.save();
          const e2 = X.Expedition.load(X.Expedition.saved());
          X.Expedition.clearSave();
          const gone = X.Expedition.saved();
          const f = (x) => ({ seed: x.seed, stage: x.stage, perks: x.perks, capital: x.capital, time: x.time, scores: x.scores, shape: Array.from(x.shape.data), points: x.points });
          const loadedKeys = JSON.stringify(f(e)) === JSON.stringify(f(e2));
          for (let i = 0; i < 12; i++) { const x = new X.Expedition(i); x.scores = [{ total: i * 100 }]; x.saveRun(i % 5, false, 30 + i); }
          const r = new X.Expedition(99); r.scores = [{ total: 5000 }];
          const res = r.saveRun(4, true, 123.9);
          const runs = X.Expedition.runs();
          const low = new X.Expedition(98); low.scores = [{ total: 1 }];
          const lowRes = low.saveRun(0, false, 1);
          const b1 = new X.Expedition(1); b1.time = 100;
          const first = b1.saveBest(2), worse = b1.saveBest(1), better = b1.saveBest(3); b1.time = 90;
          const faster = b1.saveBest(3);
          return { loadedKeys, gone, rank: res.rank, len: runs.length, top: runs[0].points, sorted: runs.every((x, i) => !i || runs[i - 1].points >= x.points), secs: res.run.secs, lowRank: lowRes.rank, first, worse, better, faster, best: X.Expedition.best() };""")
        check("run save: a saved run loads back the same, clearSave removes it", r["loadedKeys"] and r["gone"] is None, r)
        check("leaderboard: top 10 only, sorted by points, new best run ranked 1", r["len"] == 10 and r["rank"] == 1 and r["top"] == 5000 and r["sorted"] and r["secs"] == 123, r)
        check("leaderboard: a run below the top 10 gets rank 0", r["lowRank"] == 0, r["lowRank"])
        check("best: stage beats stage, same stage needs a faster time", r["first"] and not r["worse"] and r["better"] and r["faster"] and r["best"] == {"stage": 3, "time": 90}, r)

        # mapgen determinism
        r = page.evaluate("""(async () => {
          const { generateMap } = await import('/js/mapgen.js');
          const { rules } = await import('/js/config.js');
          const mk = (seed, shape) => generateMap({ seed, cells: 20, grid: rules.grid, shape });
          const key = (m) => JSON.stringify([m.grid, Array.from(m.ids), Array.from(m.terrain), m.segs ? m.segs.length : null]);
          const same = {};
          for (const shape of ['blob', 'world']) same[shape] = key(mk(21, shape)) === key(mk(21, shape));
          return { same, differ: key(mk(21, 'blob')) !== key(mk(22, 'blob')), grid: rules.grid };
        })()""")
        check("mapgen: same seed gives the same map (blob and world)", all(r["same"].values()), r["same"])
        check("mapgen: a different seed gives a different map", r["differ"])
        browser.close()
finally:
    server.terminate()

print("js errors:", errors or "none")
if errors:
    fails.append("js errors")
print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
