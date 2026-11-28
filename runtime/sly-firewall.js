/**
 * runtime/sly-firewall.js
 *
 * Enforces Worldwide Agentic Web MVP Profile 0.3 §2.1 & §5:
 * - Private context (`sly_data`) is strictly deny-by-default across all boundaries.
 * - Destination-scoped allowlists permit only explicitly named fields.
 * - Secret/credential scrubbing guarantees BYOK API keys never leak into prompts,
 *   traces, action arguments, or peer requests.
 * - Cryptographic SHA-256 hash-chained audit ledger records every security decision.
 */

const SECRET_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{16,}/g,
  /sk-or-v1-[a-zA-Z0-9_-]{16,}/g,
  /otari_[a-zA-Z0-9_-]{12,}/gi,
  /Bearer\s+[a-zA-Z0-9._-]{16,}/gi,
  /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["']?[a-zA-Z0-9._-]{12,}["']?/gi,
];

/**
 * Filter `sly_data` across an invocation boundary (internal agent hop or external peer hop).
 *
 * Per MVP Profile 0.3 §5:
 * - Deny-by-default across boundaries.
 * - Cross-origin peer hops NEVER inherit fields unless explicitly listed in a
 *   destination-scoped allow rule for that exact destination network identity.
 *
 * @param {object} slyData
 * @param {{
 *   direction: "to_downstream" | "from_downstream",
 *   destinationId: string,
 *   isPeerBoundary?: boolean,
 *   allowedFields?: string[],
 *   destinationPolicies?: Record<string, string[]>,
 *   knownSecrets?: string[],
 * }} options
 */
export function filterSlyData(
  slyData,
  {
    direction = "to_downstream",
    destinationId = "unknown",
    isPeerBoundary = false,
    allowedFields = [],
    destinationPolicies = {},
    knownSecrets = [],
  } = {}
) {
  const input = slyData && typeof slyData === "object" && !Array.isArray(slyData) ? slyData : {};
  const passed = {};
  const blocked = [];

  // Across a peer boundary, ONLY an explicit destination-scoped policy can allow a field.
  // Internal hops can use the agent's `allow.to_downstream.sly_data` / `allow.from_downstream.sly_data`.
  const effectiveAllow = new Set(
    isPeerBoundary
      ? Array.isArray(destinationPolicies[destinationId])
        ? destinationPolicies[destinationId]
        : []
      : Array.isArray(allowedFields)
        ? allowedFields
        : []
  );

  for (const [key, value] of Object.entries(input)) {
    // Never forward fields named like secrets/keys even if accidentally listed.
    if (/key|secret|token|password|credential|auth/i.test(key)) {
      blocked.push({ field: key, reason: "credential_field_hard_blocked" });
      continue;
    }

    if (!effectiveAllow.has(key)) {
      blocked.push({
        field: key,
        reason: isPeerBoundary ? "peer_boundary_deny_by_default" : "not_in_allowlist",
      });
      continue;
    }

    passed[key] = scrubSecrets(value, knownSecrets);
  }

  return {
    direction,
    destinationId,
    isPeerBoundary,
    passed,
    passedKeys: Object.keys(passed),
    blocked,
    blockedKeys: blocked.map((b) => b.field),
  };
}

/**
 * Recursively redact any known secret strings or common API key patterns from data.
 *
 * @param {unknown} value
 * @param {string[]} [knownSecrets]
 * @returns {unknown}
 */
export function scrubSecrets(value, knownSecrets = []) {
  const activeSecrets = knownSecrets.filter((s) => typeof s === "string" && s.length >= 6);

  if (typeof value === "string") {
    let out = value;
    for (const secret of activeSecrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join("[REDACTED_KEY]");
      }
    }
    for (const regex of SECRET_PATTERNS) {
      out = out.replace(regex, "[REDACTED_SECRET]");
    }
    return out;
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item, activeSecrets));
  }

  if (value && typeof value === "object") {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(api_?key|authorization|secret|token|password)$/i.test(k)) {
        clean[k] = "[REDACTED]";
      } else {
        clean[k] = scrubSecrets(v, activeSecrets);
      }
    }
    return clean;
  }

  return value;
}

/**
 * Compute SHA-256 hex digest using Web Crypto API (browser + Node >= 20).
 * @param {string} message
 * @returns {Promise<string>}
 */
export async function sha256Hex(message) {
  const data = new TextEncoder().encode(message);
  const hashBuffer = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Canonical JSON stringification with sorted object keys for deterministic hashing.
 * @param {unknown} obj
 * @returns {string}
 */
export function canonicalJson(obj) {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Hash-chained observable receipt ledger (MVP 0.3 §5 "Observable execution").
 * Every appended event links cryptographically to the previous event's SHA-256 hash
 * and scrubs all secrets before persistence.
 */
export class ReceiptLedger {
  constructor({ getKnownSecrets = () => [] } = {}) {
    this.entries = [];
    this.getKnownSecrets = getKnownSecrets;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async append(type, payload = {}) {
    const prevHash = this.entries.length > 0 ? this.entries[this.entries.length - 1].hash : "GENESIS";
    const secrets = this.getKnownSecrets();
    const sanitized = scrubSecrets(payload, secrets);

    const record = {
      seq: this.entries.length + 1,
      ts: new Date().toISOString(),
      type,
      payload: sanitized,
      prevHash,
    };

    const hash = await sha256Hex(canonicalJson(record));
    const entry = { ...record, hash };
    this.entries.push(entry);

    for (const fn of this.listeners) {
      try {
        fn(entry);
      } catch {
        // Never allow UI observer errors to break runtime execution.
      }
    }
    return entry;
  }

  /**
   * Verify the cryptographic integrity of the entire receipt chain.
   * Detects any 1-byte tampering or missing/reordered entry.
   */
  async verifyChain() {
    let expectedPrev = "GENESIS";
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (entry.prevHash !== expectedPrev) {
        return { valid: false, brokenAtSeq: entry.seq, reason: "prevHash_mismatch" };
      }
      const { hash, ...record } = entry;
      const recomputed = await sha256Hex(canonicalJson(record));
      if (recomputed !== hash) {
        return { valid: false, brokenAtSeq: entry.seq, reason: "digest_mismatch" };
      }
      expectedPrev = hash;
    }
    return {
      valid: true,
      count: this.entries.length,
      headHash: this.entries.length ? this.entries[this.entries.length - 1].hash : "GENESIS",
    };
  }

  exportJsonl() {
    return this.entries.map((e) => JSON.stringify(e)).join("\n");
  }

  clear() {
    this.entries = [];
  }
}
