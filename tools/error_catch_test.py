# error catcher test: a thrown error and a rejected promise each become exactly one tracked
# event ('error-<file>:<line> <message>'), repeats are dropped, at most 5 per visit, and a
# console line is logged. usage: python tools/error_catch_test.py [shots dir]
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


try:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        logs = []
        page.on("pageerror", lambda e: None)  # the thrown errors are on purpose
        page.on("console", lambda m: m.type == "warning" and logs.append(m.text))
        page.goto(f"http://localhost:{port}/index.html?nocount&nointro")
        page.wait_for_function("() => !!window.__fl", timeout=20000)
        ev = lambda: page.evaluate("(window.__tracked || []).filter(n => n.startsWith('error-'))")
        check("no error events on a clean start", ev() == [], ev())

        page.evaluate("setTimeout(() => { throw new Error('boom one'); })")
        page.wait_for_timeout(300)
        e = ev()
        check("thrown error: exactly one event", len(e) == 1 and "boom one" in e[0], e)
        check("event has no url or user data", len(e) == 1 and "http" not in e[0] and "localhost" not in e[0], e)
        check("console line logged", any("boom one" in l for l in logs), logs)

        page.evaluate("setTimeout(() => { throw new Error('boom one'); })")
        page.wait_for_timeout(300)
        check("same error again is dropped", len(ev()) == 1, ev())

        page.evaluate("setTimeout(() => { Promise.reject(new Error('rejected one')); })")
        page.wait_for_timeout(300)
        e = ev()
        check("rejected promise: one more event", len(e) == 2 and "rejected one" in e[1] and e[1].startswith("error-promise"), e)

        for i in range(10):
            page.evaluate(f"setTimeout(() => {{ throw new Error('flood {i}'); }})")
            page.wait_for_timeout(60)
        check("capped at 5 per visit", len(ev()) == 5, ev())
        browser.close()
finally:
    server.terminate()

print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
