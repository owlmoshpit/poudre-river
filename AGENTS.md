# poudre-river — Agent Guide

Read `README.md` first for project goals, then use this guide to run, verify, refresh data, or deploy on a VPS.

## Stack & Constraints

- **Runtime:** Python 3.12 stdlib only (`server.py`). Zero third-party Python dependencies.
- **Frontend:** Plain HTML, CSS, native ES modules (`static/*.js`), and vendored Leaflet (`static/vendor/leaflet.*`). No bundler or build step.
- **Network binding:** Never bind `0.0.0.0` or `::` (enforced in `server.py`). Defaults to `127.0.0.1:8150`; pass `--bind` / `POUDRE_BIND` for additional private interfaces.
- **Cache & snapshots:** Runtime SWR cache writes to `POUDRE_CACHE_DIR` (defaults to `.cache/`). Checked-in `data/live_snapshot.json` and `data/snotel_snapshot.json` act as offline fallbacks so both a fresh local clone and GitHub Pages render cleanly even if upstream APIs time out.
- **Dual hosting:** Works both as a VPS Python server (`server.py`, with SWR caching) and as a static GitHub Pages site (`scripts/build_pages.py` + browser-direct CORS fetches in `static/data_client.js`).

## Get It Running (Fresh Clone or VPS)

```bash
# 1. Verify tests pass (runs offline against checked-in snapshots)
PYTHONDONTWRITEBYTECODE=1 python3 -W error::ResourceWarning -m unittest discover -s tests -p "*_test.py" -v

# 2. Start the server (locally)
python3 server.py --port 8150

# Or explicitly loopback-only (recommended on a VPS behind Caddy/Nginx)
POUDRE_CACHE_DIR=/var/cache/poudre-river python3 server.py --bind 127.0.0.1 --port 8150

# 3. Smoke-check health and live APIs
curl -fsS http://127.0.0.1:8150/api/health
curl -fsS http://127.0.0.1:8150/api/live | head -c 300
curl -fsS "http://127.0.0.1:8150/api/series?station=CLAFTCCO&window=7d" | head -c 300
curl -fsS "http://127.0.0.1:8150/api/snotel?window=wy" | head -c 300
```

## Refresh Checked-In Data (Optional)

All live APIs update automatically at runtime via `server.py`. Only run these scripts when updating static watershed geometry, adding stations, or refreshing offline fallback snapshots:

```bash
python3 scripts/build_catalog.py      # Rebuilds data/stations_catalog.json from CDSS/USGS/NRCS
python3 scripts/build_basins.py       # Rebuilds data/poudre_basin.geojson & poudre_flowlines.geojson
python3 scripts/refresh_snapshots.py  # Refreshes data/live_snapshot.json & data/snotel_snapshot.json
```

## Key Pointers

- See `GOTCHAS.md` before changing any CDSS, USGS, NRCS AWDB, or Leaflet basemap query.
- See `docs/VPS_DEPLOY.md` for `systemd`, Caddy, and Nginx deployment templates.
- Keep UI Tufte-styled (muted editorial palette, tabular numerals, no emojis, honest caveats and primary-source links).
