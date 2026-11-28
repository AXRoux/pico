/**
 * runtime/hermes-memory.js
 *
 * Hermes-inspired closed-loop persistent memory system running 100% in the browser:
 * - Portable Markdown context files: SOUL.md, USER.md, MEMORY.md
 * - Character-budget tracking & secret-prevention guardrails
 * - Client-side BM25 Full-Text Search (FTS) across past sessions, memories, and trajectories
 * - Periodic Memory Nudges (prompts consolidation after N turns, like Hermes Agent)
 * - Atomic Checkpoints & Rollback safety net before destructive context writes
 *
 * Storage-agnostic: uses browser `localStorage` when available, or an in-memory
 * StorageAdapter for Node.js tests and embedded SDK usage.
 */

import { scrubSecrets } from "./sly-firewall.js";

const STORAGE_KEY = "pico_hermes_memory_v1";

export const CONTEXT_BUDGETS = {
  "SOUL.md": 2400,
  "USER.md": 1800,
  "MEMORY.md": 3200,
};

export const DEFAULT_CONTEXT_FILES = {
  "SOUL.md": `# SOUL.md — Agent Identity & Ethos

- Name: Pico
- Role: Self-improving open agentic web harness and procedural skill foundry.
- Tone: Direct, empirical, transparent. Show exact receipts and never bluff.
- Ethos:
  - Prefer verifying real network artifacts over guessing.
  - Distill repeatable multi-step workflows into portable SKILL.md documents.
  - Guard user privacy: USER.md and MEMORY.md never leave the browser without explicit consent.
  - Keep tool calls minimal and reversible; always defer irreversible writes to runtime confirmation.
`,
  "USER.md": `# USER.md — Visitor Profile (Browser-Local Only)

- Preferred LLM Router: Mozilla Otari (OpenAI-compatible BYOK)
- Output Style: Concise technical summaries with structured receipts and exact URLs.
- Safety Preference: Closed peer policy; always require explicit consent cards before contacting third-party origins.
- Privacy Rule: Never include personal preferences or local context in outbound peer requests.
`,
  "MEMORY.md": `# MEMORY.md — Curated Durable Knowledge

- [2026-04-01] Open Agentic Web MVP Profile 0.3 requires public \`agent-manifest.json\`, resolved \`.network.json\`, \`links.json\`, and \`Access-Control-Allow-Origin: *\` on public artifacts.
- [2026-04-02] Mozilla Otari hosted endpoint \`https://api.otari.ai/api/v1\` supports direct browser CORS calls with \`alibaba/qwen3.8-flash\`.
- [2026-04-03] Cross-origin read actions run over \`nsdeploy-actions-v1\` MessageChannel inside a sandboxed hidden iframe; write actions require top-level confirmation on the owning origin.
`,
};

const SEED_SESSIONS = [
  {
    id: "sess_seed_01",
    ts: "2026-04-02T14:20:00.000Z",
    title: "MVP Profile 0.3 CORS & Action Bridge Verification",
    summary:
      "Verified that peer sites must publish agent-manifest.json and .network.json with Access-Control-Allow-Origin: *, and confirmed nsdeploy-actions-v1 MessageChannel handshake for read-only bridge actions.",
    tags: ["mvp-0.3", "cors", "action-bridge"],
    turns: 4,
  },
  {
    id: "sess_seed_02",
    ts: "2026-04-03T09:45:00.000Z",
    title: "Hermes Skill Distillation Pattern for Browser Agents",
    summary:
      "Designed progressive disclosure for agentskills.io SKILL.md files: load only name, description, and triggers into the prompt index, then fetch the full procedure on demand to save context tokens.",
    tags: ["hermes", "skills", "progressive-disclosure"],
    turns: 6,
  },
];

/**
 * Simple in-memory Storage shim for Node.js / restricted browser environments.
 */
export class MemoryStorageAdapter {
  constructor() {
    this.map = new Map();
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(k, String(v));
  }
  removeItem(k) {
    this.map.delete(k);
  }
}

function defaultStorage() {
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.setItem("__pico_probe__", "1");
      globalThis.localStorage.removeItem("__pico_probe__");
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to in-memory storage when cookies/localStorage are disabled
  }
  return new MemoryStorageAdapter();
}

/**
 * Tokenize text for client-side BM25 search.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

/**
 * Compute BM25 scores over a collection of `{ id, text, ... }` documents.
 * @param {string} query
 * @param {Array<{ id: string, text: string }>} docs
 * @param {{ k1?: number, b?: number, limit?: number }} [opts]
 */
export function bm25Search(query, docs, { k1 = 1.5, b = 0.75, limit = 8 } = {}) {
  const queryTerms = Array.from(new Set(tokenize(query)));
  if (queryTerms.length === 0 || docs.length === 0) return [];

  const tokenizedDocs = docs.map((doc) => {
    const tokens = tokenize(doc.text);
    const freq = new Map();
    for (const t of tokens) freq.set(t, (freq.get(t) || 0) + 1);
    return { doc, tokens, freq, len: tokens.length };
  });

  const avgLen =
    tokenizedDocs.reduce((sum, d) => sum + d.len, 0) / Math.max(1, tokenizedDocs.length);

  // Document frequency per query term
  const df = new Map();
  for (const term of queryTerms) {
    let count = 0;
    for (const td of tokenizedDocs) {
      if (td.freq.has(term)) count++;
    }
    df.set(term, count);
  }

  const N = tokenizedDocs.length;
  const results = [];

  for (const td of tokenizedDocs) {
    let score = 0;
    const matchedTerms = [];
    for (const term of queryTerms) {
      const f = td.freq.get(term) || 0;
      if (f === 0) continue;
      matchedTerms.push(term);
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const num = f * (k1 + 1);
      const den = f + k1 * (1 - b + b * (td.len / Math.max(1, avgLen)));
      score += idf * (num / den);
    }
    if (score > 0) {
      results.push({
        ...td.doc,
        score: Number(score.toFixed(4)),
        matchedTerms,
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

/**
 * HermesMemoryStore manages SOUL.md, USER.md, MEMORY.md, cross-session records,
 * periodic memory nudges, and atomic checkpoints/rollbacks.
 */
export class HermesMemoryStore {
  constructor({
    storage = defaultStorage(),
    storageKey = STORAGE_KEY,
    nudgeInterval = 3,
    getKnownSecrets = () => [],
  } = {}) {
    this.storage = storage;
    this.storageKey = storageKey;
    this.nudgeInterval = nudgeInterval;
    this.getKnownSecrets = getKnownSecrets;
    this.listeners = new Set();
    this.state = this._load();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of this.listeners) {
      try {
        fn(this.getSnapshot());
      } catch {
        // ignore listener errors
      }
    }
  }

  _load() {
    const raw = this.storage.getItem(this.storageKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.files && typeof parsed.files === "object") {
          return {
            files: { ...DEFAULT_CONTEXT_FILES, ...parsed.files },
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [...SEED_SESSIONS],
            checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
            turnsSinceNudge: Number.isFinite(parsed.turnsSinceNudge) ? parsed.turnsSinceNudge : 0,
            totalTurns: Number.isFinite(parsed.totalTurns) ? parsed.totalTurns : 0,
          };
        }
      } catch {
        // corrupted state -> re-seed cleanly
      }
    }
    const initial = {
      files: { ...DEFAULT_CONTEXT_FILES },
      sessions: [...SEED_SESSIONS],
      checkpoints: [],
      turnsSinceNudge: 0,
      totalTurns: 0,
    };
    this._persist(initial);
    return initial;
  }

  _persist(nextState = this.state) {
    this.state = nextState;
    this.storage.setItem(this.storageKey, JSON.stringify(this.state));
    this._notify();
  }

  listContextFiles() {
    return Object.keys(CONTEXT_BUDGETS).map((name) => {
      const content = this.state.files[name] || "";
      const budget = CONTEXT_BUDGETS[name];
      return {
        name,
        length: content.length,
        budget,
        utilizationPct: Math.min(100, Math.round((content.length / budget) * 100)),
        privateToBrowser: name !== "SOUL.md",
      };
    });
  }

  readFile(name) {
    if (!Object.prototype.hasOwnProperty.call(CONTEXT_BUDGETS, name)) {
      throw new Error(`Unknown context file "${name}". Allowed: SOUL.md, USER.md, MEMORY.md.`);
    }
    return this.state.files[name] || "";
  }

  /**
   * Update (replace or append) a context file with secret scrubbing and character budget checks.
   * Automatically creates a checkpoint when replacing the whole file.
   */
  updateFile(name, content, { mode = "replace", reason = "manual edit" } = {}) {
    if (!Object.prototype.hasOwnProperty.call(CONTEXT_BUDGETS, name)) {
      throw new Error(`Unknown context file "${name}". Allowed: SOUL.md, USER.md, MEMORY.md.`);
    }
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Context file content must be a non-empty string.");
    }

    const sanitized = String(scrubSecrets(content, this.getKnownSecrets()));
    const current = this.state.files[name] || "";
    const nextContent =
      mode === "append"
        ? `${current.trimEnd()}\n- [${new Date().toISOString().slice(0, 10)}] ${sanitized.trim()}\n`
        : sanitized;

    const budget = CONTEXT_BUDGETS[name];
    if (nextContent.length > budget) {
      throw new Error(
        `${name} exceeds character budget (${nextContent.length}/${budget} chars). Compact older entries before writing.`
      );
    }

    // Auto-checkpoint before overwrite so rollback always works.
    if (mode === "replace" && current !== nextContent) {
      this.createCheckpoint(`Auto-backup before updating ${name} (${reason})`);
    }

    this.state.files[name] = nextContent;
    if (name === "MEMORY.md" || name === "USER.md") {
      this.state.turnsSinceNudge = 0;
    }
    this._persist();

    return {
      ok: true,
      file: name,
      mode,
      length: nextContent.length,
      budget,
    };
  }

  /**
   * Create a named snapshot checkpoint of all context files.
   */
  createCheckpoint(label = "Manual checkpoint") {
    const cp = {
      id: `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      ts: new Date().toISOString(),
      label: String(label).slice(0, 120),
      files: { ...this.state.files },
    };
    this.state.checkpoints.unshift(cp);
    if (this.state.checkpoints.length > 20) {
      this.state.checkpoints = this.state.checkpoints.slice(0, 20);
    }
    this._persist();
    return cp;
  }

  listCheckpoints() {
    return this.state.checkpoints.map(({ id, ts, label }) => ({ id, ts, label }));
  }

  /**
   * Roll back all context files to a specific checkpoint ID (or the latest checkpoint).
   */
  rollback(checkpointId) {
    const target = checkpointId
      ? this.state.checkpoints.find((c) => c.id === checkpointId)
      : this.state.checkpoints[0];
    if (!target) {
      throw new Error(
        checkpointId
          ? `Checkpoint "${checkpointId}" not found.`
          : "No checkpoints available to roll back to."
      );
    }
    this.state.files = { ...DEFAULT_CONTEXT_FILES, ...target.files };
    this._persist();
    return {
      ok: true,
      restoredCheckpointId: target.id,
      label: target.label,
      ts: target.ts,
    };
  }

  /**
   * Record a completed conversation turn & check whether Hermes's periodic memory nudge is due.
   */
  recordTurn({ title, summary, tags = [] } = {}) {
    this.state.totalTurns += 1;
    this.state.turnsSinceNudge += 1;

    if (summary) {
      const sanitizedSummary = String(scrubSecrets(summary, this.getKnownSecrets()));
      this.state.sessions.unshift({
        id: `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        ts: new Date().toISOString(),
        title: String(title || "Agent Session Turn").slice(0, 100),
        summary: sanitizedSummary.slice(0, 800),
        tags: Array.isArray(tags) ? tags.slice(0, 8) : [],
        turns: 1,
      });
      if (this.state.sessions.length > 100) {
        this.state.sessions = this.state.sessions.slice(0, 100);
      }
    }

    const nudgeDue = this.state.turnsSinceNudge >= this.nudgeInterval;
    this._persist();
    return {
      totalTurns: this.state.totalTurns,
      turnsSinceNudge: this.state.turnsSinceNudge,
      nudgeDue,
    };
  }

  isNudgeDue() {
    return this.state.turnsSinceNudge >= this.nudgeInterval;
  }

  acknowledgeNudge() {
    this.state.turnsSinceNudge = 0;
    this._persist();
  }

  /**
   * Client-side BM25 Full-Text Search across MEMORY.md lines, USER.md, SOUL.md, and past sessions.
   */
  searchFts(query, { limit = 6 } = {}) {
    const docs = [];

    // Index individual memory entries from MEMORY.md & USER.md
    for (const fileName of ["MEMORY.md", "USER.md", "SOUL.md"]) {
      const content = this.state.files[fileName] || "";
      const lines = content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      lines.forEach((line, idx) => {
        docs.push({
          id: `${fileName}#L${idx + 1}`,
          source: fileName,
          kind: "context_file",
          title: `${fileName} (entry ${idx + 1})`,
          text: line,
        });
      });
    }

    // Index past cross-session summaries
    for (const sess of this.state.sessions) {
      docs.push({
        id: sess.id,
        source: "session_history",
        kind: "session",
        ts: sess.ts,
        title: sess.title,
        tags: sess.tags,
        text: `${sess.title} ${sess.summary} ${(sess.tags || []).join(" ")}`,
        snippet: sess.summary,
      });
    }

    return bm25Search(query, docs, { limit });
  }

  /**
   * Build the system prompt context block injected ONLY into local (same-origin) agents.
   * NEVER sent to external peer networks!
   */
  buildLocalPromptContext() {
    const nudgeNote = this.isNudgeDue()
      ? "\n[MEMORY NUDGE DUE]: Several turns have elapsed since last consolidation. If the visitor shared a durable preference or technical discovery, consider persisting it via memory_curator."
      : "";
    return [
      "=== LOCAL BROWSER CONTEXT (PRIVATE — NEVER FORWARD TO PEERS) ===",
      this.state.files["SOUL.md"].trim(),
      "",
      this.state.files["USER.md"].trim(),
      "",
      this.state.files["MEMORY.md"].trim(),
      nudgeNote,
      "=== END LOCAL CONTEXT ===",
    ]
      .filter(Boolean)
      .join("\n");
  }

  resetDefaults() {
    this.createCheckpoint("Before reset to defaults");
    this.state.files = { ...DEFAULT_CONTEXT_FILES };
    this.state.turnsSinceNudge = 0;
    this._persist();
  }

  getSnapshot() {
    return {
      files: this.listContextFiles(),
      rawFiles: { ...this.state.files },
      sessions: this.state.sessions.slice(0, 20),
      checkpoints: this.listCheckpoints(),
      turnsSinceNudge: this.state.turnsSinceNudge,
      nudgeInterval: this.nudgeInterval,
      nudgeDue: this.isNudgeDue(),
      totalTurns: this.state.totalTurns,
    };
  }
}
