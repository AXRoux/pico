/**
 * runtime/hocon-parser.js
 *
 * Parses Neuro SAN JSON and HOCON agent network definitions and validates them
 * strictly against the Worldwide Agentic Web MVP Profile 0.3 specification.
 *
 * Works identically in browsers and Node.js (>= 22) with zero dependencies.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Parse a JSON or subset-HOCON document into a plain JS object.
 * Supports:
 * - Standard JSON
 * - Line comments (`# ...` and `// ...`) outside strings
 * - Optional commas between object properties and array elements
 * - Trailing commas
 * - Rejects unresolved `${...}` environment substitutions or `include` directives
 *   (MVP 0.3 §2 requires published network artifacts to be fully resolved).
 *
 * @param {string|object} input
 * @returns {object}
 */
export function parseHocon(input) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return structuredClone(input);
  }
  if (typeof input !== "string") {
    throw new Error("Network definition must be a JSON/HOCON string or object.");
  }

  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Network definition is empty.");
  }

  // Fast path for strict JSON.
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Top-level network definition must be an object.");
    }
    assertNoUnresolvedDirectives(parsed);
    return parsed;
  } catch (jsonErr) {
    // Fall through to HOCON normalization unless it was already valid JSON with wrong shape.
    if (jsonErr.message.startsWith("Top-level") || jsonErr.message.startsWith("Unresolved")) {
      throw jsonErr;
    }
  }

  const normalized = normalizeHoconToJson(trimmed);
  let parsed;
  try {
    parsed = JSON.parse(normalized);
  } catch (err) {
    throw new Error(`Malformed HOCON/JSON network definition: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Top-level network definition must be an object.");
  }
  assertNoUnresolvedDirectives(parsed);
  return parsed;
}

/**
 * Strip comments and insert missing commas in simple HOCON object/array syntax.
 * Rejects unresolved `include` statements outside strings.
 * @param {string} src
 * @returns {string}
 */
function normalizeHoconToJson(src) {
  // 1. Strip # and // comments outside double-quoted strings, and check for bare `include`.
  let stripped = "";
  let inString = false;
  let escape = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inString) {
      stripped += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }

    if (ch === "#" || (ch === "/" && next === "/")) {
      while (i < src.length && src[i] !== "\n") i++;
      stripped += "\n";
      continue;
    }

    if (
      src.startsWith("include ", i) &&
      (i === 0 || /\s/.test(src[i - 1]))
    ) {
      throw new Error(
        "Unresolved HOCON `include` directive is forbidden in published web networks (MVP 0.3 §2)."
      );
    }

    stripped += ch;
  }

  // 2. Tokenize minimally to insert missing commas between adjacent values/keys across newlines
  //    and strip trailing commas before } or ].
  const lines = stripped.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    out.push(line);
  }

  const joined = [];
  for (let i = 0; i < out.length; i++) {
    let cur = out[i];
    const next = out[i + 1];
    if (next) {
      const endsValue = /["}\]\d]|true|false|null$/.test(cur);
      const nextStartsEntry = /^["{\[\-\d]|^true\b|^false\b|^null\b/.test(next);
      const curHasTrailingPunct = /[,:{\[]$/.test(cur);
      const nextCloses = /^[}\]]/.test(next);
      if (endsValue && nextStartsEntry && !curHasTrailingPunct && !nextCloses) {
        cur += ",";
      }
    }
    joined.push(cur);
  }

  // Remove trailing commas before } or ] outside strings.
  const raw = joined.join("\n").replace(/,\s*([}\]])/g, "$1");
  return raw;
}

/**
 * Recursively reject unresolved `${...}` HOCON environment substitutions.
 * @param {unknown} node
 */
function assertNoUnresolvedDirectives(node) {
  if (typeof node === "string") {
    if (/\$\{[^}]+\}/.test(node)) {
      throw new Error(
        "Unresolved HOCON `${...}` substitution is forbidden in published web networks (MVP 0.3 §2)."
      );
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) assertNoUnresolvedDirectives(item);
    return;
  }
  if (node && typeof node === "object") {
    for (const val of Object.values(node)) assertNoUnresolvedDirectives(val);
  }
}

/**
 * Parse a peer agent-network URL into `{ base, networkName, origin, manifestUrl }`.
 * Per MVP Profile 0.3 §3.2:
 *   "A peer network is identified by an HTTP or HTTPS URL whose final path component
 *    is its published network name. The preceding path is the site base."
 *
 * @param {string} rawUrl
 * @param {{ allowHttpLoopback?: boolean }} [options]
 */
export function parseExternalAgentUrl(rawUrl, { allowHttpLoopback = true } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new Error("Peer agent URL must be a non-empty string.");
  }
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid peer agent URL: "${rawUrl}"`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Unsupported peer URL protocol "${url.protocol}" (expected https or loopback http).`);
  }

  if (url.protocol === "http:") {
    const isLoopback = LOOPBACK_HOSTS.has(url.hostname);
    if (!allowHttpLoopback || !isLoopback) {
      throw new Error(`HTTPS is required for non-loopback peer origin "${url.origin}" (MVP 0.3 §3.2).`);
    }
  }

  if (url.username || url.password) {
    throw new Error("Peer agent URLs must not embed credentials.");
  }

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`Peer agent URL "${rawUrl}" must end with a network name path segment.`);
  }

  const networkName = decodeURIComponent(segments[segments.length - 1]);
  const basePath = segments.length > 1 ? `/${segments.slice(0, -1).join("/")}` : "";
  const base = `${url.origin}${basePath}`;
  const manifestUrl = `${base}/agent-manifest.json`;

  return {
    url: `${base}/${encodeURIComponent(networkName)}`,
    origin: url.origin,
    base,
    networkName,
    manifestUrl,
  };
}

/**
 * Resolve `{placeholder}` replacement strings from `network.commondefs.replacement_strings`.
 * @param {string} text
 * @param {Record<string, string>} replacements
 * @returns {string}
 */
export function resolveInstructions(text, replacements = {}) {
  if (typeof text !== "string") return "";
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(replacements, key)
      ? String(replacements[key])
      : match;
  });
}

/**
 * Validate a Neuro SAN agent network object against MVP Profile 0.3 §2.1 & §3.1.
 *
 * Returns `{ valid, errors, warnings, summary, agentsByName, resolvedAgents }`.
 *
 * @param {object} network
 * @param {{ frontMan?: string, links?: Record<string, string> }} [options]
 */
export function validateNetwork(network, { frontMan, links = {} } = {}) {
  const errors = [];
  const warnings = [];
  const agentsByName = new Map();

  if (!network || typeof network !== "object" || Array.isArray(network)) {
    return {
      valid: false,
      errors: ["Network definition must be a JSON object."],
      warnings,
      summary: null,
      agentsByName,
      resolvedAgents: [],
    };
  }

  if (!Array.isArray(network.tools) || network.tools.length === 0) {
    errors.push("Network must contain a non-empty top-level `tools` array of agent definitions.");
  }

  const replacements = network.commondefs?.replacement_strings || {};

  // Pass 1: collect agents, check duplicates & required fields.
  const externalRefs = [];
  const mcpRefs = [];

  if (Array.isArray(network.tools)) {
    for (let idx = 0; idx < network.tools.length; idx++) {
      const agent = network.tools[idx];
      if (!agent || typeof agent !== "object") {
        errors.push(`Agent at index ${idx} is not an object.`);
        continue;
      }
      if (typeof agent.name !== "string" || !/^[a-zA-Z0-9_\-.]+$/.test(agent.name)) {
        errors.push(`Agent at index ${idx} has missing or invalid \`name\`.`);
        continue;
      }
      if (agentsByName.has(agent.name)) {
        errors.push(`Duplicate agent name "${agent.name}" within network.`);
        continue;
      }
      if (agent.class && typeof agent.class === "string") {
        errors.push(
          `Agent "${agent.name}" declares unsupported server-side coded-tool class "${agent.class}" (MVP 0.3 §2.2/§3.1).`
        );
      }
      if (!agent.function || typeof agent.function.description !== "string" || !agent.function.description.trim()) {
        errors.push(`Agent "${agent.name}" must provide \`function.description\`.`);
      }
      if (agent.function?.parameters) {
        if (typeof agent.function.parameters !== "object" || agent.function.parameters.type !== "object") {
          warnings.push(`Agent "${agent.name}" \`function.parameters\` should be a JSON Schema object.`);
        }
      }
      if (typeof agent.instructions !== "string" || !agent.instructions.trim()) {
        errors.push(`Agent "${agent.name}" must provide non-empty \`instructions\`.`);
      }
      if (agent.tools !== undefined && !Array.isArray(agent.tools)) {
        errors.push(`Agent "${agent.name}" \`tools\` must be an array.`);
      }

      agentsByName.set(agent.name, {
        ...agent,
        resolvedInstructions: resolveInstructions(agent.instructions || "", replacements),
        tools: Array.isArray(agent.tools) ? agent.tools : [],
      });
    }
  }

  // Front agent validation
  const expectedFront = frontMan || (Array.isArray(network.tools) && network.tools[0]?.name) || null;
  if (!expectedFront || !agentsByName.has(expectedFront)) {
    errors.push(
      `Invalid front agent "${expectedFront || "(missing)"}": not found in network \`tools\`.`
    );
  }

  // Pass 2: validate downstream tool references (internal agents, external peer URLs, MCP objects, or links.json aliases).
  for (const agent of agentsByName.values()) {
    for (const ref of agent.tools) {
      if (typeof ref === "string") {
        if (/^https?:\/\//i.test(ref)) {
          try {
            const parsed = parseExternalAgentUrl(ref);
            externalRefs.push({ from: agent.name, ...parsed });
          } catch (err) {
            errors.push(`Agent "${agent.name}" has invalid external peer reference "${ref}": ${err.message}`);
          }
        } else if (agentsByName.has(ref)) {
          // Valid internal agent reference
        } else if (links[ref]) {
          try {
            const parsed = parseExternalAgentUrl(links[ref]);
            externalRefs.push({ from: agent.name, alias: ref, ...parsed });
          } catch (err) {
            errors.push(`Agent "${agent.name}" link alias "${ref}" resolves to invalid URL: ${err.message}`);
          }
        } else {
          errors.push(`Agent "${agent.name}" references missing internal agent or unresolved link "${ref}".`);
        }
      } else if (ref && typeof ref === "object" && typeof ref.url === "string") {
        try {
          const mcpUrl = new URL(ref.url);
          if (!["http:", "https:"].includes(mcpUrl.protocol)) {
            throw new Error("MCP URL must use http or https.");
          }
          mcpRefs.push({ from: agent.name, url: mcpUrl.href, tools: ref.tools || null });
        } catch (err) {
          errors.push(`Agent "${agent.name}" has invalid MCP reference: ${err.message}`);
        }
      } else {
        errors.push(`Agent "${agent.name}" contains an invalid tool entry: ${JSON.stringify(ref)}`);
      }
    }
  }

  // Pass 3: reachability check from front agent
  const reachable = new Set();
  if (expectedFront && agentsByName.has(expectedFront)) {
    const queue = [expectedFront];
    while (queue.length > 0) {
      const current = queue.shift();
      if (reachable.has(current)) continue;
      reachable.add(current);
      const agent = agentsByName.get(current);
      for (const ref of agent.tools) {
        if (typeof ref === "string" && agentsByName.has(ref) && !reachable.has(ref)) {
          queue.push(ref);
        }
      }
    }
    for (const name of agentsByName.keys()) {
      if (!reachable.has(name)) {
        warnings.push(`Internal agent "${name}" is not reachable from front agent "${expectedFront}".`);
      }
    }
  }

  // Check for placeholder TODOs
  const serialized = JSON.stringify(network);
  if (/\bTODO\b|\bFIXME\b/.test(serialized)) {
    warnings.push("Network definition contains TODO/FIXME placeholders.");
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    agentsByName,
    resolvedAgents: Array.from(agentsByName.values()),
    summary: {
      name: network.metadata?.name || null,
      description: network.metadata?.description || "",
      frontMan: expectedFront,
      agentCount: agentsByName.size,
      reachableCount: reachable.size,
      externalPeers: externalRefs,
      mcpServers: mcpRefs,
      maxSteps: network.max_steps ?? 12,
      maxDepth: network.max_depth ?? 4,
      maxRemoteCalls: network.max_remote_calls ?? 4,
      timeoutMs: network.timeout_ms ?? 60000,
    },
  };
}

/**
 * Validate an Open Agentic Web `agent-manifest.json` object against MVP Profile 0.3 §3.3.
 * @param {object} manifest
 */
export function validateManifest(manifest) {
  const errors = [];
  const warnings = [];

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { valid: false, errors: ["Manifest must be a JSON object."], warnings };
  }

  if (!Array.isArray(manifest.networks) || manifest.networks.length === 0) {
    errors.push("Manifest must declare a non-empty `networks` array.");
  } else {
    const seen = new Set();
    for (let i = 0; i < manifest.networks.length; i++) {
      const entry = manifest.networks[i];
      if (!entry || typeof entry !== "object") {
        errors.push(`networks[${i}] must be an object.`);
        continue;
      }
      if (!entry.name || typeof entry.name !== "string") {
        errors.push(`networks[${i}] missing \`name\`.`);
      } else if (seen.has(entry.name)) {
        errors.push(`Duplicate network name "${entry.name}" in manifest.`);
      } else {
        seen.add(entry.name);
      }
      if (!entry.front_man || typeof entry.front_man !== "string") {
        errors.push(`networks[${i}] ("${entry.name || "?"}") missing \`front_man\`.`);
      }
      if (!entry.hocon || typeof entry.hocon !== "string") {
        errors.push(`networks[${i}] ("${entry.name || "?"}") missing \`hocon\` path/URL.`);
      }
    }
  }

  if (!manifest.llm_router || typeof manifest.llm_router !== "object") {
    warnings.push("Manifest omits `llm_router` metadata.");
  }

  if (!manifest.peer_policy || typeof manifest.peer_policy !== "object") {
    warnings.push("Manifest omits `peer_policy`; runtime will default to closed policy.");
  } else if (!["closed", "open"].includes(manifest.peer_policy.mode)) {
    errors.push(`Invalid peer_policy.mode "${manifest.peer_policy.mode}" (expected "closed" or "open").`);
  }

  if (manifest.allowed_peers !== undefined && !Array.isArray(manifest.allowed_peers)) {
    errors.push("`allowed_peers` must be an array of origin strings.");
  }

  return { valid: errors.length === 0, errors, warnings };
}
