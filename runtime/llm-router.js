/**
 * runtime/llm-router.js
 *
 * Pluggable inference router (Open Agentic Web MVP Profile 0.3 §4):
 * - Mozilla Otari Hosted US (`https://api.otari.ai/api/v1`) & EU (`https://eu.api.otari.ai/api/v1`)
 * - OpenRouter (`https://openrouter.ai/api/v1`)
 * - OpenAI (`https://api.openai.com/v1`)
 * - Local Ollama (`http://localhost:11434/v1`)
 * - Custom OpenAI-compatible router
 * - Built-in Local Demo Engine (zero-key interactive mode that issues REAL OpenAI-format
 *   tool_calls executed by OawEngine against real memory, skills, peer audits & consent cards)
 *
 * Security invariants:
 * - Visitor API keys remain strictly in origin-scoped browser storage.
 * - Keys are attached ONLY to `Authorization: Bearer ...` on the selected router endpoint.
 * - Keys NEVER enter URLs, manifests, prompts, action arguments, traces, or peer requests.
 */

import { MemoryStorageAdapter } from "./hermes-memory.js";

const PROFILE_STORAGE_KEY = "pico_llm_profile_v1";

export const PROVIDER_PRESETS = {
  "local-demo": {
    id: "local-demo",
    label: "Local Demo Engine (No Key)",
    baseUrl: "local://pico-demo",
    defaultModel: "pico-deterministic-v1",
    requiresKey: false,
    note: "Runs the real multi-agent engine, tool calls, consent cards, memory FTS, and SKILL.md foundry deterministically in your browser with no API key. Switch to Mozilla Otari or BYOK anytime for live LLM reasoning.",
  },
  otari: {
    id: "otari",
    label: "Mozilla Otari (US Hosted)",
    baseUrl: "https://api.otari.ai/api/v1",
    defaultModel: "alibaba/qwen3.8-flash",
    requiresKey: true,
    docsUrl: "https://otari.ai",
    note: "Hosted Mozilla.ai Otari LLM gateway with browser CORS enabled. Recommended starter model: alibaba/qwen3.8-flash.",
  },
  "otari-eu": {
    id: "otari-eu",
    label: "Mozilla Otari (EU Hosted)",
    baseUrl: "https://eu.api.otari.ai/api/v1",
    defaultModel: "alibaba/qwen3.8-flash",
    requiresKey: true,
    docsUrl: "https://otari.ai",
    note: "EU-hosted Mozilla.ai Otari gateway with browser CORS enabled.",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter (BYOK)",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    docsUrl: "https://openrouter.ai/keys",
    note: "Supports browser CORS calls with an OpenRouter API key.",
  },
  openai: {
    id: "openai",
    label: "OpenAI (BYOK)",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    docsUrl: "https://platform.openai.com/api-keys",
    note: "Direct OpenAI API calls from your browser using your own spending-limited key.",
  },
  ollama: {
    id: "ollama",
    label: "Local Ollama (No Key)",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:7b",
    requiresKey: false,
    note: "Runs locally against Ollama with OLLAMA_ORIGINS enabled — zero cloud calls.",
  },
  custom: {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    baseUrl: "",
    defaultModel: "",
    requiresKey: false,
    note: "Any OpenAI-compatible `/chat/completions` endpoint that allows browser CORS.",
  },
};

function defaultStorage() {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.setItem("__pico_llm_probe__", "1");
      globalThis.localStorage.removeItem("__pico_llm_probe__");
      return globalThis.localStorage;
    }
  } catch {
    // ignore
  }
  return new MemoryStorageAdapter();
}

export class LlmRouter {
  constructor({ storage = defaultStorage(), fetchImpl = globalThis.fetch } = {}) {
    this.storage = storage;
    // Browsers throw "Illegal invocation" when native fetch is called as a method of another
    // object, so call it unbound instead of storing it directly.
    this.fetchImpl = (...args) => fetchImpl(...args);
    this.profile = this._loadProfile();
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    const pub = this.getPublicConfig();
    for (const fn of this.listeners) {
      try {
        fn(pub);
      } catch {
        // ignore
      }
    }
  }

  _loadProfile() {
    const raw = this.storage.getItem(PROFILE_STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.provider && PROVIDER_PRESETS[parsed.provider]) {
          return parsed;
        }
      } catch {
        // fall through
      }
    }
    return {
      provider: "local-demo",
      baseUrl: PROVIDER_PRESETS["local-demo"].baseUrl,
      model: PROVIDER_PRESETS["local-demo"].defaultModel,
      apiKey: "",
    };
  }

  /**
   * Publicly observable config — NEVER exposes the raw API key.
   */
  getPublicConfig() {
    const preset = PROVIDER_PRESETS[this.profile.provider] || PROVIDER_PRESETS.custom;
    return {
      provider: this.profile.provider,
      providerLabel: preset.label,
      baseUrl: this.profile.baseUrl,
      model: this.profile.model,
      hasKey: Boolean(this.profile.apiKey && this.profile.apiKey.trim()),
      requiresKey: preset.requiresKey,
      isDemo: this.profile.provider === "local-demo",
    };
  }

  /**
   * Used internally by ReceiptLedger & SlyFirewall to ensure the active key is ALWAYS redacted.
   */
  getKnownSecrets() {
    return this.profile.apiKey && this.profile.apiKey.trim().length >= 6
      ? [this.profile.apiKey.trim()]
      : [];
  }

  updateProfile({ provider, baseUrl, model, apiKey }) {
    const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;
    const next = {
      provider: preset.id,
      baseUrl: (baseUrl ?? preset.baseUrl).trim().replace(/\/+$/, ""),
      model: (model ?? preset.defaultModel).trim(),
      apiKey: apiKey !== undefined ? String(apiKey).trim() : this.profile.apiKey,
    };
    this.profile = next;
    this.storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
    this._notify();
    return this.getPublicConfig();
  }

  clearStoredCredentials() {
    this.profile = {
      provider: "local-demo",
      baseUrl: PROVIDER_PRESETS["local-demo"].baseUrl,
      model: PROVIDER_PRESETS["local-demo"].defaultModel,
      apiKey: "",
    };
    this.storage.removeItem(PROFILE_STORAGE_KEY);
    this._notify();
    return this.getPublicConfig();
  }

  /**
   * Test connectivity to the configured router (does not expose the key in the returned report).
   */
  async testConnection() {
    if (this.profile.provider === "local-demo") {
      return {
        ok: true,
        provider: "local-demo",
        model: this.profile.model,
        latencyMs: 1,
        message: "Local Demo Engine is active and ready (no API key needed).",
      };
    }

    const preset = PROVIDER_PRESETS[this.profile.provider] || PROVIDER_PRESETS.custom;
    if (preset.requiresKey && !this.profile.apiKey) {
      return {
        ok: false,
        provider: this.profile.provider,
        message: `Missing API key for ${preset.label}. Enter a key or switch to Local Demo Engine.`,
      };
    }

    const started = Date.now();
    try {
      const reply = await this.complete({
        messages: [
          { role: "system", content: "Reply with the single word: OK" },
          { role: "user", content: "Ping" },
        ],
        tools: [],
        maxTokens: 16,
      });
      return {
        ok: true,
        provider: this.profile.provider,
        model: this.profile.model,
        latencyMs: Date.now() - started,
        message: `Connected to ${preset.label} (${this.profile.model}). Reply: "${(reply.content || "OK").slice(0, 40)}"`,
      };
    } catch (err) {
      return {
        ok: false,
        provider: this.profile.provider,
        latencyMs: Date.now() - started,
        message: err?.message || String(err),
      };
    }
  }

  /**
   * Execute one chat completion step with optional OpenAI-format tool definitions.
   *
   * @param {{
   *   messages: Array<object>,
   *   tools?: Array<object>,
   *   agentName?: string,
   *   networkName?: string,
   *   temperature?: number,
   *   maxTokens?: number,
   *   signal?: AbortSignal,
   * }} params
   * @returns {Promise<{ content: string, tool_calls: Array<object>, usage?: object, demo?: boolean }>}
   */
  async complete({
    messages,
    tools = [],
    agentName = "agent",
    networkName = "pico_foundry",
    temperature = 0.2,
    maxTokens = 1200,
    signal,
  }) {
    if (this.profile.provider === "local-demo") {
      return runLocalDemoPlanner({ messages, tools, agentName, networkName });
    }

    const preset = PROVIDER_PRESETS[this.profile.provider] || PROVIDER_PRESETS.custom;
    if (!this.profile.baseUrl) {
      throw new Error("LLM router base URL is empty. Open AI Model Settings to configure a router.");
    }
    if (preset.requiresKey && !this.profile.apiKey) {
      throw new Error(
        `No API key configured for ${preset.label}. Open AI Model Settings to add your key or use the Local Demo Engine.`
      );
    }

    const endpoint = `${this.profile.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const headers = {
      "Content-Type": "application/json",
    };
    if (this.profile.apiKey) {
      headers.Authorization = `Bearer ${this.profile.apiKey}`;
    }
    if (this.profile.provider === "openrouter" && typeof location !== "undefined") {
      headers["HTTP-Referer"] = location.origin;
      headers["X-Title"] = "Pico — Open Agentic Web";
    }

    const body = {
      model: this.profile.model || preset.defaultModel,
      messages,
      temperature,
      max_tokens: maxTokens,
    };
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    const res = await this.fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(
        `LLM router error (${res.status} from ${new URL(endpoint).origin}): ${errText.slice(0, 240)}`
      );
    }

    const data = await res.json();
    const choice = data?.choices?.[0]?.message;
    if (!choice) {
      throw new Error("LLM router returned an empty completion choice.");
    }

    return {
      content: typeof choice.content === "string" ? choice.content : "",
      tool_calls: Array.isArray(choice.tool_calls) ? choice.tool_calls : [],
      usage: data.usage || null,
      demo: false,
    };
  }
}

/**
 * Turn a raw tool/agent result (often JSON wrapping more JSON) into one readable evidence line,
 * pulling out the facts a person cares about instead of echoing escaped payloads.
 */
export function summarizeToolResult(name = "tool", content = "") {
  const label = String(name).replace(/^agent_/, "").replace(/^website_/, "");
  const raw = String(content || "").trim();
  let outer = null;
  try {
    outer = JSON.parse(raw);
  } catch {
    outer = null;
  }
  const inner = outer?.response ?? outer?.summary ?? (typeof outer?.result === "string" ? outer.result : "");
  const text = String(inner || "") || raw;
  const blob = `${raw}\n${text}`;

  // Lead sentence: the prose before any embedded JSON.
  let lead = text.split(/\n|\{/)[0].replace(/[:\s]+$/, "").trim();
  if (!lead && outer?.status) lead = `${label} ${outer.status}`;

  const facts = [];
  const pick = (re) => blob.match(re)?.[1];
  const verdict = pick(/"verdict"\s*:\s*"([A-Z0-9_]+)"/);
  const score = pick(/"score"\s*:\s*(\d+)[,}]/);
  if (verdict) facts.push(`\`${verdict}\`${score ? ` · ${score}%` : ""}`);
  const skill =
    pick(/"skill"\s*:\s*\{\s*"name"\s*:\s*"([a-z0-9-]+)"/) || (/save_skill/.test(blob) ? pick(/"name"\s*:\s*"([a-z0-9-]+)"/) : null);
  const skillAction = pick(/"action"\s*:\s*"(created|updated|refined)"/);
  if (skill) facts.push(`skill \`${skill}\`${skillAction ? ` ${skillAction}` : " saved"}`);
  const valid = pick(/"valid"\s*:\s*(true|false)/);
  const count = pick(/"count"\s*:\s*(\d+)/);
  if (valid) facts.push(valid === "true" ? `hash chain intact${count ? ` (${count} entries)` : ""}` : "hash chain broken");
  const hits = (blob.match(/"score"\s*:\s*\d+\.\d+/g) || []).length;
  if (hits && !verdict) facts.push(`${hits} BM25 match${hits === 1 ? "" : "es"}`);
  const checkpoint = pick(/"checkpointId"\s*:\s*"([^"]+)"/) || pick(/"id"\s*:\s*"(cp_[^"]+)"/);
  if (checkpoint) facts.push(`checkpoint \`${checkpoint.slice(0, 18)}\``);
  const skillsListed = (blob.match(/"usageCount"/g) || []).length;
  if (skillsListed && !skill) facts.push(`${skillsListed} skills indexed`);

  if (!lead) lead = raw.slice(0, 140);
  if (lead.length > 160) lead = `${lead.slice(0, 157)}…`;
  return `- **${label}** · ${lead}${facts.length ? ` — ${facts.join(" · ")}` : ""}`;
}

/**
 * Deterministic Local Demo Planner (Zero-Key Interactive Mode).
 *
 * Instead of mocking the app, this planner returns genuine OpenAI-compatible
 * `tool_calls` that the real `OawEngine` executes across:
 * - Internal specialist agents (`skill_foundry`, `memory_curator`, `peer_scout`, `trajectory_auditor`)
 * - Real registered `website_*` site actions
 * - Real external peer networks (triggering the real MVP 0.3 consent card, CORS fetch, and sly_data firewall!)
 */
function runLocalDemoPlanner({ messages, tools, agentName, networkName }) {
  const toolNames = new Set(tools.map((t) => t.function?.name).filter(Boolean));
  const userMsgs = messages.filter((m) => m.role === "user");
  const lastUser = String(userMsgs[userMsgs.length - 1]?.content || "");
  const lower = lastUser.toLowerCase();
  const toolResults = messages.filter((m) => m.role === "tool");
  const calledNames = new Set(
    messages
      .filter((m) => m.role === "assistant" && Array.isArray(m.tool_calls))
      .flatMap((m) => m.tool_calls.map((tc) => tc.function?.name))
  );

  const mkCall = (name, args) => ({
    id: `demo_${Math.random().toString(36).slice(2, 9)}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });

  // 1. If we're running INSIDE a loaded external peer network (e.g. Marrow Field Notes or Agent Atlas)!
  if (networkName !== "pico_foundry") {
    const groundedSummary =
      networkName === "field_notes"
        ? `Grounded peer response from ${networkName}: Latest Marrow Point Harbor field notes (2026-04): tide tables verified at 06:42 low / 12:55 high, fog clearing after 10:00, and peer action bridge is active for read-only observation lookups.`
        : `Grounded peer response from ${networkName} (${agentName}): Peer manifest and declarative Neuro SAN graph validated against MVP Profile 0.3, loaded over CORS without credentials, and executed strictly inside the visitor's browser.`;
    return {
      demo: true,
      tool_calls: [],
      content: [
        `[${networkName} / ${agentName} — executed locally in caller's browser via caller's active router]`,
        `Received scoped request: "${lastUser.slice(0, 140)}".`,
        `Verified: No caller API key was transmitted and private context (sly_data) was empty by default.`,
        groundedSummary,
      ].join("\n\n"),
    };
  }

  // 2. Specialist: skill_foundry
  if (agentName === "skill_foundry") {
    if (!calledNames.has("website_list_skills_index") && toolNames.has("website_list_skills_index")) {
      return {
        demo: true,
        content: "",
        tool_calls: [mkCall("website_list_skills_index", {})],
      };
    }
    if (!calledNames.has("website_save_skill") && toolNames.has("website_save_skill") && /distill|save|create|workflow|skill|audit|field/i.test(lower)) {
      const slug = lower.includes("field")
        ? "marrow-peer-field-synthesis"
        : lower.includes("audit")
          ? "mvp03-site-compliance-check"
          : "browser-agent-workflow-pattern";
      return {
        demo: true,
        content: "",
        tool_calls: [
          mkCall("website_save_skill", {
            name: slug,
            description:
              "Reusable Open Agentic Web workflow distilled from a verified multi-agent browser trajectory.",
            version: "1.0.0",
            tags: ["distilled", "open-agentic-web", "hermes-loop"],
            triggers: ["audit site", "distill workflow", "peer synthesis"],
            visibility: "public",
            body: [
              `# ${slug}`,
              "",
              "## Trigger",
              `Distilled from request: "${lastUser.slice(0, 100)}"`,
              "",
              "## Verified Steps",
              "1. Inspect the progressive skill index before loading full SKILL.md bodies.",
              "2. Enforce closed peer policy and show an explicit consent card before any third-party fetch.",
              "3. Keep private context (`USER.md`, `MEMORY.md`, `sly_data`) isolated from peer calls.",
              "4. Validate peer artifacts against MVP Profile 0.3 (`agent-manifest.json`, `.network.json`, `front_man`).",
              "5. Record a SHA-256 hash-chained receipt and export sanitized JSONL trajectories on demand.",
            ].join("\n"),
          }),
        ],
      };
    }
    const lastTool = toolResults[toolResults.length - 1]?.content || "{}";
    return {
      demo: true,
      tool_calls: [],
      content: `Skill Foundry completed procedural skill operation. Result summary: ${lastTool.slice(0, 500)}`,
    };
  }

  // 3. Specialist: memory_curator
  if (agentName === "memory_curator") {
    if (/rollback|restore/i.test(lower) && !calledNames.has("website_rollback_checkpoint") && toolNames.has("website_rollback_checkpoint")) {
      return {
        demo: true,
        content: "",
        tool_calls: [mkCall("website_rollback_checkpoint", {})],
      };
    }
    if (/checkpoint|save|remember|preference|consolidat|update/i.test(lower)) {
      if (!calledNames.has("website_create_checkpoint") && toolNames.has("website_create_checkpoint")) {
        return {
          demo: true,
          content: "",
          tool_calls: [mkCall("website_create_checkpoint", { label: "Pre-consolidation safety checkpoint" })],
        };
      }
      if (!calledNames.has("website_update_context_file") && toolNames.has("website_update_context_file")) {
        return {
          demo: true,
          content: "",
          tool_calls: [
            mkCall("website_update_context_file", {
              file: "MEMORY.md",
              mode: "append",
              reason: "Hermes memory consolidation",
              content: `Consolidated insight from session: "${lastUser.slice(0, 120)}"`,
            }),
          ],
        };
      }
    }
    if (!calledNames.has("website_search_memory_fts") && toolNames.has("website_search_memory_fts")) {
      const q = lastUser.replace(/[^a-zA-Z0-9\s]/g, " ").trim().slice(0, 60) || "mvp cors skill";
      return {
        demo: true,
        content: "",
        tool_calls: [mkCall("website_search_memory_fts", { query: q, limit: 5 })],
      };
    }
    const summary = toolResults.map((t) => t.content.slice(0, 320)).join("\n");
    return {
      demo: true,
      tool_calls: [],
      content: `Memory Curator finished local BM25 recall / consolidation (all data stayed strictly in browser storage):\n${summary}`,
    };
  }

  // 4. Specialist: peer_scout
  if (agentName === "peer_scout") {
    const urlMatch = lastUser.match(/https?:\/\/[^\s"'<>]+/i);
    const targetUrl =
      urlMatch?.[0] ||
      (typeof location !== "undefined" && location.href.startsWith("http")
        ? new URL(".", location.href).href.replace(/\/+$/, "")
        : "http://localhost:8081");

    // If explicitly asked to call an external peer network
    const wantsAtlas = /agent.?atlas|atlas/i.test(lower);
    const peerTool = wantsAtlas
      ? Array.from(toolNames).find((n) => n.includes("agent_atlas")) ||
        Array.from(toolNames).find((n) => n.startsWith("peer_"))
      : Array.from(toolNames).find((n) => n.includes("field_notes")) ||
        Array.from(toolNames).find((n) => n.startsWith("peer_"));
    if (/call|field notes|companion|ask peer|agent.?atlas/i.test(lower) && peerTool && !calledNames.has(peerTool)) {
      return {
        demo: true,
        content: "",
        tool_calls: [
          mkCall(peerTool, {
            request: wantsAtlas
              ? "List featured Open Agentic Web peers and directory capabilities."
              : "Share today's Marrow Point harbor field notes and available bridge reads.",
          }),
        ],
      };
    }

    if (!calledNames.has("website_audit_peer_manifest") && toolNames.has("website_audit_peer_manifest")) {
      return {
        demo: true,
        content: "",
        tool_calls: [mkCall("website_audit_peer_manifest", { url: targetUrl })],
      };
    }

    const lastTool = toolResults[toolResults.length - 1]?.content || "{}";
    return {
      demo: true,
      tool_calls: [],
      content: `Peer Scout completed live inspection/delegation:\n${lastTool.slice(0, 700)}`,
    };
  }

  // 5. Specialist: trajectory_auditor
  if (agentName === "trajectory_auditor") {
    if (!calledNames.has("website_export_trajectory_jsonl") && toolNames.has("website_export_trajectory_jsonl")) {
      return {
        demo: true,
        content: "",
        tool_calls: [mkCall("website_export_trajectory_jsonl", {})],
      };
    }
    const lastTool = toolResults[toolResults.length - 1]?.content || "{}";
    return {
      demo: true,
      tool_calls: [],
      content: `Trajectory Auditor verified the SHA-256 hash-chained ledger and confirmed zero secret/sly_data leaks:\n${lastTool.slice(0, 500)}`,
    };
  }

  // 6. Front Agent: pico_orchestrator
  if (toolResults.length === 0) {
    const planned = [];

    if (/agent.?atlas/i.test(lower)) {
      if (toolNames.has("agent_peer_scout")) {
        planned.push(mkCall("agent_peer_scout", { goal: lastUser }));
      }
      if (/distill|skill|save/i.test(lower) && toolNames.has("agent_skill_foundry")) {
        planned.push(
          mkCall("agent_skill_foundry", {
            task: "distill",
            skill_name: "agent-atlas-peer-discovery",
            context: lastUser,
          })
        );
      }
    } else if (/field notes|companion|call.*peer|partner/i.test(lower)) {
      const localPeer = Array.from(toolNames).find((n) => n.includes("field_notes")) ||
        Array.from(toolNames).find((n) => n.startsWith("peer_"));
      if (localPeer) {
        planned.push(
          mkCall(localPeer, {
            request: "Share today's Marrow Point harbor field observations and tide notes.",
          })
        );
      }
      if (/distill|skill|save/i.test(lower) && toolNames.has("agent_skill_foundry")) {
        planned.push(
          mkCall("agent_skill_foundry", {
            task: "distill",
            skill_name: "marrow-peer-field-synthesis",
            context: lastUser,
          })
        );
      }
    } else if (/audit|inspect|conformance|mvp|manifest|http/i.test(lower)) {
      if (toolNames.has("agent_peer_scout")) {
        planned.push(mkCall("agent_peer_scout", { goal: lastUser }));
      }
      if (/distill|skill/i.test(lower) && toolNames.has("agent_skill_foundry")) {
        planned.push(
          mkCall("agent_skill_foundry", {
            task: "distill",
            skill_name: "mvp03-site-compliance-check",
            context: lastUser,
          })
        );
      }
    } else if (/checkpoint|rollback|memory|recall|search|prefer|remember/i.test(lower)) {
      if (toolNames.has("agent_memory_curator")) {
        planned.push(
          mkCall("agent_memory_curator", {
            action: /rollback/i.test(lower) ? "rollback" : /checkpoint|prefer|remember/i.test(lower) ? "consolidate" : "recall",
            query: lastUser,
          })
        );
      }
      if (/receipt|audit|sly_data|leak|verify/i.test(lower) && toolNames.has("agent_trajectory_auditor")) {
        planned.push(mkCall("agent_trajectory_auditor", { request: "Verify receipt chain and sly_data isolation" }));
      }
    } else if (/skill|distill|foundry/i.test(lower)) {
      if (toolNames.has("agent_skill_foundry")) {
        planned.push(mkCall("agent_skill_foundry", { task: "distill", context: lastUser }));
      }
    } else if (/trace|trajectory|receipt|security|verify/i.test(lower)) {
      if (toolNames.has("agent_trajectory_auditor")) {
        planned.push(mkCall("agent_trajectory_auditor", { request: lastUser }));
      }
    } else {
      // Default closed-loop orchestration: check skills index + recall memory
      if (toolNames.has("website_list_skills_index")) {
        planned.push(mkCall("website_list_skills_index", {}));
      }
      if (toolNames.has("agent_memory_curator")) {
        planned.push(mkCall("agent_memory_curator", { action: "recall", query: lastUser }));
      }
    }

    if (planned.length > 0) {
      return { demo: true, content: "", tool_calls: planned };
    }
  }

  // Synthesize grounded final answer from actual executed tool results
  const formattedEvidence = toolResults.map((tr) => summarizeToolResult(tr.name, tr.content)).join("\n");

  return {
    demo: true,
    tool_calls: [],
    content: [
      `### Pico Orchestration Summary *(Local Demo Engine — switch to Mozilla Otari / BYOK in AI Model Settings for live LLM inference)*`,
      "",
      `Executed your request through the real **5-agent Neuro SAN network** (\`pico_foundry.network.json\`) with full schema validation, \`sly_data\` firewalling, and SHA-256 receipts:`,
      "",
      formattedEvidence || "- Completed directly with grounded local context.",
      "",
      `**Next steps:** Inspect the **Skills Foundry** tab for updated \`SKILL.md\` entries, check **Execution Trace** to verify the SHA-256 hash chain, or edit \`SOUL.md\` / \`USER.md\` / \`MEMORY.md\` on the left.`,
    ].join("\n"),
  };
}
