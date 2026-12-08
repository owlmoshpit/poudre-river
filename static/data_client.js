// Unified Data Client: uses Python server API when available, or fetches directly
// from CORS-enabled CDSS, USGS OGC, and NRCS AWDB APIs on static GitHub Pages
// with automatic fallback to bundled data/*_snapshot.json files.

import { fetchJson } from "./shared.js";

const CDSS_BASE = "https://dwr.state.co.us/Rest/GET/api/v2/telemetrystations";
const USGS_OGC_BASE = "https://api.waterdata.usgs.gov/ogcapi/v0/collections";
const NRCS_AWDB_BASE = "https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1";

const DOUBLE_COUNT_INFLOW_EXCLUDE = new Set([
  "GRNDRDCO",
  "MICDCPCO",
  "USGS-06746110",
  "USGS-06751145",
  "USGS-06751150",
  "USGS-06751490",
  "WOROUTCO",
]);

let modePromise = null;
let catalogCache = null;
const memCache = new Map();

async function detectBackendMode() {
  if (modePromise) return modePromise;
  modePromise = (async () => {
    if (window.location.hostname.endsWith("github.io")) {
      return "static";
    }
    try {
      const res = await fetch("api/health", {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return "static";
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (!ct.includes("application/json")) return "static";
      const j = await res.json();
      return j && j.service === "poudre-river" ? "server" : "static";
    } catch (_) {
      return "static";
    }
  })();
  return modePromise;
}

async function getCatalog() {
  if (catalogCache) return catalogCache;
  catalogCache = await fetchJson("data/stations_catalog.json");
  return catalogCache;
}

function parseFloatClean(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n <= -99999) return null;
  return n;
}

function roundTo(val, digits = 2) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const p = Math.pow(10, digits);
  return Math.round(val * p) / p;
}

function normalizeCdssFlags(flagA, flagB) {
  const out = [];
  for (const raw of [flagA, flagB]) {
    if (!raw) continue;
    const code = String(raw).trim();
    if (!code) continue;
    const u = code.toUpperCase();
    if (u === "ICE" || u === "I" || u === "*") {
      if (!out.includes("Ice")) out.push("Ice");
    } else if (u === "E") {
      if (!out.includes("Estimated")) out.push("Estimated");
    } else if (u === "O" || u === "P") {
      if (!out.includes("Provisional")) out.push("Provisional");
    } else if (u === "S" || u === "SNW") {
      if (!out.includes("Snow/Ice")) out.push("Snow/Ice");
    } else if (u !== "A" && u !== "OK" && !out.includes(code)) {
      out.push(code);
    }
  }
  return out;
}

function parseIsoDate(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s) return null;
  // CDSS raw/hourly timestamps without timezone are local Mountain Time (UTC-7 standard / UTC-6 DST)
  const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s);
  const d = new Date(hasTz ? s : `${s}-07:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function fmtMmDdYyyy(d) {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}-${d.getFullYear()}`;
}

function fmtYyyyMmDd(d) {
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function medianOf(nums) {
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function fetchExternalJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---- DIRECT BROWSER LIVE FETCH ----

async function fetchLiveDirect() {
  const catalog = await getCatalog();
  const usgsIds = catalog.nodes
    .filter((n) => n.source === "usgs" && n.usgs_id)
    .map((n) => n.usgs_id);

  const [wd3, laptun, usgs] = await Promise.all([
    fetchExternalJson(`${CDSS_BASE}/telemetrystation/?format=json&waterDistrict=3&pageSize=500`),
    fetchExternalJson(`${CDSS_BASE}/telemetrystation/?format=json&abbrev=LAPTUNCO`),
    usgsIds.length
      ? fetchExternalJson(
          `${USGS_OGC_BASE}/latest-continuous/items?monitoring_location_id=${encodeURIComponent(
            usgsIds.join(",")
          )}&parameter_code=00060&limit=100&f=json`
        )
      : Promise.resolve({ features: [] }),
  ]);

  const cdssMap = new Map();
  for (const rec of [...(wd3.ResultList || []), ...(laptun.ResultList || [])]) {
    const ab = rec.abbrev;
    if (!ab) continue;
    if (cdssMap.has(ab)) {
      const prevSrc = String(cdssMap.get(ab).waterSource || "").toUpperCase();
      const newSrc = String(rec.waterSource || "").toUpperCase();
      if (newSrc.includes("JOE WRIGHT") && !prevSrc.includes("JOE WRIGHT")) {
        cdssMap.set(ab, rec);
      }
      continue;
    }
    cdssMap.set(ab, rec);
  }

  const usgsMap = new Map();
  for (const feat of usgs.features || []) {
    const p = feat.properties || {};
    if (p.monitoring_location_id) usgsMap.set(p.monitoring_location_id, p);
  }

  const nowMs = Date.now();
  const horsetoothAf = cdssMap.has("HORTOOCO")
    ? parseFloatClean(cdssMap.get("HORTOOCO").measValue)
    : null;

  const nodes = [];
  const byId = new Map();

  for (const meta of catalog.nodes) {
    let valCfs = null;
    let measTime = null;
    let storageAf = null;
    const flags = [];

    if (meta.source === "cdss") {
      const rec = cdssMap.get(meta.cdss_abbrev);
      if (rec) {
        valCfs = parseFloatClean(rec.measValue);
        measTime = rec.measDateTime || null;
        flags.push(...normalizeCdssFlags(rec.flagA, rec.flagB));
      }
      if (meta.storage_pair_id === "HORTOOCO") storageAf = horsetoothAf;
    } else {
      const props = usgsMap.get(meta.usgs_id);
      if (props) {
        valCfs = parseFloatClean(props.value);
        measTime = props.time || null;
        if (String(props.approval_status || "").toLowerCase().startsWith("prov")) {
          flags.push("Provisional");
        }
        if (String(props.qualifier || "").toLowerCase().includes("ice")) {
          flags.push("Ice");
        }
      }
    }

    const parsed = parseIsoDate(measTime);
    const ageHours = parsed ? roundTo(Math.max(0, (nowMs - parsed.getTime()) / 3600000), 1) : null;
    const stale = ageHours !== null && ageHours > 48;
    if (stale && !flags.includes("Stale >48h")) flags.push("Stale >48h");

    let status = "active";
    if (valCfs === null) {
      status = "offline";
      if (!flags.includes("Seasonal / Offline")) flags.push("Seasonal / Offline");
    } else if (stale) {
      status = "stale";
    } else if (valCfs <= 0.05) {
      status = "zero";
    }

    const enriched = {
      ...meta,
      value_cfs: roundTo(valCfs, 2),
      storage_af: roundTo(storageAf, 0),
      meas_time: parsed ? parsed.toISOString() : null,
      age_hours: ageHours,
      stale,
      flags,
      status,
    };
    nodes.push(enriched);
    byId.set(enriched.id, enriched);
  }

  const reaches = catalog.reaches.map((reach) => {
    const rNodes = nodes.filter((n) => n.reach === reach.id);
    const inflowCfs = roundTo(
      rNodes
        .filter((n) => n.role === "inflow" && !DOUBLE_COUNT_INFLOW_EXCLUDE.has(n.id) && n.value_cfs !== null && !n.stale)
        .reduce((a, n) => a + n.value_cfs, 0),
      2
    );
    const divCfs = roundTo(
      rNodes
        .filter((n) => n.role === "diversion" && n.id !== "NPRCANCO" && n.value_cfs !== null && !n.stale)
        .reduce((a, n) => a + n.value_cfs, 0),
      2
    );
    const upCfs = reach.up_gauge ? byId.get(reach.up_gauge)?.value_cfs ?? null : null;
    const downCfs = reach.down_gauge ? byId.get(reach.down_gauge)?.value_cfs ?? null : null;
    const unmeasured =
      upCfs !== null && downCfs !== null ? roundTo(downCfs - upCfs - inflowCfs + divCfs, 2) : null;

    return {
      ...reach,
      up_cfs: upCfs,
      down_cfs: downCfs,
      measured_inflows_cfs: inflowCfs,
      measured_diversions_cfs: divCfs,
      unmeasured_net_cfs: unmeasured,
      active_inflows: rNodes.filter((n) => n.role === "inflow" && n.status === "active").length,
      active_diversions: rNodes.filter((n) => n.role === "diversion" && n.status === "active").length,
      total_inflows: rNodes.filter((n) => n.role === "inflow").length,
      total_diversions: rNodes.filter((n) => n.role === "diversion").length,
    };
  });

  const valOf = (id) => byId.get(id)?.value_cfs ?? null;
  return {
    generated_at: new Date(nowMs).toISOString(),
    basin: catalog.basin,
    summary: {
      canyon_mouth_cfs: valOf("CLAFTCCO"),
      fort_collins_cfs: valOf("USGS-06752260"),
      below_new_cache_cfs: valOf("CLARIVCO"),
      greeley_cfs: valOf("CLAGRECO"),
      total_measured_inflows_cfs: roundTo(reaches.reduce((a, r) => a + r.measured_inflows_cfs, 0), 2),
      total_measured_diversions_cfs: roundTo(reaches.reduce((a, r) => a + r.measured_diversions_cfs, 0), 2),
      horsetooth_storage_af: roundTo(horsetoothAf, 0),
      active_diversions: nodes.filter((n) => n.role === "diversion" && n.status === "active").length,
      total_diversions: nodes.filter((n) => n.role === "diversion").length,
      active_inflows: nodes.filter((n) => n.role === "inflow" && n.status === "active").length,
      total_inflows: nodes.filter((n) => n.role === "inflow").length,
    },
    reaches,
    nodes,
    cache_status: "live",
    cache_age_seconds: 0,
  };
}

// ---- DIRECT BROWSER SERIES FETCH (24h / 7d / 30d) ----

async function fetchSeriesDirect(stationId, windowKey) {
  const catalog = await getCatalog();
  const meta = catalog.nodes.find((n) => n.id === stationId);
  if (!meta) throw new Error(`Unknown station '${stationId}'`);

  const hours = { "24h": 24, "7d": 168, "30d": 720 }[windowKey];
  if (!hours) throw new Error(`Invalid window '${windowKey}'`);

  const now = new Date();
  const start = new Date(now.getTime() - hours * 3600000);
  const resolution = windowKey === "24h" ? "15min" : "hourly";
  let points = [];

  if (meta.source === "cdss") {
    const ep = windowKey === "24h" ? "telemetrytimeseriesraw" : "telemetrytimeserieshour";
    const padStart = new Date(start.getTime() - 86400000);
    const padEnd = new Date(now.getTime() + 86400000);
    const url =
      `${CDSS_BASE}/${ep}/?format=json` +
      `&abbrev=${encodeURIComponent(meta.cdss_abbrev)}` +
      `&parameter=${encodeURIComponent(meta.parameter)}` +
      `&startDate=${fmtMmDdYyyy(padStart)}&endDate=${fmtMmDdYyyy(padEnd)}&pageSize=5000`;
    const resp = await fetchExternalJson(url, 18000);
    for (const rec of resp.ResultList || []) {
      const ts = parseIsoDate(rec.measDateTime || rec.measDate);
      if (!ts || ts.getTime() < start.getTime()) continue;
      const v = parseFloatClean(rec.measValue);
      const flags = normalizeCdssFlags(rec.flagA, rec.flagB);
      points.push({
        t: ts.toISOString(),
        v: roundTo(v, 2),
        flag: flags.length ? flags.join(", ") : null,
      });
    }
    points.sort((a, b) => a.t.localeCompare(b.t));
  } else {
    const url =
      `${USGS_OGC_BASE}/continuous/items?monitoring_location_id=${encodeURIComponent(meta.usgs_id)}` +
      `&parameter_code=00060&time=${start.toISOString()}/${now.toISOString()}` +
      `&limit=10000&skipGeometry=true&f=json`;
    const resp = await fetchExternalJson(url, 20000);
    const rawPts = [];
    for (const feat of resp.features || []) {
      const p = feat.properties || {};
      const ts = parseIsoDate(p.time);
      if (!ts) continue;
      const v = parseFloatClean(p.value);
      const flag = String(p.qualifier || "").toLowerCase().includes("ice") ? "Ice" : null;
      rawPts.push({ ts, v, flag });
    }
    rawPts.sort((a, b) => a.ts.getTime() - b.ts.getTime());

    if (windowKey === "24h") {
      points = rawPts.map((x) => ({ t: x.ts.toISOString(), v: roundTo(x.v, 2), flag: x.flag }));
    } else {
      const buckets = new Map();
      for (const x of rawPts) {
        const hr = new Date(x.ts.getTime());
        hr.setUTCMinutes(0, 0, 0);
        const k = hr.toISOString();
        if (!buckets.has(k)) buckets.set(k, { vals: [], flags: new Set() });
        const b = buckets.get(k);
        if (x.v !== null) b.vals.push(x.v);
        if (x.flag) b.flags.add(x.flag);
      }
      for (const k of [...buckets.keys()].sort()) {
        const b = buckets.get(k);
        const mean = b.vals.length ? b.vals.reduce((a, c) => a + c, 0) / b.vals.length : null;
        points.push({
          t: k,
          v: roundTo(mean, 2),
          flag: b.flags.size ? [...b.flags].join(", ") : null,
        });
      }
    }
  }

  const valid = points.filter((p) => p.v !== null);
  const vals = valid.map((p) => p.v);
  const expected = { "24h": 96, "7d": 168, "30d": 720 }[windowKey];

  let delta24h = null;
  if (valid.length) {
    const last = valid[valid.length - 1];
    const lastMs = new Date(last.t).getTime();
    const targetMs = lastMs - 24 * 3600000;
    let closest = valid[0];
    let bestDiff = Infinity;
    for (const p of valid) {
      const d = Math.abs(new Date(p.t).getTime() - targetMs);
      if (d < bestDiff) {
        bestDiff = d;
        closest = p;
      }
    }
    if (Math.abs(lastMs - new Date(closest.t).getTime()) >= 12 * 3600000) {
      delta24h = roundTo(last.v - closest.v, 2);
    }
  }

  return {
    generated_at: new Date().toISOString(),
    station: meta,
    window: windowKey,
    resolution,
    units: "cfs",
    points,
    stats: {
      latest: valid.length ? valid[valid.length - 1].v : null,
      latest_time: valid.length ? valid[valid.length - 1].t : null,
      min: vals.length ? roundTo(Math.min(...vals), 2) : null,
      median: vals.length ? roundTo(medianOf(vals), 2) : null,
      mean: vals.length ? roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 2) : null,
      max: vals.length ? roundTo(Math.max(...vals), 2) : null,
      delta_24h: delta24h,
      point_count: valid.length,
      expected_points: expected,
      pct_missing: roundTo(Math.max(0, (1 - valid.length / expected) * 100), 1),
      has_ice_flag: points.some((p) => p.flag && p.flag.includes("Ice")),
    },
    cache_status: "live",
    cache_age_seconds: 0,
  };
}

// ---- DIRECT BROWSER SNOTEL + FLOW CORRELATION FETCH ----

function resolveSnotelRange(windowKey) {
  const now = new Date();
  const yr = now.getFullYear();
  const wyYear = now.getMonth() + 1 >= 10 ? yr + 1 : yr;
  if (windowKey === "30d") {
    return [new Date(now.getTime() - 30 * 86400000), now, "Past 30 Days"];
  }
  if (windowKey === "90d") {
    return [new Date(now.getTime() - 90 * 86400000), now, "Past 90 Days"];
  }
  if (windowKey === "wy") {
    return [new Date(wyYear - 1, 9, 1), now, `Water Year ${wyYear} (Oct ${wyYear - 1}–Present)`];
  }
  return [
    new Date(wyYear - 2, 9, 1),
    new Date(wyYear - 1, 8, 30),
    `Water Year ${wyYear - 1} (Full Snowmelt Cycle)`,
  ];
}

async function fetchSnotelDirect(windowKey) {
  const catalog = await getCatalog();
  const stations = catalog.snotel_stations || [];
  const [startD, endD, label] = resolveSnotelRange(windowKey);
  const beginStr = fmtYyyyMmDd(startD);
  const endStr = fmtYyyyMmDd(endD);

  const nrcsUrl =
    `${NRCS_AWDB_BASE}/data?stationTriplets=${encodeURIComponent(
      stations.map((s) => s.triplet).join(",")
    )}&elements=WTEQ,SNWD,PREC,TAVG&duration=DAILY&beginDate=${beginStr}&endDate=${endStr}&centralTendencyType=MEDIAN`;

  const cdssUrl = (ab) =>
    `${CDSS_BASE}/telemetrytimeseriesday/?format=json&abbrev=${ab}&parameter=DISCHRG` +
    `&startDate=${fmtMmDdYyyy(startD)}&endDate=${fmtMmDdYyyy(endD)}&pageSize=1000`;

  const [nrcsData, canyonResp, greeleyResp] = await Promise.all([
    fetchExternalJson(nrcsUrl, 20000),
    fetchExternalJson(cdssUrl("CLAFTCCO"), 18000).catch(() => ({ ResultList: [] })),
    fetchExternalJson(cdssUrl("CLAGRECO"), 18000).catch(() => ({ ResultList: [] })),
  ]);

  const toFlowMap = (resp) => {
    const m = new Map();
    for (const r of resp.ResultList || []) {
      const d = String(r.measDate || "").slice(0, 10);
      const v = parseFloatClean(r.measValue);
      if (d && v !== null) m.set(d, roundTo(v, 2));
    }
    return m;
  };
  const canyonMap = toFlowMap(canyonResp);
  const greeleyMap = toFlowMap(greeleyResp);

  const stationSeries = new Map();
  const allDates = new Set();
  for (const block of nrcsData || []) {
    const trip = block.stationTriplet;
    if (!trip) continue;
    if (!stationSeries.has(trip)) stationSeries.set(trip, new Map());
    const perDate = stationSeries.get(trip);
    for (const elem of block.data || []) {
      const code = elem.stationElement?.elementCode;
      if (!["WTEQ", "SNWD", "PREC", "TAVG"].includes(code)) continue;
      for (const pt of elem.values || []) {
        const dstr = pt.date;
        if (!dstr) continue;
        allDates.add(dstr);
        if (!perDate.has(dstr)) perDate.set(dstr, {});
        const row = perDate.get(dstr);
        row[code] = roundTo(parseFloatClean(pt.value), 2);
        if (code === "WTEQ") row.WTEQ_MED = roundTo(parseFloatClean(pt.median), 2);
      }
    }
  }

  const sortedDates = [...allDates].sort();
  const daily = [];
  let prevSwe = null;

  for (const dstr of sortedDates) {
    const swes = [];
    const meds = [];
    const depths = [];
    const temps = [];
    for (const meta of stations) {
      const row = stationSeries.get(meta.triplet)?.get(dstr);
      if (!row) continue;
      if (row.WTEQ !== undefined && row.WTEQ !== null) swes.push(row.WTEQ);
      if (row.WTEQ_MED !== undefined && row.WTEQ_MED !== null) meds.push(row.WTEQ_MED);
      if (row.SNWD !== undefined && row.SNWD !== null) depths.push(row.SNWD);
      if (row.TAVG !== undefined && row.TAVG !== null) temps.push(row.TAVG);
    }
    const basinSwe = swes.length ? roundTo(swes.reduce((a, b) => a + b, 0) / swes.length, 2) : null;
    const basinMed = meds.length ? roundTo(meds.reduce((a, b) => a + b, 0) / meds.length, 2) : null;
    const pctMed =
      basinSwe !== null && basinMed !== null && basinMed > 0.05
        ? roundTo((basinSwe / basinMed) * 100, 1)
        : null;
    let melt = null;
    let accum = null;
    if (basinSwe !== null && prevSwe !== null) {
      const diff = basinSwe - prevSwe;
      melt = roundTo(Math.max(0, -diff), 2);
      accum = roundTo(Math.max(0, diff), 2);
    }
    if (basinSwe !== null) prevSwe = basinSwe;

    daily.push({
      date: dstr,
      basin_swe_in: basinSwe,
      basin_median_in: basinMed,
      pct_median: pctMed,
      melt_in: melt,
      accum_in: accum,
      basin_depth_in: depths.length ? roundTo(depths.reduce((a, b) => a + b, 0) / depths.length, 1) : null,
      basin_tavg_f: temps.length ? roundTo(temps.reduce((a, b) => a + b, 0) / temps.length, 1) : null,
      canyon_mouth_cfs: canyonMap.has(dstr) ? canyonMap.get(dstr) : null,
      greeley_cfs: greeleyMap.has(dstr) ? greeleyMap.get(dstr) : null,
      stations_reporting: swes.length,
    });
  }

  const stationsOut = stations.map((meta) => {
    const perDate = stationSeries.get(meta.triplet) || new Map();
    const series = sortedDates.map((dstr) => {
      const r = perDate.get(dstr);
      return {
        date: dstr,
        swe: r?.WTEQ ?? null,
        median: r?.WTEQ_MED ?? null,
        depth: r?.SNWD ?? null,
      };
    });
    let latestIdx = -1;
    for (let i = sortedDates.length - 1; i >= 0; i--) {
      const r = perDate.get(sortedDates[i]);
      if (r && r.WTEQ !== null && r.WTEQ !== undefined) {
        latestIdx = i;
        break;
      }
    }
    const latestRow = latestIdx >= 0 ? perDate.get(sortedDates[latestIdx]) : null;
    const backRow = latestIdx >= 0 ? perDate.get(sortedDates[Math.max(0, latestIdx - 7)]) : null;
    const sweNow = latestRow?.WTEQ ?? null;
    const medNow = latestRow?.WTEQ_MED ?? null;
    const pctNow = sweNow !== null && medNow !== null && medNow > 0.05 ? roundTo((sweNow / medNow) * 100, 1) : null;
    const delta7 =
      sweNow !== null && backRow?.WTEQ !== null && backRow?.WTEQ !== undefined
        ? roundTo(sweNow - backRow.WTEQ, 2)
        : null;

    return {
      ...meta,
      latest_date: latestIdx >= 0 ? sortedDates[latestIdx] : null,
      swe_in: sweNow,
      median_in: medNow,
      pct_median: pctNow,
      depth_in: latestRow?.SNWD ?? null,
      prec_in: latestRow?.PREC ?? null,
      tavg_f: latestRow?.TAVG ?? null,
      delta_7d_in: delta7,
      series,
    };
  });

  const validSwe = daily.filter((d) => d.basin_swe_in !== null);
  const validFlow = daily.filter((d) => d.canyon_mouth_cfs !== null);
  const peakSwe = validSwe.length ? validSwe.reduce((a, b) => (b.basin_swe_in > a.basin_swe_in ? b : a)) : null;
  const peakFlow = validFlow.length ? validFlow.reduce((a, b) => (b.canyon_mouth_cfs > a.canyon_mouth_cfs ? b : a)) : null;
  const latestBasin = validSwe.length ? validSwe[validSwe.length - 1] : null;

  const pairs = [];
  for (let i = 6; i < daily.length; i++) {
    const melts = [];
    for (let j = i - 6; j <= i; j++) {
      if (daily[j].melt_in !== null) melts.push(daily[j].melt_in);
    }
    const flow = daily[i].canyon_mouth_cfs;
    if (melts.length >= 5 && flow !== null) {
      const m7 = melts.reduce((a, b) => a + b, 0);
      if (m7 > 0.05) pairs.push([m7, flow]);
    }
  }
  let corrR = null;
  if (pairs.length >= 14) {
    const mx = pairs.reduce((a, p) => a + p[0], 0) / pairs.length;
    const my = pairs.reduce((a, p) => a + p[1], 0) / pairs.length;
    const num = pairs.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
    const den = Math.sqrt(
      pairs.reduce((a, p) => a + (p[0] - mx) ** 2, 0) *
        pairs.reduce((a, p) => a + (p[1] - my) ** 2, 0)
    );
    if (den > 1e-9) corrR = roundTo(num / den, 2);
  }

  let peakLagDays = null;
  if (peakSwe && peakFlow && peakSwe.basin_swe_in > 2 && peakFlow.canyon_mouth_cfs > 150) {
    const d1 = new Date(`${peakSwe.date}T00:00:00Z`).getTime();
    const d2 = new Date(`${peakFlow.date}T00:00:00Z`).getTime();
    if (d2 >= d1) peakLagDays = Math.round((d2 - d1) / 86400000);
  }

  return {
    generated_at: new Date().toISOString(),
    window: windowKey,
    label,
    begin_date: beginStr,
    end_date: endStr,
    summary: {
      latest_date: latestBasin?.date ?? null,
      basin_swe_in: latestBasin?.basin_swe_in ?? null,
      basin_median_in: latestBasin?.basin_median_in ?? null,
      pct_median: latestBasin?.pct_median ?? null,
      peak_swe_in: peakSwe?.basin_swe_in ?? null,
      peak_swe_date: peakSwe?.date ?? null,
      peak_canyon_cfs: peakFlow?.canyon_mouth_cfs ?? null,
      peak_canyon_date: peakFlow?.date ?? null,
      peak_lag_days: peakLagDays,
      melt_flow_corr_r: corrR,
      melt_active_days: pairs.length,
      elevation_range_ft: "8,940–10,240",
    },
    stations: stationsOut,
    daily,
    caveat:
      "Official NRCS SNOTEL sites in HUC8 10190007 span 8,940–10,240 ft elevation. " +
      "Canyon Mouth (CLAFTCCO) flow also reflects high-elevation reservoir storage/releases " +
      "(Chambers, Long Draw, Halligan, Seaman) and seasonal transbasin imports.",
    cache_status: "live",
    cache_age_seconds: 0,
  };
}

// ---- PUBLIC API ----

function cacheGet(key, ttlMs, forceRefresh) {
  if (forceRefresh) return null;
  const hit = memCache.get(key);
  if (!hit) return null;
  const ageMs = Date.now() - hit.ts;
  if (ageMs <= ttlMs) {
    return { ...hit.data, cache_status: "cached", cache_age_seconds: Math.round(ageMs / 1000) };
  }
  return null;
}

export async function getLiveData(forceRefresh = false) {
  const mode = await detectBackendMode();
  if (mode === "server") {
    return fetchJson(forceRefresh ? "api/live?refresh=1" : "api/live");
  }
  const hit = cacheGet("live", 300_000, forceRefresh);
  if (hit) return hit;
  try {
    const live = await fetchLiveDirect();
    memCache.set("live", { ts: Date.now(), data: live });
    return live;
  } catch (_) {
    const snap = await fetchJson("data/live_snapshot.json");
    return { ...snap, cache_status: "snapshot", cache_age_seconds: null };
  }
}

export async function getStationSeries(stationId, windowKey) {
  const mode = await detectBackendMode();
  if (mode === "server") {
    return fetchJson(
      `api/series?station=${encodeURIComponent(stationId)}&window=${encodeURIComponent(windowKey)}`
    );
  }
  const ttlMs = { "24h": 300_000, "7d": 900_000, "30d": 3_600_000 }[windowKey] || 900_000;
  const key = `series:${stationId}:${windowKey}`;
  const hit = cacheGet(key, ttlMs, false);
  if (hit) return hit;
  const data = await fetchSeriesDirect(stationId, windowKey);
  memCache.set(key, { ts: Date.now(), data });
  return data;
}

export async function getSnotelData(windowKey, forceRefresh = false) {
  const mode = await detectBackendMode();
  if (mode === "server") {
    const qs = forceRefresh ? "&refresh=1" : "";
    return fetchJson(`api/snotel?window=${encodeURIComponent(windowKey)}${qs}`);
  }
  const ttlMs = windowKey === "prev_wy" ? 86_400_000 : 3_600_000;
  const key = `snotel:${windowKey}`;
  const hit = cacheGet(key, ttlMs, forceRefresh);
  if (hit) return hit;
  try {
    const data = await fetchSnotelDirect(windowKey);
    memCache.set(key, { ts: Date.now(), data });
    return data;
  } catch (_) {
    const bundle = await fetchJson("data/snotel_snapshot.json");
    if (bundle && bundle[windowKey]) {
      return { ...bundle[windowKey], cache_status: "snapshot", cache_age_seconds: null };
    }
    throw new Error("SNOTEL upstream unavailable and no snapshot found");
  }
}
