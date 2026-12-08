#!/usr/bin/env python3
"""Cache la Poudre River Live Water & SNOTEL Dashboard Server.

Stdlib-only Python 3.12 HTTP server designed for local or VPS hosting:
- Serves static/ at / and data/ at /data/* with gzip compression.
- Never binds 0.0.0.0 or ::. Defaults to 127.0.0.1 (configurable via --bind / POUDRE_BIND).
- Two-tier stale-while-revalidate (memory + disk) cache with checked-in snapshot fallback.
- Live APIs:
  * GET /api/health
  * GET /api/catalog
  * GET /api/live
  * GET /api/series?station=<id>&window=24h|7d|30d
  * GET /api/snotel?window=30d|90d|wy|prev_wy
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import http.server
import json
import math
import mimetypes
import os
import posixpath
import signal
import socketserver
import statistics
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

ROOT_DIR = Path(__file__).resolve().parent
STATIC_DIR = ROOT_DIR / "static"
DATA_DIR = ROOT_DIR / "data"

MOUNTAIN_TZ = ZoneInfo("America/Denver")
UTC_TZ = dt.timezone.utc

DEFAULT_PORT = int(os.environ.get("POUDRE_PORT", "8150"))
DISALLOWED_BINDS = {"0.0.0.0", "::", ""}

USER_AGENT = "poudre-river-dashboard/1.0"
UPSTREAM_TIMEOUT = 12

CDSS_BASE = "https://dwr.state.co.us/Rest/GET/api/v2/telemetrystations"
USGS_OGC_BASE = "https://api.waterdata.usgs.gov/ogcapi/v0/collections"
NRCS_AWDB_BASE = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1"

COMPRESSIBLE_PREFIXES = (
    "text/",
    "application/json",
    "application/geo+json",
    "application/javascript",
    "image/svg+xml",
)

mimetypes.add_type("application/geo+json", ".geojson")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/json", ".json")
mimetypes.add_type("image/svg+xml", ".svg")


def default_cache_dir() -> Path:
    env_dir = os.environ.get("POUDRE_CACHE_DIR")
    if env_dir:
        return Path(env_dir)
    return ROOT_DIR / ".cache"


def utc_now() -> dt.datetime:
    return dt.datetime.now(UTC_TZ)


def mountain_now() -> dt.datetime:
    return dt.datetime.now(MOUNTAIN_TZ)


def iso_utc(ts: dt.datetime | None = None) -> str:
    return (ts or utc_now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_float(val: Any) -> float | None:
    if val is None or val == "":
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num) or num <= -99999.0:
        return None
    return num


def parse_timestamp(raw: str | None) -> dt.datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    s = raw.strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=MOUNTAIN_TZ)
    return parsed


def normalize_cdss_flags(flag_a: Any, flag_b: Any) -> list[str]:
    flags: list[str] = []
    for raw in (flag_a, flag_b):
        if not raw:
            continue
        code = str(raw).strip()
        if not code:
            continue
        upper = code.upper()
        if upper in ("ICE", "I", "*"):
            if "Ice" not in flags:
                flags.append("Ice")
        elif upper == "E":
            if "Estimated" not in flags:
                flags.append("Estimated")
        elif upper in ("O", "P"):
            if "Provisional" not in flags:
                flags.append("Provisional")
        elif upper in ("S", "SNW"):
            if "Snow/Ice" not in flags:
                flags.append("Snow/Ice")
        elif upper not in ("A", "OK"):
            if code not in flags:
                flags.append(code)
    return flags


def validate_bind_hosts(hosts: list[str]) -> list[str]:
    cleaned: list[str] = []
    for raw in hosts:
        h = raw.strip()
        if h in DISALLOWED_BINDS:
            raise ValueError(
                f"Disallowed bind address '{h}'. Bind to 127.0.0.1 or a specific private IP, never 0.0.0.0 or ::."
            )
        if h not in cleaned:
            cleaned.append(h)
    if not cleaned:
        raise ValueError("At least one bind address is required.")
    return cleaned


def resolve_default_binds() -> list[str]:
    env_bind = os.environ.get("POUDRE_BIND")
    if env_bind:
        return validate_bind_hosts(env_bind.split(","))
    return ["127.0.0.1"]


class UpstreamError(RuntimeError):
    pass


def http_get_json(url: str, timeout: int = UPSTREAM_TIMEOUT) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as exc:
        raise UpstreamError(f"Upstream fetch failed for {url}: {exc}") from exc


class SWRCache:
    """Two-tier (memory + atomic disk JSON) stale-while-revalidate cache."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._mem: dict[str, tuple[float, Any]] = {}
        self._mem_lock = threading.Lock()
        self._key_locks: dict[str, threading.Lock] = {}
        self._key_locks_guard = threading.Lock()

    def _lock_for(self, key: str) -> threading.Lock:
        with self._key_locks_guard:
            lock = self._key_locks.get(key)
            if lock is None:
                lock = threading.Lock()
                self._key_locks[key] = lock
            return lock

    def _disk_path(self, key: str) -> Path:
        safe = "".join(c if c.isalnum() or c in "-_." else "_" for c in key)
        return self.cache_dir / f"{safe}.json"

    def _read_disk(self, key: str) -> tuple[float, Any] | None:
        p = self._disk_path(key)
        if not p.is_file():
            return None
        try:
            wrapper = json.loads(p.read_text(encoding="utf-8"))
            ts = float(wrapper["stored_at"])
            return ts, wrapper["payload"]
        except (OSError, ValueError, KeyError, TypeError):
            return None

    def _write_disk(self, key: str, ts: float, payload: Any) -> None:
        p = self._disk_path(key)
        tmp = p.with_suffix(".tmp")
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            tmp.write_text(
                json.dumps({"stored_at": ts, "payload": payload}, separators=(",", ":")),
                encoding="utf-8",
            )
            os.replace(tmp, p)
        except OSError:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    def peek_age(self, key: str) -> float | None:
        now = time.time()
        with self._mem_lock:
            entry = self._mem.get(key)
        if entry is None:
            entry = self._read_disk(key)
        if entry is None:
            return None
        return max(0.0, now - entry[0])

    def get_or_fetch(
        self,
        key: str,
        fresh_ttl: float,
        max_stale_ttl: float,
        fetcher: Callable[[], Any],
        snapshot_loader: Callable[[], Any | None] | None = None,
        force_refresh: bool = False,
    ) -> tuple[Any, str, float]:
        """Returns (payload, status['live'|'cached'|'stale'|'snapshot'], age_seconds)."""
        now = time.time()
        entry: tuple[float, Any] | None = None
        if not force_refresh:
            with self._mem_lock:
                entry = self._mem.get(key)
            if entry is None:
                disk_entry = self._read_disk(key)
                if disk_entry is not None:
                    with self._mem_lock:
                        self._mem[key] = disk_entry
                    entry = disk_entry
            if entry is not None:
                age = max(0.0, now - entry[0])
                if age <= fresh_ttl:
                    return entry[1], "cached", age

        lock = self._lock_for(key)
        with lock:
            now = time.time()
            if not force_refresh:
                with self._mem_lock:
                    entry = self._mem.get(key)
                if entry is not None:
                    age = max(0.0, now - entry[0])
                    if age <= fresh_ttl:
                        return entry[1], "cached", age
            try:
                payload = fetcher()
                ts = time.time()
                with self._mem_lock:
                    self._mem[key] = (ts, payload)
                self._write_disk(key, ts, payload)
                return payload, "live", 0.0
            except Exception:
                # Fall back to stale memory/disk cache first
                if entry is None:
                    entry = self._read_disk(key)
                if entry is not None:
                    age = max(0.0, time.time() - entry[0])
                    if age <= max_stale_ttl:
                        return entry[1], "stale", age
                # Fall back to checked-in snapshot
                if snapshot_loader is not None:
                    snap = snapshot_loader()
                    if snap is not None:
                        return snap, "snapshot", -1.0
                if entry is not None:
                    return entry[1], "stale", max(0.0, time.time() - entry[0])
                raise


class PoudreDataService:
    """Fetches, normalizes, and caches Poudre River live flows, series, and SNOTEL data."""

    def __init__(
        self,
        data_dir: Path = DATA_DIR,
        cache_dir: Path | None = None,
        fetcher: Callable[[str], Any] = http_get_json,
    ) -> None:
        self.data_dir = data_dir
        self.cache = SWRCache(cache_dir or default_cache_dir())
        self.fetcher = fetcher
        self.started_at = time.time()
        self.catalog = json.loads((self.data_dir / "stations_catalog.json").read_text(encoding="utf-8"))
        self.nodes_by_id: dict[str, dict[str, Any]] = {
            n["id"]: n for n in self.catalog["nodes"]
        }

    def _load_snapshot(self, filename: str) -> Any | None:
        p = self.data_dir / filename
        if not p.is_file():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    # ---- LIVE RIVER SNAPSHOT ----

    def fetch_live_raw(self) -> dict[str, Any]:
        wd3 = self.fetcher(f"{CDSS_BASE}/telemetrystation/?format=json&waterDistrict=3&pageSize=500")
        laptun = self.fetcher(f"{CDSS_BASE}/telemetrystation/?format=json&abbrev=LAPTUNCO")

        cdss_map: dict[str, dict[str, Any]] = {}
        for rec in (wd3.get("ResultList") or []) + (laptun.get("ResultList") or []):
            ab = rec.get("abbrev")
            if not ab:
                continue
            if ab in cdss_map:
                existing_src = (cdss_map[ab].get("waterSource") or "").upper()
                new_src = (rec.get("waterSource") or "").upper()
                if "JOE WRIGHT" in new_src and "JOE WRIGHT" not in existing_src:
                    cdss_map[ab] = rec
                continue
            cdss_map[ab] = rec

        usgs_ids = [n["usgs_id"] for n in self.catalog["nodes"] if n["source"] == "usgs"]
        usgs_map: dict[str, dict[str, Any]] = {}
        if usgs_ids:
            q_ids = urllib.parse.quote(",".join(usgs_ids))
            usgs_resp = self.fetcher(
                f"{USGS_OGC_BASE}/latest-continuous/items"
                f"?monitoring_location_id={q_ids}&parameter_code=00060&limit=100&f=json"
            )
            for feat in usgs_resp.get("features") or []:
                props = feat.get("properties") or {}
                mid = props.get("monitoring_location_id")
                if mid:
                    usgs_map[mid] = props

        return self.normalize_live(cdss_map, usgs_map)

    def normalize_live(
        self,
        cdss_map: dict[str, dict[str, Any]],
        usgs_map: dict[str, dict[str, Any]],
        now_dt: dt.datetime | None = None,
    ) -> dict[str, Any]:
        now = now_dt or utc_now()
        enriched_nodes: list[dict[str, Any]] = []
        node_lookup: dict[str, dict[str, Any]] = {}

        horsetooth_af: float | None = None
        if "HORTOOCO" in cdss_map:
            horsetooth_af = parse_float(cdss_map["HORTOOCO"].get("measValue"))

        for meta in self.catalog["nodes"]:
            node = dict(meta)
            val_cfs: float | None = None
            meas_time_str: str | None = None
            age_hours: float | None = None
            flags: list[str] = []
            storage_af: float | None = None

            if meta["source"] == "cdss":
                rec = cdss_map.get(meta["cdss_abbrev"])
                if rec:
                    val_cfs = parse_float(rec.get("measValue"))
                    meas_time_str = rec.get("measDateTime")
                    flags.extend(normalize_cdss_flags(rec.get("flagA"), rec.get("flagB")))
                if meta.get("storage_pair_id") == "HORTOOCO":
                    storage_af = horsetooth_af
            else:
                props = usgs_map.get(meta["usgs_id"])
                if props:
                    val_cfs = parse_float(props.get("value"))
                    meas_time_str = props.get("time")
                    approval = props.get("approval_status")
                    if approval and str(approval).lower().startswith("prov"):
                        flags.append("Provisional")
                    qual = props.get("qualifier")
                    if qual and "ice" in str(qual).lower():
                        flags.append("Ice")

            parsed_dt = parse_timestamp(meas_time_str)
            if parsed_dt is not None:
                age_hours = round(max(0.0, (now - parsed_dt.astimezone(UTC_TZ)).total_seconds() / 3600.0), 1)
                meas_time_iso = parsed_dt.astimezone(MOUNTAIN_TZ).isoformat()
            else:
                meas_time_iso = None

            stale = age_hours is not None and age_hours > 48.0
            if stale and "Stale >48h" not in flags:
                flags.append("Stale >48h")

            if val_cfs is None:
                status = "offline"
                if "Seasonal / Offline" not in flags:
                    flags.append("Seasonal / Offline")
            elif stale:
                status = "stale"
            elif val_cfs <= 0.05:
                status = "zero"
            else:
                status = "active"

            node.update(
                {
                    "value_cfs": round(val_cfs, 2) if val_cfs is not None else None,
                    "storage_af": round(storage_af, 0) if storage_af is not None else None,
                    "meas_time": meas_time_iso,
                    "age_hours": age_hours,
                    "stale": stale,
                    "flags": flags,
                    "status": status,
                }
            )
            enriched_nodes.append(node)
            node_lookup[node["id"]] = node

        # Per-reach measured inflow / diversion totals and honest unmeasured residual
        reaches_out: list[dict[str, Any]] = []
        for reach in self.catalog["reaches"]:
            rid = reach["id"]
            r_nodes = [n for n in enriched_nodes if n["reach"] == rid]
            # Avoid double-counting nested sub-network gauges in reach totals:
            # On headwaters, use terminal reservoir releases + direct imports (JWCCHACO, LAPLODCO, LAPTUNCO, BOBGLNCO)
            # On canyon, use CLASRKCO + CLANSECO for inflows (not upper North Fork internal nodes) and MUNCANCO for mainstem diversion
            counted_inflows = []
            counted_diversions = []
            for n in r_nodes:
                if n["role"] == "inflow":
                    if n["id"] in ("GRNDRDCO", "MICDCPCO", "USGS-06746110", "USGS-06751145", "USGS-06751150", "USGS-06751490", "WOROUTCO"):
                        continue
                    counted_inflows.append(n)
                elif n["role"] == "diversion":
                    if n["id"] == "NPRCANCO":  # diverts off North Fork above CLANSECO
                        continue
                    counted_diversions.append(n)

            inflow_cfs = round(
                sum(n["value_cfs"] for n in counted_inflows if n["value_cfs"] is not None and not n["stale"]),
                2,
            )
            div_cfs = round(
                sum(n["value_cfs"] for n in counted_diversions if n["value_cfs"] is not None and not n["stale"]),
                2,
            )
            active_in = sum(1 for n in r_nodes if n["role"] == "inflow" and n["status"] == "active")
            active_div = sum(1 for n in r_nodes if n["role"] == "diversion" and n["status"] == "active")

            up_id = reach.get("up_gauge")
            down_id = reach.get("down_gauge")
            up_cfs = node_lookup[up_id]["value_cfs"] if up_id and up_id in node_lookup else None
            down_cfs = node_lookup[down_id]["value_cfs"] if down_id and down_id in node_lookup else None

            unmeasured_net: float | None = None
            if up_cfs is not None and down_cfs is not None:
                unmeasured_net = round(down_cfs - up_cfs - inflow_cfs + div_cfs, 2)

            reaches_out.append(
                {
                    **reach,
                    "up_cfs": up_cfs,
                    "down_cfs": down_cfs,
                    "measured_inflows_cfs": inflow_cfs,
                    "measured_diversions_cfs": div_cfs,
                    "unmeasured_net_cfs": unmeasured_net,
                    "active_inflows": active_in,
                    "active_diversions": active_div,
                    "total_inflows": sum(1 for n in r_nodes if n["role"] == "inflow"),
                    "total_diversions": sum(1 for n in r_nodes if n["role"] == "diversion"),
                }
            )

        def val_of(sid: str) -> float | None:
            n = node_lookup.get(sid)
            return n["value_cfs"] if n else None

        total_in = round(sum(r["measured_inflows_cfs"] for r in reaches_out), 2)
        total_div = round(sum(r["measured_diversions_cfs"] for r in reaches_out), 2)

        return {
            "generated_at": iso_utc(now),
            "basin": self.catalog["basin"],
            "summary": {
                "canyon_mouth_cfs": val_of("CLAFTCCO"),
                "fort_collins_cfs": val_of("USGS-06752260"),
                "below_new_cache_cfs": val_of("CLARIVCO"),
                "greeley_cfs": val_of("CLAGRECO"),
                "total_measured_inflows_cfs": total_in,
                "total_measured_diversions_cfs": total_div,
                "horsetooth_storage_af": round(horsetooth_af, 0) if horsetooth_af is not None else None,
                "active_diversions": sum(1 for n in enriched_nodes if n["role"] == "diversion" and n["status"] == "active"),
                "total_diversions": sum(1 for n in enriched_nodes if n["role"] == "diversion"),
                "active_inflows": sum(1 for n in enriched_nodes if n["role"] == "inflow" and n["status"] == "active"),
                "total_inflows": sum(1 for n in enriched_nodes if n["role"] == "inflow"),
            },
            "reaches": reaches_out,
            "nodes": enriched_nodes,
        }

    def get_live(self, force_refresh: bool = False) -> dict[str, Any]:
        payload, status, age = self.cache.get_or_fetch(
            key="live_poudre",
            fresh_ttl=300,       # 5 min
            max_stale_ttl=21600, # 6 hours
            fetcher=self.fetch_live_raw,
            snapshot_loader=lambda: self._load_snapshot("live_snapshot.json"),
            force_refresh=force_refresh,
        )
        out = dict(payload)
        out["cache_status"] = status
        out["cache_age_seconds"] = round(age, 1) if age >= 0 else None
        return out

    # ---- STATION TIME SERIES (24h / 7d / 30d) ----

    def fetch_series_raw(self, station_id: str, window: str) -> dict[str, Any]:
        meta = self.nodes_by_id.get(station_id)
        if not meta:
            raise KeyError(f"Unknown station '{station_id}'")
        if window not in ("24h", "7d", "30d"):
            raise ValueError(f"Unsupported window '{window}'")

        now_mt = mountain_now()
        hours = {"24h": 24, "7d": 168, "30d": 720}[window]
        start_mt = now_mt - dt.timedelta(hours=hours)

        points: list[dict[str, Any]] = []
        resolution = "15min" if window == "24h" else "hourly"

        if meta["source"] == "cdss":
            endpoint = "telemetrytimeseriesraw" if window == "24h" else "telemetrytimeserieshour"
            # Pad start/end date by 1 day to avoid Mountain/UTC boundary truncation
            start_str = (start_mt - dt.timedelta(days=1)).strftime("%m-%d-%Y")
            end_str = (now_mt + dt.timedelta(days=1)).strftime("%m-%d-%Y")
            param = urllib.parse.quote(meta["parameter"])
            abbrev = urllib.parse.quote(meta["cdss_abbrev"])
            url = (
                f"{CDSS_BASE}/{endpoint}/?format=json"
                f"&abbrev={abbrev}&parameter={param}"
                f"&startDate={start_str}&endDate={end_str}&pageSize=5000"
            )
            resp = self.fetcher(url)
            cutoff = start_mt.astimezone(UTC_TZ)
            for rec in resp.get("ResultList") or []:
                raw_t = rec.get("measDateTime") or rec.get("measDate")
                ts = parse_timestamp(raw_t)
                if ts is None or ts.astimezone(UTC_TZ) < cutoff:
                    continue
                v = parse_float(rec.get("measValue"))
                flags = normalize_cdss_flags(rec.get("flagA"), rec.get("flagB"))
                points.append(
                    {
                        "t": ts.astimezone(MOUNTAIN_TZ).isoformat(),
                        "v": round(v, 2) if v is not None else None,
                        "flag": ", ".join(flags) if flags else None,
                    }
                )
            points.sort(key=lambda p: p["t"])
        else:
            # USGS OGC continuous endpoint
            start_utc = start_mt.astimezone(UTC_TZ).strftime("%Y-%m-%dT%H:%M:%SZ")
            end_utc = now_mt.astimezone(UTC_TZ).strftime("%Y-%m-%dT%H:%M:%SZ")
            mid = urllib.parse.quote(meta["usgs_id"])
            url = (
                f"{USGS_OGC_BASE}/continuous/items"
                f"?monitoring_location_id={mid}&parameter_code=00060"
                f"&time={start_utc}/{end_utc}&limit=10000&skipGeometry=true&f=json"
            )
            resp = self.fetcher(url)
            raw_pts: list[tuple[dt.datetime, float | None, str | None]] = []
            for feat in resp.get("features") or []:
                props = feat.get("properties") or {}
                ts = parse_timestamp(props.get("time"))
                if ts is None:
                    continue
                v = parse_float(props.get("value"))
                qual = props.get("qualifier")
                flag = "Ice" if (qual and "ice" in str(qual).lower()) else None
                raw_pts.append((ts.astimezone(MOUNTAIN_TZ), v, flag))
            raw_pts.sort(key=lambda x: x[0])

            if window == "24h":
                points = [
                    {"t": ts.isoformat(), "v": round(v, 2) if v is not None else None, "flag": fl}
                    for ts, v, fl in raw_pts
                ]
            else:
                # Aggregate 15-min USGS continuous into hourly means for fast, clean 7d/30d plots
                buckets: dict[str, list[tuple[float | None, str | None]]] = {}
                for ts, v, fl in raw_pts:
                    hr_key = ts.replace(minute=0, second=0, microsecond=0).isoformat()
                    buckets.setdefault(hr_key, []).append((v, fl))
                for hr_key in sorted(buckets.keys()):
                    vals = [x[0] for x in buckets[hr_key] if x[0] is not None]
                    fls = sorted({x[1] for x in buckets[hr_key] if x[1]})
                    points.append(
                        {
                            "t": hr_key,
                            "v": round(sum(vals) / len(vals), 2) if vals else None,
                            "flag": ", ".join(fls) if fls else None,
                        }
                    )

        return self.summarize_series(meta, window, resolution, points)

    @staticmethod
    def summarize_series(
        meta: dict[str, Any],
        window: str,
        resolution: str,
        points: list[dict[str, Any]],
    ) -> dict[str, Any]:
        valid = [p for p in points if p["v"] is not None]
        vals = [p["v"] for p in valid]
        expected = {"24h": 96, "7d": 168, "30d": 720}[window]

        latest = valid[-1]["v"] if valid else None
        latest_time = valid[-1]["t"] if valid else None

        delta_24h: float | None = None
        if valid:
            last_dt = parse_timestamp(valid[-1]["t"])
            if last_dt is not None:
                target_dt = last_dt - dt.timedelta(hours=24)
                closest = min(
                    valid,
                    key=lambda p: abs(((parse_timestamp(p["t"]) or last_dt) - target_dt).total_seconds()),
                )
                closest_dt = parse_timestamp(closest["t"])
                if closest_dt and abs((last_dt - closest_dt).total_seconds()) >= 12 * 3600:
                    delta_24h = round(valid[-1]["v"] - closest["v"], 2)

        pct_missing = round(max(0.0, (1.0 - len(valid) / max(1, expected)) * 100.0), 1)
        has_ice = any(p.get("flag") and "Ice" in p["flag"] for p in points)

        return {
            "generated_at": iso_utc(),
            "station": meta,
            "window": window,
            "resolution": resolution,
            "units": "cfs",
            "points": points,
            "stats": {
                "latest": latest,
                "latest_time": latest_time,
                "min": round(min(vals), 2) if vals else None,
                "median": round(statistics.median(vals), 2) if vals else None,
                "mean": round(sum(vals) / len(vals), 2) if vals else None,
                "max": round(max(vals), 2) if vals else None,
                "delta_24h": delta_24h,
                "point_count": len(valid),
                "expected_points": expected,
                "pct_missing": pct_missing,
                "has_ice_flag": has_ice,
            },
        }

    def get_series(self, station_id: str, window: str = "7d") -> dict[str, Any]:
        if station_id not in self.nodes_by_id:
            raise KeyError(f"Unknown station '{station_id}'")
        if window not in ("24h", "7d", "30d"):
            raise ValueError("window must be one of: 24h, 7d, 30d")
        ttls = {
            "24h": (300, 7200),
            "7d": (900, 43200),
            "30d": (3600, 86400),
        }
        fresh, max_stale = ttls[window]
        payload, status, age = self.cache.get_or_fetch(
            key=f"series_{station_id}_{window}",
            fresh_ttl=fresh,
            max_stale_ttl=max_stale,
            fetcher=lambda: self.fetch_series_raw(station_id, window),
        )
        out = dict(payload)
        out["cache_status"] = status
        out["cache_age_seconds"] = round(age, 1) if age >= 0 else None
        return out

    # ---- SNOTEL + SNOWMELT-FLOW CORRELATION ----

    @staticmethod
    def resolve_snotel_dates(window: str, today: dt.date | None = None) -> tuple[dt.date, dt.date, str]:
        ref = today or mountain_now().date()
        wy_year = ref.year + 1 if ref.month >= 10 else ref.year
        wy_start = dt.date(wy_year - 1, 10, 1)

        if window == "30d":
            return ref - dt.timedelta(days=30), ref, "Past 30 Days"
        if window == "90d":
            return ref - dt.timedelta(days=90), ref, "Past 90 Days"
        if window == "wy":
            return wy_start, ref, f"Water Year {wy_year} (Oct {wy_year - 1}–Present)"
        if window == "prev_wy":
            prev_start = dt.date(wy_year - 2, 10, 1)
            prev_end = dt.date(wy_year - 1, 9, 30)
            return prev_start, prev_end, f"Water Year {wy_year - 1} (Full Snowmelt Cycle)"
        raise ValueError("window must be one of: 30d, 90d, wy, prev_wy")

    def fetch_snotel_raw(self, window: str) -> dict[str, Any]:
        start_d, end_d, label = self.resolve_snotel_dates(window)
        stations = self.catalog["snotel_stations"]
        triplets = ",".join(s["triplet"] for s in stations)

        nrcs_url = (
            f"{NRCS_AWDB_BASE}/data?"
            + urllib.parse.urlencode(
                {
                    "stationTriplets": triplets,
                    "elements": "WTEQ,SNWD,PREC,TAVG",
                    "duration": "DAILY",
                    "beginDate": start_d.isoformat(),
                    "endDate": end_d.isoformat(),
                    "centralTendencyType": "MEDIAN",
                }
            )
        )
        nrcs_data = self.fetcher(nrcs_url)

        # Fetch daily mainstem discharge at Canyon Mouth (CLAFTCCO) and Greeley (CLAGRECO)
        cdss_start = start_d.strftime("%m-%d-%Y")
        cdss_end = end_d.strftime("%m-%d-%Y")
        flow_by_station: dict[str, dict[str, float]] = {}
        for abbrev in ("CLAFTCCO", "CLAGRECO"):
            url = (
                f"{CDSS_BASE}/telemetrytimeseriesday/?format=json"
                f"&abbrev={abbrev}&parameter=DISCHRG"
                f"&startDate={cdss_start}&endDate={cdss_end}&pageSize=1000"
            )
            try:
                resp = self.fetcher(url)
                dmap: dict[str, float] = {}
                for rec in resp.get("ResultList") or []:
                    dstr = (rec.get("measDate") or "")[:10]
                    val = parse_float(rec.get("measValue"))
                    if dstr and val is not None:
                        dmap[dstr] = round(val, 2)
                flow_by_station[abbrev] = dmap
            except UpstreamError:
                flow_by_station[abbrev] = {}

        return self.normalize_snotel(window, label, start_d, end_d, nrcs_data, flow_by_station)

    def normalize_snotel(
        self,
        window: str,
        label: str,
        start_d: dt.date,
        end_d: dt.date,
        nrcs_data: list[dict[str, Any]],
        flow_by_station: dict[str, dict[str, float]],
    ) -> dict[str, Any]:
        meta_by_triplet = {s["triplet"]: s for s in self.catalog["snotel_stations"]}
        station_series: dict[str, dict[str, dict[str, float | None]]] = {}
        all_dates: set[str] = set()

        for st_block in nrcs_data:
            triplet = st_block.get("stationTriplet")
            if triplet not in meta_by_triplet:
                continue
            per_date = station_series.setdefault(triplet, {})
            for elem in st_block.get("data") or []:
                code = (elem.get("stationElement") or {}).get("elementCode")
                if code not in ("WTEQ", "SNWD", "PREC", "TAVG"):
                    continue
                for pt in elem.get("values") or []:
                    dstr = pt.get("date")
                    if not dstr:
                        continue
                    all_dates.add(dstr)
                    row = per_date.setdefault(dstr, {})
                    val = parse_float(pt.get("value"))
                    row[code] = round(val, 2) if val is not None else None
                    if code == "WTEQ":
                        med = parse_float(pt.get("median"))
                        row["WTEQ_MED"] = round(med, 2) if med is not None else None

        sorted_dates = sorted(all_dates)
        canyon_map = flow_by_station.get("CLAFTCCO", {})
        greeley_map = flow_by_station.get("CLAGRECO", {})

        # Build aligned daily basin series
        daily: list[dict[str, Any]] = []
        prev_swe: float | None = None
        for dstr in sorted_dates:
            swes = []
            meds = []
            depths = []
            temps = []
            for triplet in meta_by_triplet:
                row = station_series.get(triplet, {}).get(dstr)
                if not row:
                    continue
                if row.get("WTEQ") is not None:
                    swes.append(row["WTEQ"])
                if row.get("WTEQ_MED") is not None:
                    meds.append(row["WTEQ_MED"])
                if row.get("SNWD") is not None:
                    depths.append(row["SNWD"])
                if row.get("TAVG") is not None:
                    temps.append(row["TAVG"])

            basin_swe = round(sum(swes) / len(swes), 2) if swes else None
            basin_med = round(sum(meds) / len(meds), 2) if meds else None
            pct_med = (
                round((basin_swe / basin_med) * 100.0, 1)
                if (basin_swe is not None and basin_med is not None and basin_med > 0.05)
                else None
            )

            melt_rate: float | None = None
            accum_rate: float | None = None
            if basin_swe is not None and prev_swe is not None:
                diff = basin_swe - prev_swe
                melt_rate = round(max(0.0, -diff), 2)
                accum_rate = round(max(0.0, diff), 2)
            if basin_swe is not None:
                prev_swe = basin_swe

            daily.append(
                {
                    "date": dstr,
                    "basin_swe_in": basin_swe,
                    "basin_median_in": basin_med,
                    "pct_median": pct_med,
                    "melt_in": melt_rate,
                    "accum_in": accum_rate,
                    "basin_depth_in": round(sum(depths) / len(depths), 1) if depths else None,
                    "basin_tavg_f": round(sum(temps) / len(temps), 1) if temps else None,
                    "canyon_mouth_cfs": canyon_map.get(dstr),
                    "greeley_cfs": greeley_map.get(dstr),
                    "stations_reporting": len(swes),
                }
            )

        # Station breakdown & individual SWE series
        stations_out: list[dict[str, Any]] = []
        for meta in self.catalog["snotel_stations"]:
            triplet = meta["triplet"]
            per_date = station_series.get(triplet, {})
            swe_series = [
                {
                    "date": dstr,
                    "swe": per_date.get(dstr, {}).get("WTEQ"),
                    "median": per_date.get(dstr, {}).get("WTEQ_MED"),
                    "depth": per_date.get(dstr, {}).get("SNWD"),
                }
                for dstr in sorted_dates
            ]
            latest_row = None
            latest_date = None
            for dstr in reversed(sorted_dates):
                r = per_date.get(dstr)
                if r and r.get("WTEQ") is not None:
                    latest_row = r
                    latest_date = dstr
                    break
            delta_7d = None
            if latest_row and latest_date:
                idx = sorted_dates.index(latest_date)
                back_idx = max(0, idx - 7)
                back_row = per_date.get(sorted_dates[back_idx])
                if back_row and back_row.get("WTEQ") is not None:
                    delta_7d = round(latest_row["WTEQ"] - back_row["WTEQ"], 2)

            swe_now = latest_row.get("WTEQ") if latest_row else None
            med_now = latest_row.get("WTEQ_MED") if latest_row else None
            pct_now = (
                round((swe_now / med_now) * 100.0, 1)
                if (swe_now is not None and med_now is not None and med_now > 0.05)
                else None
            )

            stations_out.append(
                {
                    **meta,
                    "latest_date": latest_date,
                    "swe_in": swe_now,
                    "median_in": med_now,
                    "pct_median": pct_now,
                    "depth_in": latest_row.get("SNWD") if latest_row else None,
                    "prec_in": latest_row.get("PREC") if latest_row else None,
                    "tavg_f": latest_row.get("TAVG") if latest_row else None,
                    "delta_7d_in": delta_7d,
                    "series": swe_series,
                }
            )

        # Correlation & seasonal peak statistics
        valid_swe = [d for d in daily if d["basin_swe_in"] is not None]
        valid_flow = [d for d in daily if d["canyon_mouth_cfs"] is not None]
        peak_swe = max(valid_swe, key=lambda d: d["basin_swe_in"]) if valid_swe else None
        peak_flow = max(valid_flow, key=lambda d: d["canyon_mouth_cfs"]) if valid_flow else None
        latest_basin = valid_swe[-1] if valid_swe else None

        # Compute Pearson r between 7-day rolling melt rate and Canyon Mouth flow over melt-active days
        melt_pairs: list[tuple[float, float]] = []
        for i in range(6, len(daily)):
            melts = [daily[j]["melt_in"] for j in range(i - 6, i + 1) if daily[j]["melt_in"] is not None]
            flow = daily[i]["canyon_mouth_cfs"]
            if len(melts) >= 5 and flow is not None:
                m7 = sum(melts)
                if m7 > 0.05:
                    melt_pairs.append((m7, flow))

        corr_r: float | None = None
        if len(melt_pairs) >= 14:
            xs = [p[0] for p in melt_pairs]
            ys = [p[1] for p in melt_pairs]
            mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
            num = sum((x - mx) * (y - my) for x, y in melt_pairs)
            den = math.sqrt(sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys))
            if den > 1e-9:
                corr_r = round(num / den, 2)

        peak_lag_days: int | None = None
        if peak_swe and peak_flow:
            d1 = dt.date.fromisoformat(peak_swe["date"])
            d2 = dt.date.fromisoformat(peak_flow["date"])
            if d2 >= d1 and peak_swe["basin_swe_in"] > 2.0 and peak_flow["canyon_mouth_cfs"] > 150.0:
                peak_lag_days = (d2 - d1).days

        return {
            "generated_at": iso_utc(),
            "window": window,
            "label": label,
            "begin_date": start_d.isoformat(),
            "end_date": end_d.isoformat(),
            "summary": {
                "latest_date": latest_basin["date"] if latest_basin else None,
                "basin_swe_in": latest_basin["basin_swe_in"] if latest_basin else None,
                "basin_median_in": latest_basin["basin_median_in"] if latest_basin else None,
                "pct_median": latest_basin["pct_median"] if latest_basin else None,
                "peak_swe_in": peak_swe["basin_swe_in"] if peak_swe else None,
                "peak_swe_date": peak_swe["date"] if peak_swe else None,
                "peak_canyon_cfs": peak_flow["canyon_mouth_cfs"] if peak_flow else None,
                "peak_canyon_date": peak_flow["date"] if peak_flow else None,
                "peak_lag_days": peak_lag_days,
                "melt_flow_corr_r": corr_r,
                "melt_active_days": len(melt_pairs),
                "elevation_range_ft": "8,940–10,240",
            },
            "stations": stations_out,
            "daily": daily,
            "caveat": (
                "Official NRCS SNOTEL sites in HUC8 10190007 span 8,940–10,240 ft elevation. "
                "Canyon Mouth (CLAFTCCO) flow also reflects high-elevation reservoir storage/releases "
                "(Chambers, Long Draw, Halligan, Seaman) and seasonal transbasin imports."
            ),
        }

    def get_snotel(self, window: str = "wy", force_refresh: bool = False) -> dict[str, Any]:
        if window not in ("30d", "90d", "wy", "prev_wy"):
            raise ValueError("window must be one of: 30d, 90d, wy, prev_wy")
        fresh = 86400 * 30 if window == "prev_wy" else 21600
        max_stale = 86400 * 60 if window == "prev_wy" else 172800

        def snap_loader() -> Any | None:
            snap = self._load_snapshot("snotel_snapshot.json")
            if isinstance(snap, dict) and window in snap:
                return snap[window]
            return None

        payload, status, age = self.cache.get_or_fetch(
            key=f"snotel_{window}",
            fresh_ttl=fresh,
            max_stale_ttl=max_stale,
            fetcher=lambda: self.fetch_snotel_raw(window),
            snapshot_loader=snap_loader,
            force_refresh=force_refresh,
        )
        out = dict(payload)
        out["cache_status"] = status
        out["cache_age_seconds"] = round(age, 1) if age >= 0 else None
        return out

    def health(self) -> dict[str, Any]:
        expected = [
            "stations_catalog.json",
            "poudre_basin.geojson",
            "poudre_flowlines.geojson",
            "live_snapshot.json",
            "snotel_snapshot.json",
        ]
        files = {name: (self.data_dir / name).is_file() for name in expected}
        return {
            "ok": files["stations_catalog.json"],
            "service": "poudre-river",
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "node_count": len(self.catalog["nodes"]),
            "snotel_count": len(self.catalog["snotel_stations"]),
            "cache_dir": str(self.cache.cache_dir),
            "live_cache_age_seconds": self.cache.peek_age("live_poudre"),
            "data_files": files,
            "server_time_utc": iso_utc(),
        }


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def make_handler(service: PoudreDataService, base_path: str = "") -> type[http.server.BaseHTTPRequestHandler]:
    norm_base = base_path.rstrip("/")

    class PoudreHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            if os.environ.get("POUDRE_QUIET") == "1":
                return
            sys.stderr.write(f"[poudre] {self.address_string()} - {fmt % args}\n")

        def _send_bytes(
            self,
            body: bytes,
            content_type: str,
            status: int = 200,
            cache_control: str = "no-cache",
        ) -> None:
            accept_enc = self.headers.get("Accept-Encoding", "")
            compressed = False
            if (
                len(body) >= 512
                and "gzip" in accept_enc
                and any(content_type.startswith(p) for p in COMPRESSIBLE_PREFIXES)
            ):
                body = gzip.compress(body, compresslevel=5)
                compressed = True

            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            self.send_header("X-Content-Type-Options", "nosniff")
            if compressed:
                self.send_header("Content-Encoding", "gzip")
                self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _send_json(self, payload: Any, status: int = 200, cache_control: str = "no-cache") -> None:
            raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            self._send_bytes(raw, "application/json; charset=utf-8", status=status, cache_control=cache_control)

        def _serve_file(self, root: Path, rel_path: str, cache_control: str) -> None:
            clean = posixpath.normpath("/" + rel_path).lstrip("/")
            if clean.startswith("..") or "/.." in clean:
                self._send_json({"error": "Forbidden"}, status=403)
                return
            target = (root / clean).resolve()
            try:
                target.relative_to(root.resolve())
            except ValueError:
                self._send_json({"error": "Forbidden"}, status=403)
                return
            if not target.is_file():
                self._send_json({"error": "Not found"}, status=404)
                return
            ctype, _ = mimetypes.guess_type(str(target))
            ctype = ctype or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
                ctype = f"{ctype}; charset=utf-8"
            self._send_bytes(target.read_bytes(), ctype, status=200, cache_control=cache_control)

        def do_HEAD(self) -> None:
            self.do_GET()

        def do_GET(self) -> None:
            parsed = urllib.parse.urlsplit(self.path)
            path = parsed.path
            if norm_base and path.startswith(norm_base):
                path = path[len(norm_base):] or "/"
            qs = urllib.parse.parse_qs(parsed.query)

            try:
                if path == "/api/health":
                    self._send_json(service.health())
                    return
                if path == "/api/catalog":
                    self._send_json(service.catalog, cache_control="public, max-age=3600")
                    return
                if path == "/api/live":
                    refresh = qs.get("refresh", ["0"])[0] in ("1", "true")
                    self._send_json(service.get_live(force_refresh=refresh))
                    return
                if path == "/api/series":
                    station = (qs.get("station") or [""])[0].strip()
                    window = (qs.get("window") or ["7d"])[0].strip()
                    if not station:
                        self._send_json({"error": "Missing required query param: station"}, status=400)
                        return
                    self._send_json(service.get_series(station, window))
                    return
                if path == "/api/snotel":
                    window = (qs.get("window") or ["wy"])[0].strip()
                    refresh = qs.get("refresh", ["0"])[0] in ("1", "true")
                    self._send_json(service.get_snotel(window=window, force_refresh=refresh))
                    return
                if path.startswith("/data/"):
                    self._serve_file(service.data_dir, path[len("/data/"):], "public, max-age=3600")
                    return
                if path in ("/", "/index.html"):
                    self._serve_file(STATIC_DIR, "index.html", "no-cache")
                    return
                rel = path.lstrip("/")
                if rel.startswith("static/"):
                    rel = rel[len("static/"):]
                self._serve_file(STATIC_DIR, rel, "public, max-age=300")
            except KeyError as exc:
                self._send_json({"error": str(exc)}, status=404)
            except ValueError as exc:
                self._send_json({"error": str(exc)}, status=400)
            except UpstreamError as exc:
                self._send_json({"error": str(exc)}, status=502)
            except Exception as exc:
                self._send_json({"error": f"Internal error: {exc}"}, status=500)

    return PoudreHandler


def create_servers(
    hosts: list[str],
    port: int,
    service: PoudreDataService,
    base_path: str = "",
) -> list[ThreadingHTTPServer]:
    validated = validate_bind_hosts(hosts)
    handler_cls = make_handler(service, base_path=base_path)
    servers: list[ThreadingHTTPServer] = []
    try:
        for host in validated:
            servers.append(ThreadingHTTPServer((host, port), handler_cls))
    except Exception:
        for srv in servers:
            srv.server_close()
        raise
    return servers


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cache la Poudre River Live Water & SNOTEL Dashboard")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Port to listen on (default: {DEFAULT_PORT})")
    parser.add_argument(
        "--bind",
        action="append",
        help="Bind host (repeatable or comma-separated; never 0.0.0.0 or ::). Defaults to 127.0.0.1.",
    )
    parser.add_argument(
        "--base-path",
        default=os.environ.get("POUDRE_BASE_PATH", ""),
        help="Optional URL prefix when mounted behind a reverse proxy (e.g. /poudre).",
    )
    args = parser.parse_args(argv)

    if args.bind:
        raw_hosts: list[str] = []
        for item in args.bind:
            raw_hosts.extend(item.split(","))
        hosts = validate_bind_hosts(raw_hosts)
    else:
        hosts = resolve_default_binds()

    service = PoudreDataService()
    servers = create_servers(hosts, args.port, service, base_path=args.base_path)

    stop_event = threading.Event()

    def _handle_sig(_signum: int, _frame: Any) -> None:
        stop_event.set()
        for srv in servers:
            threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)

    urls = [f"http://{srv.server_address[0]}:{srv.server_address[1]}" for srv in servers]
    sys.stderr.write(f"Poudre River Dashboard serving on {', '.join(urls)}\n")
    sys.stderr.flush()

    threads = [threading.Thread(target=srv.serve_forever, daemon=True) for srv in servers]
    for t in threads:
        t.start()

    try:
        while not stop_event.is_set():
            stop_event.wait(0.5)
    finally:
        for srv in servers:
            srv.shutdown()
            srv.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
