"""High-value verification suite for Cache la Poudre River Dashboard."""

from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
import sys

sys.path.insert(0, str(ROOT))
import server  # noqa: E402


class BindGuardTests(unittest.TestCase):
    def test_rejects_wildcard_binds(self) -> None:
        for bad in ("0.0.0.0", "::", "", "127.0.0.1,0.0.0.0"):
            with self.assertRaises(ValueError):
                server.validate_bind_hosts(bad.split(","))

    def test_accepts_loopback_and_private_ip(self) -> None:
        self.assertEqual(
            server.validate_bind_hosts(["127.0.0.1", "10.0.0.5", "127.0.0.1"]),
            ["127.0.0.1", "10.0.0.5"],
        )


class CatalogIntegrityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.catalog = json.loads((ROOT / "data" / "stations_catalog.json").read_text(encoding="utf-8"))

    def test_unique_ids_and_valid_reaches(self) -> None:
        reach_ids = {r["id"] for r in self.catalog["reaches"]}
        seen: set[str] = set()
        for node in self.catalog["nodes"]:
            nid = node["id"]
            self.assertNotIn(nid, seen, f"Duplicate station ID: {nid}")
            seen.add(nid)
            self.assertIn(node["reach"], reach_ids)
            self.assertIn(node["role"], {"inflow", "diversion", "mainstem"})
            self.assertNotEqual(node["parameter"], "WLEVEL", "Groundwater wells must be excluded")
            self.assertIsNotNone(node["lat"])
            self.assertIsNotNone(node["lon"])

    def test_known_cdss_parameter_quirks_preserved(self) -> None:
        by_id = {n["id"]: n for n in self.catalog["nodes"]}
        self.assertEqual(by_id["LARNO2CO"]["parameter"], "DISCHRG2")
        self.assertEqual(by_id["NEWMERCO"]["parameter"], "DISCHRG1")
        self.assertIn("MICDCPCO", by_id)
        self.assertIn("LAPTUNCO", by_id)
        self.assertIn("USGS-06752260", by_id)
        self.assertEqual(len(self.catalog["snotel_stations"]), 5)


class NormalizationAndFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_offline_fallback_serves_checked_in_snapshots(self) -> None:
        def always_fail(_url: str) -> None:
            raise server.UpstreamError("simulated network outage")

        svc = server.PoudreDataService(
            data_dir=ROOT / "data",
            cache_dir=Path(self.tmp.name),
            fetcher=always_fail,
        )
        live = svc.get_live()
        self.assertEqual(live["cache_status"], "snapshot")
        self.assertGreaterEqual(len(live["nodes"]), 40)

        for win in ("30d", "90d", "wy", "prev_wy"):
            sn = svc.get_snotel(window=win)
            self.assertEqual(sn["cache_status"], "snapshot")
            self.assertEqual(sn["window"], win)
            self.assertGreater(len(sn["daily"]), 0)

    def test_live_flags_sentinel_filtering_and_reach_balance(self) -> None:
        svc = server.PoudreDataService(
            data_dir=ROOT / "data",
            cache_dir=Path(self.tmp.name),
        )
        now = dt.datetime(2026, 12, 8, 22, 0, tzinfo=dt.timezone.utc)
        cdss_map = {
            "CLAFTCCO": {"measValue": 50.0, "measDateTime": "2026-12-08T15:00:00-07:00", "flagA": "Ice"},
            "PVLCANCO": {"measValue": 10.0, "measDateTime": "2026-12-08T15:00:00-07:00"},
            "OLGBYPCO": {"measValue": 0.0, "measDateTime": "2024-04-11T12:00:00-06:00"},
            "HOROUTCO": {"measValue": 5.0, "measDateTime": "2026-12-08T15:00:00-07:00"},
            "HORTOOCO": {"measValue": 120000.0, "measDateTime": "2026-12-08T15:00:00-07:00"},
        }
        usgs_map = {
            "USGS-06752280": {"value": "42.0", "time": "2026-12-08T21:45:00+00:00", "approval_status": "Provisional"},
            "USGS-06752260": {"value": "-999999", "time": "2026-12-08T21:45:00+00:00"},
        }
        norm = svc.normalize_live(cdss_map, usgs_map, now_dt=now)
        by_id = {n["id"]: n for n in norm["nodes"]}
        self.assertIn("Ice", by_id["CLAFTCCO"]["flags"])
        self.assertTrue(by_id["OLGBYPCO"]["stale"])
        self.assertIsNone(by_id["USGS-06752260"]["value_cfs"])
        self.assertEqual(by_id["HOROUTCO"]["storage_af"], 120000.0)

        fc_reach = next(r for r in norm["reaches"] if r["id"] == "fort_collins")
        # up=50, inflow=5, div=10, down=42 => unmeasured = 42 - 50 - 5 + 10 = -3.0
        self.assertEqual(fc_reach["unmeasured_net_cfs"], -3.0)

    def test_series_normalizes_cdss_raw_and_hourly(self) -> None:
        now_mt = server.mountain_now()
        t1 = (now_mt - dt.timedelta(hours=2)).strftime("%Y-%m-%dT%H:00:00")
        t2 = (now_mt - dt.timedelta(hours=1)).strftime("%Y-%m-%dT%H:00:00")

        def mock_fetch(url: str) -> dict:
            if "telemetrytimeseriesraw" in url:
                return {
                    "ResultList": [
                        {"measDateTime": t1, "measValue": 12.5, "flagA": "O"},
                        {"measDateTime": t2, "measValue": 14.0, "flagA": "Ice"},
                    ]
                }
            return {
                "ResultList": [
                    {"measDate": t1, "measValue": 12.0},
                    {"measDate": t2, "measValue": 15.0},
                ]
            }

        svc = server.PoudreDataService(
            data_dir=ROOT / "data",
            cache_dir=Path(self.tmp.name),
            fetcher=mock_fetch,
        )
        s24 = svc.get_series("CLAFTCCO", "24h")
        self.assertEqual(len(s24["points"]), 2)
        self.assertTrue(s24["stats"]["has_ice_flag"])

        s7 = svc.get_series("LARNO2CO", "7d")
        self.assertEqual(len(s7["points"]), 2)
        self.assertEqual(s7["stats"]["max"], 15.0)

    def test_snotel_handles_zero_median_without_zero_division(self) -> None:
        svc = server.PoudreDataService(
            data_dir=ROOT / "data",
            cache_dir=Path(self.tmp.name),
        )
        nrcs_mock = [
            {
                "stationTriplet": "551:CO:SNTL",
                "data": [
                    {
                        "stationElement": {"elementCode": "WTEQ"},
                        "values": [
                            {"date": "2026-10-01", "value": 0.5, "median": 0.0},
                            {"date": "2026-10-02", "value": 0.2, "median": 0.0},
                        ],
                    }
                ],
            }
        ]
        res = svc.normalize_snotel(
            "30d",
            "Test",
            dt.date(2026, 10, 1),
            dt.date(2026, 10, 2),
            nrcs_mock,
            {"CLAFTCCO": {"2026-10-01": 40.0, "2026-10-02": 45.0}},
        )
        self.assertIsNone(res["daily"][0]["pct_median"])
        self.assertEqual(res["daily"][1]["melt_in"], 0.3)


class HttpServerSmokeTests(unittest.TestCase):
    def setUp(self) -> None:
        os.environ["POUDRE_QUIET"] = "1"
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

        def offline_fetcher(_url: str) -> None:
            raise server.UpstreamError("offline test mode")

        self.svc = server.PoudreDataService(
            data_dir=ROOT / "data",
            cache_dir=Path(self.tmp.name),
            fetcher=offline_fetcher,
        )
        self.srv = server.create_servers(["127.0.0.1"], 0, self.svc)[0]
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)

    def _stop_server(self) -> None:
        self.srv.shutdown()
        self.srv.server_close()
        self.thread.join(timeout=3)

    def _get(self, path: str, accept_gzip: bool = True) -> tuple[int, dict[str, str], bytes]:
        headers = {"Accept-Encoding": "gzip"} if accept_gzip else {}
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return resp.status, dict(resp.headers), raw
        except urllib.error.HTTPError as err:
            raw = err.read()
            if err.headers.get("Content-Encoding") == "gzip":
                raw = gzip.decompress(raw)
            return err.code, dict(err.headers), raw

    def test_core_routes_and_gzip(self) -> None:
        status, hdrs, body = self._get("/")
        self.assertEqual(status, 200)
        self.assertEqual(hdrs.get("Content-Encoding"), "gzip")
        self.assertIn(b"Cache la Poudre River", body)

        status, _, body = self._get("/api/health")
        self.assertEqual(status, 200)
        health = json.loads(body.decode("utf-8"))
        self.assertTrue(health["ok"])
        self.assertTrue(all(health["data_files"].values()))

        status, _, body = self._get("/api/live")
        self.assertEqual(status, 200)
        live = json.loads(body.decode("utf-8"))
        self.assertEqual(live["cache_status"], "snapshot")

        status, _, body = self._get("/api/snotel?window=prev_wy")
        self.assertEqual(status, 200)
        sn = json.loads(body.decode("utf-8"))
        self.assertGreater(len(sn["daily"]), 300)

        for geo in ("/data/poudre_basin.geojson", "/data/poudre_flowlines.geojson"):
            status, _, body = self._get(geo)
            self.assertEqual(status, 200)
            obj = json.loads(body.decode("utf-8"))
            self.assertEqual(obj["type"], "FeatureCollection")

    def test_invalid_queries_return_4xx(self) -> None:
        status, _, _ = self._get("/api/series?station=NO_SUCH_STATION&window=7d")
        self.assertEqual(status, 404)

        status, _, _ = self._get("/api/series?station=CLAFTCCO&window=999d")
        self.assertEqual(status, 400)

        status, _, _ = self._get("/api/snotel?window=invalid")
        self.assertEqual(status, 400)


class PagesBuildTests(unittest.TestCase):
    def test_build_pages_produces_self_contained_bundle(self) -> None:
        sys.path.insert(0, str(ROOT / "scripts"))
        import build_pages  # noqa: E402

        with tempfile.TemporaryDirectory() as tmp:
            out = build_pages.build_pages(Path(tmp) / "dist")
            self.assertTrue((out / ".nojekyll").is_file())
            for rel in build_pages.REQUIRED_FILES:
                self.assertTrue((out / rel).is_file(), f"Missing {rel}")


if __name__ == "__main__":
    unittest.main()
