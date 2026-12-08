# save compatibility test: old localStorage save formats must still load without errors or lost progress.
# fixtures follow the idle save's field list at each commit that changed it (git log -S fields in js/idle.js:
# 7060e09 first idle, b5acad8 war council, 3f496f8 no horn, c9b9efc legacy, 99090ba clock, a9ebfb0 runStats),
# plus old / partial / broken values of the other keys (settings, profile, audio, cheats, campaign, expedition,
# saved battle). the page is loaded with each fixture in localStorage before any script runs.
# usage: python tools/save_compat_test.py [shots dir]   (shots dir is unused, kept for run_tests.py)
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
fails = []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


# the idle save per version: [fields of that commit]. levels use ids that exist today
base = dict(fogs=1234, total=99999, mist=7, mistTotal=12, levels={"atk": 3, "def": 2, "fog": 4, "march": 2},
            auto=True, stage=6, runFogs=500, runTime=321, best=9, fast10=2, runs=5)
v1 = {k: base[k] for k in ["fogs", "total", "mist", "mistTotal", "levels", "auto", "stage", "runFogs", "runTime", "best", "fast10", "runs"]}
v1.update(hornAt=1700000000000, hornStored=40)
v2 = dict(v1, gens={"warlord": 2}, seats=["warlord", None, None, None], orders={"warlord": {"mode": 1}})
v3 = {k: v for k, v in v2.items() if k not in ("hornAt", "hornStored")}
v4 = dict(v3, campaign=3, cleared=5)
v5 = dict(v4, clock=1200, year0=1147)
v6 = dict(v5, runStats={"kills": 40, "lost": 12})
# old saves that still carry retired upgrades (refunded) and unknown ids (dropped)
old_levels = dict(v1, levels={"atk": 2, "auto": 2, "archers": 1, "timewarp": 3, "sharpeye": 1})
fixtures = {"v1 first idle": v1, "v2 war council": v2, "v3 no horn": v3, "v4 legacy": v4,
            "v5 clock": v5, "v6 run stats": v6, "retired upgrades": old_levels}

others = {
    "frontlines.settings": json.dumps({"uiSize": 1.2}),
    "frontlines.profile": json.dumps({"color": 2}),          # troops / buildings missing (older profile)
    "frontlines.audio": json.dumps({"sfx": False}),          # volumes missing
    "fogtide.cheats": json.dumps({"power": 2}),
    "frontlines.quickwins": "7",
    "frontlines.campaign.v2": json.dumps({"owned": ["x"]}),
    "frontlines.campaign.v1": json.dumps({"owned": ["old"]}),   # a retired key stays unread
    "frontlines.conquest.save": "{broken",
    "fogtide.battle": json.dumps({"v": 0, "campaign": 1, "stage": 1}),   # unknown battle save version
}

try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, save in fixtures.items():
            ctx = browser.new_context()
            errors = []
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))
            data = {"frontlines.idle": json.dumps(save), **others}
            page.add_init_script("(d => { if (!sessionStorage.__seeded) { for (const k in d) localStorage.setItem(k, d[k]); sessionStorage.__seeded = '1'; } })(" + json.dumps(data) + ")")
            page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
            page.wait_for_function("() => !!window.__fl", timeout=20000)
            r = page.evaluate("""async () => {
              const P = await import('/js/profile.js'), I = await import('/js/idle.js'), idle = I.Idle.load();
              const bad = Object.entries(idle).filter(([k, v]) => typeof v === 'number' && !Number.isFinite(v)).map(([k]) => k);
              return { fogs: idle.fogs, total: idle.total, mist: idle.mist, mistTotal: idle.mistTotal, stage: idle.stage, best: idle.best,
                levels: idle.levels, gens: idle.gens, seats: idle.seats, campaign: idle.campaign, cleared: idle.cleared, year0: idle.year0,
                bad, ui: P.settings.uiSize, color: P.profile.color, troops: P.profile.troops, buildings: P.profile.buildings,
                power: P.cheats.power, autoWin: P.cheats.autoWin, expSave: I.upgradeById.atk ? true : false };
            }""")
            lv = save["levels"]
            kept = {k: v for k, v in lv.items() if k in ("atk", "def", "fog", "march")}
            check(f"{name}: loads without errors", not errors, "; ".join(errors)[:200])
            check(f"{name}: levels of live upgrades kept", all(r["levels"].get(k) == v for k, v in kept.items()), r["levels"])
            check(f"{name}: no NaN fields", not r["bad"], r["bad"])
            check(f"{name}: stage / best / totals kept", (r["stage"], r["best"], r["total"], r["mistTotal"]) == (save["stage"], save["best"], save["total"], save["mistTotal"]), r)
            if name == "retired upgrades":
                check(f"{name}: retired levels dropped, Wisp refunded", set(r["levels"]) == {"atk"} and r["fogs"] > save["fogs"] and r["mist"] > save["mist"], r)
                check(f"{name}: old auto / archers seat the Warlord / Marksman", "warlord" in r["gens"] and "marksman" in r["gens"], r["gens"])
            else:
                check(f"{name}: Wisp and Mist kept", (r["fogs"], r["mist"]) == (save["fogs"], save["mist"]), r)
            check(f"{name}: generals kept", all(r["gens"].get(g) == l for g, l in save.get("gens", {}).items()) and len(r["seats"]) == 4, r["gens"])
            if "campaign" in save:
                check(f"{name}: campaign counters kept", (r["campaign"], r["cleared"]) == (save["campaign"], save["cleared"]), r)
            else:
                check(f"{name}: cleared derived from best", r["campaign"] == 1 and r["cleared"] == save["best"] - 1, r)
            check(f"{name}: year restarts at the first year", r["year0"] == 1, r["year0"])
            check(f"{name}: partial profile / settings get defaults", (r["ui"], r["color"], r["troops"], r["buildings"]) == (1.2, 2, "soldier", "classic") and r["power"] == 2 and r["autoWin"] is False, r)
            # the save written back must load again (round trip)
            again = page.evaluate("""async () => { const I = await import('/js/idle.js'); I.Idle.load().save(); const b = I.Idle.load(); return { fogs: b.fogs, stage: b.stage, levels: b.levels }; }""")
            check(f"{name}: re-saved file loads", again["fogs"] == r["fogs"] and again["stage"] == r["stage"] and again["levels"] == r["levels"], again)
            # the old cheats / idle start screen still works: starting an idle stage
            page.evaluate("window.__fl.startIdle()")
            page.wait_for_function("() => !!window.__fl.idle", timeout=10000)
            page.wait_for_timeout(800)
            live = page.evaluate("({ fogs: window.__fl.idle.fogs, stage: window.__fl.idle.stage })")
            check(f"{name}: the game itself loaded the save", live["fogs"] == r["fogs"] and live["stage"] == r["stage"], live)
            check(f"{name}: starting the campaign afterwards raises no errors", not errors, "; ".join(errors)[:200])
            ctx.close()
        browser.close()
finally:
    server.terminate()

print("\nFAILED: " + ", ".join(fails) if fails else "\nall save compat checks passed")
sys.exit(1 if fails else 0)
