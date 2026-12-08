// Vertical Headwaters-to-Greeley Interactive SVG River Schematic
import { COLORS, esc, fmtCfs } from "./shared.js";

const SVG_W = 640;
const SPINE_X = 320;
const ROW_H = 34;
const REACH_HEAD_H = 38;
const REACH_FOOT_H = 28;
const REACH_GAP = 14;

function spineWidthFor(cfs) {
  if (cfs === null || cfs === undefined || cfs <= 0) return 3;
  return Math.max(3.5, Math.min(18, 2.5 + Math.sqrt(cfs) * 0.9));
}

function inflowTag(node) {
  if (node.branch === "north_fork") return "N. Fork";
  if (node.branch === "south_fork") return "S. Fork";
  if (node.branch === "cbt_supply") return "C-BT";
  const map = {
    transbasin_import: "Import",
    reservoir_release: "Res Out",
    return_flow: "Return",
    effluent: "WWTP",
    tributary: "Trib",
  };
  return map[node.inflow_kind] || "Inflow";
}

function statusMeta(node) {
  if (node.status === "offline") return "Seasonal / Offline";
  if (node.status === "stale") return "Stale >48h";
  const ice = (node.flags || []).find((f) => f === "Ice" || f === "Snow/Ice");
  if (ice) return ice;
  if (node.storage_af !== null && node.storage_af !== undefined) {
    return `${Math.round(node.storage_af).toLocaleString("en-US")} AF`;
  }
  return "";
}

function valueText(node) {
  if (node.value_cfs === null || node.value_cfs === undefined) return "Offline";
  return `${fmtCfs(node.value_cfs)} cfs`;
}

export class RiverSchematic {
  constructor(container, { onSelect, onHover }) {
    this.container = container;
    this.onSelect = onSelect;
    this.onHover = onHover;
    this.selectedId = null;
    this.hoveredId = null;
    this.lastRenderArgs = null;
  }

  render(liveData, filters) {
    this.lastRenderArgs = { liveData, filters };
    if (!liveData || !liveData.nodes) {
      this.container.innerHTML = `<div class="empty-state">No live telemetry available.</div>`;
      return;
    }

    const reaches = (liveData.reaches || []).filter(
      (r) => filters.reach === "all" || r.id === filters.reach
    );

    const visibleNodes = (liveData.nodes || []).filter((n) => {
      if (filters.reach !== "all" && n.reach !== filters.reach) return false;
      if (n.role === "inflow" && !filters.inflows) return false;
      if (n.role === "diversion" && !filters.diversions) return false;
      if (n.role === "mainstem" && !filters.mainstem) return false;
      if (!filters.showInactive && n.role !== "mainstem" && n.status !== "active") {
        return false;
      }
      return true;
    });

    if (!visibleNodes.length) {
      this.container.innerHTML = `<div class="empty-state">No stations match the active filters. Try enabling "Show 0 cfs / seasonal".</div>`;
      return;
    }

    // Estimate mainstem flow along the spine for visual stroke width scaling
    const mainstemValues = (liveData.nodes || [])
      .filter((n) => n.role === "mainstem" && n.value_cfs !== null)
      .map((n) => ({ mile: n.effective_river_mile, cfs: n.value_cfs }))
      .sort((a, b) => b.mile - a.mile);

    const flowAtMile = (mile) => {
      if (!mainstemValues.length) return 20;
      if (mile >= mainstemValues[0].mile) return Math.max(12, mainstemValues[0].cfs);
      for (let i = 0; i < mainstemValues.length - 1; i++) {
        const up = mainstemValues[i];
        const dn = mainstemValues[i + 1];
        if (mile <= up.mile && mile >= dn.mile) {
          const span = Math.max(0.01, up.mile - dn.mile);
          const frac = (up.mile - mile) / span;
          return up.cfs + (dn.cfs - up.cfs) * frac;
        }
      }
      return mainstemValues[mainstemValues.length - 1].cfs;
    };

    // Layout rows reach by reach
    let y = 10;
    const blocks = [];
    for (const reach of reaches) {
      const rNodes = visibleNodes
        .filter((n) => n.reach === reach.id)
        .sort((a, b) => b.effective_river_mile - a.effective_river_mile);
      if (!rNodes.length) continue;

      const blockTop = y;
      y += REACH_HEAD_H;
      const rows = [];
      for (const node of rNodes) {
        rows.push({ node, y: y + ROW_H / 2 });
        y += ROW_H;
      }
      const footY = y;
      y += REACH_FOOT_H;
      blocks.push({ reach, blockTop, rows, footY, blockBottom: y });
      y += REACH_GAP;
    }

    const totalH = Math.max(220, y + 6);
    const svgParts = [];

    // Column guidance header
    svgParts.push(`
      <g class="sch-col-guide" opacity="0.85">
        <text x="16" y="13" class="sch-sub" font-weight="600" fill="${COLORS.inflow}">← ENTRANCES / INFLOWS</text>
        <text x="${SPINE_X}" y="13" text-anchor="middle" class="sch-sub" font-weight="600" fill="${COLORS.river}">MAINSTEM SPINE</text>
        <text x="${SVG_W - 16}" y="13" text-anchor="end" class="sch-sub" font-weight="600" fill="${COLORS.diversion}">DIVERSIONS / OUTTAKES →</text>
      </g>
    `);

    // Shift blocks down slightly to clear top column guide
    const yOffset = 14;

    // 1. Reach background bands + headers + footers
    for (const blk of blocks) {
      const top = blk.blockTop + yOffset;
      const h = blk.blockBottom - blk.blockTop;
      const r = blk.reach;
      const mileLabel = `mi ${r.mile_start.toFixed(0)} → ${r.mile_end.toFixed(0)}`;

      svgParts.push(`
        <g class="sch-reach-band">
          <rect x="8" y="${top}" width="${SVG_W - 16}" height="${h}" rx="3"
                fill="#fbfaf7" stroke="#e4e0d8" stroke-width="1" />
          <line x1="8" y1="${top + REACH_HEAD_H - 4}" x2="${SVG_W - 8}" y2="${top + REACH_HEAD_H - 4}"
                stroke="#ece8e0" stroke-width="1" />
          <text x="18" y="${top + 16}" class="sch-reach-title">${esc(r.label)}</text>
          <text x="${SVG_W - 18}" y="${top + 16}" text-anchor="end" class="sch-reach-meta">${esc(mileLabel)}</text>
          <text x="18" y="${top + 29}" class="sch-sub">${esc(r.subtitle)}</text>
        </g>
      `);

      // Reach footer balance bar
      const fy = blk.footY + yOffset;
      const inTxt = `Measured in: +${fmtCfs(r.measured_inflows_cfs)} cfs`;
      const outTxt = `Measured out: −${fmtCfs(r.measured_diversions_cfs)} cfs`;
      let resTxt = "";
      if (r.unmeasured_net_cfs !== null && r.unmeasured_net_cfs !== undefined) {
        const sign = r.unmeasured_net_cfs >= 0 ? "+" : "";
        resTxt = `Unmeasured gain/loss: ${sign}${fmtCfs(r.unmeasured_net_cfs)} cfs`;
      } else {
        resTxt = `Active: ${r.active_inflows}/${r.total_inflows} in · ${r.active_diversions}/${r.total_diversions} out`;
      }

      svgParts.push(`
        <g class="sch-reach-foot">
          <line x1="14" y1="${fy}" x2="${SVG_W - 14}" y2="${fy}" stroke="#e7e3db" stroke-width="1" />
          <text x="18" y="${fy + 17}" class="sch-sub" fill="${COLORS.inflow}">${esc(inTxt)}</text>
          <text x="${SPINE_X}" y="${fy + 17}" text-anchor="middle" class="sch-sub" fill="${COLORS.inkMuted}">${esc(resTxt)}</text>
          <text x="${SVG_W - 18}" y="${fy + 17}" text-anchor="end" class="sch-sub" fill="${COLORS.diversion}">${esc(outTxt)}</text>
        </g>
      `);
    }

    // 2. Continuous variable-width blue river spine segments across all rows
    const allRows = blocks.flatMap((b) =>
      b.rows.map((row) => ({ ...row, y: row.y + yOffset }))
    );
    for (let i = 0; i < allRows.length - 1; i++) {
      const a = allRows[i];
      const b = allRows[i + 1];
      const midMile = (a.node.effective_river_mile + b.node.effective_river_mile) / 2;
      const w = spineWidthFor(flowAtMile(midMile));
      svgParts.push(`
        <line x1="${SPINE_X}" y1="${a.y}" x2="${SPINE_X}" y2="${b.y}"
              stroke="${COLORS.river}" stroke-width="${w.toFixed(1)}"
              stroke-linecap="round" opacity="0.72" />
      `);
    }
    // Small top & bottom spine caps
    if (allRows.length) {
      const first = allRows[0];
      const last = allRows[allRows.length - 1];
      svgParts.push(`
        <line x1="${SPINE_X}" y1="${first.y - 12}" x2="${SPINE_X}" y2="${first.y}"
              stroke="${COLORS.river}" stroke-width="4" stroke-linecap="round" opacity="0.55" />
        <line x1="${SPINE_X}" y1="${last.y}" x2="${SPINE_X}" y2="${last.y + 12}"
              stroke="${COLORS.river}" stroke-width="${spineWidthFor(flowAtMile(last.node.effective_river_mile)).toFixed(1)}"
              stroke-linecap="round" opacity="0.65" />
      `);
    }

    // 3. Draw clickable station rows
    for (const row of allRows) {
      const n = row.node;
      const cy = row.y;
      const isSelected = n.id === this.selectedId;
      const isHovered = n.id === this.hoveredId;
      const isActive = n.status === "active";
      const cls = `sch-node${isSelected ? " is-selected" : ""}${isHovered ? " is-hovered" : ""}`;
      const metaNote = statusMeta(n);

      if (n.role === "mainstem") {
        const pillW = 248;
        const pillH = 26;
        const pillX = SPINE_X - pillW / 2;
        const pillY = cy - pillH / 2;
        const val = valueText(n);
        svgParts.push(`
          <g class="${cls}" data-id="${esc(n.id)}" role="button" tabindex="0" aria-label="${esc(n.short_label)} ${esc(val)}">
            <rect class="sch-hit-bg" x="${pillX - 4}" y="${pillY - 2}" width="${pillW + 8}" height="${pillH + 4}" rx="4" fill="transparent" />
            <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="13"
                  fill="${isSelected ? COLORS.river : "#ffffff"}"
                  stroke="${COLORS.river}" stroke-width="${isSelected ? 2 : 1.5}" />
            <circle cx="${pillX + 14}" cy="${cy}" r="4.2" fill="${isSelected ? "#ffffff" : COLORS.river}" />
            <text x="${pillX + 24}" y="${cy + 4}" class="sch-label"
                  fill="${isSelected ? "#ffffff" : COLORS.ink}" font-weight="650">${esc(n.short_label)}</text>
            <text x="${pillX + pillW - 12}" y="${cy + 4}" text-anchor="end" class="sch-val"
                  fill="${isSelected ? "#ffffff" : COLORS.river}">${esc(val)}</text>
            <text x="20" y="${cy + 4}" class="sch-sub">mi ${n.effective_river_mile.toFixed(1)}</text>
            ${metaNote ? `<text x="${SVG_W - 20}" y="${cy + 4}" text-anchor="end" class="sch-sub" fill="${COLORS.snow}">${esc(metaNote)}</text>` : ""}
          </g>
        `);
      } else if (n.role === "inflow") {
        const isImport = n.inflow_kind === "transbasin_import";
        const stemColor = isActive ? COLORS.inflow : "#9aa59d";
        const stemW = isActive ? Math.min(5, 1.8 + Math.sqrt(n.value_cfs || 0) * 0.35) : 1.4;
        const stemDash = isImport ? `stroke-dasharray="4 3"` : "";
        const val = valueText(n);
        const tag = inflowTag(n);
        const branchX = SPINE_X - 72;

        svgParts.push(`
          <g class="${cls}" data-id="${esc(n.id)}" role="button" tabindex="0" aria-label="${esc(n.short_label)} inflow ${esc(val)}">
            <rect class="sch-hit-bg" x="14" y="${cy - 15}" width="${SPINE_X - 20}" height="30" rx="3" fill="transparent" />
            <line x1="${branchX}" y1="${cy}" x2="${SPINE_X - 10}" y2="${cy}"
                  stroke="${stemColor}" stroke-width="${stemW.toFixed(1)}" ${stemDash} />
            <polygon points="${SPINE_X - 11},${cy - 4} ${SPINE_X - 4},${cy} ${SPINE_X - 11},${cy + 4}"
                     fill="${stemColor}" />
            <circle cx="${branchX}" cy="${cy}" r="${isActive ? 5 : 4.2}"
                    fill="${isActive ? COLORS.inflow : "#ffffff"}"
                    stroke="${stemColor}" stroke-width="1.8" />
            <text x="${branchX - 10}" y="${cy - 1}" text-anchor="end"
                  class="${isActive ? "sch-label" : "sch-label sch-label-muted"}">${esc(n.short_label)}</text>
            <text x="${branchX - 10}" y="${cy + 11}" text-anchor="end" class="sch-sub">
              ${esc(tag)}${metaNote ? " · " + esc(metaNote) : ""}
            </text>
            <text x="${SPINE_X - 18}" y="${cy - 5}" text-anchor="end" class="sch-val"
                  fill="${isActive ? COLORS.inflow : COLORS.inkMuted}">${esc(val)}</text>
          </g>
        `);
      } else {
        // Diversion / Outtake -> Right side
        const stemColor = isActive ? COLORS.diversion : "#b5a8a1";
        const stemW = isActive ? Math.min(5, 1.8 + Math.sqrt(n.value_cfs || 0) * 0.35) : 1.4;
        const val = valueText(n);
        const branchX = SPINE_X + 72;

        svgParts.push(`
          <g class="${cls}" data-id="${esc(n.id)}" role="button" tabindex="0" aria-label="${esc(n.short_label)} diversion ${esc(val)}">
            <rect class="sch-hit-bg" x="${SPINE_X + 6}" y="${cy - 15}" width="${SVG_W - SPINE_X - 20}" height="30" rx="3" fill="transparent" />
            <line x1="${SPINE_X + 6}" y1="${cy}" x2="${branchX - 6}" y2="${cy}"
                  stroke="${stemColor}" stroke-width="${stemW.toFixed(1)}" />
            <polygon points="${branchX - 8},${cy - 4} ${branchX - 1},${cy} ${branchX - 8},${cy + 4}"
                     fill="${stemColor}" />
            <circle cx="${branchX}" cy="${cy}" r="${isActive ? 5 : 4.2}"
                    fill="${isActive ? COLORS.diversion : "#ffffff"}"
                    stroke="${stemColor}" stroke-width="1.8" />
            <text x="${branchX + 10}" y="${cy - 1}"
                  class="${isActive ? "sch-label" : "sch-label sch-label-muted"}">${esc(n.short_label)}</text>
            <text x="${branchX + 10}" y="${cy + 11}" class="sch-sub">
              mi ${n.effective_river_mile.toFixed(1)}${metaNote ? " · " + esc(metaNote) : ""}
            </text>
            <text x="${SPINE_X + 18}" y="${cy - 5}" class="sch-val"
                  fill="${isActive ? COLORS.diversion : COLORS.inkMuted}">${esc(val)}</text>
          </g>
        `);
      }
    }

    this.container.innerHTML = `
      <svg class="schematic-svg" viewBox="0 0 ${SVG_W} ${totalH + yOffset}" role="img"
           aria-label="Cache la Poudre River flow diagram from headwaters to Greeley">
        ${svgParts.join("")}
      </svg>
    `;

    // Wire click, keyboard, and hover events
    const nodes = this.container.querySelectorAll(".sch-node");
    nodes.forEach((el) => {
      const id = el.getAttribute("data-id");
      el.addEventListener("click", () => this.onSelect?.(id, "schematic"));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.onSelect?.(id, "schematic");
        }
      });
      el.addEventListener("mouseenter", () => this.onHover?.(id, "schematic"));
      el.addEventListener("mouseleave", () => this.onHover?.(null, "schematic"));
    });
  }

  setSelected(id, scrollIntoView = false) {
    this.selectedId = id;
    const prev = this.container.querySelector(".sch-node.is-selected");
    if (prev) prev.classList.remove("is-selected");
    if (this.lastRenderArgs) {
      this.render(this.lastRenderArgs.liveData, this.lastRenderArgs.filters);
    }
    if (scrollIntoView && id) {
      const el = this.container.querySelector(`.sch-node[data-id="${CSS.escape(id)}"]`);
      if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  setHovered(id) {
    this.hoveredId = id;
    this.container.querySelectorAll(".sch-node.is-hovered").forEach((el) => {
      el.classList.remove("is-hovered");
    });
    if (id) {
      const el = this.container.querySelector(`.sch-node[data-id="${CSS.escape(id)}"]`);
      if (el) el.classList.add("is-hovered");
    }
  }
}
