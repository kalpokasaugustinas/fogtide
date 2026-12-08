# profile test: save / resume round trips and the rules of the idle profile that no other test asserts:
#   Idle save -> localStorage -> load, buying (cost, wallet, requirements, max), a won year pays Wisp /
#   Mist once, endCampaign keeps Legacy + generals, retired upgrades are refunded, a broken save falls
#   back to a fresh profile, the world campaign keeps its conquered regions.
# runs js/idle.js and js/campaign.js inside the page, no ui.
# usage: python tools/profile_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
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
            return page.evaluate("(async () => { const I = await import('/js/idle.js'); " + js + " })()")

        # buying
        r = run("""
          const d = new I.Idle();
          const cost = d.cost('atk'), poor = d.buy('atk');
          d.fogs = 1e6;
          const locked = d.locked('march'), lockedBuy = d.buy('march');
          const ok = d.buy('atk'), after = d.fogs, lvl = d.lvl('atk');
          d.buy('atk');
          const open = !d.locked('march');
          const mistPoor = d.buy('mistblades');
          d.mist = 10; const mistOk = d.buy('mistblades');
          let n = 0; d.fogs = 1e15; while (d.buy('march')) n++;
          return { cost, poor, locked, lockedBuy, ok, spent: 1e6 - after, lvl, open, mistPoor, mistOk, mist: d.mist, marchMax: n + 0, march: d.lvl('march'), maxed: d.maxed('march'), val: d.val('atk') };""")
        check("buy: refused without enough Wisp", r["poor"] is False)
        check("buy: locked node refused, opens after its requirement", r["locked"] and r["lockedBuy"] is False and r["open"], r)
        check("buy: costs the listed price and raises the level", r["ok"] and r["spent"] == r["cost"] and r["lvl"] == 1, r)
        check("buy: Mist nodes use the Mist wallet", r["mistPoor"] is False and r["mistOk"] and r["mist"] < 10, r)
        check("buy: stops at the max level", r["maxed"] and r["march"] == 5, r)

        # save -> localStorage -> load
        r = run("""
          const d = new I.Idle();
          d.fogs = 1234; d.mist = 7; d.levels = { atk: 3, def: 1, mistblades: 2 }; d.stage = 4; d.best = 5; d.cleared = 3; d.clock = 321;
          d.gens = { warlord: 2 }; d.seats = ['warlord', null, null, null]; d.orders = { warlord: { x: 0.5 } }; d.runStats = { killed: 99, peak: 4 };
          d.save();
          const e = I.Idle.load();
          const keys = ['fogs', 'mist', 'levels', 'stage', 'best', 'cleared', 'clock', 'gens', 'seats', 'orders', 'runStats'];
          const diff = keys.filter((k) => JSON.stringify(d[k]) !== JSON.stringify(e[k]));
          localStorage.setItem('frontlines.idle', '{not json');
          const broken = I.Idle.load();
          localStorage.setItem('frontlines.idle', JSON.stringify({ levels: { atk: 2, timewarp: 5 }, best: 3, seats: ['nobody', null, null, null] }));
          const odd = I.Idle.load();
          return { diff, brokenFogs: broken.fogs, brokenStage: broken.stage, oddLevels: odd.levels, oddSeats: odd.seats, oddCleared: odd.cleared };""")
        check("save: every field survives a save / load round trip", r["diff"] == [], r["diff"])
        check("save: a broken save gives a fresh profile", r["brokenFogs"] == 0 and r["brokenStage"] == 1, r)
        check("save: retired upgrades are dropped, unknown seats cleared, old saves count cleared stages",
              r["oddLevels"] == {"atk": 2} and r["oddSeats"] == [None] * 4 and r["oddCleared"] == 2, r)

        # a won year pays once; endCampaign keeps what Mist bought
        r = run("""
          const d = new I.Idle(); d.stage = 1; d.cleared = 0;
          const w1 = d.win(30), fogs1 = d.fogs, mist1 = d.mist, stage1 = d.stage;
          d.stage = 1;   // replay year 1: already cleared, no Mist again
          const w2 = d.win(30);
          d.levels = { atk: 4, mistblades: 3 }; d.gens = { warlord: 5 }; d.seats = ['warlord', null, null, null]; d.mist = 9;
          d.stage = 6; d.cleared = 5; d.runFogs = 50; d.clock = 100; d.addYearStats({ killed: 10, sent: 2, peak: 3 });
          const out = d.endCampaign();
          return { w1, fogs1, mist1, stage1, w2mist: w2.mist, w2obelisks: w2.obelisks, levels: d.levels, gen: d.gens.warlord, seats: d.seats, mist: d.mist, fogs: d.fogs, stage: d.stage, campaign: d.campaign, cleared: d.cleared, clock: d.clock, out: { reached: out.reached, campaign: out.campaign, sent: out.stats.sent } };""")
        check("win: first clear pays Wisp + Mist, next year opens", r["w1"]["bonus"] > 0 and r["fogs1"] == r["w1"]["bonus"] and r["mist1"] == r["w1"]["mist"] and r["stage1"] == 2, r)
        check("win: replaying a cleared year pays no Mist", r["w2mist"] == 0 and r["w2obelisks"] == 0, r)
        check("endCampaign: Wisp tree + promotions reset, Legacy + Mist stay", r["levels"] == {"mistblades": 3} and r["gen"] == 1 and r["seats"][0] == "warlord" and r["mist"] == 9 and r["fogs"] == 0, r)
        check("endCampaign: next campaign starts fresh, summary has the reached year", r["campaign"] == 2 and r["cleared"] == 0 and r["clock"] == 0 and r["out"]["reached"] == 6 and r["out"]["campaign"] == 1 and r["out"]["sent"] == 2, r)

        # world campaign: conquered regions persist
        page.evaluate("localStorage.removeItem('frontlines.campaign.v2')")
        r = page.evaluate("""(async () => {
          const { Campaign } = await import('/js/campaign.js');
          const c = new Campaign();
          const start = c.owned.size, home = c.home;
          const target = c.map.segs.find((s) => c.attackable(s.id)).id;
          const far = c.map.segs.find((s) => !c.owned.has(s.id) && !c.attackable(s.id)).id;
          c.conquer(target);
          const c2 = new Campaign();
          const kept = [...c2.owned].sort().join() === [home, target].sort().join();
          const nowAttackable = c2.map.segs.some((s) => c2.attackable(s.id) && s.adj.includes(target));
          const setup = c2.battleSetup(target);
          const same = JSON.stringify(c2.battleSetup(target).seed) === JSON.stringify(setup.seed);
          c2.reset();
          const reset = new Campaign().owned.size;
          return { start, farAttackable: c.attackable(far), kept, nowAttackable, bots: setup.factions.length - 1, player: setup.factions[0].ai, expected: c2.regions[target].bots, same, reset, done: c2.done() };
        })()""")
        check("world: starts with the home region only, far regions not attackable", r["start"] == 1 and r["farAttackable"] is False, r)
        check("world: conquered regions survive a reload and open their neighbours", r["kept"] and r["nowAttackable"], r)
        check("world: battle setup has the player + the region's bots, stable seed", r["bots"] == r["expected"] and r["player"] is False and r["same"], r)
        check("world: reset goes back to the home region", r["reset"] == 1 and r["done"] is False, r)
        browser.close()
finally:
    server.terminate()

print("js errors:", errors or "none")
if errors:
    fails.append("js errors")
print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
