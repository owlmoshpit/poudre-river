// Basin SNOTEL SWE & Snowmelt-Runoff Correlation Section
import {
  COLORS,
  SNOTEL_PALETTE,
  esc,
  fmtCfs,
  fmtDateLabel,
  fmtNum,
  fmtSigned,
} from "./shared.js";

function niceMax(val, floor = 2) {
  if (!Number.isFinite(val) || val <= 0) return floor;
  const pow = Math.pow(10, Math.floor(Math.log10(val)));
  const scaled = val / pow;
  const step = scaled <= 1.2 ? 1.2 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return Math.max(floor, step * pow);
}

export class SnotelSection {
  constructor({ onSelectStation, onSwitchWindow }) {
    this.onSelectStation = onSelectStation;
    this.onSwitchWindow = onSwitchWindow;
    this.elSwe = document.getElementById("sn-kpi-swe");
    this.elPct = document.getElementById("sn-kpi-pct");
    this.elPeakSwe = document.getElementById("sn-kpi-peakswe");
    this.elPeakSweDate = document.getElementById("sn-kpi-peakswe-date");
    this.elPeakFlow = document.getElementById("sn-kpi-peakflow");
    this.elPeakFlowDate = document.getElementById("sn-kpi-peakflow-date");
    this.elCorr = document.getElementById("sn-kpi-corr");
    this.elCorrNote = document.getElementById("sn-kpi-corr-note");
    this.elLegendA = document.getElementById("sn-legend-a");
    this.elChartA = document.getElementById("sn-chart-a");
    this.elChartB = document.getElementById("sn-chart-b");
    this.elChartAMeta = document.getElementById("sn-chart-a-meta");
    this.elChartBMeta = document.getElementById("sn-chart-b-meta");
    this.elTbody = document.getElementById("snotel-tbody");
    this.elCaveat = document.getElementById("snotel-caveat");
  }

  renderLoading(windowKey) {
    this.elChartA.innerHTML = `<div class="empty-state">Loading ${esc(windowKey)} SNOTEL snowpack…</div>`;
    this.elChartB.innerHTML = `<div class="empty-state">Loading ${esc(windowKey)} melt–flow correlation…</div>`;
  }

  renderError(msg) {
    this.elChartA.innerHTML = `<div class="empty-state">SNOTEL error: ${esc(msg)}</div>`;
    this.elChartB.innerHTML = `<div class="empty-state">Unable to load snowmelt–flow correlation.</div>`;
  }

  render(data) {
    const sum = data.summary || {};
    const daily = data.daily || [];
    const stations = data.stations || [];

    // 1. Update KPI cards
    this.elSwe.textContent =
      sum.basin_swe_in !== null && sum.basin_swe_in !== undefined
        ? `${fmtNum(sum.basin_swe_in, 1)} in`
        : "—";
    this.elPct.textContent =
      sum.pct_median !== null && sum.pct_median !== undefined
        ? `${Math.round(sum.pct_median)}% of 1991–2020 median (${fmtNum(sum.basin_median_in, 1)} in)`
        : sum.latest_date
        ? `As of ${fmtDateLabel(sum.latest_date)}`
        : "—";

    this.elPeakSwe.textContent =
      sum.peak_swe_in !== null && sum.peak_swe_in !== undefined
        ? `${fmtNum(sum.peak_swe_in, 1)} in`
        : "—";
    this.elPeakSweDate.textContent = sum.peak_swe_date
      ? `Peak on ${fmtDateLabel(sum.peak_swe_date, true)}`
      : "—";

    this.elPeakFlow.textContent =
      sum.peak_canyon_cfs !== null && sum.peak_canyon_cfs !== undefined
        ? `${fmtCfs(sum.peak_canyon_cfs)} cfs`
        : "—";
    this.elPeakFlowDate.textContent = sum.peak_canyon_date
      ? `Canyon Mouth · ${fmtDateLabel(sum.peak_canyon_date, true)}`
      : "—";

    const totalMelt = daily.reduce((acc, d) => acc + (d.melt_in || 0), 0);
    const hasRealMelt = totalMelt >= 2.0 && (sum.peak_canyon_cfs || 0) >= 120;

    if (hasRealMelt && sum.melt_flow_corr_r !== null && sum.melt_flow_corr_r !== undefined) {
      this.elCorr.textContent = `r = ${fmtNum(sum.melt_flow_corr_r, 2)}`;
      const lagTxt =
        sum.peak_lag_days !== null && sum.peak_lag_days !== undefined
          ? `Peak flow ${sum.peak_lag_days}d after peak SWE`
          : `${sum.melt_active_days} melt-active days`;
      this.elCorrNote.textContent = lagTxt;
    } else {
      this.elCorr.textContent = "Accumulation";
      this.elCorrNote.innerHTML =
        data.window !== "prev_wy"
          ? `Early-season snowpack · <a href="#section-snotel" id="jump-prev-wy">View Last Water Year melt</a>`
          : "Insufficient melt-active days";
      const jump = this.elCorrNote.querySelector("#jump-prev-wy");
      if (jump) {
        jump.addEventListener("click", (e) => {
          e.preventDefault();
          this.onSwitchWindow?.("prev_wy");
        });
      }
    }

    this.elChartAMeta.textContent = `${data.label || ""} · ${stations.length} stations`;
    this.elChartBMeta.textContent = `${fmtDateLabel(data.begin_date, true)} – ${fmtDateLabel(data.end_date, true)}`;
    if (data.caveat) this.elCaveat.textContent = data.caveat;

    // 2. Render Chart A (Multi-station SWE vs Median)
    this._renderSweChart(daily, stations, data.window);

    // 3. Render Chart B (Snowmelt Rate vs Canyon Mouth & Greeley Discharge)
    this._renderCorrelationChart(daily, data.window);

    // 4. Render Station Table
    this._renderTable(stations);
  }

  _renderSweChart(daily, stations, windowKey) {
    if (!daily.length) {
      this.elChartA.innerHTML = `<div class="empty-state">No SNOTEL observations in this window.</div>`;
      return;
    }

    // Legend
    const legItems = [
      `<span class="legend-item"><span class="legend-line" style="background:${COLORS.snow};height:3px"></span>Basin Mean</span>`,
      `<span class="legend-item"><span class="legend-line legend-line-dashed"></span>1991–2020 Median</span>`,
      ...stations.map(
        (st, i) =>
          `<span class="legend-item"><span class="legend-line" style="background:${SNOTEL_PALETTE[i % SNOTEL_PALETTE.length]};opacity:0.75"></span>${esc(st.name)}</span>`
      ),
    ];
    this.elLegendA.innerHTML = legItems.join("");

    const W = 640;
    const H = 240;
    const pad = { top: 14, right: 16, bottom: 28, left: 42 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    let maxVal = 1;
    for (const d of daily) {
      if (d.basin_swe_in > maxVal) maxVal = d.basin_swe_in;
      if (d.basin_median_in > maxVal) maxVal = d.basin_median_in;
    }
    for (const st of stations) {
      for (const pt of st.series || []) {
        if (pt.swe > maxVal) maxVal = pt.swe;
      }
    }
    const yMax = niceMax(maxVal * 1.12, 4);

    const n = daily.length;
    const xOf = (idx) => pad.left + (n <= 1 ? 0 : (idx / (n - 1)) * plotW);
    const yOf = (val) => pad.top + plotH - (Math.max(0, val) / yMax) * plotH;

    const buildPath = (arr, getter) => {
      let dStr = "";
      let pen = false;
      for (let i = 0; i < arr.length; i++) {
        const v = getter(arr[i]);
        if (v === null || v === undefined || !Number.isFinite(v)) {
          pen = false;
          continue;
        }
        dStr += `${pen ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)} `;
        pen = true;
      }
      return dStr;
    };

    const yTicks = [0, yMax / 4, yMax / 2, (3 * yMax) / 4, yMax];
    const yGrid = yTicks
      .map((v) => {
        const yy = yOf(v).toFixed(1);
        return `
          <line x1="${pad.left}" y1="${yy}" x2="${W - pad.right}" y2="${yy}"
                stroke="${v === 0 ? "#c8c4bc" : "#ece8e0"}" />
          <text x="${pad.left - 6}" y="${Number(yy) + 3.5}" text-anchor="end"
                font-size="10" fill="${COLORS.inkMuted}" class="num">${fmtNum(v, v < 5 ? 1 : 0)}"</text>
        `;
      })
      .join("");

    const xTickCount = Math.min(5, Math.max(2, n - 1));
    const xTicks = [];
    for (let i = 0; i <= xTickCount; i++) {
      const idx = Math.round(((n - 1) * i) / xTickCount);
      const xx = xOf(idx).toFixed(1);
      const anchor = i === 0 ? "start" : i === xTickCount ? "end" : "middle";
      xTicks.push(`
        <line x1="${xx}" y1="${pad.top + plotH}" x2="${xx}" y2="${pad.top + plotH + 4}" stroke="#c8c4bc" />
        <text x="${xx}" y="${H - 7}" text-anchor="${anchor}" font-size="10" fill="${COLORS.inkMuted}">
          ${esc(fmtDateLabel(daily[idx].date, windowKey === "prev_wy"))}
        </text>
      `);
    }

    const stationPaths = stations
      .map((st, idx) => {
        const col = SNOTEL_PALETTE[idx % SNOTEL_PALETTE.length];
        const path = buildPath(st.series || [], (p) => p.swe);
        return `<path d="${path}" fill="none" stroke="${col}" stroke-width="1.25" opacity="0.58" />`;
      })
      .join("");

    const medPath = buildPath(daily, (d) => d.basin_median_in);
    const meanPath = buildPath(daily, (d) => d.basin_swe_in);

    this.elChartA.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Poudre SNOTEL SWE vs 1991-2020 median">
        ${yGrid}
        ${xTicks.join("")}
        ${stationPaths}
        <path d="${medPath}" fill="none" stroke="${COLORS.inkMuted}" stroke-width="1.6" stroke-dasharray="5 3" />
        <path d="${meanPath}" fill="none" stroke="${COLORS.snow}" stroke-width="2.6" stroke-linejoin="round" />
        <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"
              stroke="${COLORS.ink}" stroke-width="1" stroke-dasharray="2 2" opacity="0" />
        <circle class="hover-dot" cx="0" cy="0" r="4" fill="${COLORS.snow}" stroke="#fff" stroke-width="1.5" opacity="0" />
        <rect class="hover-zone" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair" />
      </svg>
      <div class="chart-tooltip is-hidden"></div>
    `;

    const svg = this.elChartA.querySelector("svg");
    const zone = svg.querySelector(".hover-zone");
    const hLine = svg.querySelector(".hover-line");
    const hDot = svg.querySelector(".hover-dot");
    const tip = this.elChartA.querySelector(".chart-tooltip");

    const showAt = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.left) / plotW));
      const idx = Math.round(frac * (n - 1));
      const row = daily[idx];
      if (!row) return;

      const cx = xOf(idx);
      hLine.setAttribute("x1", cx.toFixed(1));
      hLine.setAttribute("x2", cx.toFixed(1));
      hLine.setAttribute("opacity", "0.75");
      if (row.basin_swe_in !== null) {
        hDot.setAttribute("cx", cx.toFixed(1));
        hDot.setAttribute("cy", yOf(row.basin_swe_in).toFixed(1));
        hDot.setAttribute("opacity", "1");
      } else {
        hDot.setAttribute("opacity", "0");
      }

      const lines = [
        `<strong>${esc(fmtDateLabel(row.date, true))}</strong>`,
        `Basin Mean: <strong>${fmtNum(row.basin_swe_in, 2)} in</strong>` +
          (row.pct_median !== null ? ` (${Math.round(row.pct_median)}% med)` : ""),
        `1991–2020 Med: ${fmtNum(row.basin_median_in, 2)} in`,
      ];
      for (const st of stations) {
        const pt = st.series?.[idx];
        if (pt && pt.swe !== null && pt.swe !== undefined) {
          lines.push(`${esc(st.name)}: ${fmtNum(pt.swe, 1)} in`);
        }
      }
      tip.innerHTML = lines.join("<br>");
      tip.classList.remove("is-hidden");

      const px = (cx / W) * rect.width;
      const tipW = tip.offsetWidth || 165;
      const left = px + tipW + 16 > rect.width ? Math.max(4, px - tipW - 10) : px + 10;
      tip.style.left = `${left}px`;
      tip.style.top = `10px`;
    };

    const hide = () => {
      hLine.setAttribute("opacity", "0");
      hDot.setAttribute("opacity", "0");
      tip.classList.add("is-hidden");
    };

    zone.addEventListener("mousemove", (e) => showAt(e.clientX));
    zone.addEventListener("mouseleave", hide);
  }

  _renderCorrelationChart(daily, windowKey) {
    if (!daily.length) {
      this.elChartB.innerHTML = `<div class="empty-state">No aligned snowmelt/discharge series available.</div>`;
      return;
    }

    const W = 640;
    const H = 240;
    const pad = { top: 14, right: 48, bottom: 28, left: 46 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const maxFlowRaw = Math.max(
      1,
      ...daily.map((d) => Math.max(d.canyon_mouth_cfs || 0, d.greeley_cfs || 0))
    );
    const yFlowMax = niceMax(maxFlowRaw * 1.12, 20);

    const maxSweRaw = Math.max(1, ...daily.map((d) => d.basin_swe_in || 0));
    const ySweMax = niceMax(maxSweRaw * 1.15, 4);

    const maxMeltRaw = Math.max(0.5, ...daily.map((d) => d.melt_in || 0));
    const yMeltMax = niceMax(maxMeltRaw * 1.6, 1.0);

    const n = daily.length;
    const xOf = (idx) => pad.left + (n <= 1 ? 0 : (idx / (n - 1)) * plotW);
    const yFlow = (v) => pad.top + plotH - (Math.max(0, v) / yFlowMax) * plotH;
    const ySwe = (v) => pad.top + plotH - (Math.max(0, v) / ySweMax) * plotH;
    const yMeltH = (v) => (Math.max(0, v) / yMeltMax) * (plotH * 0.45);

    const buildPath = (getter, yFn) => {
      let s = "";
      let pen = false;
      for (let i = 0; i < n; i++) {
        const v = getter(daily[i]);
        if (v === null || v === undefined || !Number.isFinite(v)) {
          pen = false;
          continue;
        }
        s += `${pen ? "L" : "M"}${xOf(i).toFixed(1)},${yFn(v).toFixed(1)} `;
        pen = true;
      }
      return s;
    };

    // Left axis (cfs) grid + labels
    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const gridSvg = yTicks
      .map((frac) => {
        const fv = yFlowMax * frac;
        const sv = ySweMax * frac;
        const yy = (pad.top + plotH * (1 - frac)).toFixed(1);
        return `
          <line x1="${pad.left}" y1="${yy}" x2="${W - pad.right}" y2="${yy}"
                stroke="${frac === 0 ? "#c8c4bc" : "#ece8e0"}" />
          <text x="${pad.left - 6}" y="${Number(yy) + 3.5}" text-anchor="end"
                font-size="10" fill="${COLORS.river}" class="num">${esc(fmtCfs(fv))}</text>
          <text x="${W - pad.right + 6}" y="${Number(yy) + 3.5}" text-anchor="start"
                font-size="10" fill="${COLORS.snow}" class="num">${fmtNum(sv, sv < 5 ? 1 : 0)}"</text>
        `;
      })
      .join("");

    // Axis titles
    const axisTitles = `
      <text x="${pad.left}" y="10" font-size="9.5" font-weight="600" fill="${COLORS.river}">Discharge (cfs)</text>
      <text x="${W - pad.right}" y="10" text-anchor="end" font-size="9.5" font-weight="600" fill="${COLORS.snow}">Basin SWE (in)</text>
    `;

    // X ticks
    const xTickCount = Math.min(5, Math.max(2, n - 1));
    const xTicks = [];
    for (let i = 0; i <= xTickCount; i++) {
      const idx = Math.round(((n - 1) * i) / xTickCount);
      const xx = xOf(idx).toFixed(1);
      const anchor = i === 0 ? "start" : i === xTickCount ? "end" : "middle";
      xTicks.push(`
        <line x1="${xx}" y1="${pad.top + plotH}" x2="${xx}" y2="${pad.top + plotH + 4}" stroke="#c8c4bc" />
        <text x="${xx}" y="${H - 7}" text-anchor="${anchor}" font-size="10" fill="${COLORS.inkMuted}">
          ${esc(fmtDateLabel(daily[idx].date, windowKey === "prev_wy"))}
        </text>
      `);
    }

    // Daily melt bars (-ΔSWE)
    const barW = Math.max(1.5, Math.min(8, plotW / Math.max(1, n) - 0.5));
    const meltBars = daily
      .map((d, i) => {
        if (!d.melt_in || d.melt_in <= 0.01) return "";
        const bh = yMeltH(d.melt_in);
        const bx = (xOf(i) - barW / 2).toFixed(1);
        const by = (pad.top + plotH - bh).toFixed(1);
        return `<rect x="${bx}" y="${by}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${COLORS.snow}" opacity="0.38" />`;
      })
      .join("");

    const swePath = buildPath((d) => d.basin_swe_in, ySwe);
    const canyonPath = buildPath((d) => d.canyon_mouth_cfs, yFlow);
    const greeleyPath = buildPath((d) => d.greeley_cfs, yFlow);

    this.elChartB.innerHTML = `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Snowmelt rate correlated with Cache la Poudre discharge">
        ${gridSvg}
        ${axisTitles}
        ${xTicks.join("")}
        ${meltBars}
        <path d="${swePath}" fill="none" stroke="${COLORS.snow}" stroke-width="1.9" opacity="0.88" />
        <path d="${greeleyPath}" fill="none" stroke="${COLORS.inkMuted}" stroke-width="1.5" stroke-dasharray="4 3" />
        <path d="${canyonPath}" fill="none" stroke="${COLORS.river}" stroke-width="2.4" stroke-linejoin="round" />
        <line class="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}"
              stroke="${COLORS.ink}" stroke-width="1" stroke-dasharray="2 2" opacity="0" />
        <circle class="hover-dot-flow" cx="0" cy="0" r="4" fill="${COLORS.river}" stroke="#fff" stroke-width="1.5" opacity="0" />
        <circle class="hover-dot-swe" cx="0" cy="0" r="3.5" fill="${COLORS.snow}" stroke="#fff" stroke-width="1.5" opacity="0" />
        <rect class="hover-zone" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair" />
      </svg>
      <div class="chart-tooltip is-hidden"></div>
    `;

    const svg = this.elChartB.querySelector("svg");
    const zone = svg.querySelector(".hover-zone");
    const hLine = svg.querySelector(".hover-line");
    const hFlow = svg.querySelector(".hover-dot-flow");
    const hSwe = svg.querySelector(".hover-dot-swe");
    const tip = this.elChartB.querySelector(".chart-tooltip");

    const showAt = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.left) / plotW));
      const idx = Math.round(frac * (n - 1));
      const row = daily[idx];
      if (!row) return;

      const cx = xOf(idx);
      hLine.setAttribute("x1", cx.toFixed(1));
      hLine.setAttribute("x2", cx.toFixed(1));
      hLine.setAttribute("opacity", "0.75");

      if (row.canyon_mouth_cfs !== null && row.canyon_mouth_cfs !== undefined) {
        hFlow.setAttribute("cx", cx.toFixed(1));
        hFlow.setAttribute("cy", yFlow(row.canyon_mouth_cfs).toFixed(1));
        hFlow.setAttribute("opacity", "1");
      } else {
        hFlow.setAttribute("opacity", "0");
      }

      if (row.basin_swe_in !== null && row.basin_swe_in !== undefined) {
        hSwe.setAttribute("cx", cx.toFixed(1));
        hSwe.setAttribute("cy", ySwe(row.basin_swe_in).toFixed(1));
        hSwe.setAttribute("opacity", "1");
      } else {
        hSwe.setAttribute("opacity", "0");
      }

      const meltTxt =
        row.melt_in && row.melt_in > 0
          ? `Melt: −${fmtNum(row.melt_in, 2)} in/d`
          : row.accum_in && row.accum_in > 0
          ? `Snowfall: +${fmtNum(row.accum_in, 2)} in/d`
          : "Daily ΔSWE: 0.00 in";

      tip.innerHTML = [
        `<strong>${esc(fmtDateLabel(row.date, true))}</strong>`,
        `Canyon Mouth: <strong>${esc(fmtCfs(row.canyon_mouth_cfs))} cfs</strong>`,
        `Greeley: ${esc(fmtCfs(row.greeley_cfs))} cfs`,
        `Basin SWE: ${fmtNum(row.basin_swe_in, 2)} in · ${meltTxt}`,
      ].join("<br>");
      tip.classList.remove("is-hidden");

      const px = (cx / W) * rect.width;
      const tipW = tip.offsetWidth || 185;
      const left = px + tipW + 16 > rect.width ? Math.max(4, px - tipW - 10) : px + 10;
      tip.style.left = `${left}px`;
      tip.style.top = `10px`;
    };

    const hide = () => {
      hLine.setAttribute("opacity", "0");
      hFlow.setAttribute("opacity", "0");
      hSwe.setAttribute("opacity", "0");
      tip.classList.add("is-hidden");
    };

    zone.addEventListener("mousemove", (e) => showAt(e.clientX));
    zone.addEventListener("mouseleave", hide);
  }

  _renderTable(stations) {
    if (!stations.length) {
      this.elTbody.innerHTML = `<tr><td colspan="9" class="muted">No SNOTEL station data.</td></tr>`;
      return;
    }

    this.elTbody.innerHTML = stations
      .map((st, idx) => {
        const col = SNOTEL_PALETTE[idx % SNOTEL_PALETTE.length];
        const pct = st.pct_median !== null && st.pct_median !== undefined ? `${Math.round(st.pct_median)}%` : "—";
        return `
          <tr data-triplet="${esc(st.triplet)}" title="Click to locate ${esc(st.name)} on the map">
            <td>
              <span class="station-dot" style="background:${col}"></span>
              <strong>${esc(st.name)}</strong>
              <a href="${esc(st.source_url)}" target="_blank" rel="noopener" class="mono muted"
                 style="margin-left:5px;font-size:10.5px" onclick="event.stopPropagation()">${esc(st.triplet.split(":")[0])} ↗</a>
            </td>
            <td class="num">${st.elevation_ft.toLocaleString("en-US")} ft</td>
            <td class="num"><strong>${fmtNum(st.swe_in, 1)}</strong></td>
            <td class="num muted">${fmtNum(st.median_in, 1)}</td>
            <td class="num">${esc(pct)}</td>
            <td class="num">${st.depth_in !== null && st.depth_in !== undefined ? `${fmtNum(st.depth_in, 0)} in` : "—"}</td>
            <td class="num">${fmtSigned(st.delta_7d_in, 1, '"')}</td>
            <td class="num">${st.prec_in !== null && st.prec_in !== undefined ? `${fmtNum(st.prec_in, 1)} in` : "—"}</td>
            <td class="num">${st.tavg_f !== null && st.tavg_f !== undefined ? `${fmtNum(st.tavg_f, 0)} °F` : "—"}</td>
          </tr>
        `;
      })
      .join("");

    this.elTbody.querySelectorAll("tr[data-triplet]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const trip = tr.getAttribute("data-triplet");
        const st = stations.find((s) => s.triplet === trip);
        if (st) this.onSelectStation?.(st);
      });
    });
  }
}
