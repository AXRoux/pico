/**
 * runtime/peer-bridge.js
 *
 * Implements:
 * 1. Open Agentic Web MVP Profile 0.3 Peer Manifest & Network Loader (`fetchPeerNetwork`)
 * 2. Live Peer Conformance Auditor (`auditPeerSite`)
 * 3. `nsdeploy-actions-v1` wire-compatible Cross-Origin Action Bridge Client & Server
 *    (MessageChannel over hidden sandboxed iframe for read-only actions)
 */

import {
  parseExternalAgentUrl,
  parseHocon,
  validateManifest,
  validateNetwork,
} from "./hocon-parser.js";
import { validateJsonSchema } from "./site-actions.js";

export const BRIDGE_PROTOCOL = "nsdeploy-actions-v1";

/**
 * Resolve a relative asset path strictly within the same origin as `base`.
 */
export function sameOriginAsset(base, assetPath) {
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  const url = new URL(assetPath, normalizedBase);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Asset URL must use http or https.");
  }
  if (url.origin !== new URL(normalizedBase).origin) {
    throw new Error("Bridge/action assets must belong to their publishing origin.");
  }
  if (url.username || url.password) {
    throw new Error("Asset URLs must not contain credentials.");
  }
  return url.href;
}

/**
 * Fetch and validate a peer site's manifest and exact named network (MVP 0.3 §3.2).
 * Never sends credentials (`credentials: "omit"`).
 *
 * @param {string} peerNetworkUrl  e.g. "http://localhost:8081/field_notes"
 * @param {{ fetchImpl?: typeof fetch }} [options]
 */
export async function fetchPeerNetwork(peerNetworkUrl, { fetchImpl = globalThis.fetch } = {}) {
  const parsed = parseExternalAgentUrl(peerNetworkUrl);

  const manifestRes = await fetchImpl(parsed.manifestUrl, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
  });
  if (!manifestRes.ok) {
    throw new Error(
      `Failed to fetch peer manifest at ${parsed.manifestUrl} (HTTP ${manifestRes.status}).`
    );
  }

  const manifest = await manifestRes.json();
  const manifestCheck = validateManifest(manifest);
  if (!manifestCheck.valid) {
    throw new Error(
      `Peer manifest at ${parsed.manifestUrl} is invalid: ${manifestCheck.errors.join("; ")}`
    );
  }

  // MVP 0.3 §3.2 step 5: exact match on network name; fail closed if absent.
  const entry = manifest.networks.find((n) => n.name === parsed.networkName);
  if (!entry) {
    throw new Error(
      `Peer manifest at ${parsed.manifestUrl} does not publish exact network "${parsed.networkName}".`
    );
  }

  const networkUrl = new URL(entry.hocon, `${parsed.base}/`).href;
  const networkRes = await fetchImpl(networkUrl, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
  });
  if (!networkRes.ok) {
    throw new Error(`Failed to fetch peer network at ${networkUrl} (HTTP ${networkRes.status}).`);
  }

  const networkText = await networkRes.text();
  const networkObj = parseHocon(networkText);
  const networkCheck = validateNetwork(networkObj, { frontMan: entry.front_man });
  if (!networkCheck.valid) {
    throw new Error(
      `Peer network "${parsed.networkName}" failed validation: ${networkCheck.errors.join("; ")}`
    );
  }

  let bridgeUrl = null;
  if (manifest.actions?.bridge) {
    try {
      bridgeUrl = sameOriginAsset(parsed.base, manifest.actions.bridge);
    } catch {
      bridgeUrl = null;
    }
  }

  return {
    parsed,
    manifest,
    manifestEntry: entry,
    networkUrl,
    network: networkObj,
    validation: networkCheck,
    bridgeUrl,
  };
}

/**
 * Audit any Open Agentic Web site URL (either site base URL or full network URL)
 * against MVP Profile 0.3. Never throws on HTTP/CORS failure; returns structured checks.
 */
export async function auditPeerSite(rawUrl, { fetchImpl = globalThis.fetch } = {}) {
  const checks = [];
  let baseUrl;
  let targetNetworkName = null;

  try {
    const u = new URL(rawUrl.trim());
    if (!["http:", "https:"].includes(u.protocol)) {
      throw new Error("Only http(s) URLs are supported.");
    }
    const cleanPath = u.pathname.replace(/\/+$/, "");
    // Determine if the URL ends with a network name or is a site root
    if (cleanPath && !cleanPath.endsWith(".json") && !cleanPath.endsWith(".html")) {
      // Try manifest directly at base first; if 404, try parent path as peer network URL
      baseUrl = `${u.origin}${cleanPath}`;
    } else {
      baseUrl = u.origin;
    }
  } catch (err) {
    return {
      ok: false,
      url: rawUrl,
      verdict: "INVALID_URL",
      score: 0,
      checks: [{ id: "url", label: "Valid HTTP(S) URL", pass: false, detail: err.message }],
    };
  }

  let manifestUrl = `${baseUrl}/agent-manifest.json`;
  let manifestRes = null;

  const tryFetch = async (url) => {
    try {
      return { res: await fetchImpl(url, { method: "GET", mode: "cors", credentials: "omit" }) };
    } catch (error) {
      return { error };
    }
  };

  // 1. Treat the URL as a site base first (e.g. "https://site.example" or "https://host/subpath").
  const first = await tryFetch(manifestUrl);
  manifestRes = first.res || null;
  let fetchError = first.error || null;

  // 2. Otherwise treat the final path segment as the network name (MVP 0.3 §3.2). In browsers a
  //    404 without CORS headers throws instead of returning !ok, so a thrown probe must retry too.
  if (!manifestRes || !manifestRes.ok) {
    let parsedPeer = null;
    try {
      parsedPeer = parseExternalAgentUrl(rawUrl);
    } catch {
      parsedPeer = null;
    }
    if (parsedPeer && parsedPeer.manifestUrl !== manifestUrl) {
      const retry = await tryFetch(parsedPeer.manifestUrl);
      if (retry.res && retry.res.ok) {
        manifestRes = retry.res;
        fetchError = null;
        manifestUrl = parsedPeer.manifestUrl;
        baseUrl = parsedPeer.base;
        targetNetworkName = parsedPeer.networkName;
      } else if (!manifestRes) {
        manifestRes = retry.res || null;
        fetchError = retry.error || fetchError;
      }
    }
  }

  if (!manifestRes) {
    checks.push({
      id: "manifest_fetch",
      label: "Fetch agent-manifest.json (CORS)",
      pass: false,
      detail: `Blocked by CORS or unreachable: ${fetchError?.message || "no response"}`,
    });
    return {
      ok: false,
      url: rawUrl,
      manifestUrl,
      verdict: "UNREACHABLE_OR_CORS_BLOCKED",
      score: 0,
      checks,
    };
  }

  const acaoManifest = manifestRes.headers?.get?.("access-control-allow-origin") || null;
  checks.push({
    id: "manifest_fetch",
    label: "Fetch agent-manifest.json",
    pass: manifestRes.ok,
    detail: `HTTP ${manifestRes.status}${acaoManifest ? ` · ACAO: ${acaoManifest}` : ""}`,
  });

  if (!manifestRes.ok) {
    return {
      ok: false,
      url: rawUrl,
      manifestUrl,
      verdict: "MISSING_MANIFEST",
      score: 0,
      checks,
    };
  }

  let manifest;
  try {
    manifest = await manifestRes.json();
  } catch (err) {
    checks.push({
      id: "manifest_json",
      label: "Parse agent-manifest.json",
      pass: false,
      detail: `Invalid JSON: ${err.message}`,
    });
    return { ok: false, url: rawUrl, manifestUrl, verdict: "MALFORMED_MANIFEST", score: 15, checks };
  }

  const manifestValidation = validateManifest(manifest);
  checks.push({
    id: "manifest_schema",
    label: "Manifest MVP 0.3 Schema",
    pass: manifestValidation.valid,
    detail: manifestValidation.valid
      ? `${manifest.networks.length} network(s) declared · peer_policy: ${manifest.peer_policy?.mode || "default(closed)"}`
      : manifestValidation.errors.join("; "),
  });

  const entry = targetNetworkName
    ? manifest.networks?.find((n) => n.name === targetNetworkName)
    : manifest.networks?.[0];

  if (!entry) {
    checks.push({
      id: "network_entry",
      label: "Exact Network Name Resolution",
      pass: false,
      detail: `Requested network "${targetNetworkName}" not listed in manifest.`,
    });
    return { ok: false, url: rawUrl, manifestUrl, manifest, verdict: "NETWORK_NOT_FOUND", score: 30, checks };
  }

  const networkUrl = new URL(entry.hocon, `${baseUrl}/`).href;
  let networkValidation = null;
  let networkObj = null;

  try {
    const netRes = await fetchImpl(networkUrl, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
    });
    const acaoNet = netRes.headers?.get?.("access-control-allow-origin") || null;
    checks.push({
      id: "network_fetch",
      label: `Fetch ${entry.hocon}`,
      pass: netRes.ok,
      detail: `HTTP ${netRes.status}${acaoNet ? ` · ACAO: ${acaoNet}` : ""}`,
    });

    if (netRes.ok) {
      networkObj = parseHocon(await netRes.text());
      networkValidation = validateNetwork(networkObj, { frontMan: entry.front_man });
      checks.push({
        id: "network_schema",
        label: "Neuro SAN Network Graph Validation",
        pass: networkValidation.valid,
        detail: networkValidation.valid
          ? `front_man="${entry.front_man}", ${networkValidation.summary.agentCount} agent(s), ${networkValidation.summary.externalPeers.length} peer link(s)`
          : networkValidation.errors.join("; "),
      });
    }
  } catch (err) {
    checks.push({
      id: "network_fetch",
      label: `Fetch ${entry.hocon}`,
      pass: false,
      detail: `Failed to fetch/parse network: ${err.message}`,
    });
  }

  // Optional: check links.json
  try {
    const linksRes = await fetchImpl(`${baseUrl}/links.json`, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
    });
    checks.push({
      id: "links_json",
      label: "Public links.json (MVP 0.3 §3.3)",
      pass: linksRes.ok,
      detail: linksRes.ok ? "Published & readable" : `HTTP ${linksRes.status} (optional if no symbolic links)`,
      optional: true,
    });
  } catch {
    checks.push({
      id: "links_json",
      label: "Public links.json (MVP 0.3 §3.3)",
      pass: false,
      detail: "Not reachable (optional)",
      optional: true,
    });
  }

  // Optional: check action bridge
  let bridgeReady = false;
  if (manifest.actions?.bridge) {
    try {
      const bridgeUrl = sameOriginAsset(baseUrl, manifest.actions.bridge);
      const bridgeRes = await fetchImpl(bridgeUrl, {
        method: "GET",
        mode: "cors",
        credentials: "omit",
      });
      bridgeReady = bridgeRes.ok;
      checks.push({
        id: "action_bridge",
        label: "Action Bridge Reachable",
        pass: bridgeRes.ok,
        detail: bridgeRes.ok ? bridgeUrl : `HTTP ${bridgeRes.status}`,
        optional: true,
      });
    } catch (err) {
      checks.push({
        id: "action_bridge",
        label: "Action Bridge Reachable",
        pass: false,
        detail: err.message,
        optional: true,
      });
    }
  } else {
    checks.push({
      id: "action_bridge",
      label: "Action Bridge Declared",
      pass: false,
      detail: "No cross-origin bridge declared (declarative-only peer)",
      optional: true,
    });
  }

  const requiredChecks = checks.filter((c) => !c.optional);
  const passedRequired = requiredChecks.filter((c) => c.pass).length;
  const passedAll = checks.filter((c) => c.pass).length;
  const score = Math.round((passedAll / Math.max(1, checks.length)) * 100);
  const conformant = passedRequired === requiredChecks.length && requiredChecks.length >= 4;

  return {
    ok: conformant,
    verdict: conformant ? "CONFORMANT_MVP_0_3" : "NON_CONFORMANT",
    score,
    url: rawUrl,
    baseUrl,
    manifestUrl,
    networkUrl,
    brand: manifest.brand || entry.name,
    networkName: entry.name,
    frontMan: entry.front_man,
    peerPolicy: manifest.peer_policy?.mode || "closed",
    bridgeReady,
    agentCount: networkValidation?.summary?.agentCount || 0,
    agents: networkValidation?.resolvedAgents?.map((a) => ({
      name: a.name,
      description: a.function?.description || "",
      tools: a.tools,
    })) || [],
    checks,
  };
}

/**
 * Wire-compatible `nsdeploy-actions-v1` Action Bridge Client.
 * Connects to a peer's `bridge/action-bridge.html` in a hidden sandboxed iframe
 * to discover and execute read-only shared actions.
 */
export class ActionBridgeClient {
  constructor(bridgeUrl, { timeoutMs = 8000 } = {}) {
    this.bridgeUrl = bridgeUrl;
    this.timeoutMs = timeoutMs;
    this.origin = new URL(bridgeUrl).origin;
    this.port = null;
    this.frame = null;
    this.seq = 0;
    this.pending = new Map();
  }

  async connect() {
    if (this.port) return;
    if (typeof document === "undefined" || typeof MessageChannel === "undefined") {
      throw new Error("ActionBridgeClient requires a browser environment.");
    }

    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.title = "Open Agentic Web Action Bridge";
    frame.sandbox = "allow-scripts allow-same-origin";
    frame.src = this.bridgeUrl;
    this.frame = frame;

    const ready = new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new Error(
            `Action bridge at ${this.bridgeUrl} timed out. Check framing headers and callerOrigins.`
          )
        );
      }, this.timeoutMs);

      const onMessage = (event) => {
        if (
          event.source !== frame.contentWindow ||
          event.origin !== this.origin ||
          event.data?.protocol !== BRIDGE_PROTOCOL ||
          event.data?.type !== "ready"
        ) {
          return;
        }
        const channel = new MessageChannel();
        this.port = channel.port1;
        this.port.onmessage = ({ data }) => {
          const item = this.pending.get(data?.id);
          if (!item) return;
          this.pending.delete(data.id);
          clearTimeout(item.timer);
          if (data.ok) item.resolve(data.value);
          else item.reject(new Error(data.error || "Remote bridge action failed."));
        };
        frame.contentWindow.postMessage(
          { protocol: BRIDGE_PROTOCOL, type: "connect" },
          this.origin,
          [channel.port2]
        );
        cleanup();
        resolve();
      };

      window.addEventListener("message", onMessage);
    });

    document.body.append(frame);
    try {
      await ready;
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  request(type, payload = {}) {
    if (!this.port) return Promise.reject(new Error("Action bridge is not connected."));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Action bridge request timed out; outcome unknown."));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.port.postMessage({ ...payload, id, type });
    });
  }

  async getCatalog() {
    await this.connect();
    const catalog = await this.request("catalog");
    if (!Array.isArray(catalog)) throw new Error("Peer bridge returned invalid catalog.");
    return catalog;
  }

  async execute(name, args = {}, requestId = `req_${Date.now().toString(36)}`) {
    await this.connect();
    return this.request("execute", { name, args, requestId });
  }

  dispose() {
    this.port?.close();
    this.port = null;
    this.frame?.remove();
    this.frame = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Action bridge closed."));
    }
    this.pending.clear();
  }
}

/**
 * Wire-compatible `nsdeploy-actions-v1` Action Bridge Server.
 * Runs inside `bridge/action-bridge.html` on the publishing origin.
 * Enforces `callerOrigins`, forbids mutations inside hidden iframes, and validates schemas.
 */
export async function serveActionBridge() {
  const manifestRes = await fetch("./agent-manifest.json", { cache: "no-store" });
  if (!manifestRes.ok) {
    throw new Error(`Bridge manifest missing (HTTP ${manifestRes.status}).`);
  }
  const manifest = await manifestRes.json();
  const registered = new Map();

  if (manifest.actions?.module) {
    // Resolve relative to the bridge page's directory (not ".../action-bridge.html/").
    const modUrl = sameOriginAsset(new URL(".", location.href).href, manifest.actions.module);
    const mod = await import(modUrl);
    if (typeof mod.registerActions !== "function") {
      throw new Error("Bridge action module must export registerActions.");
    }
    await mod.registerActions({
      register(def) {
        registered.set(def.name, def);
      },
    });
  }

  const isAllowedCaller = (def, callerOrigin) => {
    const allowed = Array.isArray(def.callerOrigins) ? def.callerOrigins : [];
    // Never allow wildcard "*" on non-read actions (MVP 0.3 & reference runtime safety rule)
    if (def.effect !== "read" && allowed.includes("*")) return false;
    return allowed.includes("*") || allowed.includes(callerOrigin);
  };

  const target = window.opener || (window.parent !== window ? window.parent : null);
  let connected = false;

  const onConnect = (event) => {
    if (
      event.data?.protocol !== BRIDGE_PROTOCOL ||
      event.data?.type !== "connect" ||
      !event.ports?.[0]
    ) {
      return;
    }
    connected = true;
    const callerOrigin = event.origin;
    const port = event.ports[0];

    port.onmessage = async ({ data }) => {
      const { id, type } = data || {};
      try {
        if (type === "catalog") {
          const visible = Array.from(registered.values())
            .filter((def) => isAllowedCaller(def, callerOrigin))
            .map(({ execute, callerOrigins, ...meta }) => meta);
          port.postMessage({ id, ok: true, value: visible });
          return;
        }

        if (type === "execute") {
          const def = registered.get(data.name);
          if (!def || !isAllowedCaller(def, callerOrigin)) {
            throw new Error(`Action "${data.name}" is not shared with origin ${callerOrigin}.`);
          }
          if (def.effect !== "read" && window.top !== window) {
            throw new Error("Mutating bridge actions must run in a top-level window.");
          }
          const errors = validateJsonSchema(def.inputSchema, data.args || {});
          if (errors.length) {
            throw new Error(`Invalid arguments: ${errors.join("; ")}`);
          }
          const result = await def.execute(data.args || {}, {
            callerOrigin,
            requestId: data.requestId,
          });
          port.postMessage({ id, ok: true, value: result });
          return;
        }

        throw new Error(`Unsupported bridge request type "${type}".`);
      } catch (err) {
        port.postMessage({ id, ok: false, error: err?.message || String(err) });
      }
    };
  };

  window.addEventListener("message", onConnect);

  // Announce readiness until caller establishes the MessageChannel
  const announce = () => {
    if (connected || !target) return;
    target.postMessage({ protocol: BRIDGE_PROTOCOL, type: "ready" }, "*");
    setTimeout(announce, 150);
  };
  announce();
}
