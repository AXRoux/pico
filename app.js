/**
 * app.js
 *
 * Interactive browser controller for Pico: Open Agentic Web Harness & Skill Foundry.
 * Connects the zero-dependency MVP Profile 0.3 runtime (`runtime/sdk.js`) to a calm,
 * precision telemetry interface featuring dual Dark/Light themes, dot-matrix visualizations,
 * interactive spatial agent mesh, Hermes browser-local memory, SKILL.md foundry, and live
 * cross-origin peer verification.
 */

import { createPicoHarness, OawEngine } from "./runtime/sdk.js";
import { PROVIDER_PRESETS } from "./runtime/llm-router.js";
import { ActionBridgeClient } from "./runtime/peer-bridge.js";
import { parseHocon, validateNetwork } from "./runtime/hocon-parser.js";
import { filterSlyData } from "./runtime/sly-firewall.js";

const VIEW_LABELS = {
  overview: "[Overview]",
  workbench: "[Workbench]",
  memory: "[Memory]",
  skills: "[Skill Foundry]",
  peers: "[Peer Web]",
  receipts: "[Receipts]",
};

const VIEW_SUBTITLES = {
  overview: "Learning loop telemetry & agent mesh",
  workbench: "Multi-agent runs with live delegation hops",
  memory: "SOUL.md · USER.md · MEMORY.md, private to this browser",
  skills: "agentskills.io SKILL.md procedures",
  peers: "Consent-gated cross-origin interoperability",
  receipts: "Hash-chained, secret-free audit trail",
};

const BAYER_4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
].map((row) => row.map((v) => (v + 0.5) / 16));

const AGENT_ROSTER_META = [
  {
    id: "pico_orchestrator",
    initials: "PO",
    role: "Front Orchestrator",
    boundary: "Allowlist (3 keys)",
    readiness: 99,
    kind: "local",
    prompt: "Audit this site's Open Agentic Web manifest and distill a reusable SKILL.md compliance workflow.",
  },
  {
    id: "skill_foundry",
    initials: "SF",
    role: "Procedural SKILL.md",
    boundary: "Allowlist (2 keys)",
    readiness: 97,
    kind: "local",
    prompt: "List all installed SKILL.md procedures and distill a reusable Open Agentic Web workflow.",
  },
  {
    id: "memory_curator",
    initials: "MC",
    role: "BM25 Recall & Context",
    boundary: "Browser-Local Only",
    readiness: 96,
    kind: "local",
    prompt: "Search my cross-session memory for MVP 0.3 and Hermes skills, then create a safety checkpoint.",
  },
  {
    id: "peer_scout",
    initials: "PS",
    role: "CORS & Peer Auditing",
    boundary: "Zero Egress ([])",
    readiness: 95,
    kind: "local",
    prompt: "Audit this site's Open Agentic Web manifest and check Action Bridge readiness.",
  },
  {
    id: "trajectory_auditor",
    initials: "TA",
    role: "SHA-256 Receipts",
    boundary: "Zero Return ([])",
    readiness: 100,
    kind: "local",
    prompt: "Verify the SHA-256 execution receipt chain and export a sanitized JSONL trajectory.",
  },
  {
    id: "field_notes",
    initials: "FN",
    role: "Peer (Marrow Harbor)",
    boundary: "Consent + Deny-Default",
    readiness: 92,
    kind: "peer",
    prompt: "Call the companion peer site Marrow Field Notes to gather today's harbor observations, then distill a reusable skill.",
  },
];

let pico = null;
let currentView = "overview";
let activeContextFile = "SOUL.md";
let activeSkillSlug = null;
let chatHistory = [];
let busy = false;
let activeAgentsNow = new Set();
let activitySeries = [18, 22, 20, 29, 34, 31, 42, 46, 40, 54, 62, 58, 70, 74];
let rosterFilter = "";
let chartGeom = null;

const $ = (id) => document.getElementById(id);

/** Read a design token from the active theme so charts always match CSS. */
function cssVar(name, fallback = "#888") {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getSiteBaseUrl() {
  return new URL(".", location.href).href.replace(/\/+$/, "");
}

function isLocalDevHost() {
  return location.hostname === "localhost" || location.hostname === "127.0.0.1";
}

function getPeerDemoPrompt() {
  return isLocalDevHost()
    ? "Call the companion peer site Marrow Field Notes to gather today's harbor observations, then distill a reusable skill."
    : "Call the live Open Agentic Web peer Agent Atlas to discover directory capabilities, then distill a reusable skill.";
}

function getMarrowPeerBaseUrl() {
  return isLocalDevHost() ? "http://localhost:8081" : `${getSiteBaseUrl()}/demo-peer`;
}

function renderMarkdown(md) {
  const escaped = escapeHtml(md);
  const lines = escaped.split(/\r?\n/);
  const out = [];
  let inList = false;

  const formatInline = (text) =>
    text
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  for (const line of lines) {
    if (/^###\s+/.test(line)) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h3>${formatInline(line.replace(/^###\s+/, ""))}</h3>`);
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${formatInline(line.replace(/^[-*]\s+/, ""))}</li>`);
    } else if (!line.trim()) {
      if (inList) { out.push("</ul>"); inList = false; }
    } else {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

function downloadFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ==========================================================================
   Theme (Signal Graphite dark / Mint Paper light) & Sidebar Collapse
   ========================================================================== */
function applyTheme(theme, { persist = true } = {}) {
  const clean = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", clean);
  if (persist) {
    try {
      localStorage.setItem("pico_theme_v1", clean);
    } catch {
      // ignore
    }
  }
  $("btn-theme-toggle").setAttribute("aria-pressed", String(clean === "dark"));
  if (pico) {
    renderDotAreaChart();
    renderAgentMesh();
  }
}

function initTheme() {
  // The inline <head> script already resolved ?theme= / localStorage / OS preference.
  const resolved = document.documentElement.getAttribute("data-theme") || "dark";
  applyTheme(resolved, { persist: false });

  // Follow OS changes until the visitor makes an explicit choice.
  const mq = window.matchMedia?.("(prefers-color-scheme: light)");
  mq?.addEventListener?.("change", (e) => {
    let explicit = null;
    try {
      explicit = localStorage.getItem("pico_theme_v1");
    } catch {
      explicit = null;
    }
    if (!explicit) applyTheme(e.matches ? "light" : "dark", { persist: false });
  });
}

function setNavCollapsed(collapsed) {
  document.documentElement.classList.toggle("nav-collapsed", collapsed);
  const btn = $("btn-collapse-nav");
  btn.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
  btn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
  try {
    localStorage.setItem("pico_nav_collapsed_v1", collapsed ? "1" : "0");
  } catch {
    // ignore
  }
}

/* ==========================================================================
   Navigation
   ========================================================================== */
function switchView(viewId) {
  if (!VIEW_LABELS[viewId]) return;
  currentView = viewId;
  $("view-title").textContent = VIEW_LABELS[viewId];
  $("view-sub").textContent = VIEW_SUBTITLES[viewId] || "";

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewId);
  });
  document.querySelectorAll(".view").forEach((el) => {
    el.classList.toggle("active", el.id === `view-${viewId}`);
  });
  $("sidebar").classList.remove("open");

  if (viewId === "overview") {
    renderOverview();
  } else if (viewId === "memory") {
    renderMemoryView();
  } else if (viewId === "skills") {
    renderSkillsView();
  } else if (viewId === "receipts") {
    renderReceiptsView();
  }
}

/* ==========================================================================
   Dot-Matrix Visualizations
   ========================================================================== */

/**
 * Fill a column-major dot-matrix progress bar. Cells fill column by column so a
 * multi-row bar reads left-to-right, with a dithered tail at the leading edge.
 */
function fillDotMatrix(container, totalCells, ratio, { warnThreshold = 0.86 } = {}) {
  if (!container) return;
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(totalCells * clamped);
  const isWarn = clamped >= warnThreshold;
  const rows = Math.max(1, getComputedStyle(container).gridTemplateRows.split(" ").filter(Boolean).length);
  let html = "";
  for (let i = 0; i < totalCells; i++) {
    let cls = "dm-cell";
    const col = Math.floor(i / rows);
    const row = i % rows;
    if (i < filled) {
      if (isWarn) cls += " warn";
      else if (i >= filled - rows) cls += " tip";
      else cls += " on";
    } else if (filled > 0 && i < filled + rows * 3 && (col + row) % 2 === 0) {
      cls += " mid";
    }
    html += `<span class="${cls}"></span>`;
  }
  container.innerHTML = html;
}

/** Collect filled squares into one path per opacity bucket (keeps the DOM light). */
function squaresToPaths(buckets, fill) {
  return buckets
    .map((cells, i) => {
      if (!cells.length) return "";
      const opacity = (0.28 + (i / (buckets.length - 1)) * 0.72).toFixed(2);
      const d = cells.map(([x, y, s]) => `M${x.toFixed(1)} ${y.toFixed(1)}h${s}v${s}h-${s}z`).join("");
      return `<path d="${d}" fill="${fill}" opacity="${opacity}" />`;
    })
    .join("");
}

/** Dithered dot-matrix area chart with axis labels, glow line, and hover readout. */
function renderDotAreaChart() {
  const svg = $("dot-area-chart");
  const stage = $("chart-stage");
  if (!svg || !stage || !stage.clientWidth) return;

  const W = stage.clientWidth;
  const H = stage.clientHeight;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const accent = cssVar("--chart-accent");
  const lineCol = cssVar("--chart-line");
  const gridCol = cssVar("--chart-grid");
  const labelCol = cssVar("--chart-label");

  const padL = 30;
  const padR = 10;
  const padT = 10;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = 100;
  const n = activitySeries.length;
  const yOf = (v) => padT + (1 - v / maxVal) * plotH;
  const xOf = (i) => padL + (i / (n - 1)) * plotW;
  const sampleAt = (t) => {
    const idx = t * (n - 1);
    const lo = Math.max(0, Math.min(n - 1, Math.floor(idx)));
    const hi = Math.min(n - 1, lo + 1);
    const frac = idx - lo;
    return activitySeries[lo] * (1 - frac) + activitySeries[hi] * frac;
  };

  const parts = [];

  // Dashed horizontal gridlines + y labels
  for (let tick = 0; tick <= maxVal; tick += 20) {
    const y = yOf(tick);
    parts.push(
      `<line x1="${padL}" x2="${W - padR}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${gridCol}" stroke-width="1" stroke-dasharray="2 4" />`,
      `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="${labelCol}">${tick}</text>`
    );
  }

  // X labels (relative run index)
  for (let i = 0; i < n; i++) {
    if (i % 2 !== 1 && i !== n - 1) continue;
    if (i === n - 2) continue;
    const label = i === n - 1 ? "now" : `-${n - 1 - i}`;
    parts.push(
      `<text x="${xOf(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="${labelCol}">${label}</text>`
    );
  }

  // Ordered-dither fill under the curve: dense at the line, sparse toward the floor
  const pitch = 5;
  const size = 3.4;
  const cols = Math.floor(plotW / pitch);
  const rows = Math.floor(plotH / pitch);
  const buckets = [[], [], [], [], []];
  const floor = padT + plotH;
  for (let c = 0; c <= cols; c++) {
    const cx = padL + c * pitch;
    const curveY = yOf(sampleAt((cx - padL) / plotW));
    for (let r = 0; r <= rows; r++) {
      const cy = padT + r * pitch;
      if (cy < curveY + 1) continue;
      const depth = (cy - curveY) / Math.max(1, floor - curveY);
      const density = 1 - Math.pow(depth, 0.85) * 0.9;
      if (density < BAYER_4[r % 4][c % 4]) continue;
      const bucket = Math.min(4, Math.max(0, Math.round((1 - depth) * 4)));
      buckets[bucket].push([cx - size / 2, cy - size / 2, size]);
    }
  }
  parts.push(squaresToPaths(buckets, accent));

  // Glowing polyline on top
  const pts = activitySeries.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
  parts.push(
    `<polyline fill="none" stroke="${accent}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" opacity="0.18" points="${pts}" />`,
    `<polyline fill="none" stroke="${lineCol}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />`
  );

  // Live head marker
  const lx = xOf(n - 1);
  const ly = yOf(activitySeries[n - 1]);
  parts.push(
    `<circle class="chart-pulse" cx="${lx}" cy="${ly}" r="5" fill="${accent}" />`,
    `<circle cx="${lx}" cy="${ly}" r="3.6" fill="${lineCol}" stroke="${accent}" stroke-width="1.5" />`
  );

  // Hover affordances (hidden until pointer moves)
  parts.push(
    `<line id="chart-guide" class="chart-guide" x1="0" x2="0" y1="${padT}" y2="${floor}" visibility="hidden" />`,
    `<circle id="chart-hover-dot" r="4" fill="${lineCol}" stroke="${accent}" stroke-width="2" visibility="hidden" />`
  );

  svg.innerHTML = parts.join("");
  chartGeom = { padL, plotW, n, xOf, yOf };
}

function bindChartHover() {
  const stage = $("chart-stage");
  const tip = $("chart-tip");
  if (!stage || !tip) return;

  const hide = () => {
    tip.classList.remove("show");
    $("chart-guide")?.setAttribute("visibility", "hidden");
    $("chart-hover-dot")?.setAttribute("visibility", "hidden");
  };

  stage.addEventListener("pointermove", (e) => {
    if (!chartGeom) return;
    const rect = stage.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const { padL, plotW, n, xOf, yOf } = chartGeom;
    const idx = Math.max(0, Math.min(n - 1, Math.round(((mx - padL) / plotW) * (n - 1))));
    const x = xOf(idx);
    const v = activitySeries[idx];
    const y = yOf(v);
    const guide = $("chart-guide");
    const dot = $("chart-hover-dot");
    if (guide) {
      guide.setAttribute("x1", x);
      guide.setAttribute("x2", x);
      guide.setAttribute("visibility", "visible");
    }
    if (dot) {
      dot.setAttribute("cx", x);
      dot.setAttribute("cy", y);
      dot.setAttribute("visibility", "visible");
    }
    const label = idx === n - 1 ? "Latest run" : `Run ${idx - (n - 1)}`;
    tip.innerHTML = `<b>${Math.round(v)}</b>${label} · loop ops`;
    tip.style.left = `${Math.max(60, Math.min(rect.width - 60, x))}px`;
    tip.style.top = `${y}px`;
    tip.classList.add("show");
  });
  stage.addEventListener("pointerleave", hide);
}

const MESH_NODES = [
  { id: "pico_orchestrator", fx: 0.42, fy: 0.5, kind: "front", label: "bottom", meta: "front_man · routes every request" },
  { id: "skill_foundry", fx: 0.13, fy: 0.24, kind: "local", label: "top", meta: "Distills agentskills.io SKILL.md" },
  { id: "memory_curator", fx: 0.13, fy: 0.78, kind: "local", label: "bottom", meta: "SOUL · USER · MEMORY + BM25 recall" },
  { id: "peer_scout", fx: 0.66, fy: 0.26, kind: "local", label: "top", meta: "Audits MVP 0.3 peers via CORS" },
  { id: "trajectory_auditor", fx: 0.66, fy: 0.76, kind: "local", label: "bottom", meta: "SHA-256 receipts & JSONL export" },
  { id: "field_notes", fx: 0.91, fy: 0.16, kind: "peer", label: "top", meta: "Companion peer · consent-gated" },
  { id: "agent_atlas", fx: 0.91, fy: 0.5, kind: "peer", label: "bottom", meta: "Public directory · consent-gated" },
  { id: "rayo", fx: 0.91, fy: 0.84, kind: "peer", label: "bottom", meta: "GitHub Pages · consent-gated" },
];

const MESH_EDGES = [
  ["pico_orchestrator", "skill_foundry"],
  ["pico_orchestrator", "memory_curator"],
  ["pico_orchestrator", "peer_scout"],
  ["pico_orchestrator", "trajectory_auditor"],
  ["peer_scout", "field_notes"],
  ["peer_scout", "agent_atlas"],
  ["peer_scout", "rayo"],
];

let meshHoverId = null;

/** Pixel-grid agent mesh: dots glow near agents like a dot-matrix map. */
function renderAgentMesh() {
  const svg = $("mesh-svg");
  const stage = $("mesh-stage");
  if (!svg || !stage || !stage.clientWidth) return;

  const W = stage.clientWidth;
  const H = stage.clientHeight;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  const accent = cssVar("--chart-accent");
  const peerCol = cssVar("--chart-peer");
  const offDot = cssVar("--dot-off");
  const edgeCol = cssVar("--chart-edge");
  const labelCol = cssVar("--ink-2");
  const cardCol = cssVar("--card");

  const padX = 26;
  const padY = 26;
  const nodes = MESH_NODES.map((n) => ({
    ...n,
    x: padX + n.fx * (W - padX * 2),
    y: padY + n.fy * (H - padY * 2),
  }));
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const parts = [];

  // Background pixel grid with heat glow around nodes
  const pitch = 9;
  const radius = 54;
  const offPath = [];
  const glowBuckets = { local: [[], [], [], []], peer: [[], [], [], []] };
  for (let gx = pitch / 2; gx < W; gx += pitch) {
    for (let gy = pitch / 2; gy < H; gy += pitch) {
      let best = Infinity;
      let kind = "local";
      for (const n of nodes) {
        const d = Math.hypot(n.x - gx, n.y - gy) * (n.kind === "front" ? 0.8 : 1);
        if (d < best) {
          best = d;
          kind = n.kind === "peer" ? "peer" : "local";
        }
      }
      if (best < radius) {
        const heat = 1 - best / radius;
        const b = Math.min(3, Math.floor(heat * 4));
        glowBuckets[kind][b].push([gx - 1.6, gy - 1.6, 3.2]);
      } else {
        offPath.push(`M${(gx - 1.2).toFixed(1)} ${(gy - 1.2).toFixed(1)}h2.4v2.4h-2.4z`);
      }
    }
  }
  parts.push(`<path d="${offPath.join("")}" fill="${offDot}" />`);
  for (const [kind, buckets] of Object.entries(glowBuckets)) {
    const col = kind === "peer" ? peerCol : accent;
    buckets.forEach((cells, i) => {
      if (!cells.length) return;
      const d = cells.map(([x, y, s]) => `M${x.toFixed(1)} ${y.toFixed(1)}h${s}v${s}h-${s}z`).join("");
      parts.push(`<path d="${d}" fill="${col}" opacity="${(0.12 + i * 0.13).toFixed(2)}" />`);
    });
  }

  // Curved edges
  for (const [a, b] of MESH_EDGES) {
    const na = byId[a];
    const nb = byId[b];
    const isPeer = nb.kind === "peer";
    const active = activeAgentsNow.has(b) || (isPeer && activeAgentsNow.has("field_notes") && b === "field_notes");
    const mx = (na.x + nb.x) / 2;
    parts.push(
      `<path class="mesh-edge${active ? " active" : ""}" d="M${na.x} ${na.y} C${mx} ${na.y}, ${mx} ${nb.y}, ${nb.x} ${nb.y}" fill="none" stroke="${isPeer ? peerCol : edgeCol}" stroke-width="1.3" ${isPeer && !active ? 'stroke-dasharray="3 4" opacity="0.75"' : ""} />`
    );
  }

  // Square pixel markers
  for (const n of nodes) {
    const col = n.kind === "peer" ? peerCol : accent;
    const s = n.kind === "front" ? 14 : 10;
    const inner = n.kind === "front" ? 6 : 4;
    const isActive = activeAgentsNow.has(n.id);
    const ly = n.label === "top" ? n.y - s / 2 - 9 : n.y + s / 2 + 16;
    parts.push(`
      <g class="mesh-node${isActive ? " active" : ""}" data-node="${n.id}" data-meta="${escapeHtml(n.meta)}" tabindex="0" role="button" aria-label="${n.id}">
        <circle class="halo" cx="${n.x}" cy="${n.y}" r="${s + 6}" fill="${col}" opacity="${isActive ? 0.3 : 0.12}" />
        <rect x="${n.x - s / 2}" y="${n.y - s / 2}" width="${s}" height="${s}" rx="2.5" fill="${cardCol}" stroke="${col}" stroke-width="1.6" />
        <rect x="${n.x - inner / 2}" y="${n.y - inner / 2}" width="${inner}" height="${inner}" rx="1" fill="${col}" />
        <text x="${n.x}" y="${ly}" text-anchor="middle" fill="${labelCol}" font-size="10.5" font-weight="500">${n.id}</text>
      </g>
    `);
  }

  parts.push(`<line id="mesh-connector" stroke-width="1" stroke-dasharray="2 3" opacity="0.9" visibility="hidden" />`);
  svg.innerHTML = parts.join("");

  const tip = $("mesh-tooltip");
  // Obstacles: every node marker plus its label box
  const obstacles = nodes.map((n) => {
    const lw = n.id.length * 6.4;
    const ly = n.label === "top" ? n.y - 26 : n.y - 8;
    return { x: n.x - Math.max(lw / 2, 12), y: ly, w: Math.max(lw, 24), h: 36 };
  });
  const overlap = (a, b) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

  // Callout: grid-search the stage for the nearest spot that clears every node + label,
  // then draw a connector from the node to the card's closest edge.
  const placeTip = (node) => {
    $("mesh-tip-title").textContent = node.id;
    $("mesh-tip-meta").textContent =
      node.kind === "front" ? node.meta : `${node.meta} · click to run`;
    const tipW = tip.offsetWidth || 190;
    const tipH = tip.offsetHeight || 48;
    let best = null;
    for (let x = 4; x <= W - tipW - 4; x += 8) {
      for (let y = 4; y <= H - tipH - 4; y += 6) {
        const r = { x, y, w: tipW, h: tipH };
        const hit = obstacles.reduce((sum, o, i) => sum + overlap(r, o) * (nodes[i].id === node.id ? 12 : 1), 0);
        const cx = Math.max(x, Math.min(node.x, x + tipW));
        const cy = Math.max(y, Math.min(node.y, y + tipH));
        const dist = Math.hypot(cx - node.x, cy - node.y);
        const cost = hit * 40 + dist + (dist < 18 ? 400 : 0);
        if (!best || cost < best.cost) best = { x, y, cx, cy, cost };
      }
    }
    tip.style.left = `${best.x}px`;
    tip.style.top = `${best.y}px`;
    const link = svg.querySelector("#mesh-connector");
    if (link) {
      link.setAttribute("x1", node.x);
      link.setAttribute("y1", node.y);
      link.setAttribute("x2", best.cx);
      link.setAttribute("y2", best.cy);
      link.setAttribute("stroke", node.kind === "peer" ? peerCol : accent);
    }
  };
  const showTip = (node) => {
    placeTip(node);
    tip.classList.add("show");
    svg.querySelector("#mesh-connector")?.setAttribute("visibility", "visible");
  };
  const hideTip = () => {
    meshHoverId = null;
    tip.classList.remove("show");
    svg.querySelector("#mesh-connector")?.setAttribute("visibility", "hidden");
  };
  if (meshHoverId && byId[meshHoverId]) showTip(byId[meshHoverId]);
  else hideTip();

  svg.querySelectorAll(".mesh-node").forEach((el) => {
    const node = byId[el.dataset.node];
    const run = () => {
      if (el.dataset.node === "agent_atlas") {
        switchView("workbench");
        sendChatMessage("Call the live Open Agentic Web peer Agent Atlas to discover directory capabilities, then distill a reusable skill.");
        return;
      }
      const entry = AGENT_ROSTER_META.find((a) => a.id === el.dataset.node);
      if (entry) {
        switchView("workbench");
        sendChatMessage(entry.id === "field_notes" ? getPeerDemoPrompt() : entry.prompt);
      } else {
        switchView("peers");
      }
    };
    el.addEventListener("mouseenter", () => {
      meshHoverId = node.id;
      showTip(node);
    });
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("focus", () => showTip(node));
    el.addEventListener("blur", hideTip);
    el.addEventListener("click", run);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        run();
      }
    });
  });
}

/** Column-major 3-row readiness matrix with a dithered leading edge. */
function renderMiniMatrixHtml(pct, isPeer = false) {
  const cols = 30;
  const rows = 3;
  const filledCols = Math.round((pct / 100) * cols);
  const onCls = isPeer ? "warn" : "on";
  const midCls = isPeer ? "warn-mid" : "mid";
  let html = '<div class="mini-matrix" aria-hidden="true">';
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      let cls = "";
      if (c < filledCols - 2) cls = onCls;
      else if (c < filledCols) cls = (c + r) % 2 === 0 ? onCls : midCls;
      else if (c < filledCols + 2 && (c + r) % 2 === 0) cls = midCls;
      html += `<i class="${cls}"></i>`;
    }
  }
  html += "</div>";
  return html;
}

function renderRosterTable() {
  const tbody = $("roster-tbody");
  if (!tbody) return;
  tbody.innerHTML = "";

  const q = rosterFilter.trim().toLowerCase();
  const rows = AGENT_ROSTER_META.filter(
    (item) => !q || [item.id, item.role, item.boundary, item.kind].some((s) => s.toLowerCase().includes(q))
  );

  if (!rows.length) {
    tbody.innerHTML = `<tr class="roster-empty"><td colspan="6">No agents match "${escapeHtml(rosterFilter)}"</td></tr>`;
    return;
  }

  for (const item of rows) {
    const isActive = activeAgentsNow.has(item.id);
    const isPeer = item.kind === "peer";
    const statusLabel = isActive ? "Running" : isPeer ? "Consent-gated" : "Healthy";
    const statusCls = isActive ? "info" : isPeer ? "warn" : "ok";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div class="agent-cell">
          <span class="agent-avatar ${isPeer ? "peer" : ""}">${item.initials}</span>
          <div>
            <strong>${escapeHtml(item.id)}</strong>
            <small>${isPeer ? "external peer" : "local agent"}</small>
          </div>
        </div>
      </td>
      <td class="td-muted">${escapeHtml(item.role)}</td>
      <td><span class="status-pill-tag wide ${statusCls}"><span class="pill-dot"></span>${statusLabel}</span></td>
      <td>
        <div class="readiness-cell">
          ${renderMiniMatrixHtml(item.readiness, isPeer)}
          <span class="mono-xs">${item.readiness}%</span>
        </div>
      </td>
      <td class="td-dim">${escapeHtml(item.boundary)}</td>
      <td class="td-right"><button type="button" class="btn btn-subtle btn-sm" data-run-agent="${item.id}">Run →</button></td>
    `;
    tr.querySelector("[data-run-agent]").addEventListener("click", () => {
      switchView("workbench");
      sendChatMessage(item.id === "field_notes" ? getPeerDemoPrompt() : item.prompt);
    });
    tbody.append(tr);
  }
}

/* ==========================================================================
   Global State Sync Across Views & Sidebar
   ========================================================================== */
function renderSidebarAndChrome() {
  const memSnap = pico.memory.getSnapshot();
  const skillsIdx = pico.skills.listIndex();
  const llmCfg = pico.llmRouter.getPublicConfig();

  // Sidebar counters
  $("nav-turns-badge").textContent = String(memSnap.totalTurns);
  $("nav-skills-badge").textContent = String(skillsIdx.length);
  $("nav-receipts-badge").textContent = String(pico.ledger.entries.length);
  $("nav-nudge-dot").classList.toggle("due", memSnap.nudgeDue);

  // Sidebar dot-matrix context budget
  const totalChars = memSnap.files.reduce((sum, f) => sum + f.length, 0);
  const totalBudget = memSnap.files.reduce((sum, f) => sum + f.budget, 0);
  const ratio = totalChars / Math.max(1, totalBudget);
  fillDotMatrix($("sidebar-budget-dots"), 52, ratio);
  $("sidebar-budget-chars").textContent = `${totalChars} / ${(totalBudget / 1000).toFixed(1)}K`;
  $("sidebar-nudge-text").textContent = memSnap.nudgeDue
    ? `Nudge DUE`
    : `Nudge ${memSnap.turnsSinceNudge}/${memSnap.nudgeInterval}`;

  // Router card & composer mode
  $("llm-pill-label").textContent = llmCfg.isDemo
    ? "Local Demo"
    : llmCfg.providerLabel.split(" ")[0];
  $("llm-model-sub").textContent = llmCfg.isDemo ? "No key required" : llmCfg.model;
  $("llm-dot-badge").textContent = llmCfg.isDemo ? "PC" : llmCfg.provider.slice(0, 2).toUpperCase();
  $("llm-dot-badge").classList.toggle("live", !llmCfg.isDemo && (!llmCfg.requiresKey || llmCfg.hasKey));
  $("composer-mode-label").textContent = llmCfg.isDemo
    ? "Local Demo Engine"
    : `${llmCfg.providerLabel} (${llmCfg.model})`;
  $("telemetry-router-note").textContent = `Router: ${llmCfg.isDemo ? "Local Demo" : llmCfg.model}`;

  // Peer policy pill
  const closed = pico.engine.peerPolicyMode === "closed";
  $("peer-policy-label").textContent = closed
    ? `Closed Policy (${pico.engine.allowedPeers.size})`
    : "Open Policy";
  $("btn-peer-policy").querySelector(".signal-dot").className = `signal-dot ${closed ? "ok" : "warn"}`;

  // Hero environment chips
  $("env-router").textContent = llmCfg.isDemo ? "Local Demo" : llmCfg.model;
  $("env-policy").textContent = closed ? `Closed · ${pico.engine.allowedPeers.size}` : "Open";
  const receiptCount = pico.ledger.entries.length;
  $("env-chain").textContent = `${receiptCount} receipt${receiptCount === 1 ? "" : "s"}`;
}

function renderOverview() {
  const skillsIdx = pico.skills.listIndex();
  const totalUses = skillsIdx.reduce((sum, s) => sum + (s.usageCount || 0), 0);
  const memSnap = pico.memory.getSnapshot();

  $("kpi-agents").textContent = String(pico.network.tools.length);
  $("kpi-skills").textContent = String(skillsIdx.length);
  $("kpi-skills-uses").textContent = `↑ ${totalUses} uses`;
  $("kpi-receipts").textContent = String(pico.ledger.entries.length);
  $("mesh-peers-count").innerHTML = `${pico.network.tools.length}<span class="dim"> + 3</span>`;
  const ops = 24 + memSnap.totalTurns * 4 + pico.ledger.entries.length;
  $("telemetry-total-ops").innerHTML = `${ops.toLocaleString()}<span class="dim"> ops</span>`;
  $("telemetry-delta").textContent = `↑ ${memSnap.totalTurns} run${memSnap.totalTurns === 1 ? "" : "s"} this session`;
  const closed = pico.engine.peerPolicyMode === "closed";
  $("mesh-policy-note").textContent = closed
    ? `Closed policy · ${pico.engine.allowedPeers.size} allowed`
    : "Open policy · consent per call";
  $("mesh-policy-note").className = `delta ${closed ? "" : "warn"}`;

  renderDotAreaChart();
  renderAgentMesh();
  renderRosterTable();
}

function renderMemoryView() {
  const snap = pico.memory.getSnapshot();
  const content = pico.memory.readFile(activeContextFile);
  const meta = snap.files.find((f) => f.name === activeContextFile);

  $("context-editor").value = content;
  $("context-privacy-note").textContent = meta.privateToBrowser
    ? "Private to browser · never forwarded to peers"
    : "Agent persona · local browser context";
  $("context-budget-text").textContent = `${meta.length} / ${meta.budget} chars`;
  fillDotMatrix($("context-budget-dots"), 3 * 72, meta.length / Math.max(1, meta.budget));

  const nudgeEl = $("nudge-status");
  nudgeEl.textContent = snap.nudgeDue
    ? `Nudge DUE (${snap.turnsSinceNudge}/${snap.nudgeInterval})`
    : `Nudge ${snap.turnsSinceNudge}/${snap.nudgeInterval}`;
  nudgeEl.className = `status-pill-tag ${snap.nudgeDue ? "warn" : "ok"}`;

  $("btn-rollback").disabled = snap.checkpoints.length === 0;

  const cpBox = $("checkpoint-list");
  if (!snap.checkpoints.length) {
    cpBox.innerHTML = `<div class="empty-state">No checkpoints yet. Click <strong>Create checkpoint</strong> or overwrite a context file.</div>`;
  } else {
    cpBox.innerHTML = snap.checkpoints
      .slice(0, 6)
      .map(
        (c) => `
      <div class="checkpoint-item">
        <div class="fts-hit-meta">
          <strong>${escapeHtml(c.label)}</strong>
          <span class="muted">${new Date(c.ts).toLocaleTimeString()}</span>
        </div>
        <div class="mono-xs muted">${escapeHtml(c.id)}</div>
      </div>`
      )
      .join("");
  }
}

function renderSkillsView() {
  const query = $("skill-search").value.trim();
  const items = query ? pico.skills.searchSkills(query, { limit: 20 }) : pico.skills.listIndex();
  const list = $("skills-list");
  list.innerHTML = "";

  if (!items.length) {
    list.innerHTML = `<div class="empty-state">No matching skills found.</div>`;
    return;
  }

  for (const s of items) {
    const card = document.createElement("div");
    card.className = `skill-card ${s.name === activeSkillSlug ? "selected" : ""}`;
    card.innerHTML = `
      <div class="skill-card-head">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="status-pill-tag ok">v${escapeHtml(s.version)} · ${s.usageCount || 0}× used</span>
      </div>
      <p>${escapeHtml(s.description)}</p>
      <div class="tag-row">
        ${(s.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
      </div>
    `;
    card.addEventListener("click", () => openSkillDetail(s.name));
    list.append(card);
  }
}

function openSkillDetail(slug) {
  const skill = pico.skills.loadSkill(slug, { countUse: false });
  if (!skill) return;
  activeSkillSlug = slug;
  $("skill-detail-name").textContent = `${skill.name} / SKILL.md (v${skill.version})`;
  $("skill-md-editor").value = skill.raw;
  $("compiled-network-preview").classList.add("hidden");
  renderSkillsView();
}

function renderReceiptsView() {
  const container = $("receipt-list");
  container.innerHTML = "";
  const entries = [...pico.ledger.entries].reverse();

  if (!entries.length) {
    container.innerHTML = `<div class="empty-state">No receipts yet. Run any workflow in the Workbench or the 7-rule MVP 0.3 check to generate SHA-256 hash-chained receipts.</div>`;
    return;
  }

  for (const entry of entries.slice(0, 50)) {
    const el = document.createElement("div");
    el.className = "receipt-item";
    el.innerHTML = `
      <div class="receipt-head">
        <span>#${entry.seq} · ${escapeHtml(entry.type)}</span>
        <span class="receipt-hash">${entry.hash.slice(0, 16)}...</span>
      </div>
      <div class="mono-xs muted">${new Date(entry.ts).toLocaleTimeString()} · prev:${entry.prevHash.slice(0, 10)}</div>
      <pre class="receipt-payload">${escapeHtml(JSON.stringify(entry.payload, null, 2))}</pre>
    `;
    container.append(el);
  }
}

function syncAll() {
  renderSidebarAndChrome();
  if (currentView === "overview") renderOverview();
  else if (currentView === "memory") renderMemoryView();
  else if (currentView === "skills") renderSkillsView();
  else if (currentView === "receipts") renderReceiptsView();
}

/* ==========================================================================
   Workbench Chat & Runtime Event Stream
   ========================================================================== */
function appendMessage(role, content, meta = {}) {
  const stream = $("chat-stream");
  const div = document.createElement("article");
  div.className = `msg msg-${role}`;

  const label =
    role === "user"
      ? "You"
      : role === "assistant"
        ? "pico_orchestrator"
        : role === "error"
          ? "runtime · fail-closed"
          : "system";
  const avatarGlyph = { user: "Y", assistant: "P", error: "!", system: "i" }[role] || "·";

  const avatar = document.createElement("span");
  avatar.className = "msg-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = avatarGlyph;
  div.append(avatar);

  const content$ = document.createElement("div");
  content$.className = "msg-content";
  div.append(content$);

  const head = document.createElement("div");
  head.className = "msg-head";
  head.innerHTML = `<strong>${escapeHtml(label)}</strong><span class="mono-xs">${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>`;
  content$.append(head);

  const body = document.createElement("div");
  body.className = "msg-body";
  body.innerHTML = role === "user" ? `<p>${escapeHtml(content)}</p>` : renderMarkdown(content);
  content$.append(body);

  if (meta.stats || meta.receiptHash) {
    const footer = document.createElement("div");
    footer.className = "msg-footer";
    const parts = [];
    if (meta.stats) {
      parts.push(`agents: ${meta.stats.agentsInvoked.join(" -> ")}`);
      parts.push(`steps: ${meta.stats.steps}`);
      parts.push(`${meta.stats.durationMs}ms`);
      if (meta.stats.contactedOrigins?.length) {
        parts.push(`peers: ${meta.stats.contactedOrigins.join(", ")}`);
      }
    }
    if (meta.receiptHash) {
      parts.push(`sha256:${meta.receiptHash.slice(0, 14)}`);
    }
    footer.textContent = parts.join("  ·  ");
    content$.append(footer);
  }

  stream.append(div);
  stream.scrollTop = stream.scrollHeight;
}

function handleRuntimeEvent(ev) {
  const dot = $("hop-dot");
  const text = $("hop-text");
  const nodes = $("hop-nodes");

  if (ev.type === "run_started") {
    activeAgentsNow.clear();
    nodes.innerHTML = "";
    dot.className = "signal-dot pulse";
    text.textContent = `Running ${ev.frontMan}...`;
  } else if (ev.type === "agent_active") {
    const key = ev.isPeer ? "field_notes" : ev.agentName;
    activeAgentsNow.add(key);
    text.textContent = ev.isPeer
      ? `Running peer "${ev.networkName}" locally (from ${ev.peerOrigin})`
      : `Delegating -> ${ev.agentName} (depth ${ev.depth})`;
    const chip = document.createElement("span");
    chip.className = "hop-chip";
    chip.textContent = ev.isPeer ? `peer:${ev.networkName}` : ev.agentName;
    nodes.append(chip);
  } else if (ev.type === "tool_call") {
    text.textContent = `${ev.agentName} calling ${ev.tool}()`;
  } else if (ev.type === "run_completed" || ev.type === "run_failed") {
    activeAgentsNow.clear();
    dot.className = ev.type === "run_completed" ? "signal-dot ok" : "signal-dot warn";
    text.textContent =
      ev.type === "run_completed"
        ? `Completed · SHA-256 receipt recorded`
        : `Halted safely: ${ev.error || "error"}`;
    // Append new data point to dot-matrix telemetry chart
    activitySeries.push(Math.min(95, (activitySeries[activitySeries.length - 1] || 50) + 6));
    if (activitySeries.length > 18) activitySeries.shift();
  }
}

async function sendChatMessage(text) {
  const clean = text.trim();
  if (!clean || busy) return;

  busy = true;
  $("btn-send").disabled = true;
  appendMessage("user", clean);
  $("chat-input").value = "";

  try {
    const result = await pico.ask(clean, { history: chatHistory });
    chatHistory.push({ role: "user", content: clean });
    chatHistory.push({ role: "assistant", content: result.text });
    if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);

    appendMessage("assistant", result.text, {
      stats: result.stats,
      receiptHash: result.receiptHash,
    });
  } catch (err) {
    appendMessage("error", `**Execution halted safely:** ${err?.message || String(err)}`);
  } finally {
    busy = false;
    $("btn-send").disabled = false;
    syncAll();
  }
}

/* ==========================================================================
   Native Modals: Consent Card, Irreversible Confirmation, LLM/Otari Settings
   ========================================================================== */
function showConsentDialog(info) {
  return new Promise((resolve) => {
    const dialog = $("dialog-consent");
    $("consent-origin").textContent = info.origin;
    $("consent-network").textContent = `${info.label} (${info.networkName})`;
    $("consent-request").textContent = info.requestPreview || "(empty)";
    $("consent-remember").checked = false;

    const cleanup = () => {
      $("btn-consent-approve").onclick = null;
      $("btn-consent-deny").onclick = null;
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
    };

    $("btn-consent-approve").onclick = () => {
      const rememberOrigin = $("consent-remember").checked;
      cleanup();
      resolve({ approved: true, rememberOrigin });
    };
    $("btn-consent-deny").onclick = () => {
      cleanup();
      resolve({ approved: false, rememberOrigin: false });
    };
    dialog.oncancel = (e) => {
      e.preventDefault();
      cleanup();
      resolve({ approved: false, rememberOrigin: false });
    };
    dialog.showModal();
  });
}

function showIrreversibleConfirmDialog(info) {
  return new Promise((resolve) => {
    const dialog = $("dialog-confirm-action");
    $("confirm-action-details").textContent = [
      `Action:      ${info.action}`,
      `Origin:      ${info.origin}`,
      `Effect:      ${info.effect.toUpperCase()}`,
      `Description: ${info.description}`,
      `Arguments:   ${JSON.stringify(info.arguments, null, 2)}`,
    ].join("\n");

    const cleanup = () => {
      $("btn-action-confirm").onclick = null;
      $("btn-action-cancel").onclick = null;
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
    };

    $("btn-action-confirm").onclick = () => {
      cleanup();
      resolve(true);
    };
    $("btn-action-cancel").onclick = () => {
      cleanup();
      resolve(false);
    };
    dialog.oncancel = (e) => {
      e.preventDefault();
      cleanup();
      resolve(false);
    };
    dialog.showModal();
  });
}

function openLlmModal() {
  const p = pico.llmRouter.profile;
  $("llm-provider").value = p.provider;
  $("llm-base-url").value = p.baseUrl;
  $("llm-model").value = p.model;
  $("llm-api-key").value = p.apiKey || "";
  $("llm-provider-note").textContent = (PROVIDER_PRESETS[p.provider] || PROVIDER_PRESETS.custom).note;
  $("llm-test-status").classList.add("hidden");
  $("dialog-llm").showModal();
}

/* ==========================================================================
   Live Peer Audit & MVP Profile 0.3 §6 7-Check Interop Suite
   ========================================================================== */
async function runPeerAudit(url) {
  const target =
    url === "__SELF__"
      ? getSiteBaseUrl()
      : url === "__MARROW__"
        ? `${getMarrowPeerBaseUrl()}/field_notes`
        : url.trim();
  if (!target) return;
  $("peer-audit-url").value = target;
  const box = $("peer-audit-result");
  box.innerHTML = `<div class="empty-state">Auditing ${escapeHtml(target)}…</div>`;

  const report = await pico.auditPeer(target);
  box.innerHTML = `
    <div class="audit-head">
      <strong>${escapeHtml(report.brand || report.url)}</strong>
      <span class="status-pill-tag ${report.ok ? "ok" : "danger"}">${escapeHtml(report.verdict)} · ${report.score}%</span>
    </div>
    ${(report.checks || [])
      .map(
        (c) => `
      <div class="check-row">
        <span class="check-mark ${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : c.optional ? "○" : "✕"}</span>
        <div>
          <strong>${escapeHtml(c.label)}</strong>
          <div class="muted-sm">${escapeHtml(c.detail)}</div>
        </div>
      </div>`
      )
      .join("")}
  `;
}

async function runMvpInteropSuite() {
  switchView("peers");
  const container = $("interop-results");
  container.innerHTML = `<div class="empty-state">Running all 7 MVP Profile 0.3 §6 checks…</div>`;

  const results = [];

  // 1. Primary 5-agent network & manifest
  const selfAudit = await pico.auditPeer(getSiteBaseUrl());
  results.push({
    name: "1. Multi-Agent Network & Manifest Publication",
    pass: selfAudit.ok && selfAudit.agentCount >= 2,
    detail: `${selfAudit.agentCount} agents published at ${selfAudit.networkUrl}`,
  });

  // 2. Reject invalid network before any model call
  let invalidRejected = false;
  try {
    const bad = parseHocon(`{"tools":[{"name":"a","function":{"description":"x"},"instructions":"y","tools":["missing_agent"]}]}`);
    const check = validateNetwork(bad, { frontMan: "a" });
    invalidRejected = !check.valid && check.errors.some((e) => /missing/i.test(e));
  } catch {
    invalidRejected = true;
  }
  results.push({
    name: "2. Fail-Closed Invalid Network Rejection",
    pass: invalidRejected,
    detail: "Rejected missing internal agent reference before any LLM call.",
  });

  // 3. Cycle detection
  let cycleBlocked = false;
  try {
    const cyclicNet = {
      tools: [
        { name: "alpha", function: { description: "A" }, instructions: "Call beta", tools: ["beta"] },
        { name: "beta", function: { description: "B" }, instructions: "Call alpha", tools: ["alpha"] },
      ],
    };
    const testEngine = new OawEngine({
      manifest: { networks: [{ name: "cyc", front_man: "alpha", hocon: "./cyc.json" }], peer_policy: { mode: "closed" } },
      network: cyclicNet,
      llmRouter: {
        getPublicConfig: () => ({ provider: "test", model: "cycle-probe" }),
        getKnownSecrets: () => [],
        complete: async ({ agentName }) => ({
          content: "",
          tool_calls: [{ id: "c1", type: "function", function: { name: agentName === "alpha" ? "agent_beta" : "agent_alpha", arguments: '{"request":"ping"}' } }],
        }),
      },
      siteActions: null,
      memory: pico.memory,
      skills: pico.skills,
      ledger: pico.ledger,
    });
    await testEngine.run("trigger cycle");
  } catch (err) {
    cycleBlocked = /cycle detected/i.test(err.message);
  }
  results.push({
    name: "3. Composition Cycle Protection",
    pass: cycleBlocked,
    detail: "Halted recursive alpha -> beta -> alpha cycle cleanly.",
  });

  // 4. Execution budget enforcement
  let budgetBlocked = false;
  try {
    const loopEngine = new OawEngine({
      manifest: pico.manifest,
      network: pico.network,
      links: pico.links,
      llmRouter: {
        getPublicConfig: () => ({ provider: "test" }),
        getKnownSecrets: () => [],
        complete: async () => ({
          content: "",
          tool_calls: [{ id: "s", type: "function", function: { name: "website_list_skills_index", arguments: "{}" } }],
        }),
      },
      siteActions: pico.siteActions,
      memory: pico.memory,
      skills: pico.skills,
      ledger: pico.ledger,
    });
    await loopEngine.run("budget test", { budgets: { maxSteps: 2 } });
  } catch (err) {
    budgetBlocked = /budget exceeded/i.test(err.message);
  }
  results.push({
    name: "4. Finite Execution Budget Enforcement",
    pass: budgetBlocked,
    detail: "Stopped immediately when max_steps budget was exceeded.",
  });

  // 5. Denied unlisted origin
  const deniedCheck = pico.engine.checkOriginPolicy("https://unlisted-rogue.example");
  results.push({
    name: "5. Closed Peer Policy Blocks Unlisted Origin",
    pass: !deniedCheck.allowed,
    detail: deniedCheck.reason || "Blocked unlisted origin.",
  });

  // 6. sly_data firewall + key isolation
  const slyResult = filterSlyData(
    { user_email: "alice@example.com", api_key: "sk-secret1234567890", session_id: "s1" },
    {
      direction: "to_downstream",
      destinationId: "http://localhost:8081/field_notes",
      isPeerBoundary: true,
      destinationPolicies: {},
      knownSecrets: ["sk-secret1234567890"],
    }
  );
  results.push({
    name: "6. Zero-Leak sly_data & BYOK Key Firewall",
    pass: slyResult.passedKeys.length === 0 && slyResult.blockedKeys.length === 3,
    detail: `Blocked all ${slyResult.blockedKeys.length}/3 private/credential fields across peer boundary.`,
  });

  // 7. SHA-256 hash chain verification
  const chain = await pico.ledger.verifyChain();
  results.push({
    name: "7. Cryptographic SHA-256 Receipt Integrity",
    pass: chain.valid,
    detail: `Verified ${chain.count} chained entries (head ${String(chain.headHash).slice(0, 12)}).`,
  });

  const passedCount = results.filter((r) => r.pass).length;
  const allPass = passedCount === results.length;
  $("kpi-conformance").innerHTML = `${Math.round((passedCount / results.length) * 100)}<span class="dim">%</span>`;
  $("kpi-conformance-delta").textContent = `${allPass ? "↑ " : "↓ "}${passedCount}/${results.length} rules`;
  $("kpi-conformance-delta").className = `delta ${allPass ? "" : "danger"}`;

  container.innerHTML = results
    .map(
      (r) => `
      <div class="check-row">
        <span class="check-mark ${r.pass ? "pass" : "fail"}">${r.pass ? "✓" : "✕"}</span>
        <div>
          <strong>${escapeHtml(r.name)}</strong>
          <div class="muted-sm">${escapeHtml(r.detail)}</div>
        </div>
      </div>`
    )
    .join("");

  syncAll();
}

/* ==========================================================================
   Event Wiring
   ========================================================================== */
function bindEvents() {
  // Sidebar navigation
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  $("btn-open-nav").addEventListener("click", () => $("sidebar").classList.add("open"));
  $("btn-close-nav").addEventListener("click", () => $("sidebar").classList.remove("open"));
  $("nav-scrim").addEventListener("click", () => $("sidebar").classList.remove("open"));
  $("btn-collapse-nav").addEventListener("click", () => {
    setNavCollapsed(!document.documentElement.classList.contains("nav-collapsed"));
  });

  // "/" or Cmd/Ctrl+K focuses the global ask bar; Escape closes the mobile drawer
  document.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toLowerCase();
    const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
    if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      const target = currentView === "overview" ? $("overview-ask-input") : $("global-command");
      (target.offsetParent ? target : $("chat-input")).focus();
    } else if (e.key === "Escape") {
      $("sidebar").classList.remove("open");
    }
  });

  // Roster filter
  $("roster-search").addEventListener("input", (e) => {
    rosterFilter = e.target.value;
    renderRosterTable();
  });

  // Theme toggle
  $("btn-theme-toggle").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(cur === "dark" ? "light" : "dark");
  });

  // Global command bar: press Enter to send straight to Workbench
  $("global-command").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const q = e.target.value.trim();
      if (!q) return;
      e.target.value = "";
      switchView("workbench");
      sendChatMessage(q);
    }
  });

  // Overview hero command bar & quick CTAs
  const submitOverviewPrompt = () => {
    const q = $("overview-ask-input").value.trim();
    if (!q) return;
    $("overview-ask-input").value = "";
    switchView("workbench");
    sendChatMessage(q);
  };
  $("btn-overview-ask").addEventListener("click", submitOverviewPrompt);
  $("overview-ask-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); submitOverviewPrompt(); }
  });
  document.querySelectorAll("[data-overview-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.overviewPrompt === "__PEER_DEMO__" ? getPeerDemoPrompt() : btn.dataset.overviewPrompt;
      switchView("workbench");
      sendChatMessage(prompt);
    });
  });

  $("btn-launch-workbench").addEventListener("click", () => switchView("workbench"));
  $("btn-run-interop-overview").addEventListener("click", runMvpInteropSuite);
  $("btn-quick-peer-demo").addEventListener("click", () => {
    switchView("workbench");
    sendChatMessage(getPeerDemoPrompt());
  });
  $("btn-quick-distill-demo").addEventListener("click", () => {
    switchView("workbench");
    sendChatMessage(
      "Audit this site's Open Agentic Web manifest and distill a reusable SKILL.md compliance workflow."
    );
  });

  // Peer policy toggle
  $("btn-peer-policy").addEventListener("click", () => {
    const next = pico.engine.peerPolicyMode === "closed" ? "open" : "closed";
    pico.engine.setPeerPolicy(next);
    syncAll();
  });

  // Workbench composer & scenario pills
  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    sendChatMessage($("chat-input").value);
  });
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage($("chat-input").value);
    }
  });
  document.querySelectorAll(".ghost-chip[data-prompt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prompt = btn.dataset.prompt === "__PEER_DEMO__" ? getPeerDemoPrompt() : btn.dataset.prompt;
      sendChatMessage(prompt);
    });
  });
  $("btn-clear-chat").addEventListener("click", () => {
    chatHistory = [];
    $("chat-stream").innerHTML = "";
    appendMessage(
      "system",
      "Conversation cleared. Your browser-local `SOUL.md`, `USER.md`, `MEMORY.md`, `SKILL.md` library, and SHA-256 receipts remain persisted."
    );
  });

  // Memory view
  document.querySelectorAll(".seg-btn[data-file]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeContextFile = btn.dataset.file;
      document.querySelectorAll(".seg-btn[data-file]").forEach((b) => b.classList.toggle("active", b === btn));
      renderMemoryView();
    });
  });

  $("btn-save-context").addEventListener("click", () => {
    try {
      pico.memory.updateFile(activeContextFile, $("context-editor").value, {
        mode: "replace",
        reason: "memory studio edit",
      });
      syncAll();
    } catch (err) {
      alert(err.message);
    }
  });

  $("btn-checkpoint").addEventListener("click", () => {
    pico.memory.createCheckpoint(`Manual snapshot (${new Date().toLocaleTimeString()})`);
    syncAll();
  });

  $("btn-rollback").addEventListener("click", async () => {
    const res = await pico.siteActions.invoke("rollback_checkpoint", {});
    if (res.status === "succeeded") syncAll();
  });

  const runFts = () => {
    const q = $("fts-input").value.trim();
    const box = $("fts-results");
    if (!q) {
      box.innerHTML = `<p class="muted-sm">Enter keywords to score matching memory lines and sessions with BM25.</p>`;
      return;
    }
    const hits = pico.memory.searchFts(q, { limit: 5 });
    if (!hits.length) {
      box.innerHTML = `<p class="muted-sm">No BM25 matches for "${escapeHtml(q)}".</p>`;
      return;
    }
    box.innerHTML = hits
      .map(
        (h) => `
      <div class="fts-hit">
        <div class="fts-hit-meta">
          <strong>${escapeHtml(h.source)}</strong>
          <span class="status-pill-tag ok">BM25 ${h.score}</span>
        </div>
        <div class="muted-sm" style="margin-top:4px">${escapeHtml((h.snippet || h.text).slice(0, 180))}</div>
      </div>`
      )
      .join("");
  };
  $("btn-fts-search").addEventListener("click", runFts);
  $("fts-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runFts(); }
  });

  // Skills Foundry view
  $("skill-search").addEventListener("input", renderSkillsView);
  $("btn-new-skill").addEventListener("click", () => {
    activeSkillSlug = null;
    $("skill-detail-name").textContent = "New SKILL.md (agentskills.io)";
    $("skill-md-editor").value = [
      "---",
      "name: my-custom-web-skill",
      "description: Concise description of when and how an agent should apply this procedure.",
      "version: 1.0.0",
      "tags: [custom, open-agentic-web]",
      "triggers: [custom workflow]",
      "author: visitor",
      "visibility: public",
      "---",
      "",
      "# My Custom Web Skill",
      "",
      "## Steps",
      "1. Verify inputs and peer origin policy before calling any remote endpoint.",
      "2. Report grounded facts and record a SHA-256 receipt.",
    ].join("\n");
    $("compiled-network-preview").classList.add("hidden");
    renderSkillsView();
  });

  $("btn-save-skill-md").addEventListener("click", () => {
    try {
      const res = pico.skills.saveSkill($("skill-md-editor").value);
      activeSkillSlug = res.skill.name;
      openSkillDetail(res.skill.name);
      syncAll();
    } catch (err) {
      alert(`Invalid SKILL.md: ${err.message}`);
    }
  });

  $("btn-download-skill").addEventListener("click", () => {
    const slug = activeSkillSlug || "skill";
    downloadFile(`${slug}.SKILL.md`, $("skill-md-editor").value, "text/markdown;charset=utf-8");
  });

  $("btn-compile-network").addEventListener("click", () => {
    if (!activeSkillSlug) return;
    const net = pico.skills.exportSkillAsNetwork(activeSkillSlug);
    const json = JSON.stringify(net, null, 2);
    const prev = $("compiled-network-preview");
    prev.textContent = json;
    prev.classList.remove("hidden");
    downloadFile(`${activeSkillSlug.replace(/-/g, "_")}.network.json`, json, "application/json;charset=utf-8");
  });

  // Peer Web view
  $("btn-audit-peer").addEventListener("click", () => runPeerAudit($("peer-audit-url").value));
  document.querySelectorAll("[data-audit-url]").forEach((btn) => {
    btn.addEventListener("click", () => runPeerAudit(btn.dataset.auditUrl));
  });
  $("btn-run-interop-pane").addEventListener("click", runMvpInteropSuite);

  const probeBridge = async (bridgeUrl, actionName) => {
    const out = $("bridge-probe-output");
    out.textContent = `Connecting via nsdeploy-actions-v1 to ${bridgeUrl}...`;
    const client = new ActionBridgeClient(bridgeUrl, { timeoutMs: 6000 });
    try {
      const catalog = await client.getCatalog();
      const chosen = catalog.find((a) => a.name === actionName) || catalog[0];
      const execResult = chosen ? await client.execute(chosen.name, {}) : null;
      out.textContent = JSON.stringify({ bridgeUrl, catalog, executed: chosen?.name, result: execResult }, null, 2);
    } catch (err) {
      out.textContent = `Bridge probe failed (fail-closed): ${err.message}\n\nTip: Run \`npm run start:both\` locally to launch Marrow Peer on http://localhost:8081.`;
    } finally {
      client.dispose();
    }
  };
  $("btn-probe-self-bridge").addEventListener("click", () =>
    probeBridge(new URL("./bridge/action-bridge.html", location.href).href, "list_public_skills")
  );
  $("btn-probe-peer-bridge").addEventListener("click", () =>
    probeBridge(`${getMarrowPeerBaseUrl()}/bridge/action-bridge.html`, "get_field_notes")
  );

  $("btn-copy-sdk").addEventListener("click", async () => {
    await navigator.clipboard?.writeText($("sdk-snippet").textContent);
    $("btn-copy-sdk").textContent = "Copied ✓";
    setTimeout(() => ($("btn-copy-sdk").textContent = "Copy"), 1400);
  });

  // Receipts view
  $("btn-verify-chain").addEventListener("click", async () => {
    const res = await pico.ledger.verifyChain();
    $("chain-status").textContent = res.valid
      ? `✓ SHA-256 chain intact (${res.count} entries · head ${String(res.headHash).slice(0, 16)})`
      : `✕ Chain tampered at seq #${res.brokenAtSeq} (${res.reason})`;
  });
  $("btn-export-jsonl").addEventListener("click", () => {
    downloadFile("pico-trajectory-receipts.jsonl", pico.ledger.exportJsonl() || "{}\n", "application/x-ndjson;charset=utf-8");
  });

  // LLM / Mozilla Otari Modal
  $("btn-llm-settings").addEventListener("click", openLlmModal);
  $("btn-open-otari-inline").addEventListener("click", openLlmModal);
  $("btn-close-llm").addEventListener("click", () => $("dialog-llm").close());

  $("llm-provider").addEventListener("change", (e) => {
    const preset = PROVIDER_PRESETS[e.target.value] || PROVIDER_PRESETS.custom;
    $("llm-base-url").value = preset.baseUrl;
    $("llm-model").value = preset.defaultModel;
    $("llm-provider-note").textContent = preset.note;
  });

  $("btn-save-llm").addEventListener("click", () => {
    pico.llmRouter.updateProfile({
      provider: $("llm-provider").value,
      baseUrl: $("llm-base-url").value,
      model: $("llm-model").value,
      apiKey: $("llm-api-key").value,
    });
    syncAll();
    $("dialog-llm").close();
  });

  $("btn-clear-key").addEventListener("click", () => {
    pico.llmRouter.clearStoredCredentials();
    $("llm-api-key").value = "";
    $("llm-provider").value = "local-demo";
    $("llm-base-url").value = PROVIDER_PRESETS["local-demo"].baseUrl;
    $("llm-model").value = PROVIDER_PRESETS["local-demo"].defaultModel;
    $("llm-provider-note").textContent = PROVIDER_PRESETS["local-demo"].note;
    const banner = $("llm-test-status");
    banner.className = "note-box";
    banner.textContent = "Stored credentials wiped from localStorage. Switched back to Local Demo Engine.";
    banner.classList.remove("hidden");
    syncAll();
  });

  $("btn-test-llm").addEventListener("click", async () => {
    pico.llmRouter.updateProfile({
      provider: $("llm-provider").value,
      baseUrl: $("llm-base-url").value,
      model: $("llm-model").value,
      apiKey: $("llm-api-key").value,
    });
    syncAll();
    const banner = $("llm-test-status");
    banner.className = "note-box";
    banner.textContent = "Testing connection...";
    banner.classList.remove("hidden");
    const res = await pico.llmRouter.testConnection();
    banner.className = `note-box ${res.ok ? "" : "err"}`;
    banner.textContent = `${res.ok ? "✓" : "✕"} ${res.message}${res.latencyMs ? ` (${res.latencyMs}ms)` : ""}`;
  });
}

/* ==========================================================================
   Boot
   ========================================================================== */
async function boot() {
  initTheme();
  setNavCollapsed(document.documentElement.classList.contains("nav-collapsed"));
  bindChartHover();

  // Re-render pixel-accurate SVGs whenever their stage resizes (sidebar collapse, window resize)
  if ("ResizeObserver" in window) {
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!pico || currentView !== "overview") return;
        renderDotAreaChart();
        renderAgentMesh();
      });
    });
    ro.observe($("chart-stage"));
    ro.observe($("mesh-stage"));
  }

  try {
    pico = await createPicoHarness({
      manifestUrl: "./agent-manifest.json",
      requestConsent: showConsentDialog,
      confirmAction: showIrreversibleConfirmDialog,
      onEvent: handleRuntimeEvent,
    });

    pico.ledger.subscribe(syncAll);
    pico.memory.subscribe(syncAll);
    pico.skills.subscribe(syncAll);
    pico.llmRouter.subscribe(syncAll);

    bindEvents();

    // Pre-select first skill so Skill Foundry editor is immediately inviting
    const firstSkill = pico.skills.listIndex()[0];
    if (firstSkill) openSkillDetail(firstSkill.name);

    syncAll();

    appendMessage(
      "system",
      [
        "### Pico Workbench Ready",
        "Running `pico_foundry.network.json` locally in your browser (5 Neuro SAN agents + consent-gated peer links).",
        "- Click any scenario pill above to test multi-agent delegation, live peer consent cards, BM25 memory recall, `SKILL.md` distillation, or the runtime-owned rollback confirmation gate.",
        "- Click **Local Demo** in the bottom-left sidebar anytime to connect **Mozilla Otari** (`alibaba/qwen3.8-flash`), OpenRouter, OpenAI, or Local Ollama.",
      ].join("\n")
    );
  } catch (err) {
    appendMessage(
      "error",
      `Failed to boot Pico runtime: ${err?.message || String(err)}. Serve this folder over HTTP (e.g. \`npm run start:both\`).`
    );
  }
}

boot();
