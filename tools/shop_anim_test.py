# upgrade pane test: closing plays the opening animation in reverse (it used to vanish on the first frame).
# usage: python tools/shop_anim_test.py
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
        page = browser.new_page(viewport={"width": 1920, "height": 1080})
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text and errors.append(m.text))  # offline analytics is fine
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        page.evaluate("__fl.startIdle(false)")
        page.wait_for_function("() => __fl.battle && !__fl.cmap", timeout=20000)
        page.wait_for_timeout(1500)
        op = "() => +getComputedStyle(document.getElementById('shop-panel')).opacity"
        page.keyboard.press("u")
        page.wait_for_timeout(900)
        check("pane open", page.evaluate(op) > 0.99)
        page.keyboard.press("u")
        seen = []
        for _ in range(12):
            seen.append(round(page.evaluate(op), 2))
            page.wait_for_timeout(50)
        check("pane fades out, not instant", any(0.1 < v < 0.97 for v in seen), f"opacity samples {seen}")
        page.wait_for_timeout(500)
        check("pane hidden after the fade", page.evaluate("document.getElementById('idle-shop').classList.contains('hidden')"))
        check("no page errors", not errors, "; ".join(errors[:3]))
        browser.close()
finally:
    server.terminate()

print("ALL PASS" if not fails else f"{len(fails)} FAILED")
sys.exit(1 if fails else 0)
