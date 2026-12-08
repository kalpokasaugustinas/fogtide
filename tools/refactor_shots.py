# fixed-seed screenshots of the main screens, to check that a refactor changed nothing visible.
# usage: python tools/refactor_shots.py                  -> writes tools/shots/baseline/ (the reference)
#        python tools/refactor_shots.py --out DIR        -> writes to DIR
#        python tools/refactor_shots.py --compare DIR    -> shoots into tools/shots/current/ and reports the
#                                                           pixel difference per screen against DIR (exit 1 if > --max-diff %)
# Math.random is seeded, the page clock is frozen before each shot, CSS animations are off and the battle is
# advanced with a fixed number of sim ticks, so two runs on the same code should match almost exactly.
import argparse
import socket
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding="utf-8")
root = Path(__file__).resolve().parent.parent
shots = root / "tools" / "shots"

ap = argparse.ArgumentParser()
ap.add_argument("--out", help="directory for the new shots (default tools/shots/baseline, or tools/shots/current with --compare)")
ap.add_argument("--compare", metavar="DIR", help="compare the new shots with the ones in DIR")
ap.add_argument("--ticks", type=int, default=400, help="sim ticks run before the skirmish shot")
ap.add_argument("--max-diff", type=float, default=0.5, help="largest tolerated share of changed pixels per screen, in %% (compare mode)")
args = ap.parse_args()
out = Path(args.out) if args.out else shots / ("current" if args.compare else "baseline")
out.mkdir(parents=True, exist_ok=True)

# seeded Math.random + a page clock that can be frozen (a frozen clock from the start would hang the map builder's time budgets)
INIT = """
(() => {
  let a = 0x1badf00d;
  Math.random = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const real = performance.now.bind(performance); let frozen = null;
  performance.now = () => (frozen === null ? real() : frozen);
  window.__freezeClock = () => { frozen = 5000; };
  localStorage.setItem('frontlines.tutorial', '1'); localStorage.setItem('fogtide.campaignTutorial', '1');
})();
"""
FREEZE_CSS = "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }"

with socket.socket() as s:
    s.bind(("localhost", 0))
    port = s.getsockname()[1]
server = subprocess.Popen([sys.executable, "-m", "http.server", str(port)], cwd=root,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.2)
errors = []
names = []


def shot(page, name):
    page.evaluate("__freezeClock()")
    page.add_style_tag(content=FREEZE_CSS)
    page.wait_for_timeout(400)   # a few frames at the frozen clock
    page.screenshot(path=str(out / f"{name}.png"))
    names.append(name)
    print("shot", name)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()

        def fresh(clear_idle=True):
            page = browser.new_page(viewport={"width": 1280, "height": 720})
            page.add_init_script(INIT)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))
            page.goto(f"http://localhost:{port}/index.html?nocount&nointro&test")
            page.wait_for_function("() => !!window.__fl", timeout=20000)
            if clear_idle:
                page.evaluate("localStorage.removeItem('frontlines.idle'); localStorage.removeItem('fogtide.battle')")
            return page

        # title menu
        page = fresh()
        page.wait_for_timeout(2500)
        shot(page, "1-menu")

        # skirmish: paused, a fixed number of sim ticks, then drawn
        page.evaluate("__fl.startSkirmish()")
        page.wait_for_function("() => __fl.battle && !__fl.zooming", timeout=30000)
        page.evaluate("__fl.setSpeed(0)")
        page.evaluate("__fl.skipCountdown()")
        page.evaluate(f"__fl.battle.simulate({args.ticks} * 0.1)")
        page.wait_for_timeout(500)
        shot(page, "2-skirmish")

        # end card (skirmish won at once)
        page.evaluate("__fl.testWin()")
        page.wait_for_timeout(1500)
        shot(page, "6-end-card")
        page.close()

        # idle: campaign map, run, shop
        page = fresh()
        page.evaluate("__fl.startIdle(true)")
        page.wait_for_function("() => !!__fl.cmap", timeout=20000)
        page.wait_for_timeout(2000)
        shot(page, "3-campaign-map")
        page.click("#cm-go")
        page.wait_for_function("() => __fl.battle && !__fl.cmap && __fl.battle.time >= 0", timeout=20000)
        page.evaluate("__fl.setSpeed(0)")
        page.evaluate("__fl.skipCountdown()")
        page.evaluate(f"__fl.battle.simulate({args.ticks} * 0.1)")
        page.wait_for_timeout(500)
        shot(page, "4-idle-run")
        page.keyboard.press("u")
        page.wait_for_timeout(1200)
        shot(page, "5-idle-shop")
        page.close()
        browser.close()
finally:
    server.terminate()

if errors:
    print("page errors:", "; ".join(errors[:3]))

if not args.compare:
    print(f"baseline saved to {out}")
    sys.exit(1 if errors else 0)

ref = Path(args.compare)
bad = 0
print(f"\n{'screen':<18}{'changed px %':>14}{'mean abs diff':>16}")
for n in names:
    a, b = ref / f"{n}.png", out / f"{n}.png"
    if not a.exists():
        print(f"{n:<18}  missing in {ref}")
        bad += 1
        continue
    x = np.asarray(Image.open(a).convert("RGB"), dtype=np.int16)
    y = np.asarray(Image.open(b).convert("RGB"), dtype=np.int16)
    if x.shape != y.shape:
        print(f"{n:<18}  size differs {x.shape} vs {y.shape}")
        bad += 1
        continue
    d = np.abs(x - y).max(axis=2)
    pct = 100 * float((d > 8).mean())
    mean = float(np.abs(x - y).mean())
    flag = "" if pct <= args.max_diff else "  <-- DIFFERENT"
    bad += bool(flag)
    print(f"{n:<18}{pct:>13.3f}%{mean:>16.3f}{flag}")
print("SAME" if not bad and not errors else "DIFFERENT / ERRORS")
sys.exit(1 if bad or errors else 0)
