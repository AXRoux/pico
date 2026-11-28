/**
 * app.js
 *
 * Interactive browser controller for Pico — Self-Improving Browser Agent & Skill Foundry.
 * Connects the Open Agentic Web MVP Profile 0.3 runtime (`runtime/sdk.js`) to the DOM,
 * rendering live multi-agent topology, Hermes context files, BM25 FTS recall, SKILL.md
 * foundry, SHA-256 receipts, peer auditor, Action Bridge probe, and MVP 0.3 interop tests.
 */

import { createPicoHarness, OawEngine } from "./runtime/sdk.js";
import { PROVIDER_PRESETS } from "./runtime/llm-router.js";
import { ActionBridgeClient } from "./runtime/peer-bridge.js";
import { parseHocon, validateNetwork } from "./runtime/hocon-parser.js";
import { filterSlyData } from "./runtime/sly-firewall.js";

let pico = null;
let activeContextFile = "SOUL.md";
let activeSkillSlug = null;
let chatHistory = [];
let busy = false;

const $ = (id) => document.getElementById(id);

/** Escape HTML safely before rendering Markdown fragments. */
function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Minimal safe Markdown renderer (headings, bold, inline code, bullet lists, paragraphs). */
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

/** Trigger a client-side file download. */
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

/** Show interactive MVP Profile 0.3 Peer Consent Card modal. */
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

/** Show runtime-owned Irreversible Action confirmation modal. */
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

/** Highlight active/finished agent nodes in the left topology graph. */
function handleRuntimeEvent(ev) {
  const activity = $("live-activity");
  const actText = $("live-activity-text");

  if (ev.type === "run_started") {
    document.querySelectorAll("#agent-topology .node").forEach((el) => {
      el.classList.remove("active", "done");
    });
    activity.classList.remove("hidden");
    actText.textContent = `Running front agent: ${ev.frontMan}…`;
  } else if (ev.type === "agent_active") {
    const selector = ev.isPeer
      ? `#agent-topology .node[data-agent="peer"]`
      : `#agent-topology .node[data-agent="${ev.agentName}"]`;
    const node = document.querySelector(selector);
    if (node) node.classList.add("active");
    actText.textContent = ev.isPeer
      ? `Running peer network "${ev.networkName}" locally (from ${ev.peerOrigin})…`
      : `Agent active: ${ev.agentName} (depth ${ev.depth})…`;
  } else if (ev.type === "tool_call") {
    actText.textContent = `${ev.agentName} → ${ev.tool}()`;
  } else if (ev.type === "agent_finished") {
    const selector = ev.isPeer
      ? `#agent-topology .node[data-agent="peer"]`
      : `#agent-topology .node[data-agent="${ev.agentName}"]`;
    const node = document.querySelector(selector);
    if (node) {
      node.classList.remove("active");
      node.classList.add("done");
    }
  } else if (ev.type === "run_completed" || ev.type === "run_failed") {
    activity.classList.add("hidden");
    document.querySelectorAll("#agent-topology .node.active").forEach((el) => {
      el.classList.remove("active");
    });
  }
}

/** Append a message bubble to the workbench chat stream. */
function appendMessage(role, content, meta = {}) {
  const stream = $("chat-stream");
  const div = document.createElement("article");
  div.className = `msg msg-${role}`;

  const headerLabel =
    role === "user"
      ? "Visitor"
      : role === "assistant"
        ? "Pico · pico_orchestrator"
        : role === "error"
          ? "Runtime Error (Fail-Closed)"
          : "Pico Workspace";

  const head = document.createElement("div");
  head.className = "msg-head";
  head.innerHTML = `<strong>${escapeHtml(headerLabel)}</strong><span>${new Date().toLocaleTimeString()}</span>`;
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
      parts.push(`agents: ${meta.stats.agentsInvoked.join(" → ")}`);
      parts.push(`steps: ${meta.stats.steps}`);
      parts.push(`${meta.stats.durationMs}ms`);
      if (meta.stats.contactedOrigins?.length) {
        parts.push(`peers: ${meta.stats.contactedOrigins.join(", ")}`);
      }
    }
    if (meta.receiptHash) {
      parts.push(`sha256:${meta.receiptHash.slice(0, 12)}…`);
    }
    footer.textContent = parts.join("  ·  ");
    div.append(footer);
  }

  stream.append(div);
  stream.scrollTop = stream.scrollHeight;
}

/** Render the active Hermes context file (SOUL.md / USER.md / MEMORY.md) & nudge meter. */
function renderContextPanel() {
  const snap = pico.memory.getSnapshot();
  const content = pico.memory.readFile(activeContextFile);
  const meta = snap.files.find((f) => f.name === activeContextFile);

  $("context-editor").value = content;
  $("context-privacy-note").textContent = meta.privateToBrowser
    ? "Private to browser · never sent to peers"
    : "Agent persona · local browser context";
  $("context-budget-text").textContent = `${meta.length} / ${meta.budget} chars`;
  const bar = $("context-budget-bar");
  bar.style.width = `${meta.utilizationPct}%`;
  bar.classList.toggle("high", meta.utilizationPct > 80);

  const nudgeEl = $("nudge-status");
  nudgeEl.textContent = snap.nudgeDue
    ? `Nudge DUE (${snap.turnsSinceNudge}/${snap.nudgeInterval})`
    : `Nudge ${snap.turnsSinceNudge}/${snap.nudgeInterval}`;
  nudgeEl.classList.toggle("due", snap.nudgeDue);

  $("btn-rollback").disabled = snap.checkpoints.length === 0;
  $("btn-rollback").title = snap.checkpoints.length
    ? `Rollback to latest checkpoint: "${snap.checkpoints[0].label}"`
    : "No checkpoints saved yet";
}

/** Render the progressive-disclosure SKILL.md list. */
function renderSkillsPanel() {
  const query = $("skill-search").value.trim();
  const items = query ? pico.skills.searchSkills(query, { limit: 20 }) : pico.skills.listIndex();
  const list = $("skills-list");
  list.innerHTML = "";

  if (!items.length) {
    list.innerHTML = `<p class="muted-xs">No matching skills found.</p>`;
    return;
  }

  for (const s of items) {
    const card = document.createElement("div");
    card.className = "skill-card";
    card.innerHTML = `
      <div class="skill-card-head">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="badge badge-spec">v${escapeHtml(s.version)} · ${s.usageCount || 0}×</span>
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
  $("skill-detail-name").textContent = `${skill.name}/SKILL.md (v${skill.version})`;
  $("skill-md-editor").value = skill.raw;
  $("compiled-network-preview").classList.add("hidden");
  $("skill-detail").classList.remove("hidden");
}

/** Render the SHA-256 hash-chained receipt list. */
function renderReceiptsPanel() {
  const container = $("receipt-list");
  container.innerHTML = "";
  const entries = [...pico.ledger.entries].reverse();

  if (!entries.length) {
    container.innerHTML = `<p class="muted-xs">Run any prompt or verification check to generate SHA-256 chained receipts.</p>`;
    return;
  }

  for (const entry of entries.slice(0, 40)) {
    const el = document.createElement("div");
    el.className = "receipt-item";
    el.innerHTML = `
      <div class="receipt-head">
        <span>#${entry.seq} · ${escapeHtml(entry.type)}</span>
        <span class="receipt-hash">${entry.hash.slice(0, 12)}…</span>
      </div>
      <div class="muted-xs">${new Date(entry.ts).toLocaleTimeString()} · prev:${entry.prevHash.slice(0, 8)}</div>
      <pre class="receipt-payload">${escapeHtml(JSON.stringify(entry.payload, null, 2))}</pre>
    `;
    container.append(el);
  }
}

/** Render LLM Router & Peer Policy pills in topbar. */
function renderStatusPills() {
  const cfg = pico.llmRouter.getPublicConfig();
  $("llm-pill-label").textContent = cfg.isDemo
    ? "Local Demo Engine (No Key)"
    : `${cfg.providerLabel.split(" ")[0]} · ${cfg.model}`;
  $("llm-dot").classList.toggle("live", !cfg.isDemo && (!cfg.requiresKey || cfg.hasKey));
  $("composer-mode-label").textContent = cfg.isDemo
    ? "Local Demo Engine"
    : `${cfg.providerLabel} (${cfg.model})`;

  $("peer-policy-label").textContent = `${
    pico.engine.peerPolicyMode === "closed" ? "Closed" : "Open"
  } · ${pico.engine.allowedPeers.size} peers`;
}

/** Populate & open LLM/BYOK modal. */
function openLlmModal() {
  const p = pico.llmRouter.profile;
  $("llm-provider").value = p.provider;
  $("llm-base-url").value = p.baseUrl;
  $("llm-model").value = p.model;
  $("llm-api-key").value = p.apiKey || "";
  updateProviderNote(p.provider);
  $("llm-test-status").classList.add("hidden");
  $("dialog-llm").showModal();
}

function updateProviderNote(providerId) {
  const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.custom;
  $("llm-provider-note").textContent = preset.note;
}

/** Resolve this site's base URL cleanly on both root domains and subpath hosts (e.g. GitHub Pages). */
function getSiteBaseUrl() {
  return new URL(".", location.href).href.replace(/\/+$/, "");
}

/** Run live peer audit in Peer Web tab. */
async function runPeerAudit(url) {
  const target = url === "__SELF__" ? getSiteBaseUrl() : url.trim();
  if (!target) return;
  $("peer-audit-url").value = target;
  const box = $("peer-audit-result");
  box.innerHTML = `<p class="muted-xs">Fetching and validating ${escapeHtml(target)}…</p>`;

  const report = await pico.auditPeer(target);
  const verdictClass = report.ok ? "badge-ok" : "badge-danger";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin:6px 0;">
      <strong>${escapeHtml(report.brand || report.url)}</strong>
      <span class="badge ${verdictClass}">${escapeHtml(report.verdict)} (${report.score}%)</span>
    </div>
    <div class="interop-list">
      ${(report.checks || [])
        .map(
          (c) => `
        <div class="check-row">
          <span class="check-icon ${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : c.optional ? "○" : "✕"}</span>
          <div>
            <strong>${escapeHtml(c.label)}</strong>
            <div class="muted-xs">${escapeHtml(c.detail)}</div>
          </div>
        </div>`
        )
        .join("")}
    </div>
  `;
}

/** Switch right inspector tab. */
function switchInspectorTab(tabName) {
  document.querySelectorAll(".insp-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".insp-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.id === `pane-${tabName}`);
  });
}

/**
 * Execute all 7 MVP Profile 0.3 §6 Interoperability Checks live in the visitor's browser!
 */
async function runMvpInteropSuite() {
  switchInspectorTab("peers");
  const container = $("interop-results");
  container.innerHTML = `<p class="muted-xs">Running 7 MVP Profile 0.3 interoperability checks…</p>`;

  const results = [];

  // 1. Primary 5-agent HOCON/JSON network + manifest conformance
  const selfAudit = await pico.auditPeer(getSiteBaseUrl());
  results.push({
    name: "1. Multi-Agent Network & Manifest Publication",
    pass: selfAudit.ok && selfAudit.agentCount >= 2,
    detail: `${selfAudit.agentCount} agents published at ${selfAudit.networkUrl}`,
  });

  // 2. Reject invalid / malformed network before any model call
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

  // 3. Cycle detection (A -> B -> A blocked while repeated non-nested calls allowed)
  let cycleBlocked = false;
  try {
    const cyclicNet = {
      tools: [
        { name: "alpha", function: { description: "A" }, instructions: "Call beta", tools: ["beta"] },
        { name: "beta", function: { description: "B" }, instructions: "Call alpha", tools: ["alpha"] },
      ],
    };
    const stubRouter = {
      getPublicConfig: () => ({ provider: "test", model: "cycle-probe" }),
      getKnownSecrets: () => [],
      complete: async ({ agentName }) => ({
        content: "",
        tool_calls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: agentName === "alpha" ? "agent_beta" : "agent_alpha",
              arguments: JSON.stringify({ request: "ping" }),
            },
          },
        ],
      }),
    };
    const testEngine = new OawEngine({
      manifest: { networks: [{ name: "cyc", front_man: "alpha", hocon: "./cyc.json" }], peer_policy: { mode: "closed" } },
      network: cyclicNet,
      llmRouter: stubRouter,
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
    detail: "Detected and halted recursive alpha → beta → alpha cycle cleanly.",
  });

  // 4. Over-budget step execution halt
  let budgetBlocked = false;
  try {
    const res = await pico.engine.run("Audit manifest", { budgets: { maxSteps: 1 } });
    // If it needed > 1 step it should have thrown; test with an explicit 2-step loop
    if (res.ok) {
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
    }
  } catch (err) {
    budgetBlocked = /budget exceeded/i.test(err.message);
  }
  results.push({
    name: "4. Finite Execution Budget Enforcement",
    pass: budgetBlocked,
    detail: "Halted execution immediately when max_steps budget was exceeded.",
  });

  // 5. Denied origin blocked under closed peer_policy
  const deniedCheck = pico.engine.checkOriginPolicy("https://unlisted-rogue.example");
  results.push({
    name: "5. Closed Peer Policy Blocks Unlisted Origin",
    pass: !deniedCheck.allowed,
    detail: deniedCheck.reason || "Blocked unlisted origin.",
  });

  // 6. Private context (`sly_data`) deny-by-default across peer boundary + secret scrubbing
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

  // 7. SHA-256 Hash-Chained Audit Ledger Verification
  const chain = await pico.ledger.verifyChain();
  results.push({
    name: "7. Cryptographic SHA-256 Receipt Integrity",
    pass: chain.valid,
    detail: `Verified ${chain.count} chained entries (head ${String(chain.headHash).slice(0, 12)}…).`,
  });

  container.innerHTML = results
    .map(
      (r) => `
      <div class="check-row">
        <span class="check-icon ${r.pass ? "pass" : "fail"}">${r.pass ? "✓" : "✕"}</span>
        <div>
          <strong>${escapeHtml(r.name)}</strong>
          <div class="muted-xs">${escapeHtml(r.detail)}</div>
        </div>
      </div>`
    )
    .join("");

  renderReceiptsPanel();
}

/** Submit a visitor message to Pico's multi-agent engine. */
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
    renderContextPanel();
    renderSkillsPanel();
    renderReceiptsPanel();
  }
}

/** Wire all UI event handlers after runtime boot. */
function bindEvents() {
  // Context file tabs
  document.querySelectorAll(".file-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      activeContextFile = tab.dataset.file;
      document.querySelectorAll(".file-tab").forEach((t) => {
        t.classList.toggle("active", t === tab);
        t.setAttribute("aria-selected", String(t === tab));
      });
      renderContextPanel();
    });
  });

  $("btn-save-context").addEventListener("click", () => {
    try {
      pico.memory.updateFile(activeContextFile, $("context-editor").value, {
        mode: "replace",
        reason: "studio editor",
      });
      renderContextPanel();
      appendMessage("system", `Saved \`${activeContextFile}\` locally in browser storage (auto-checkpoint created).`);
    } catch (err) {
      appendMessage("error", err.message);
    }
  });

  $("btn-checkpoint").addEventListener("click", () => {
    const cp = pico.memory.createCheckpoint(`Manual snapshot (${new Date().toLocaleTimeString()})`);
    renderContextPanel();
    appendMessage("system", `Created checkpoint \`${cp.id}\` of SOUL.md, USER.md, and MEMORY.md.`);
  });

  $("btn-rollback").addEventListener("click", async () => {
    const res = await pico.siteActions.invoke("rollback_checkpoint", {});
    if (res.status === "succeeded") {
      renderContextPanel();
      appendMessage("system", `Restored context files to checkpoint \`${res.result.restoredCheckpointId}\` (${res.result.label}).`);
    } else if (res.status === "cancelled") {
      appendMessage("system", `Rollback cancelled by visitor — nothing changed.`);
    } else {
      appendMessage("error", res.error || "Rollback failed.");
    }
  });

  // BM25 Cross-Session Search
  const runFts = () => {
    const q = $("fts-input").value.trim();
    const box = $("fts-results");
    if (!q) { box.innerHTML = ""; return; }
    const hits = pico.memory.searchFts(q, { limit: 4 });
    if (!hits.length) {
      box.innerHTML = `<p class="muted-xs">No BM25 matches for "${escapeHtml(q)}".</p>`;
      return;
    }
    box.innerHTML = hits
      .map(
        (h) => `
        <div class="fts-hit">
          <div class="fts-hit-meta"><span>${escapeHtml(h.source)}</span><span>BM25 ${h.score}</span></div>
          <div>${escapeHtml((h.snippet || h.text).slice(0, 140))}</div>
        </div>`
      )
      .join("");
  };
  $("btn-fts-search").addEventListener("click", runFts);
  $("fts-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runFts(); }
  });

  // Chat composer & quick prompts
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

  document.querySelectorAll(".quick-prompts .chip").forEach((chip) => {
    chip.addEventListener("click", () => sendChatMessage(chip.dataset.prompt));
  });

  $("btn-clear-chat").addEventListener("click", () => {
    chatHistory = [];
    $("chat-stream").innerHTML = "";
    appendMessage(
      "system",
      "Chat cleared. Your browser-local `SOUL.md`, `USER.md`, `MEMORY.md`, `SKILL.md` library, and SHA-256 receipts remain persisted."
    );
  });

  // Right inspector tabs
  document.querySelectorAll(".insp-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchInspectorTab(btn.dataset.tab));
  });

  // Skills Foundry
  $("skill-search").addEventListener("input", renderSkillsPanel);
  $("btn-close-skill").addEventListener("click", () => {
    $("skill-detail").classList.add("hidden");
    activeSkillSlug = null;
  });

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
    $("skill-detail").classList.remove("hidden");
  });

  $("btn-save-skill-md").addEventListener("click", () => {
    try {
      const res = pico.skills.saveSkill($("skill-md-editor").value);
      activeSkillSlug = res.skill.name;
      renderSkillsPanel();
      openSkillDetail(res.skill.name);
      appendMessage("system", `Skill \`${res.skill.name}\` v${res.skill.version} ${res.action} in browser Skill Foundry.`);
    } catch (err) {
      appendMessage("error", `Invalid SKILL.md: ${err.message}`);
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

  // Receipts & JSONL
  $("btn-verify-chain").addEventListener("click", async () => {
    const res = await pico.ledger.verifyChain();
    const banner = $("chain-status");
    banner.className = `status-banner ${res.valid ? "ok" : "err"}`;
    banner.textContent = res.valid
      ? `✓ SHA-256 chain valid (${res.count} entries · head ${String(res.headHash).slice(0, 16)}…)`
      : `✕ Chain tampered at seq #${res.brokenAtSeq} (${res.reason})`;
  });

  $("btn-export-jsonl").addEventListener("click", () => {
    const jsonl = pico.ledger.exportJsonl();
    downloadFile("pico-trajectory-receipts.jsonl", jsonl || "{}\n", "application/x-ndjson;charset=utf-8");
  });

  // Peer Auditor & Action Bridge Probes
  $("btn-audit-peer").addEventListener("click", () => runPeerAudit($("peer-audit-url").value));
  document.querySelectorAll("[data-audit-url]").forEach((btn) => {
    btn.addEventListener("click", () => runPeerAudit(btn.dataset.auditUrl));
  });

  const probeBridge = async (bridgeUrl, actionName) => {
    const out = $("bridge-probe-output");
    out.textContent = `Connecting via nsdeploy-actions-v1 to ${bridgeUrl}…`;
    const client = new ActionBridgeClient(bridgeUrl, { timeoutMs: 6000 });
    try {
      const catalog = await client.getCatalog();
      const chosen = catalog.find((a) => a.name === actionName) || catalog[0];
      const execResult = chosen ? await client.execute(chosen.name, {}) : null;
      out.textContent = JSON.stringify({ bridgeUrl, catalog, executed: chosen?.name, result: execResult }, null, 2);
    } catch (err) {
      out.textContent = `Bridge probe failed (fail-closed): ${err.message}\n\nTip: Run \`npm run start:both\` to launch Marrow Peer on http://localhost:8081.`;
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

  // Interop suite buttons
  $("btn-run-interop").addEventListener("click", runMvpInteropSuite);
  $("btn-run-interop-pane").addEventListener("click", runMvpInteropSuite);

  // Peer policy toggle
  $("btn-peer-policy").addEventListener("click", () => {
    const next = pico.engine.peerPolicyMode === "closed" ? "open" : "closed";
    pico.engine.setPeerPolicy(next);
    renderStatusPills();
    appendMessage(
      "system",
      `Peer policy switched to **${next.toUpperCase()}**. Explicit consent cards still protect every third-party contact.`
    );
  });

  // Copy SDK
  $("btn-copy-sdk").addEventListener("click", async () => {
    await navigator.clipboard?.writeText($("sdk-snippet").textContent);
    $("btn-copy-sdk").textContent = "Copied ✓";
    setTimeout(() => ($("btn-copy-sdk").textContent = "Copy Snippet"), 1500);
  });

  // LLM Settings Modal
  $("btn-llm-settings").addEventListener("click", openLlmModal);
  $("btn-open-otari-inline").addEventListener("click", openLlmModal);
  $("btn-close-llm").addEventListener("click", () => $("dialog-llm").close());

  $("llm-provider").addEventListener("change", (e) => {
    const preset = PROVIDER_PRESETS[e.target.value] || PROVIDER_PRESETS.custom;
    $("llm-base-url").value = preset.baseUrl;
    $("llm-model").value = preset.defaultModel;
    updateProviderNote(preset.id);
  });

  $("btn-save-llm").addEventListener("click", () => {
    pico.llmRouter.updateProfile({
      provider: $("llm-provider").value,
      baseUrl: $("llm-base-url").value,
      model: $("llm-model").value,
      apiKey: $("llm-api-key").value,
    });
    renderStatusPills();
    $("dialog-llm").close();
    const pub = pico.llmRouter.getPublicConfig();
    appendMessage(
      "system",
      `Active LLM router set to **${pub.providerLabel}** (\`${pub.model}\`). Keys remain strictly browser-local.`
    );
  });

  $("btn-clear-key").addEventListener("click", () => {
    pico.llmRouter.clearStoredCredentials();
    $("llm-api-key").value = "";
    $("llm-provider").value = "local-demo";
    $("llm-base-url").value = PROVIDER_PRESETS["local-demo"].baseUrl;
    $("llm-model").value = PROVIDER_PRESETS["local-demo"].defaultModel;
    updateProviderNote("local-demo");
    renderStatusPills();
    const banner = $("llm-test-status");
    banner.className = "status-banner ok";
    banner.textContent = "Stored credentials wiped from localStorage. Switched back to Local Demo Engine.";
    banner.classList.remove("hidden");
  });

  $("btn-test-llm").addEventListener("click", async () => {
    pico.llmRouter.updateProfile({
      provider: $("llm-provider").value,
      baseUrl: $("llm-base-url").value,
      model: $("llm-model").value,
      apiKey: $("llm-api-key").value,
    });
    renderStatusPills();
    const banner = $("llm-test-status");
    banner.className = "status-banner";
    banner.textContent = "Testing connection…";
    banner.classList.remove("hidden");
    const res = await pico.llmRouter.testConnection();
    banner.className = `status-banner ${res.ok ? "ok" : "err"}`;
    banner.textContent = `${res.ok ? "✓" : "✕"} ${res.message}${res.latencyMs ? ` (${res.latencyMs}ms)` : ""}`;
  });
}

/** Boot Pico Studio */
async function boot() {
  try {
    pico = await createPicoHarness({
      manifestUrl: "./agent-manifest.json",
      requestConsent: showConsentDialog,
      confirmAction: showIrreversibleConfirmDialog,
      onEvent: handleRuntimeEvent,
    });

    pico.ledger.subscribe(renderReceiptsPanel);
    pico.memory.subscribe(renderContextPanel);
    pico.skills.subscribe(renderSkillsPanel);
    pico.llmRouter.subscribe(renderStatusPills);

    bindEvents();
    renderStatusPills();
    renderContextPanel();
    renderSkillsPanel();
    renderReceiptsPanel();

    appendMessage(
      "system",
      [
        "### Welcome to Pico — Self-Improving Browser Agent & Skill Foundry",
        "Loaded `pico_foundry.network.json` (5 internal agents + consent-gated peer links) natively in your browser.",
        "- Try any **Quick Scenario** above right now with zero API key (**Local Demo Engine** runs the real orchestration engine, tool schemas, consent cards, BM25 memory, SKILL.md distillation, and SHA-256 receipts).",
        "- Click **Local Demo Engine** in the top bar anytime to connect **Mozilla Otari** (`alibaba/qwen3.8-flash`), **OpenRouter**, **OpenAI**, or **Local Ollama**.",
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
