# runs the whole browser test suite in order and prints a pass/fail table.
# usage: python tools/run_tests.py [-v] [--quick]
#   -v: show each test's full output; --quick: only the fast tests (about 60 s instead of 6 min)
# each test serves the game itself on its own free port; screenshots go to tools/shots/ (gitignored).
# exits 1 if any test fails.
import subprocess
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

root = Path(__file__).resolve().parent.parent
shots = root / "tools" / "shots"
tests = [
    "smoke_test.py",
    "idle_test.py",
    "idle_economy_test.py",
    "intro_test.py",
    "campaign_fixes_test.py",
    "resize_test.py",
    "shop_anim_test.py",
    "battle_rules_test.py",
    "profile_test.py",
    "error_catch_test.py",
    "expedition_test.py",
    "perks_routes_test.py",
    "config_sanity_test.py",
    "save_compat_test.py",
    "packaging_test.py",
    "right_click_test.py",
]
# fast subset for use while developing (each under about 15 s); the full run stays the gate before merging
quick = ["resize_test.py", "shop_anim_test.py", "battle_rules_test.py", "profile_test.py",
         "expedition_test.py", "perks_routes_test.py", "config_sanity_test.py", "error_catch_test.py"]
if "--quick" in sys.argv[1:]:
    tests = quick
verbose = "-v" in sys.argv[1:]

shots.mkdir(parents=True, exist_ok=True)
results = []
start = time.time()
for name in tests:
    t0 = time.time()
    print(f"running {name} ...", flush=True)
    p = subprocess.run([sys.executable, str(root / "tools" / name), str(shots)], cwd=root,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    secs = time.time() - t0
    ok = p.returncode == 0
    results.append((name, ok, secs))
    out = (p.stdout or "") + (p.stderr or "")
    if verbose:
        print(out)
    elif not ok:
        print("\n".join(out.strip().splitlines()[-25:]))   # tail of the failing test's output
    print(f"  {'pass' if ok else 'FAIL'} ({secs:.1f}s)", flush=True)

total = time.time() - start
w = max(len(n) for n in tests)
print()
print(f"{'test'.ljust(w)}  result  time")
for name, ok, secs in results:
    print(f"{name.ljust(w)}  {'pass  ' if ok else 'FAIL  '}  {secs:6.1f}s")
passed = sum(ok for _, ok, _ in results)
print(f"\n{passed}/{len(results)} passed, total {total:.1f}s")
print("screenshots:", shots)
sys.exit(0 if passed == len(results) else 1)
