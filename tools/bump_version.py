"""Set a new app version everywhere it lives, so open apps refresh to it.

Usage: python3 tools/bump_version.py            (uses today's date, e.g. 2026.11.28-1, -2, ...)
       python3 tools/bump_version.py 2026.12.01-1
Then upload docs/app.js, docs/sw.js and docs/version.json with your other changed files.
"""
import datetime, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
app, sw, ver = ROOT / "docs/app.js", ROOT / "docs/sw.js", ROOT / "docs/version.json"
current = re.search(r"const APP_VERSION = '([^']+)'", app.read_text()).group(1)
if len(sys.argv) > 1:
    new = sys.argv[1]
else:
    today = datetime.date.today().strftime("%Y.%m.%d")
    cur_date, cur_n = current.split("-")
    # Never go backwards (e.g. a computer clock in another time zone): stay on the later date.
    if cur_date >= today:
        new = f"{cur_date}-{int(cur_n) + 1}"
    else:
        new = f"{today}-1"
app.write_text(app.read_text().replace(f"const APP_VERSION = '{current}'", f"const APP_VERSION = '{new}'"))
sw.write_text(re.sub(r"const CACHE = 'wrapped-[^']+'", f"const CACHE = 'wrapped-{new}'", sw.read_text()))
ver.write_text('{ "version": "%s" }\n' % new)
print(f"{current} -> {new}")
