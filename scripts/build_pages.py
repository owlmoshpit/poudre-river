#!/usr/bin/env python3
"""Assemble static GitHub Pages bundle into dist/.

Copies static/* to dist/ and data/* to dist/data/, adds .nojekyll,
and verifies required assets are present. Stdlib Python 3.12 only.
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
DATA_DIR = ROOT / "data"
DIST_DIR = ROOT / "dist"

REQUIRED_FILES = [
    "index.html",
    "app.css",
    "app.js",
    "data_client.js",
    "map.js",
    "schematic.js",
    "hydrograph.js",
    "snotel.js",
    "shared.js",
    "vendor/leaflet.js",
    "vendor/leaflet.css",
    "data/stations_catalog.json",
    "data/poudre_basin.geojson",
    "data/poudre_flowlines.geojson",
    "data/live_snapshot.json",
    "data/snotel_snapshot.json",
]


def build_pages(out_dir: Path = DIST_DIR) -> Path:
    if out_dir.exists():
        shutil.rmtree(out_dir)
    shutil.copytree(STATIC_DIR, out_dir)
    shutil.copytree(DATA_DIR, out_dir / "data")
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    missing = [rel for rel in REQUIRED_FILES if not (out_dir / rel).is_file()]
    if missing:
        raise RuntimeError(f"Missing required GitHub Pages files: {missing}")
    return out_dir


def main() -> int:
    out = build_pages()
    total_bytes = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
    print(f"Built static GitHub Pages bundle at {out} ({total_bytes:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
