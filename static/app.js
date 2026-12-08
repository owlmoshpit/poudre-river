// Main Application Controller for Cache la Poudre River Dashboard
import { getLiveData, getSnotelData, getStationSeries } from "./data_client.js";
import { HydrographPanel } from "./hydrograph.js";
import { PoudreMap } from "./map.js";
import { RiverSchematic } from "./schematic.js";
import { fetchJson, fmtCfs, formatCacheNote } from "./shared.js";
import { SnotelSection } from "./snotel.js";

const state = {
  live: null,
  snotel: null,
  selectedStationId: "CLAFTCCO",
  seriesWindow: "7d",
  snotelWindow: "wy",
  filters: {
    reach: "all",
    inflows: true,
    diversions: true,
    mainstem: true,
    showInactive: true,
  },
  seriesReqSeq: 0,
};

const schematic = new RiverSchematic(document.getElementById("schematic-container"), {
  onSelect: (id) => selectStation(id, { from: "schematic" }),
  onHover: (id) => {
    schematic.setHovered(id);
    riverMap.setHovered(id);
  },
});

const riverMap = new PoudreMap("poudre-map", {
  onSelect: (id) => selectStation(id, { from: "map" }),
  onHover: (id) => {
    schematic.setHovered(id);
    riverMap.setHovered(id);
  },
  onSelectSnotel: (st) => {
    document.getElementById("section-snotel")?.scrollIntoView({ behavior: "smooth" });
    riverMap.focusPoint(st.lat, st.lon, 11);
  },
});

const hydrograph = new HydrographPanel(document.getElementById("hydro-body"));

const snotelSection = new SnotelSection({
  onSelectStation: (st) => {
    document.getElementById("section-river")?.scrollIntoView({ behavior: "smooth" });
    riverMap.focusPoint(st.lat, st.lon, 11);
    setMobilePane("map");
  },
  onSwitchWindow: (win) => {
    setSnotelWindow(win);
  },
});

function nodeById(id) {
  return (state.live?.nodes || []).find((n) => n.id === id) || null;
}

function updateTopbarKpis(live) {
  const s = live.summary || {};
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val !== null && val !== undefined ? `${fmtCfs(val)} cfs` : "—";
  };
  setVal("kpi-canyon", s.canyon_mouth_cfs);
  setVal("kpi-ftc", s.fort_collins_cfs);
  setVal("kpi-newcache", s.below_new_cache_cfs);
  setVal("kpi-greeley", s.greeley_cfs);

  const statusEl = document.getElementById("live-status");
  if (statusEl) {
    statusEl.textContent = formatCacheNote(
      live.cache_status,
      live.cache_age_seconds,
      live.generated_at
    );
  }

  const schSummary = document.getElementById("schematic-summary");
  if (schSummary) {
    schSummary.textContent =
      `Active: ${s.active_inflows ?? 0}/${s.total_inflows ?? 0} inflows · ` +
      `${s.active_diversions ?? 0}/${s.total_diversions ?? 0} diversions`;
  }
}

function rerenderRiverViews() {
  if (!state.live) return;
  schematic.render(state.live, state.filters);
  riverMap.renderStations(state.live, state.filters);
  if (state.selectedStationId) {
    schematic.setSelected(state.selectedStationId, false);
    riverMap.setSelected(state.selectedStationId, false);
  }
}

async function loadStationSeries(stationId, windowKey) {
  const node = nodeById(stationId);
  if (!node) return;
  const seq = ++state.seriesReqSeq;
  hydrograph.renderLoading(node, windowKey);
  try {
    const data = await getStationSeries(stationId, windowKey);
    if (seq !== state.seriesReqSeq) return;
    hydrograph.renderSeries(node, data);
  } catch (err) {
    if (seq !== state.seriesReqSeq) return;
    hydrograph.renderError(node, err.message);
  }
}

function selectStation(stationId, { from = "api", syncUrl = true } = {}) {
  const node = nodeById(stationId);
  if (!node) return;
  state.selectedStationId = stationId;
  schematic.setSelected(stationId, from !== "schematic");
  riverMap.setSelected(stationId, from !== "map");
  loadStationSeries(stationId, state.seriesWindow);

  if (syncUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set("station", stationId);
    url.searchParams.set("window", state.seriesWindow);
    window.history.replaceState({}, "", url.toString());
  }
}

function setSeriesWindow(windowKey) {
  state.seriesWindow = windowKey;
  document.querySelectorAll("#series-window button").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.window === windowKey);
  });
  if (state.selectedStationId) {
    loadStationSeries(state.selectedStationId, windowKey);
    const url = new URL(window.location.href);
    url.searchParams.set("window", windowKey);
    window.history.replaceState({}, "", url.toString());
  }
}

async function setSnotelWindow(windowKey, forceRefresh = false) {
  state.snotelWindow = windowKey;
  document.querySelectorAll("#snotel-window button").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.window === windowKey);
  });
  snotelSection.renderLoading(windowKey);
  try {
    const data = await getSnotelData(windowKey, forceRefresh);
    state.snotel = data;
    snotelSection.render(data);
    riverMap.renderSnotel(data.stations || []);
  } catch (err) {
    snotelSection.renderError(err.message);
  }
}

async function loadLive(forceRefresh = false) {
  const btn = document.getElementById("btn-refresh");
  if (btn) btn.disabled = true;
  try {
    const data = await getLiveData(forceRefresh);
    state.live = data;
    updateTopbarKpis(data);
    rerenderRiverViews();

    if (!nodeById(state.selectedStationId)) {
      state.selectedStationId = "CLAFTCCO";
    }
    selectStation(state.selectedStationId, { from: "init", syncUrl: false });
  } catch (err) {
    const statusEl = document.getElementById("live-status");
    if (statusEl) statusEl.textContent = `Error: ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setMobilePane(pane) {
  const ws = document.getElementById("river-workspace");
  if (!ws) return;
  ws.classList.toggle("mobile-show-diagram", pane === "diagram");
  ws.classList.toggle("mobile-show-map", pane === "map");
  document.querySelectorAll("#mobile-pane-toggle button").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.pane === pane);
  });
  if (pane === "map") {
    setTimeout(() => riverMap.invalidateSize(), 60);
  }
}

function wireControls() {
  // Topbar KPI quick select
  document.querySelectorAll("#topbar-kpis [data-station]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sid = btn.getAttribute("data-station");
      if (sid) selectStation(sid, { from: "topbar" });
    });
  });

  // Reach filter
  document.querySelectorAll("#reach-filter button").forEach((btn) => {
    btn.addEventListener("click", () => {
      const reach = btn.dataset.reach || "all";
      state.filters.reach = reach;
      document.querySelectorAll("#reach-filter button").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.reach === reach);
      });
      rerenderRiverViews();
      if (reach === "all") {
        riverMap.fitBasin();
      } else if (state.live) {
        const rNodes = state.live.nodes.filter((n) => n.reach === reach);
        riverMap.fitReach(rNodes);
      }
    });
  });

  // Role & inactive filters
  const bindCheck = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("change", () => {
      state.filters[key] = el.checked;
      rerenderRiverViews();
    });
  };
  bindCheck("flt-inflows", "inflows");
  bindCheck("flt-diversions", "diversions");
  bindCheck("flt-mainstem", "mainstem");
  bindCheck("flt-inactive", "showInactive");

  // Basemap selector & Fit Basin button
  const bmSel = document.getElementById("basemap-select");
  if (bmSel) {
    bmSel.addEventListener("change", () => riverMap.setBasemap(bmSel.value));
  }
  const fitBtn = document.getElementById("btn-fit-basin");
  if (fitBtn) {
    fitBtn.addEventListener("click", () => riverMap.fitBasin());
  }

  // Hydrograph window buttons (24h | 7d | 30d)
  document.querySelectorAll("#series-window button").forEach((btn) => {
    btn.addEventListener("click", () => setSeriesWindow(btn.dataset.window));
  });

  // SNOTEL window buttons (30d | 90d | wy | prev_wy)
  document.querySelectorAll("#snotel-window button").forEach((btn) => {
    btn.addEventListener("click", () => setSnotelWindow(btn.dataset.window));
  });

  // Refresh button
  const refBtn = document.getElementById("btn-refresh");
  if (refBtn) {
    refBtn.addEventListener("click", () => {
      loadLive(true);
      setSnotelWindow(state.snotelWindow, true);
    });
  }

  // Mobile Diagram / Map toggle
  document.querySelectorAll("#mobile-pane-toggle button").forEach((btn) => {
    btn.addEventListener("click", () => setMobilePane(btn.dataset.pane));
  });

  // Topbar active section indicator
  const navLinks = document.querySelectorAll(".nav-jump a");
  navLinks.forEach((a) => {
    a.addEventListener("click", () => {
      navLinks.forEach((l) => l.classList.remove("is-active"));
      a.classList.add("is-active");
    });
  });
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const qStation = params.get("station");
  const qWin = params.get("window");
  if (qStation) state.selectedStationId = qStation;
  if (qWin && ["24h", "7d", "30d"].includes(qWin)) {
    state.seriesWindow = qWin;
    document.querySelectorAll("#series-window button").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.window === qWin);
    });
  }

  wireControls();

  // Load static basin geometry, live telemetry, and SNOTEL in parallel
  const [basinGeo, flowlinesGeo] = await Promise.all([
    fetchJson("data/poudre_basin.geojson").catch(() => null),
    fetchJson("data/poudre_flowlines.geojson").catch(() => null),
  ]);
  riverMap.setBasinGeometry(basinGeo, flowlinesGeo);

  await Promise.all([loadLive(false), setSnotelWindow(state.snotelWindow, false)]);

  // Gentle 5-minute background refresh of live river flows
  setInterval(() => {
    if (document.visibilityState === "visible") {
      loadLive(false);
    }
  }, 300_000);
}

init();
