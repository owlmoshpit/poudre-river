# Cache la Poudre River Dashboard (`poudre-river`)

Live web dashboard tracking the Cache la Poudre River from its headwaters (La Poudre Pass, Cameron Pass, Chambers Lake) to Greeley (near the South Platte confluence), paired with basin SNOTEL snowpack telemetry for snowmelt–runoff correlation.

## Goal

Give water users, engineers, and residents a fast, VPS-ready web app that shows:
- **Where water enters and leaves the Poudre:** Synchronized interactive Leaflet watershed map and vertical river-mile schematic diagram covering mainstem gauges, transbasin imports, tributaries, reservoir releases, irrigation diversions, augmentation returns, and municipal effluent.
- **Click-to-plot telemetry (`24h` / `7d` / `30d`):** Clicking any entrance, diversion, or mainstem gauge plots live Colorado DWR (CDSS) or USGS Water Data discharge with quality/ice flags, stats, and primary-source links.
- **Basin SNOTEL & snowmelt correlation:** Daily SWE vs 1991–2020 median across all five official HUC8 `10190007` NRCS SNOTEL stations overlaid with Canyon Mouth (`CLAFTCCO`) and Greeley (`CLAGRECO`) daily discharge (`30d`, `90d`, `Water Year`, and `Last Water Year`).

## Live Demo (GitHub Pages)

Hosted directly on GitHub Pages at **`https://owlmoshpit.github.io/poudre-river/`** — fetches live telemetry directly in the browser from Colorado DWR (CDSS), USGS Water Data, and USDA NRCS AWDB (all CORS-enabled) with automatic fallback to bundled snapshots.

## Quick Start (Local / VPS)

Requires Python 3.12 stdlib only (no virtualenv, no npm/bundler, no API keys):

```bash
python3 server.py
```

By default, `server.py` listens on `127.0.0.1:8150` (configure via `--bind` / `POUDRE_BIND` and `--port` / `POUDRE_PORT`; never binds `0.0.0.0`).

## Verify

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -W error::ResourceWarning -m unittest discover -s tests -p "*_test.py" -v
```

## Documentation

- [AGENTS.md](AGENTS.md) — Agent onboarding, commands, and working rules.
- [docs/VPS_DEPLOY.md](docs/VPS_DEPLOY.md) — Production VPS deployment (`systemd` + Caddy/Nginx reverse proxy).
- [GOTCHAS.md](GOTCHAS.md) — Upstream CDSS, USGS, NRCS AWDB, and basemap quirks.
