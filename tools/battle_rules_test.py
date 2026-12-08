# battle rules test: the core rules of js/battle.js that no other test asserts:
#   send (who may send, troops leave the tile), capture / failed attack, moving into an own tile,
#   build (cost, same building twice, troops short), win / lose, snapshot -> json -> restore round trip.
# runs js/battle.js headless inside the page (no ui, no ai: bots think once in 1e9 s).
# usage: python tools/battle_rules_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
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
window.mk = async () => {
  const { Battle } = await import('/js/battle.js');
  const { generateMap } = await import('/js/mapgen.js');
  const { rules } = await import('/js/config.js');
  const { personalities } = await import('/js/ai.js');
  const map = generateMap({ seed: 7, cells: 18, grid: rules.grid, shape: 'blob', obstacles: false });
  const b = new Battle(map, { seed: 7, factions: [{ ai: false, color: 0 }, { ai: true, color: 1, think: 1e9, personality: personalities.turtle }], relics: 0 });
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

        def run(js):
            return page.evaluate("(async () => { const { b, me, nb } = await mk(); " + js + " })()")

        # send rules
        r = run("""
          me.troops = 50;
          const far = b.segs.find((s) => s.id !== me.id && !me.adj.includes(s.id)).id;
          const enemy = b.segs.find((s) => s.owner === 1);
          return {
            notAdjacent: b.send(0, me.id, far, 10),
            notOwner: b.send(0, nb.id, me.id, 10),
            zero: b.send(0, me.id, nb.id, 0.4),
            ok: b.send(0, me.id, nb.id, 20),
            left: me.troops, armies: b.armies.length, sent: b.stats.sent,
            capped: (me.troops = 5, b.send(0, me.id, nb.id, 99) && b.armies[1].n),
            leftAfter: me.troops,
            autoNoStat: (me.troops = 5, b.send(0, me.id, nb.id, 1, true), b.stats.sent),
          };""")
        check("send: non-adjacent tile refused", r["notAdjacent"] is False)
        check("send: tile that is not yours refused", r["notOwner"] is False)
        check("send: less than 1 troop refused", r["zero"] is False)
        check("send: adjacent own tile ok, troops leave it", r["ok"] is True and r["left"] == 30 and r["armies"] == 1 and r["sent"] == 1, r)
        check("send: capped at the troops on the tile", r["capped"] == 5 and r["leftAfter"] == 0, r)
        check("send: auto sends don't count as player orders", r["autoNoStat"] == 2, r)

        # capture and failed attack
        r = run("""
          me.troops = 300; nb.troops = 5; nb.garrison = 5;
          b.send(0, me.id, nb.id, 300);
          b.simulate(15);
          const won = { owner: nb.owner, troops: nb.troops };
          const m2 = await mk();   // second battle: too weak to take it
          m2.me.troops = 3; m2.nb.troops = 80; m2.nb.garrison = 80;
          m2.b.send(0, m2.me.id, m2.nb.id, 3);
          m2.b.simulate(15);
          return { won, captureEvent: b.events.some((e) => e.type === 'fight'), weak: { owner: m2.nb.owner, armies: m2.b.armies.filter((a) => a.owner === 0).length, deaths: m2.b.stats.deaths } };""")
        check("capture: strong army takes a neutral tile", r["won"]["owner"] == 0 and r["won"]["troops"] > 0, r["won"])
        check("capture: a fight event is raised", r["captureEvent"])
        check("capture: weak army fails, tile stays neutral, the army is gone", r["weak"]["owner"] == -1 and r["weak"]["armies"] == 0 and r["weak"]["deaths"] > 0, r["weak"])

        # moving into an own tile reinforces it
        r = run("""
          nb.owner = 0; nb.troops = 10; me.troops = 100; nb.cap = 400;
          b.send(0, me.id, nb.id, 40);
          b.simulate(10);
          return { nb: nb.troops, owner: nb.owner, armies: b.armies.filter((a) => a.owner === 0).length };""")
        check("move: troops walk into an own tile and join it", r["owner"] == 0 and r["nb"] >= 49 and r["armies"] == 0, r)

        # build
        r = run("""
          const { buildings } = await import('/js/config.js');
          me.capital = false; me.troops = 100;
          const cost = b.costOf(0, 'farm');
          const first = b.build(0, me.id, 'farm'), after = me.troops, again = b.build(0, me.id, 'farm');
          me.troops = 1;
          const poor = b.build(0, me.id, 'fort');
          me.troops = 100;
          const foreign = b.build(0, nb.id, 'farm');
          const bogus = b.build(0, me.id, 'castle');
          return { cost, base: buildings.farm.cost, first, after, again, poor, foreign, bogus, building: me.building, built: b.stats.built };""")
        check("build: costs troops and sets the building", r["first"] and r["after"] == 100 - r["cost"] and r["building"] == "farm" and r["built"] == 1, r)
        check("build: same building twice refused", r["again"] is False)
        check("build: refused when troops are short / tile not yours / unknown type", not r["poor"] and not r["foreign"] and not r["bogus"], r)

        # win / lose end
        r = run("""
          for (const s of b.segs) if (s.owner === 1) s.owner = 0;
          b.step(0.1);
          const won = b.state, sendAfter = b.send(0, me.id, nb.id, 1);
          const m2 = await mk();
          for (const s of m2.b.segs) if (s.owner === 0) s.owner = 1;
          m2.b.step(0.1);
          return { won, sendAfter, lost: m2.b.state, still: (await mk()).b.state };""")
        check("end: all bots gone = won", r["won"] == "won", r)
        check("end: nobody can send after the battle ended", r["sendAfter"] is False)
        check("end: player has no tile = lost", r["lost"] == "lost", r)
        check("end: a fresh battle is running", r["still"] == "running", r)

        # snapshot -> json -> restore gives the same battle
        r = run("""
          me.troops = 200;
          b.send(0, me.id, nb.id, 150); b.build(0, me.id, 'barracks'); b.setRoute(0, me.id, nb.id, 0.2);
          b.simulate(4);
          const sn = JSON.parse(JSON.stringify(b.snapshot()));
          const m2 = await mk();   // same setup rebuilds the same map
          const ok = m2.b.restore(sn);
          const key = (x) => ({ t: Math.round(x.time * 100), segs: x.segs.map((s) => [s.owner, Math.round(s.troops * 100), s.building]), armies: x.armies.map((a) => [a.owner, a.n, a.from, a.to, Math.round(a.t * 1000)]), routes: [...x.routes], stats: x.stats, state: x.state });
          const a = JSON.stringify(key(b)), c = JSON.stringify(key(m2.b));
          // both continue the same way
          b.simulate(6); m2.b.simulate(6);
          const a2 = JSON.stringify(key(b)), c2 = JSON.stringify(key(m2.b));
          const wrong = m2.b.restore({ ...sn, segs: sn.segs.slice(1) });
          if (a !== c) return { ok, a, c };
          return { ok, same: a === c, armies: b.armies.length, built: b.segs[me.id].building, sameLater: a2 === c2, wrong };""")
        check("snapshot: restore accepts a snapshot of the same setup", r["ok"] is True)
        check("snapshot: restored battle equals the original (tiles, armies, routes, stats)", r["same"] and r["built"] == "barracks", r)
        check("snapshot: both battles run on identically after restore", r["sameLater"], r)
        check("snapshot: a snapshot that doesn't fit is refused", r["wrong"] is False)
        browser.close()
finally:
    server.terminate()

print("js errors:", errors or "none")
if errors:
    fails.append("js errors")
print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
