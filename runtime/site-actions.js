/**
 * runtime/site-actions.js
 *
 * Site-owned action registry with strict JSON Schema argument validation and
 * runtime-owned confirmation gates for `write` / `irreversible` operations
 * (Open Agentic Web MVP Profile 0.3 §3.1 & §5).
 */

/**
 * Lightweight, strict JSON Schema validator (supports type, required, properties,
 * enum, minLength, maxLength, minimum, maximum, items, additionalProperties).
 *
 * @param {object} schema
 * @param {unknown} data
 * @param {string} [path="$"]
 * @returns {string[]} List of validation error messages (empty when valid).
 */
export function validateJsonSchema(schema, data, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches = types.some((t) => {
      if (t === "array") return Array.isArray(data);
      if (t === "null") return data === null;
      if (t === "integer") return typeof data === "number" && Number.isInteger(data);
      if (t === "object") return data !== null && typeof data === "object" && !Array.isArray(data);
      return typeof data === t;
    });
    if (!matches) {
      errors.push(`${path}: expected type ${types.join("|")}, got ${data === null ? "null" : Array.isArray(data) ? "array" : typeof data}.`);
      return errors;
    }
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(data)) {
    errors.push(`${path}: value "${data}" is not in enum [${schema.enum.join(", ")}].`);
  }

  if (typeof data === "string") {
    if (typeof schema.minLength === "number" && data.length < schema.minLength) {
      errors.push(`${path}: string length ${data.length} < minLength ${schema.minLength}.`);
    }
    if (typeof schema.maxLength === "number" && data.length > schema.maxLength) {
      errors.push(`${path}: string length ${data.length} > maxLength ${schema.maxLength}.`);
    }
  }

  if (typeof data === "number") {
    if (typeof schema.minimum === "number" && data < schema.minimum) {
      errors.push(`${path}: value ${data} < minimum ${schema.minimum}.`);
    }
    if (typeof schema.maximum === "number" && data > schema.maximum) {
      errors.push(`${path}: value ${data} > maximum ${schema.maximum}.`);
    }
  }

  if (Array.isArray(data) && schema.items) {
    data.forEach((item, idx) => {
      errors.push(...validateJsonSchema(schema.items, item, `${path}[${idx}]`));
    });
  }

  if (data && typeof data === "object" && !Array.isArray(data)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(data, key) || data[key] === undefined) {
          errors.push(`${path}: missing required property "${key}".`);
        }
      }
    }
    const props = schema.properties || {};
    for (const [key, val] of Object.entries(data)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        errors.push(...validateJsonSchema(props[key], val, `${path}.${key}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unexpected property "${key}".`);
      }
    }
  }

  return errors;
}

const VALID_EFFECTS = new Set(["read", "write", "irreversible"]);

/**
 * Local Site Action Registry.
 * Exposes registered actions to the LLM as `website_<name>` tools and enforces
 * schema validation + runtime-owned confirmation before irreversible operations.
 */
export class SiteActionRegistry {
  constructor({ confirmAction = null, origin = "same-origin" } = {}) {
    this.actions = new Map();
    this.confirmAction = confirmAction;
    this.origin = origin;
  }

  setConfirmHandler(fn) {
    this.confirmAction = fn;
  }

  register(def) {
    if (!def || typeof def.name !== "string" || !/^[a-zA-Z0-9_]+$/.test(def.name)) {
      throw new Error(`Invalid site action name: "${def?.name}"`);
    }
    if (!VALID_EFFECTS.has(def.effect)) {
      throw new Error(
        `Action "${def.name}" must specify effect: "read" | "write" | "irreversible".`
      );
    }
    if (typeof def.execute !== "function") {
      throw new Error(`Action "${def.name}" must provide an \`execute\` function.`);
    }
    this.actions.set(def.name, {
      name: def.name,
      description: def.description || "",
      effect: def.effect,
      inputSchema: def.inputSchema || { type: "object", properties: {}, additionalProperties: false },
      execute: def.execute,
      requireConfirm: def.requireConfirm ?? def.effect === "irreversible",
    });
  }

  list() {
    return Array.from(this.actions.values()).map(({ execute, ...meta }) => meta);
  }

  /**
   * OpenAI-compatible function tool definitions exposed as `website_<name>`.
   */
  toModelTools() {
    return Array.from(this.actions.values()).map((action) => ({
      type: "function",
      function: {
        name: `website_${action.name}`,
        description: `[${action.effect.toUpperCase()}] ${action.description}`,
        parameters: action.inputSchema,
      },
    }));
  }

  /**
   * Invoke a registered action by name (with or without `website_` prefix).
   */
  async invoke(rawName, args = {}, context = {}) {
    const name = rawName.startsWith("website_") ? rawName.slice("website_".length) : rawName;
    const action = this.actions.get(name);
    if (!action) {
      return {
        status: "error",
        action: name,
        error: `Unknown site action "${name}".`,
      };
    }

    const parsedArgs = args && typeof args === "object" ? args : {};
    const validationErrors = validateJsonSchema(action.inputSchema, parsedArgs);
    if (validationErrors.length > 0) {
      return {
        status: "error",
        action: name,
        error: `Invalid arguments for "${name}": ${validationErrors.join("; ")}`,
      };
    }

    // Runtime-owned confirmation gate (MVP Profile 0.3 §3.1 & §5)
    if (action.requireConfirm || action.effect === "irreversible") {
      if (typeof this.confirmAction !== "function") {
        return {
          status: "cancelled",
          action: name,
          reason: "No interactive confirmation handler available; fail-closed.",
        };
      }
      const approved = await this.confirmAction({
        action: name,
        origin: this.origin,
        effect: action.effect,
        description: action.description,
        arguments: parsedArgs,
      });
      if (!approved) {
        return {
          status: "cancelled",
          action: name,
          reason: "Visitor declined the irreversible action.",
        };
      }
    }

    const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      const result = await action.execute(parsedArgs, { ...context, requestId });
      return {
        status: "succeeded",
        action: name,
        effect: action.effect,
        requestId,
        result,
      };
    } catch (err) {
      const isTimeoutOrDisconnect = /timeout|abort|network|disconnect/i.test(err?.message || "");
      return {
        status: action.effect !== "read" && isTimeoutOrDisconnect ? "unknown" : "error",
        action: name,
        effect: action.effect,
        requestId,
        error: err?.message || String(err),
      };
    }
  }
}

/**
 * Register Pico's complete suite of local website actions on a SiteActionRegistry.
 */
export function registerPicoSiteActions(registry, { memory, skills, ledger, auditPeer, getSnapshot }) {
  registry.register({
    name: "get_workspace_snapshot",
    description:
      "Read the current Pico workspace state: context file lengths, skill index count, memory nudge status, checkpoints, and receipt chain integrity.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const chain = await ledger.verifyChain();
      return {
        memory: memory.getSnapshot(),
        skillsCount: skills.listIndex().length,
        receiptChain: chain,
        ...(typeof getSnapshot === "function" ? getSnapshot() : {}),
      };
    },
  });

  registry.register({
    name: "read_context_file",
    description: "Read one of the browser-local Hermes context files: SOUL.md, USER.md, or MEMORY.md.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", enum: ["SOUL.md", "USER.md", "MEMORY.md"] },
      },
      required: ["file"],
      additionalProperties: false,
    },
    execute: async ({ file }) => ({
      file,
      content: memory.readFile(file),
    }),
  });

  registry.register({
    name: "update_context_file",
    description:
      "Append a concise durable entry to or replace SOUL.md, USER.md, or MEMORY.md. Automatically snapshots a rollback checkpoint before replacing.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", enum: ["SOUL.md", "USER.md", "MEMORY.md"] },
        content: { type: "string", minLength: 3, maxLength: 3200 },
        mode: { type: "string", enum: ["append", "replace"] },
        reason: { type: "string", maxLength: 140 },
      },
      required: ["file", "content"],
      additionalProperties: false,
    },
    execute: async ({ file, content, mode = "append", reason = "agent consolidation" }) => {
      return memory.updateFile(file, content, { mode, reason });
    },
  });

  registry.register({
    name: "search_memory_fts",
    description:
      "Run client-side BM25 Full-Text Search across MEMORY.md, USER.md, SOUL.md, and past cross-session summaries.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 200 },
        limit: { type: "integer", minimum: 1, maximum: 12 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async ({ query, limit = 6 }) => ({
      query,
      hits: memory.searchFts(query, { limit }),
    }),
  });

  registry.register({
    name: "list_skills_index",
    description:
      "List lightweight progressive-disclosure metadata for all installed SKILL.md procedural skills (without loading full bodies).",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({
      skills: skills.listIndex(),
    }),
  });

  registry.register({
    name: "load_skill_detail",
    description: "Load the full SKILL.md body and frontmatter for a specific skill slug on demand.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 2, maxLength: 64 },
      },
      required: ["name"],
      additionalProperties: false,
    },
    execute: async ({ name }) => {
      const skill = skills.loadSkill(name, { countUse: true });
      if (!skill) return { ok: false, reason: `Skill "${name}" was not found.` };
      return { ok: true, skill };
    },
  });

  registry.register({
    name: "save_skill",
    description:
      "Create or refine an agentskills.io-compatible SKILL.md procedural skill in the browser Skill Foundry.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 2, maxLength: 64 },
        description: { type: "string", minLength: 8, maxLength: 300 },
        version: { type: "string", maxLength: 20 },
        tags: { type: "array", items: { type: "string" } },
        triggers: { type: "array", items: { type: "string" } },
        visibility: { type: "string", enum: ["public", "private"] },
        body: { type: "string", minLength: 16, maxLength: 6000 },
      },
      required: ["name", "description", "body"],
      additionalProperties: false,
    },
    execute: async (args) => skills.saveSkill(args),
  });

  registry.register({
    name: "create_checkpoint",
    description: "Create a named rollback checkpoint of SOUL.md, USER.md, and MEMORY.md.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string", minLength: 2, maxLength: 120 },
      },
      required: ["label"],
      additionalProperties: false,
    },
    execute: async ({ label }) => memory.createCheckpoint(label),
  });

  registry.register({
    name: "rollback_checkpoint",
    description:
      "Irreversibly restore SOUL.md, USER.md, and MEMORY.md to a prior checkpoint (requires explicit visitor confirmation).",
    effect: "irreversible",
    requireConfirm: true,
    inputSchema: {
      type: "object",
      properties: {
        checkpoint_id: { type: "string", maxLength: 80 },
      },
      additionalProperties: false,
    },
    execute: async ({ checkpoint_id }) => memory.rollback(checkpoint_id),
  });

  registry.register({
    name: "audit_peer_manifest",
    description:
      "Fetch and audit an external Open Agentic Website against MVP Profile 0.3 (manifest schema, CORS header, .network.json validation, front_man resolution, peer policy, action bridge).",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 8, maxLength: 400 },
      },
      required: ["url"],
      additionalProperties: false,
    },
    execute: async ({ url }, context) => {
      if (typeof auditPeer !== "function") {
        return { ok: false, reason: "Peer auditor is not configured." };
      }
      return auditPeer(url, context);
    },
  });

  registry.register({
    name: "export_trajectory_jsonl",
    description:
      "Verify the SHA-256 hash chain of execution receipts and return a sanitized JSONL trajectory snapshot.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      const verification = await ledger.verifyChain();
      return {
        verification,
        entryCount: ledger.entries.length,
        jsonlPreview: ledger.exportJsonl().slice(0, 2000),
      };
    },
  });
}

// Also export registerActions for nsDeploy manifest compatibility
export function registerActions(facade) {
  if (facade && typeof facade.register === "function") {
    facade.register({
      name: "get_workspace_snapshot",
      description: "Read public workspace metadata.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => ({ status: "ready", brand: "Pico" }),
    });
  }
}
