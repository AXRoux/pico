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
    role: "Peer (:8081 Harbor)",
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

const $ = (id) => document.getElementById(id);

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
   Theme Switcher (Botanical Dark Obsidian / Crisp Mint-Alabaster Light)
   ========================================================================== */
function applyTheme(theme) {
  const clean = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", clean);
  try {
    localStorage.setItem("pico_theme_v1", clean);
  } catch {
    // ignore
  }
  $("icon-sun").classList.toggle("hidden", clean === "light");
  $("icon-moon").classList.toggle("hidden", clean === "dark");
  if (pico) {
    renderDotAreaChart();
    renderAgentMesh();
  }
}

function initTheme() {
  let saved = "dark";
  try {
    saved = localStorage.getItem("pico_theme_v1") || "dark";
  } catch {
    saved = "dark";
  }
  applyTheme(saved);
}

/* ==========================================================================
   Navigation
   ========================================================================== */
function switchView(viewId) {
  if (!VIEW_LABELS[viewId]) return;
  currentView = viewId;
  $("view-title").textContent = VIEW_LABELS[viewId];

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
   Dot-Matrix Visualizations (Signature Aesthetic from Reference Designs)
   ========================================================================== */
function fillDotMatrix(container, totalCells, ratio, { warnThreshold = 0.82 } = {}) {
  const filled = Math.max(0, Math.min(totalCells, Math.round(totalCells * ratio)));
  const isWarn = ratio >= warnThreshold;
  let html = "";
  for (let i = 0; i < totalCells; i++) {
    let cls = "dm-cell";
    if (i < filled) {
      if (isWarn) cls += " warn";
      else if (i >= Math.max(0, filled - 2)) cls += " tip";
      else cls += " on";
    } else if (i === filled && ratio > 0) {
      cls += " mid";
    }
    html += `<span class="${cls}"></span>`;
  }
  container.innerHTML = html;
}

/** Render the refined monochrome dot-matrix telemetry chart (with surgical sage active tip). */
function renderDotAreaChart() {
  const svg = $("dot-area-chart");
  if (!svg) return;

  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const lineCol = isLight ? "#1a1c19" : "#e7e8e3";
  const dotFill = isLight ? "#3a3d38" : "#cfd2cc";
  const tipAccent = isLight ? "#357a4c" : "#b9d48b";
  const gridDot = isLight ? "#deded9" : "#232522";

  const W = 540;
  const H = 185;
  const padX = 18;
  const padTop = 20;
  const padBottom = 18;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;

  const maxVal = Math.max(80, ...activitySeries);
  const cols = 46;
  const rows = 13;
  const stepX = plotW / (cols - 1);
  const stepY = plotH / (rows - 1);

  const sampleAt = (t) => {
    const idx = t * (activitySeries.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.min(activitySeries.length - 1, lo + 1);
    const frac = idx - lo;
    return activitySeries[lo] * (1 - frac) + activitySeries[hi] * frac;
  };

  let parts = [];
  const linePts = [];

  for (let c = 0; c < cols; c++) {
    const t = c / (cols - 1);
    const val = sampleAt(t);
    const norm = val / maxVal;
    const x = padX + c * stepX;
    const curveY = padTop + (1 - norm) * plotH;
    linePts.push(`${x.toFixed(1)},${curveY.toFixed(1)}`);
    const isLeadingEdge = c >= cols - 4;

    for (let r = 0; r < rows; r++) {
      const y = padTop + r * stepY;
      if (y >= curveY - 2) {
        const depth = Math.max(0.14, (1 - (y - curveY) / (plotH * 1.05)) * (isLeadingEdge ? 0.85 : 0.42));
        parts.push(
          `<rect x="${(x - 1.7).toFixed(1)}" y="${(y - 1.7).toFixed(1)}" width="3.4" height="3.4" rx="0.9" fill="${isLeadingEdge ? tipAccent : dotFill}" opacity="${depth.toFixed(2)}" />`
        );
      } else {
        parts.push(
          `<rect x="${(x - 1.2).toFixed(1)}" y="${(y - 1.2).toFixed(1)}" width="2.4" height="2.4" rx="0.7" fill="${gridDot}" opacity="0.5" />`
        );
      }
    }
  }

  parts.push(
    `<polyline fill="none" stroke="${lineCol}" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" opacity="0.88" points="${linePts.join(" ")}" />`
  );

  const lastPt = linePts[linePts.length - 1].split(",");
  parts.push(`<circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="6" fill="${tipAccent}" opacity="0.22" />`);
  parts.push(`<circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="3" fill="${tipAccent}" />`);

  svg.innerHTML = parts.join("");
}

/** Render the restrained monochrome spatial agent mesh. */
function renderAgentMesh() {
  const svg = $("mesh-svg");
  if (!svg) return;

  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  const nodeInk = isLight ? "#181917" : "#eceee9";
  const frontSignal = isLight ? "#357a4c" : "#b9d48b";
  const warn = isLight ? "#a66d1f" : "#d8a25e";
  const bgDot = isLight ? "#dfdfda" : "#242623";
  const lineCol = isLight ? "#c6c8c2" : "#343733";
  const labelCol = isLight ? "#3b3e39" : "#b8bbb5";

  const nodes = [
    { id: "pico_orchestrator", x: 245, y: 82, r: 8, kind: "front", meta: "front_man · click any node to run" },
    { id: "skill_foundry", x: 105, y: 42, r: 5.8, kind: "local", meta: "distills & refines agentskills.io SKILL.md" },
    { id: "memory_curator", x: 105, y: 112, r: 5.8, kind: "local", meta: "SOUL/USER/MEMORY & BM25 cross-session recall" },
    { id: "peer_scout", x: 374, y: 46, r: 5.8, kind: "local", meta: "audits MVP 0.3 peers & delegates queries" },
    { id: "trajectory_auditor", x: 374, y: 120, r: 5.8, kind: "local", meta: "SHA-256 receipt verifier & JSONL export" },
    { id: "field_notes", x: 480, y: 46, r: 5.5, kind: "peer", meta: "Origin :8081 · consent-gated peer network" },
    { id: "agent_atlas", x: 480, y: 112, r: 5.2, kind: "peer", meta: "Public directory · consent-gated peer" },
  ];

  const edges = [
    ["pico_orchestrator", "skill_foundry"],
    ["pico_orchestrator", "memory_curator"],
    ["pico_orchestrator", "peer_scout"],
    ["pico_orchestrator", "trajectory_auditor"],
    ["peer_scout", "field_notes"],
    ["peer_scout", "agent_atlas"],
  ];

  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const parts = [];

  for (let gx = 20; gx <= 520; gx += 18) {
    for (let gy = 16; gy <= 168; gy += 16) {
      parts.push(`<circle cx="${gx}" cy="${gy}" r="1.15" fill="${bgDot}" opacity="0.65" />`);
    }
  }

  for (const [a, b] of edges) {
    const na = byId[a];
    const nb = byId[b];
    const isPeerEdge = nb.kind === "peer";
    parts.push(
      `<line x1="${na.x}" y1="${na.y}" x2="${nb.x}" y2="${nb.y}" stroke="${isPeerEdge ? warn : lineCol}" stroke-width="${isPeerEdge ? 1.2 : 1.4}" ${isPeerEdge ? 'stroke-dasharray="4 4"' : ""} opacity="${isPeerEdge ? 0.65 : 0.9}" />`
    );
  }

  for (const n of nodes) {
    const col = n.kind === "peer" ? warn : n.kind === "front" ? frontSignal : nodeInk;
    const isActive = activeAgentsNow.has(n.id);
    parts.push(`
      <g class="mesh-node" data-node="${n.id}" data-meta="${escapeHtml(n.meta)}" style="cursor:pointer">
        <circle cx="${n.x}" cy="${n.y}" r="${n.r + (isActive ? 10 : 6)}" fill="${col}" opacity="${isActive ? 0.24 : 0.11}" />
        <circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="${col}" />
        <text x="${n.x}" y="${n.y - n.r - 7}" text-anchor="middle" fill="${labelCol}" font-family="JetBrains Mono, monospace" font-size="10" font-weight="500">${n.id}</text>
      </g>
    `);
  }

  svg.innerHTML = parts.join("");

  svg.querySelectorAll(".mesh-node").forEach((el) => {
    el.addEventListener("mouseenter", () => {
      $("mesh-tip-title").textContent = el.dataset.node;
      $("mesh-tip-meta").textContent = el.dataset.meta;
    });
    el.addEventListener("click", () => {
      const entry = AGENT_ROSTER_META.find((a) => a.id === el.dataset.node);
      if (entry) {
        switchView("workbench");
        sendChatMessage(entry.prompt);
      } else {
        switchView("peers");
      }
    });
  });
}

function renderMiniMatrixHtml(pct, isPeer = false) {
  const total = 48;
  const filled = Math.round((pct / 100) * total);
  let html = '<div class="mini-matrix">';
  for (let i = 0; i < total; i++) {
    let cls = "";
    if (i < filled) {
      if (isPeer) cls = i >= filled - 4 ? "warn" : "on";
      else cls = i >= filled - 4 ? "tip" : "on";
    }
    html += `<i class="${cls}"></i>`;
  }
  html += "</div>";
  return html;
}

function renderRosterTable() {
  const tbody = $("roster-tbody");
  if (!tbody) return;
  tbody.innerHTML = "";

  for (const item of AGENT_ROSTER_META) {
    const isActive = activeAgentsNow.has(item.id);
    const statusLabel = isActive
      ? "Running"
      : item.kind === "peer"
        ? "Consent-Gated"
        : "Healthy";
    const statusCls = isActive ? "info" : item.kind === "peer" ? "warn" : "ok";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <div class="agent-cell">
          <span class="agent-badge-icon ${item.kind === "peer" ? "peer" : ""}">${item.initials}</span>
          <strong>${escapeHtml(item.id)}</strong>
        </div>
      </td>
      <td class="muted">${escapeHtml(item.role)}</td>
      <td><span class="status-pill-tag ${statusCls}">${statusLabel}</span></td>
      <td>
        <div class="readiness-cell">
          ${renderMiniMatrixHtml(item.readiness, item.kind === "peer")}
          <span class="mono-xs muted">${item.readiness}%</span>
        </div>
      </td>
      <td><span class="mono-xs muted">${escapeHtml(item.boundary)}</span></td>
      <td><button type="button" class="btn btn-subtle btn-sm" data-run-agent="${item.id}">Run →</button></td>
    `;
    tr.querySelector("[data-run-agent]").addEventListener("click", () => {
      switchView("workbench");
      sendChatMessage(item.prompt);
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
  fillDotMatrix($("sidebar-budget-dots"), 44, ratio);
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
  $("peer-policy-label").textContent =
    pico.engine.peerPolicyMode === "closed"
      ? `Closed Policy (${pico.engine.allowedPeers.size})`
      : "Open Policy";
}

function renderOverview() {
  const skillsIdx = pico.skills.listIndex();
  const totalUses = skillsIdx.reduce((sum, s) => sum + (s.usageCount || 0), 0);
  const memSnap = pico.memory.getSnapshot();

  $("kpi-agents").textContent = String(pico.network.tools.length);
  $("kpi-skills").textContent = String(skillsIdx.length);
  $("kpi-skills-uses").textContent = `${totalUses} uses`;
  $("kpi-receipts").textContent = String(pico.ledger.entries.length);
  $("telemetry-total-ops").textContent = String(
    24 + memSnap.totalTurns * 4 + pico.ledger.entries.length
  );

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
  fillDotMatrix($("context-budget-dots"), 40, meta.length / Math.max(1, meta.budget));

  const nudgeEl = $("nudge-status");
  nudgeEl.textContent = snap.nudgeDue
    ? `Nudge DUE (${snap.turnsSinceNudge}/${snap.nudgeInterval})`
    : `Nudge ${snap.turnsSinceNudge}/${snap.nudgeInterval}`;
  nudgeEl.className = `status-pill-tag ${snap.nudgeDue ? "warn" : "ok"}`;

  $("btn-rollback").disabled = snap.checkpoints.length === 0;

  const cpBox = $("checkpoint-list");
  if (!snap.checkpoints.length) {
    cpBox.innerHTML = `<p class="muted-sm">No checkpoints created yet. Click Create Checkpoint or overwrite a context file.</p>`;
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
    list.innerHTML = `<p class="muted-sm">No matching skills found.</p>`;
    return;
  }

  for (const s of items) {
    const card = document.createElement("div");
    card.className = `skill-card ${s.name === activeSkillSlug ? "selected" : ""}`;
    card.innerHTML = `
      <div class="skill-card-head">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="status-pill-tag ok">v${escapeHtml(s.version)} · ${s.usageCount || 0}×</span>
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
    container.innerHTML = `<p class="muted-sm">Run any workflow in Workbench or click Verify 7 Rules to generate SHA-256 hash-chained receipts.</p>`;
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
      ? "Visitor"
      : role === "assistant"
        ? "Pico · pico_orchestrator"
        : role === "error"
          ? "Runtime Fail-Closed"
          : "System";

  const head = document.createElement("div");
  head.className = "msg-head";
  head.innerHTML = `<strong>${escapeHtml(label)}</strong><span class="mono-xs">${new Date().toLocaleTimeString()}</span>`;
  div.append(head);

  const body = document.createElement("div");
  body.className = "msg-body";
  body.innerHTML = role === "user" ? `<p>${escapeHtml(content)}</p>` : renderMarkdown(content);
  div.append(body);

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
    div.append(footer);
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
  const target = url === "__SELF__" ? getSiteBaseUrl() : url.trim();
  if (!target) return;
  $("peer-audit-url").value = target;
  const box = $("peer-audit-result");
  box.innerHTML = `<p class="muted-sm">Auditing ${escapeHtml(target)}...</p>`;

  const report = await pico.auditPeer(target);
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin:4px 0;">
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
  container.innerHTML = `<p class="muted-sm">Running all 7 MVP Profile 0.3 §6 checks...</p>`;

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
  $("kpi-conformance").textContent = `${Math.round((passedCount / results.length) * 100)}%`;
  $("kpi-conformance-delta").textContent = `${passedCount}/${results.length} rules`;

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
      switchView("workbench");
      sendChatMessage(btn.dataset.overviewPrompt);
    });
  });

  $("btn-launch-workbench").addEventListener("click", () => switchView("workbench"));
  $("btn-run-interop-overview").addEventListener("click", runMvpInteropSuite);
  $("btn-quick-peer-demo").addEventListener("click", () => {
    switchView("workbench");
    sendChatMessage(
      "Call the companion peer site Marrow Field Notes to gather today's harbor observations, then distill a reusable skill."
    );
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
    btn.addEventListener("click", () => sendChatMessage(btn.dataset.prompt));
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
    probeBridge("http://localhost:8081/bridge/action-bridge.html", "get_field_notes")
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
