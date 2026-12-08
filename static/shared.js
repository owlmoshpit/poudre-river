// Shared formatters, colors, and fetch helpers for Cache la Poudre Dashboard

export const COLORS = {
  paper: "#f7f6f2",
  surface: "#ffffff",
  ink: "#1d2320",
  inkSecondary: "#434a46",
  inkMuted: "#5a625e",
  border: "#d8d5cd",
  river: "#2c5d7c",
  riverSoft: "rgba(44, 93, 124, 0.14)",
  inflow: "#3f6e52",
  inflowSoft: "rgba(63, 110, 82, 0.14)",
  diversion: "#a84a28",
  diversionSoft: "rgba(168, 74, 40, 0.14)",
  snow: "#9e6b24",
  snowSoft: "rgba(158, 107, 36, 0.16)",
  muted: "#8c918d",
};

export const SNOTEL_PALETTE = [
  "#2c5d7c",
  "#4a6b53",
  "#8b5a2b",
  "#6d5b7b",
  "#b07d3c",
];

export function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function fmtCfs(val, opts = {}) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    return opts.fallback ?? "—";
  }
  const n = Number(val);
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  const prefix = opts.signed && n > 0 ? "+" : "";
  return `${prefix}${n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtNum(val, digits = 1, fallback = "—") {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    return fallback;
  }
  return Number(val).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtSigned(val, digits = 1, unit = "") {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    return "—";
  }
  const n = Number(val);
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(digits)}${unit}`;
}

export function fmtShortTime(isoStr) {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function fmtDateLabel(dateStr, includeYear = false) {
  if (!dateStr) return "—";
  const parts = String(dateStr).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(includeYear ? { year: "2-digit" } : {}),
  });
}

export function roleLabel(node) {
  if (node.role === "mainstem") return "Mainstem Gauge";
  if (node.role === "diversion") return "Diversion / Outtake";
  const kinds = {
    transbasin_import: "Inflow · Transbasin Import",
    tributary: "Inflow · Tributary",
    reservoir_release: "Inflow · Reservoir Release",
    return_flow: "Inflow · Aug Return",
    effluent: "Inflow · Municipal Effluent",
  };
  return kinds[node.inflow_kind] || "Inflow";
}

export function roleColor(node) {
  if (node.role === "mainstem") return COLORS.river;
  if (node.role === "diversion") return COLORS.diversion;
  return COLORS.inflow;
}

export function formatCacheNote(status, ageSeconds, generatedAt) {
  if (status === "snapshot") {
    return `Offline snapshot (${fmtShortTime(generatedAt)})`;
  }
  if (status === "stale") {
    const mins = ageSeconds ? Math.round(ageSeconds / 60) : 0;
    return `Cached (upstream delayed · ${mins}m old)`;
  }
  if (status === "cached" && ageSeconds !== null && ageSeconds !== undefined) {
    const mins = Math.max(0, Math.round(ageSeconds / 60));
    return mins === 0 ? "Live · updated just now" : `Live · updated ${mins}m ago`;
  }
  return `Live · ${fmtShortTime(generatedAt)}`;
}

export async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err && err.error) msg = err.error;
    } catch (_) {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json();
}
