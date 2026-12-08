// Interactive 24h / 7d / 30d Station Hydrograph SVG Plotter
import {
  COLORS,
  esc,
  fmtCfs,
  fmtShortTime,
  roleColor,
  roleLabel,
} from "./shared.js";

function fmtTickTime(ms, windowKey) {
  const d = new Date(ms);
  if (windowKey === "24h") {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function niceMax(val) {
  if (!Number.isFinite(val) || val <= 0) return 10;
  const pow = Math.pow(10, Math.floor(Math.log10(val)));
  const scaled = val / pow;
  const step = scaled <= 1.2 ? 1.2 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * pow;
}

export class HydrographPanel {
  constructor(container) {
    this.container = container;
  }

  renderLoading(node, windowKey) {
    const color = roleColor(node);
    this.container.innerHTML = `
      <div class="hydro-header">
        <div>
          <h3 class="hydro-title">${esc(node.short_label)}</h3>
          <div class="hydro-meta-row">
            <span class="role-tag ${esc(node.role)}">${esc(roleLabel(node))}</span>
            <span class="mono">${esc(node.id)}</span>
            <span>River mile ${node.effective_river_mile.toFixed(1)}</span>
          </div>
        </div>
        <div class="num" style="font-size:18px;font-weight:700;color:${color}">
          ${node.value_cfs !== null && node.value_cfs !== undefined ? `${fmtCfs(node.value_cfs)} cfs` : "Offline"}
        </div>
      </div>
      <div class="empty-state">Loading ${esc(windowKey)} hydrograph…</div>
    `;
  }

  renderError(node, message) {
    this.container.innerHTML = `
      <div class="hydro-header">
        <div>
          <h3 class="hydro-title">${esc(node ? node.short_label : "Station")}</h3>
        </div>
      </div>
      <div class="empty-state">Unable to load time series: ${esc(message)}</div>
    `;
  }

  renderSeries(node, series) {
    const color = roleColor(node);
    const stats = series.stats || {};
    const flagsHtml = (node.flags || [])
      .map((f) => `<span class="flag-tag">${esc(f)}</span>`)
      .join("");

    const storageHtml =
      node.storage_af !== null && node.storage_af !== undefined
        ? `<span>Horsetooth storage: <strong class="num">${Math.round(node.storage_af).toLocaleString("en-US")} AF</strong></span>`
        : "";

    const deltaTxt =
      stats.delta_24h !== null && stats.delta_24h !== undefined
        ? `${fmtCfs(stats.delta_24h, { signed: true })} cfs`
        : "—";

    const rangeTxt =
      stats.min !== null && stats.max !== null
        ? `${fmtCfs(stats.min)} / ${fmtCfs(stats.median)} / ${fmtCfs(stats.max)}`
        : "—";

    const latestVal =
      stats.latest !== null && stats.latest !== undefined
        ? `${fmtCfs(stats.latest)} cfs`
        : node.value_cfs !== null && node.value_cfs !== undefined
        ? `${fmtCfs(node.value_cfs)} cfs`
        : "Offline";

    const coverageTxt =
      stats.point_count > 0
        ? `${stats.point_count} pts (${Math.max(0, 100 - (stats.pct_missing || 0)).toFixed(0)}%)`
        : "No recent points";

    this.container.innerHTML = `
      <div class="hydro-header">
        <div>
          <h3 class="hydro-title">${esc(node.short_label)}</h3>
          <div class="hydro-meta-row">
            <span class="role-tag ${esc(node.role)}">${esc(roleLabel(node))}</span>
            <span class="mono">${esc(node.id)}</span>
            <span>mi ${node.effective_river_mile.toFixed(1)}</span>
            ${flagsHtml}
            ${storageHtml}
          </div>
        </div>
        <div style="text-align:right">
          <div class="num" style="font-size:18px;font-weight:700;color:${color}">${esc(latestVal)}</div>
          <div class="stat-sub">${esc(fmtShortTime(stats.latest_time || node.meas_time))}</div>
        </div>
      </div>

      <div class="hydro-stats-grid">
        <div class="stat-box">
          <div class="stat-label">Latest</div>
          <div class="stat-value">${esc(latestVal)}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">24h Change</div>
          <div class="stat-value">${esc(deltaTxt)}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Min / Med / Max</div>
          <div class="stat-value" style="font-size:12.5px">${esc(rangeTxt)}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">Coverage (${esc(series.resolution || "")})</div>
          <div class="stat-value" style="font-size:12.5px">${esc(coverageTxt)}</div>
        </div>
      </div>

      <div class="chart-wrap" id="hydro-chart-wrap"></div>

      <div class="hydro-notes">
        <div>
          ${node.seasonal_note ? `<span>${esc(node.seasonal_note)}</span>` : ""}
          ${node.caveat ? ` <span class="muted">(${esc(node.caveat)})</span>` : ""}
        </div>
        <div style="white-space:nowrap">
          <a href="${esc(node.source_url)}" target="_blank" rel="noopener">${esc(node.data_source)} ↗</a>
        </div>
      </div>
    `;

    const chartWrap = this.container.querySelector("#hydro-chart-wrap");
    this._renderSvgChart(chartWrap, node, series, color);
  }

  _renderSvgChart(wrap, node, series, color) {
    const pts = (series.points || [])
      .map((p) => ({
        ms: new Date(p.t).getTime(),
        t: p.t,
        v: p.v,
        flag: p.flag,
      }))
      .filter((p) => Number.isFinite(p.ms));

    const valid = pts.filter((p) => p.v !== null && Number.isFinite(p.v));
    if (!valid.length) {
      wrap.innerHTML = `<div class="empty-state">No telemetry points reported for ${esc(node.short_label)} in the past ${esc(series.window)}. High-elevation ditches and seasonal gauges often shut down in winter.</div>`;
      return;
    }

    const W = 580;
    const H = 178;
    const pad = { top: 14, right: 16, bottom: 26, left: 46 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const minMs = pts[0].ms;
    const maxMs = Math.max(pts[pts.length - 1].ms, minMs + 60_000);
    const maxV = Math.max(...valid.map((p) => p.v));
    const yMax = niceMax(maxV * 1.12 || 1);

    const xOf = (ms) => pad.left + ((ms - minMs) / (maxMs - minMs)) * plotW;
    const yOf = (v) => pad.top + plotH - (Math.max(0, v) / yMax) * plotH;

    // Build line segments (breaking across nulls or large gaps > 6h in 24h / > 18h in 7d/30d)
    const gapLimit = series.window === "24h" ? 3 * 3600_000 : 18 * 3600_000;
    const segments = [];
    let current = [];
    for (const p of pts) {
      if (p.v === null || !Number.isFinite(p.v)) {
        if (current.length) {
          segments.push(current);
          current = [];
        }
        continue;
      }
      if (current.length && p.ms - current[current.length - 1].ms > gapLimit) {
        segments.push(current);
        current = [];
      }
      current.push(p);
    }
    if (current.length) segments.push(current);

    const linePaths = segments
      .map((seg) =>
        seg
          .map((p, idx) => `${idx === 0 ? "M" : "L"}${xOf(p.ms).toFixed(1)},${yOf(p.v).toFixed(1)}`)
          .join(" ")
      )
      .join(" ");

    const areaPaths = segments
      .filter((seg) => seg.length >= 2)
      .map((seg) => {
        const firstX = xOf(seg[0].ms).toFixed(1);
        const lastX = xOf(seg[seg.length - 1].ms).toFixed(1);
        const baseY = (pad.top + plotH).toFixed(1);
        const body = seg
          .map((p, idx) => `${idx === 0 ? "M" : "L"}${xOf(p.ms).toFixed(1)},${yOf(p.v).toFixed(1)}`)
          .join(" ");
        return `${body} L${lastX},${baseY} L${firstX},${baseY} Z`;
      })
      .join(" ");

    // Y ticks (0, 1/3, 2/3, max)
    const yTicks = [0, yMax / 3, (2 * yMax) / 3, yMax];
    const yTickSvg = yTicks
      .map((val) => {
        const yy = yOf(val).toFixed(1);
        return `
          <line x1="${pad.left}" y1="${yy}" x2="${W - pad.right}" y2="${yy}"
                stroke="${val === 0 ? "#c8c4bc" : "#ebe7df"}" stroke-width="1" />
          <text x="${pad.left - 6}" y="${Number(yy) + 3.5}" text-anchor="end"
                font-size="10" fill="${COLORS.inkMuted}" class="num">${esc(fmtCfs(val))}</text>
        `;
      })
      .join("");

    // X ticks (5 evenly spaced)
    const xTickCount = 4;
    const xTickSvg = [];
    for (let i = 0; i <= xTickCount; i++) {
      const ms = minMs + ((maxMs - minMs) * i) / xTickCount;
      const xx = xOf(ms).toFixed(1);
      const anchor = i === 0 ? "start" : i === xTickCount ? "end" : "middle";
      xTickSvg.push(`
        <line x1="${xx}" y1="${pad.top + plotH}" x2="${xx}" y2="${pad.top + plotH + 4}" stroke="#c8c4bc" />
        <text x="${xx}" y="${H - 6}" text-anchor="${anchor}" font-size="10" fill="${COLORS.inkMuted}">
          ${esc(fmtTickTime(ms, series.window))}
        </text>
      `);
    }

    // Median dashed rule
    const med = series.stats?.median;
    const medSvg =
      med !== null && med !== undefined && Number.isFinite(med)
        ? `<line x1="${pad.left}" y1="${yOf(med).toFixed(1)}" x2="${W - pad.right}" y2="${yOf(med).toFixed(1)}"
                 stroke="${color}" stroke-width="1" stroke-dasharray="4 3" opacity="0.55" />
           <text x="${W - pad.right - 2}" y="${(yOf(med) - 3).toFixed(1)}" text-anchor="end"
                 font-size="9.5" fill="${color}" opacity="0.85">med ${esc(fmtCfs(med))}</text>`
        : "";

    // Ice-flagged markers
    const iceSvg = valid
      .filter((p) => p.flag && p.flag.includes("Ice"))
      .map(
        (p) =>
          `<circle cx="${xOf(p.ms).toFixed(1)}" cy="${yOf(p.v).toFixed(1)}" r="2.2" fill="${COLORS.snow}" opacity="0.7" />`
      )
      .join("");

    wrap.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img"
           aria-label="${esc(node.short_label)} discharge over ${esc(series.window)}">
        ${yTickSvg}
        ${xTickSvg.join("")}
        ${medSvg}
        <path d="${areaPaths}" fill="${color}" opacity="0.11" />
        <path d="${linePaths}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        ${iceSvg}
        <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"
              stroke="${COLORS.ink}" stroke-width="1" stroke-dasharray="2 2" opacity="0" />
        <circle class="hover-dot" cx="0" cy="0" r="4" fill="${color}" stroke="#fff" stroke-width="1.5" opacity="0" />
        <rect class="hover-zone" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair" />
      </svg>
      <div class="chart-tooltip is-hidden"></div>
    `;

    const svg = wrap.querySelector("svg");
    const zone = svg.querySelector(".hover-zone");
    const hLine = svg.querySelector(".hover-line");
    const hDot = svg.querySelector(".hover-dot");
    const tip = wrap.querySelector(".chart-tooltip");

    const onMove = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.left) / plotW));
      const targetMs = minMs + frac * (maxMs - minMs);

      // Binary search nearest valid point
      let lo = 0;
      let hi = valid.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (valid[mid].ms < targetMs) lo = mid + 1;
        else hi = mid;
      }
      let best = valid[lo];
      if (lo > 0 && Math.abs(valid[lo - 1].ms - targetMs) < Math.abs(best.ms - targetMs)) {
        best = valid[lo - 1];
      }

      const cx = xOf(best.ms);
      const cy = yOf(best.v);
      hLine.setAttribute("x1", cx.toFixed(1));
      hLine.setAttribute("x2", cx.toFixed(1));
      hLine.setAttribute("opacity", "0.7");
      hDot.setAttribute("cx", cx.toFixed(1));
      hDot.setAttribute("cy", cy.toFixed(1));
      hDot.setAttribute("opacity", "1");

      const flagStr = best.flag ? `<br>Flag: ${esc(best.flag)}` : "";
      tip.innerHTML = `<strong>${esc(fmtCfs(best.v))} cfs</strong><br>${esc(fmtShortTime(best.t))}${flagStr}`;
      tip.classList.remove("is-hidden");

      const px = (cx / W) * rect.width;
      const py = (cy / H) * rect.height;
      const tipW = tip.offsetWidth || 120;
      const left = px + tipW + 16 > rect.width ? Math.max(4, px - tipW - 10) : px + 10;
      tip.style.left = `${left}px`;
      tip.style.top = `${Math.max(4, py - 24)}px`;
    };

    const onLeave = () => {
      hLine.setAttribute("opacity", "0");
      hDot.setAttribute("opacity", "0");
      tip.classList.add("is-hidden");
    };

    zone.addEventListener("mousemove", (e) => onMove(e.clientX));
    zone.addEventListener("touchmove", (e) => {
      if (e.touches && e.touches[0]) onMove(e.touches[0].clientX);
    }, { passive: true });
    zone.addEventListener("mouseleave", onLeave);
    zone.addEventListener("touchend", onLeave);
  }
}
