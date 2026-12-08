#!/usr/bin/env python3
"""Fetch and simplify Cache la Poudre watershed boundary and river flowlines.

Writes compact GeoJSON files into data/:
- data/poudre_basin.geojson     (USGS WBD HUC8 10190007 boundary polygon)
- data/poudre_flowlines.geojson (USGS NHD flowlines: Mainstem, North Fork,
                                 South Fork, Joe Wright Creek, La Poudre Pass Creek)

Stdlib Python 3.12 only.
"""

from __future__ import annotations

import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
USER_AGENT = "poudre-river-dashboard/1.0"

WBD_HUC8_URL = "https://hydro.nationalmap.gov/arcgis/rest/services/wbd/MapServer/4/query"
NHD_FLOWLINE_URL = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6/query"

POUDRE_BBOX = "-105.98,40.35,-104.55,41.02"

FLOWLINE_QUERIES = [
    "gnis_name LIKE '%Poudre%'",
    "gnis_name IN ('Joe Wright Creek', 'Michigan Ditch', 'Grand River Ditch')",
]


def classify_branch(gnis_name: str) -> str | None:
    low = (gnis_name or "").lower()
    if "north fork" in low:
        return "north_fork"
    if "south fork" in low:
        return "south_fork"
    if low == "cache la poudre river":
        return "mainstem"
    if any(k in low for k in ("la poudre pass", "joe wright", "michigan ditch", "grand river ditch")):
        return "headwaters"
    return None


def fetch_json(url: str, params: dict[str, Any], timeout: int = 60) -> dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    req = urllib.request.Request(f"{url}?{qs}", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def round_coords(obj: Any, digits: int = 5) -> Any:
    if isinstance(obj, list):
        if obj and isinstance(obj[0], (int, float)):
            return [round(float(v), digits) for v in obj[:2]]
        return [round_coords(item, digits) for item in obj]
    return obj


def build_basin_polygon() -> dict[str, Any]:
    raw = fetch_json(
        WBD_HUC8_URL,
        {
            "where": "huc8='10190007'",
            "outFields": "huc8,name,areasqkm,areaacres",
            "outSR": "4326",
            "maxAllowableOffset": "0.0018",
            "f": "geojson",
        },
    )
    feats = []
    for feat in raw.get("features", []):
        props = feat.get("properties") or {}
        geom = feat.get("geometry") or {}
        if not geom.get("coordinates"):
            continue
        feats.append(
            {
                "type": "Feature",
                "properties": {
                    "huc8": props.get("huc8", "10190007"),
                    "name": props.get("name", "Cache La Poudre"),
                    "areasqkm": round(float(props.get("areasqkm") or 0), 1),
                    "areaacres": round(float(props.get("areaacres") or 0), 0),
                    "source": "USGS Watershed Boundary Dataset (WBD HUC8 10190007)",
                },
                "geometry": {
                    "type": geom["type"],
                    "coordinates": round_coords(geom["coordinates"], 4),
                },
            }
        )
    if not feats:
        raise RuntimeError("No WBD HUC8 10190007 polygon returned from USGS National Map")
    return {"type": "FeatureCollection", "features": feats}


def build_flowlines() -> dict[str, Any]:
    features: list[dict[str, Any]] = []
    for where_clause in FLOWLINE_QUERIES:
        offset = 0
        page_size = 500
        while True:
            raw = fetch_json(
                NHD_FLOWLINE_URL,
                {
                    "where": where_clause,
                    "geometry": POUDRE_BBOX,
                    "geometryType": "esriGeometryEnvelope",
                    "inSR": "4326",
                    "spatialRel": "esriSpatialRelIntersects",
                    "outFields": "gnis_name,lengthkm",
                    "outSR": "4326",
                    "maxAllowableOffset": "0.0008",
                    "resultOffset": str(offset),
                    "resultRecordCount": str(page_size),
                    "f": "geojson",
                },
            )
            batch = raw.get("features") or []
            for feat in batch:
                geom = feat.get("geometry") or {}
                coords = geom.get("coordinates")
                if not coords:
                    continue
                props = feat.get("properties") or {}
                gname = props.get("gnis_name") or ""
                branch_key = classify_branch(gname)
                if not branch_key:
                    continue
                features.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "branch": branch_key,
                            "gnis_name": gname,
                            "lengthkm": round(float(props.get("lengthkm") or 0), 3),
                        },
                        "geometry": {
                            "type": geom["type"],
                            "coordinates": round_coords(coords, 5),
                        },
                    }
                )
            if len(batch) < page_size:
                break
            offset += page_size

    if not features:
        raise RuntimeError("No NHD flowlines returned for Cache la Poudre River")
    return {
        "type": "FeatureCollection",
        "source": "USGS National Hydrography Dataset (NHD Flowline Large Scale)",
        "features": features,
    }


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print("Fetching WBD HUC8 10190007 watershed polygon...")
    basin = build_basin_polygon()
    basin_path = DATA_DIR / "poudre_basin.geojson"
    basin_path.write_text(json.dumps(basin, separators=(",", ":")), encoding="utf-8")
    print(f"  Wrote {basin_path} ({basin_path.stat().st_size:,} bytes)")

    print("Fetching NHD Cache la Poudre flowlines...")
    flowlines = build_flowlines()
    flow_path = DATA_DIR / "poudre_flowlines.geojson"
    flow_path.write_text(json.dumps(flowlines, separators=(",", ":")), encoding="utf-8")
    print(f"  Wrote {flow_path} ({len(flowlines['features'])} segments, {flow_path.stat().st_size:,} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
