#!/usr/bin/env python3
"""Refresh checked-in offline fallback snapshots in data/:
- data/live_snapshot.json
- data/snotel_snapshot.json (30d, 90d, wy, prev_wy)

Stdlib Python 3.12 only.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from server import PoudreDataService  # noqa: E402


def main() -> int:
    svc = PoudreDataService(data_dir=ROOT / "data")

    print("Fetching live Poudre telemetry snapshot...")
    live = svc.fetch_live_raw()
    live_path = ROOT / "data" / "live_snapshot.json"
    live_path.write_text(json.dumps(live, separators=(",", ":")), encoding="utf-8")
    print(f"  Wrote {live_path} ({len(live['nodes'])} nodes, {live_path.stat().st_size:,} bytes)")

    print("Fetching SNOTEL + Poudre daily discharge snapshots (30d, 90d, wy, prev_wy)...")
    snotel_bundle = {}
    for win in ("30d", "90d", "wy", "prev_wy"):
        snotel_bundle[win] = svc.fetch_snotel_raw(win)
        s = snotel_bundle[win]["summary"]
        print(
            f"  {win:7s}: {len(snotel_bundle[win]['daily'])} days | "
            f"peak SWE={s['peak_swe_in']} in | peak Canyon={s['peak_canyon_cfs']} cfs | r={s['melt_flow_corr_r']}"
        )
    snotel_path = ROOT / "data" / "snotel_snapshot.json"
    snotel_path.write_text(json.dumps(snotel_bundle, separators=(",", ":")), encoding="utf-8")
    print(f"  Wrote {snotel_path} ({snotel_path.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
