# trailer kit test: the trailer adapter (trailer/adapter.js) sets up a shot, and __fl.pinBoost keeps
# the render resolution fixed while the camera moves (no re-render mid-shot). full capture lives in the trailer skill (scripts/capture.py).
# usage: python tools/trailer_test.py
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
time.sleep(1.2)
fails, errors = [], []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (f" ({info})" if info else ""))
    if not ok:
        fails.append(name)


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080})
        ctx.add_init_script(path=str(root / "trailer" / "adapter.js"))
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro&autoplay")
        page.wait_for_function("() => window.__trailer && window.__trailer.ready()", timeout=20000)

        # skirmish shot pinned at zoom 2: render boost goes to 2 and stays there
        focus = page.evaluate("""() => window.__trailer.setup({ id: 't', seed: 4242, theme: 'summer', prep: 30,
            zmax: 2, focus: 'clash', camera: [] })""")
        check("setup returns a focus point on screen", 0 <= focus["x"] <= 1 and 0 <= focus["y"] <= 1, str(focus))
        check("pinned boost = 2", page.evaluate("__fl.view.boost") == 2, str(page.evaluate("__fl.view.boost")))
        check("hud hidden", page.evaluate("getComputedStyle(document.querySelector('#battle .hud')).display") == "none")

        # camera moves to zoom 1.1: unpinned this would drop the boost after 300 ms
        page.evaluate("() => window.__trailer.camera({ z: 1.1, x: 0.5, y: 0.5 })")
        page.wait_for_timeout(900)
        check("camera move keeps the pinned boost", page.evaluate("__fl.view.boost") == 2)
        check("camera at zoom 1.1", abs(page.evaluate("__fl.cam.z") - 1.1) < 1e-6)

        # unpin: control goes back to setCam (its own re-render timing is the game's, not checked here)
        page.evaluate("() => __fl.pinBoost(null)")
        page.evaluate("() => window.__trailer.camera({ z: 1.3, x: 0.5, y: 0.5 })")
        check("camera still moves after unpin", abs(page.evaluate("__fl.cam.z") - 1.3) < 1e-6)

        # campaign shot: year from the shot, a bot on your side (autoplay), cheat power applied
        page.evaluate("() => window.__trailer.setup({ id: 'c', mode: 'campaign', year: 4, power: 3, zmax: 1, camera: [] })")
        check("campaign shot at year 4", page.evaluate("__fl.idle.stage") == 4)
        check("campaign power applied", page.evaluate("__fl.idle.cheatPower") == 3)
        check("no page errors", not errors, "; ".join(errors[:3]))
        browser.close()
finally:
    server.terminate()
print("ALL PASS" if not fails else f"{len(fails)} FAILED: {', '.join(fails)}")
sys.exit(1 if fails else 0)
