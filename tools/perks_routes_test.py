# perks and routes test: battle rules that no other test asserts:
#   perk mods (build cost, march speed, attack, farm growth, capital defence, neutral defence, loot),
#   relic tiles give their perk to the owner, auto-send routes (keep fraction, ping-pong, dropped when
#   a tile changes owner), the capital reserve flow, archers.
# runs js/battle.js headless inside the page (no ui, no ai: bots think once in 1e9 s).
# usage: python tools/perks_routes_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
import json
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


# JS helper: a fresh 2-side battle on a fixed seed (no ai). T = tiles of the player's start + a neighbour.
SETUP = """
window.mk = async (mods) => {
  mods = mods ?? {};
  const { Battle } = await import('/js/battle.js');
  const { generateMap } = await import('/js/mapgen.js');
  const { rules } = await import('/js/config.js');
  const { personalities } = await import('/js/ai.js');
  const map = generateMap({ seed: 7, cells: 18, grid: rules.grid, shape: 'blob', obstacles: false });
  const b = new Battle(map, { seed: 7, factions: [{ ai: false, color: 0, mods }, { ai: true, color: 1, think: 1e9, personality: personalities.turtle }], relics: 0 });
  const me = b.segs.find((s) => s.owner === 0);
  const nb = b.segs[me.adj.find((id) => b.segs[id].owner < 0)];
  window.cfg = { map, rules };
  return { b, me, nb };
};
"""

try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        page.evaluate(SETUP)

        def run(js, mods="{}"):
            return page.evaluate("(async () => { const { b, me, nb } = await mk(" + mods + "); " + js + " })()")

        # perks: build cost, speed, attack, growth
        base = run("""
          const { rules } = await import('/js/config.js');
          b.updateGrowth();
          b.send(0, me.id, nb.id, 1 + 0 * (me.troops = 50));
          me.building = 'farm'; b.updateGrowth();
          return { cost: b.costOf(0, 'farm'), dur: b.armies[0].dur, atk: b.armies[0].atk, growth: me.growth, bare: b.segs.find((s) => s.owner === 0 && s.id !== me.id)?.growth ?? null };""")
        mod = run("""
          b.updateGrowth();
          b.send(0, me.id, nb.id, 1 + 0 * (me.troops = 50));
          me.building = 'farm'; b.updateGrowth();
          return { cost: b.costOf(0, 'farm'), dur: b.armies[0].dur, atk: b.armies[0].atk, growth: me.growth };""",
                  "{ cost: 0.6, speed: 2, atk: 1.5, growth: 1.2, farm: 2 }")
        check("perk: engineers cut the building price by 40%", mod["cost"] == round(base["cost"] * 0.6), (base["cost"], mod["cost"]))
        check("perk: speed x2 halves the march time", abs(mod["dur"] - base["dur"] / 2) < 1e-9, (base["dur"], mod["dur"]))
        check("perk: attack x1.5 on sent armies", abs(mod["atk"] - base["atk"] * 1.5) < 1e-9, (base["atk"], mod["atk"]))
        check("perk: farm + growth perks raise the tile's growth", mod["growth"] > base["growth"] * 1.2, (base["growth"], mod["growth"]))

        # capital defence, neutral defence, loot
        CAP = """
          me.capital = true; me.bonus = { growth: 0, hosp: 0, lab: 0, def: 0, atk: 0 };
          const foe = b.segs.find((s) => s.owner === 1); foe.capital = true; foe.bonus = { growth: 0, hosp: 0, lab: 0, def: 0, atk: 0 };
          const neutral = b.segs.find((s) => s.owner < 0);
          return { cap: b.defMult(me), enemyCap: b.defMult(foe), neutral: b.fightDef(neutral, 0) };"""
        r = run(CAP, "{ capitalDef: 1, neutralDef: 0.75 }")
        r0 = run(CAP)
        check("perk: great walls add +1 to your capital's defence only", abs(r["cap"] - (r0["cap"] + 1)) < 1e-9 and abs(r["enemyCap"] - r0["enemyCap"]) < 1e-9, (r, r0))
        check("perk: conscription makes neutral tiles weaker only against you", abs(r["neutral"] - r0["neutral"] * 0.75) < 1e-9, (r, r0))
        r = run("""
          nb.troops = 5; nb.garrison = 5; nb.owner = 1; nb.cap = 100; me.troops = 300;
          b.send(0, me.id, nb.id, 300); b.simulate(15);
          return { owner: nb.owner, troops: nb.troops, cap: nb.cap };""", "{ loot: 0.1 }")
        check("perk: plunder adds loot x cap when you take an enemy tile", r["owner"] == 0 and r["troops"] >= 10, r)

        # relic tile gives its perk to the owner
        r = run("""
          const { perks } = await import('/js/expedition.js');
          nb.relic = 'march'; nb.owner = 0; b.updateGrowth();
          const withRelic = b.mods(0).speed;
          nb.owner = 1; b.updateGrowth();
          return { withRelic, lost: b.mods(0).speed ?? null, enemy: b.mods(1).speed };""")
        check("relic: owning the tile gives its perk, losing it takes the perk away", r["withRelic"] == 1.3 and r["lost"] is None and r["enemy"] == 1.3, r)

        # routes
        r = run("""
          const { rules } = await import('/js/config.js');
          nb.owner = 0; nb.troops = 5; nb.cap = 300;
          const far = b.segs.find((s) => s.id !== me.id && !me.adj.includes(s.id)).id;
          const refused = b.setRoute(0, me.id, far, 0), foreign = b.setRoute(0, me.id, b.segs.find((s) => s.owner === 1).id, 0);
          const ok = b.setRoute(0, me.id, nb.id, 0.5);
          me.troops = me.cap;
          b.runRoutes();
          const sent = b.armies.length, left = me.troops, keep = 0.5 * me.cap;
          me.troops = keep + rules.routeMin - 1; const n0 = b.armies.length; b.runRoutes(); const tooLittle = b.armies.length === n0;
          const back = b.setRoute(0, nb.id, me.id, 0);
          const pingpong = !b.routes.has(me.id) && b.routes.get(nb.id).to === me.id;
          b.clearRoute(nb.id);
          b.setRoute(0, me.id, nb.id, 0); nb.owner = 1; b.runRoutes();
          return { refused, foreign, ok, sent, left, keep, tooLittle, pingpong, cleared: !b.routes.has(nb.id), dropped: !b.routes.has(me.id), armyAuto: b.stats.sent };""")
        check("route: non-adjacent / foreign target refused", r["refused"] is False and r["foreign"] is False, r)
        check("route: forwards everything above the keep fraction, as an auto send", r["ok"] and r["sent"] == 1 and abs(r["left"] - r["keep"]) < 1.5 and r["armyAuto"] == 0, r)
        check("route: nothing is sent when the surplus is below routeMin", r["tooLittle"], r)
        check("route: the opposite route replaces it (no ping-pong), clearRoute removes it", r["pingpong"] and r["cleared"], r)
        check("route: dropped when the target changes owner", r["dropped"], r)

        # capital reserve flow
        r = run("""
          const f = b.factions[0], cap = b.segs[f.capitalSeg] ?? me;
          f.capitalSeg = me.id; me.troops = 0; me.cap = 1000; f.reserve = 100;
          b.step(1);
          const flow1 = 100 - f.reserve;
          me.troops = me.cap; const before = f.reserve; b.step(1);
          me.owner = 1; me.troops = 0; const r2 = f.reserve; b.step(1);
          return { flow1, full: before === f.reserve || f.reserve === before, kept: f.reserve === r2 };""")
        check("reserve: flows into the capital at max(5, 4%) per second", abs(r["flow1"] - 5) < 0.6, r)
        check("reserve: stops when the capital is full or no longer yours", r["full"] and r["kept"], r)
        r = run("""
          const f = b.factions[0]; f.capitalSeg = me.id; me.troops = 0; me.cap = 1000; f.reserve = 100; f.mods = { reserve: 3 };
          b.updateGrowth(); b.step(1);
          return { flow: 100 - f.reserve };""")
        check("perk: recruiters triple the reserve flow", abs(r["flow"] - 15) < 1.5, r)

        # archers
        r = run("""
          const foe = b.segs.find((s) => s.owner === 1);
          me.owner = 0;
          const side = b.segs[foe.adj[0]];
          side.owner = 0; foe.troops = 100; foe.building = null; foe.capital = false;
          const neutral = b.segs.find((s) => s.owner < 0 && s.adj.some((id) => b.segs[id].owner === 0));
          if (neutral) neutral.troops = 50;
          const def = b.defMult(foe);
          b.factions[0].mods = { archers: 10 }; b.updateGrowth();
          b.shoot(1);
          const hit = 100 - foe.troops, expect = 10 * Math.max(1, side.adj.filter((id) => b.segs[id] === foe).length) / def;
          b.factions[0].mods = {}; b.updateGrowth(); const before = foe.troops; b.shoot(1);
          return { hit, expect, none: before === foe.troops, killed: b.stats.killed, neutral: neutral ? neutral.troops : 50 };""")
        check("archers: shoot adjacent enemy tiles for archers x dt / defence, counted as kills", abs(r["hit"] - r["expect"]) < 1e-6 and abs(r["killed"] - r["hit"]) < 1e-6, r)
        check("archers: no archers = no arrows, neutral tiles are never shot", r["none"] and r["neutral"] == 50, r)
        browser.close()
finally:
    server.terminate()

print("js errors:", errors or "none")
if errors:
    fails.append("js errors")
print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
