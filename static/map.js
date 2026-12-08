// Interactive Leaflet Watershed Map for Cache la Poudre River
import { COLORS, esc, fmtCfs, roleColor, roleLabel } from "./shared.js";

const BASEMAPS = {
  light: [
    {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      options: { maxNativeZoom: 16, maxZoom: 18, attribution: "Tiles &copy; Esri, HERE, Garmin, OSM" },
    },
    {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      options: { maxNativeZoom: 16, maxZoom: 18, pane: "overlayPane", opacity: 0.9 },
    },
  ],
  usgs: [
    {
      url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}",
      options: { maxNativeZoom: 16, maxZoom: 18, attribution: "Tiles &copy; USGS National Map" },
    },
  ],
  terrain: [
    {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
      options: { maxZoom: 18, attribution: "Tiles &copy; Esri, USGS, NOAA" },
    },
  ],
  satellite: [
    {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      options: { maxZoom: 18, attribution: "Tiles &copy; Esri, Maxar" },
    },
    {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      options: { maxNativeZoom: 16, maxZoom: 18, pane: "overlayPane", opacity: 0.85 },
    },
  ],
};

function markerRadius(node) {
  const base = node.role === "mainstem" ? 7 : 5.5;
  if (node.value_cfs === null || node.value_cfs === undefined || node.value_cfs <= 0.05) {
    return base - 0.8;
  }
  return Math.min(13, base + Math.sqrt(node.value_cfs) * 0.45);
}

export class PoudreMap {
  constructor(containerId, { onSelect, onHover, onSelectSnotel }) {
    this.onSelect = onSelect;
    this.onHover = onHover;
    this.onSelectSnotel = onSelectSnotel;

    this.map = L.map(containerId, {
      center: [40.61, -105.24],
      zoom: 10,
      zoomControl: true,
      preferCanvas: true,
    });

    this.map.createPane("basinPane").style.zIndex = 310;
    this.map.createPane("riverPane").style.zIndex = 360;
    this.map.createPane("stationsPane").style.zIndex = 440;
    this.map.createPane("snotelPane").style.zIndex = 455;
    this.map.createPane("highlightPane").style.zIndex = 480;

    this.basemapGroup = L.layerGroup().addTo(this.map);
    this.basinLayer = null;
    this.flowlineLayer = null;
    this.stationsGroup = L.layerGroup().addTo(this.map);
    this.snotelGroup = L.layerGroup().addTo(this.map);
    this.highlightRing = null;

    this.markersById = new Map();
    this.nodesById = new Map();
    this.selectedId = null;
    this.basinBounds = null;

    this.setBasemap("light");
  }

  setBasemap(key) {
    const specs = BASEMAPS[key] || BASEMAPS.light;
    this.basemapGroup.clearLayers();
    for (const s of specs) {
      L.tileLayer(s.url, s.options).addTo(this.basemapGroup);
    }
  }

  setBasinGeometry(basinGeo, flowlinesGeo) {
    if (this.basinLayer) this.map.removeLayer(this.basinLayer);
    if (this.flowlineLayer) this.map.removeLayer(this.flowlineLayer);

    if (basinGeo) {
      this.basinLayer = L.geoJSON(basinGeo, {
        pane: "basinPane",
        interactive: false,
        style: {
          color: "#6b7b72",
          weight: 1.5,
          dashArray: "5 4",
          fillColor: "#2c5d7c",
          fillOpacity: 0.04,
        },
      }).addTo(this.map);
      this.basinBounds = this.basinLayer.getBounds();
      if (this.basinBounds && this.basinBounds.isValid()) {
        this.map.fitBounds(this.basinBounds, { padding: [18, 18] });
      }
    }

    if (flowlinesGeo) {
      this.flowlineLayer = L.geoJSON(flowlinesGeo, {
        pane: "riverPane",
        interactive: false,
        style: (feat) => {
          const branch = feat?.properties?.branch || "mainstem";
          if (branch === "mainstem") {
            return { color: COLORS.river, weight: 3.1, opacity: 0.88 };
          }
          if (branch === "north_fork" || branch === "south_fork") {
            return { color: "#4e7c96", weight: 2.0, opacity: 0.72 };
          }
          return { color: "#6892aa", weight: 1.6, opacity: 0.65, dashArray: "3 3" };
        },
      }).addTo(this.map);
    }
  }

  renderStations(liveData, filters) {
    this.stationsGroup.clearLayers();
    this.markersById.clear();
    this.nodesById.clear();

    if (!liveData || !liveData.nodes) return;

    const visible = liveData.nodes.filter((n) => {
      if (filters.reach !== "all" && n.reach !== filters.reach) return false;
      if (n.role === "inflow" && !filters.inflows) return false;
      if (n.role === "diversion" && !filters.diversions) return false;
      if (n.role === "mainstem" && !filters.mainstem) return false;
      if (!filters.showInactive && n.role !== "mainstem" && n.status !== "active") {
        return false;
      }
      return Number.isFinite(n.lat) && Number.isFinite(n.lon);
    });

    for (const n of visible) {
      this.nodesById.set(n.id, n);
      const color = roleColor(n);
      const isActive = n.status === "active";
      const radius = markerRadius(n);

      const marker = L.circleMarker([n.lat, n.lon], {
        pane: "stationsPane",
        radius,
        color,
        weight: n.role === "mainstem" ? 2.2 : 1.8,
        fillColor: isActive ? color : "#ffffff",
        fillOpacity: isActive ? 0.85 : 0.92,
      });

      const valTxt =
        n.value_cfs === null || n.value_cfs === undefined
          ? "Seasonal / Offline"
          : `${fmtCfs(n.value_cfs)} cfs`;
      const flagsTxt = n.flags && n.flags.length ? ` · ${n.flags.join(", ")}` : "";

      marker.bindTooltip(
        `<strong>${esc(n.short_label)}</strong><br>` +
          `${esc(roleLabel(n))} · <span class="num">${esc(valTxt)}</span>${esc(flagsTxt)}`,
        { direction: "top", offset: [0, -6], className: "poudre-tip" }
      );

      marker.on("click", () => this.onSelect?.(n.id, "map"));
      marker.on("mouseover", () => this.onHover?.(n.id, "map"));
      marker.on("mouseout", () => this.onHover?.(null, "map"));

      marker.addTo(this.stationsGroup);
      this.markersById.set(n.id, marker);
    }

    if (this.selectedId && this.nodesById.has(this.selectedId)) {
      this._placeHighlight(this.nodesById.get(this.selectedId));
    } else if (this.highlightRing) {
      this.map.removeLayer(this.highlightRing);
      this.highlightRing = null;
    }
  }

  renderSnotel(stations) {
    this.snotelGroup.clearLayers();
    if (!stations || !stations.length) return;

    for (const st of stations) {
      if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) continue;
      const icon = L.divIcon({
        className: "snotel-diamond-icon",
        html: `<div style="width:11px;height:11px;background:${COLORS.snow};border:1.5px solid #fff;transform:rotate(45deg);box-shadow:0 1px 3px rgba(0,0,0,0.35);"></div>`,
        iconSize: [11, 11],
        iconAnchor: [5.5, 5.5],
      });
      const marker = L.marker([st.lat, st.lon], {
        icon,
        pane: "snotelPane",
      });
      const sweTxt = st.swe_in !== null && st.swe_in !== undefined ? `${st.swe_in.toFixed(1)} in SWE` : "—";
      const pctTxt = st.pct_median !== null && st.pct_median !== undefined ? ` (${Math.round(st.pct_median)}% med)` : "";
      marker.bindTooltip(
        `<strong>SNOTEL: ${esc(st.name)}</strong><br>` +
          `${st.elevation_ft.toLocaleString("en-US")} ft · ${esc(sweTxt)}${esc(pctTxt)}`,
        { direction: "top", offset: [0, -6], className: "poudre-tip" }
      );
      marker.on("click", () => this.onSelectSnotel?.(st));
      marker.addTo(this.snotelGroup);
    }
  }

  _placeHighlight(node) {
    if (this.highlightRing) {
      this.map.removeLayer(this.highlightRing);
      this.highlightRing = null;
    }
    if (!node || !Number.isFinite(node.lat)) return;
    this.highlightRing = L.circleMarker([node.lat, node.lon], {
      pane: "highlightPane",
      radius: markerRadius(node) + 6,
      color: COLORS.ink,
      weight: 2,
      dashArray: "3 2",
      fill: false,
      interactive: false,
    }).addTo(this.map);
  }

  setSelected(id, panIfNeeded = true) {
    this.selectedId = id;
    const node = this.nodesById.get(id);
    this._placeHighlight(node);
    if (node && panIfNeeded) {
      const target = L.latLng(node.lat, node.lon);
      if (!this.map.getBounds().pad(-0.15).contains(target)) {
        this.map.panTo(target, { animate: true, duration: 0.45 });
      }
    }
  }

  setHovered(id) {
    for (const [mid, marker] of this.markersById.entries()) {
      const node = this.nodesById.get(mid);
      if (!node) continue;
      if (mid === id) {
        marker.setStyle({ weight: 3.2 });
        marker.openTooltip();
      } else {
        marker.setStyle({ weight: node.role === "mainstem" ? 2.2 : 1.8 });
        marker.closeTooltip();
      }
    }
  }

  focusPoint(lat, lon, zoom = 11) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    this.map.flyTo([lat, lon], Math.max(this.map.getZoom(), zoom), { duration: 0.6 });
  }

  fitBasin() {
    if (this.basinBounds && this.basinBounds.isValid()) {
      this.map.fitBounds(this.basinBounds, { padding: [18, 18] });
    } else {
      this.map.setView([40.61, -105.24], 10);
    }
  }

  fitReach(reachNodes) {
    const pts = (reachNodes || [])
      .filter((n) => Number.isFinite(n.lat) && Number.isFinite(n.lon))
      .map((n) => [n.lat, n.lon]);
    if (pts.length >= 2) {
      this.map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 12 });
    } else if (pts.length === 1) {
      this.map.setView(pts[0], 12);
    }
  }

  invalidateSize() {
    this.map.invalidateSize();
  }
}
