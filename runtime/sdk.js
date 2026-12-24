/**
 * runtime/sdk.js
 *
 * Reusable Open-Source Community Building Block for the Open Agentic Web.
 *
 * Add Hermes-inspired persistent browser memory (SOUL.md / USER.md / MEMORY.md),
 * client-side BM25 cross-session recall, agentskills.io SKILL.md procedural skills,
 * and SHA-256 hash-chained sly_data receipts to ANY Open Agentic Website in 3 lines:
 *
 *   import { createPicoHarness } from "./runtime/sdk.js";
 *   const pico = await createPicoHarness({ manifestUrl: "./agent-manifest.json" });
 *   const result = await pico.ask("Audit a peer site and distill a SKILL.md");
 */

import { parseHocon } from "./hocon-parser.js";
import { HermesMemoryStore } from "./hermes-memory.js";
import { SkillFoundry } from "./skill-foundry.js";
import { ReceiptLedger } from "./sly-firewall.js";
import { LlmRouter } from "./llm-router.js";
import { SiteActionRegistry, registerPicoSiteActions } from "./site-actions.js";
import { auditPeerSite } from "./peer-bridge.js";
import { OawEngine } from "./oaw-engine.js";

/**
 * Bootstrap a complete, self-contained Pico Open Agentic Web harness.
 *
 * @param {{
 *   manifestUrl?: string,
 *   manifest?: object,
 *   network?: object,
 *   links?: object,
 *   storage?: Storage,
 *   fetchImpl?: typeof fetch,
 *   requestConsent?: (info: object) => Promise<{ approved: boolean, rememberOrigin?: boolean }>,
 *   confirmAction?: (info: object) => Promise<boolean>,
 *   onEvent?: (event: object) => void,
 * }} [options]
 */
export async function createPicoHarness({
  manifestUrl = "./agent-manifest.json",
  manifest: providedManifest = null,
  network: providedNetwork = null,
  links: providedLinks = null,
  storage,
  fetchImpl = globalThis.fetch,
  requestConsent = null,
  confirmAction = null,
  onEvent = () => {},
} = {}) {
  let manifest = providedManifest;
  let network = providedNetwork;
  let links = providedLinks || {};

  if (!manifest) {
    const res = await fetchImpl(manifestUrl);
    if (!res.ok) throw new Error(`Failed to load manifest at ${manifestUrl} (HTTP ${res.status}).`);
    manifest = await res.json();
  }

  const baseUrl = /^https?:\/\//i.test(manifestUrl)
    ? manifestUrl
    : typeof location !== "undefined" && location.href.startsWith("http")
      ? new URL(manifestUrl, location.href).href
      : "http://localhost/";

  if (!network) {
    const entry = manifest.networks?.[0];
    if (!entry?.hocon) throw new Error("Manifest does not declare a primary network `hocon` file.");
    const netUrl = new URL(entry.hocon, baseUrl).href;
    const netRes = await fetchImpl(netUrl);
    if (!netRes.ok) throw new Error(`Failed to load network at ${netUrl} (HTTP ${netRes.status}).`);
    network = parseHocon(await netRes.text());
  }

  if (!providedLinks) {
    try {
      const linksRes = await fetchImpl(new URL("./links.json", baseUrl).href);
      if (linksRes.ok) links = await linksRes.json();
    } catch {
      links = {};
    }
  }

  const llmRouter = new LlmRouter({ storage, fetchImpl });
  const getKnownSecrets = () => llmRouter.getKnownSecrets();
  const ledger = new ReceiptLedger({ getKnownSecrets });
  const memory = new HermesMemoryStore({ storage, getKnownSecrets });
  const skills = new SkillFoundry({ storage, getKnownSecrets });
  const siteActions = new SiteActionRegistry({
    confirmAction,
    origin: typeof location !== "undefined" ? location.origin : "same-origin",
  });

  registerPicoSiteActions(siteActions, {
    memory,
    skills,
    ledger,
    // Agents pick this URL themselves, so the engine asks the visitor before any contact.
    auditPeer: (url, context) => engine.auditPeerWithConsent(url, context),
  });

  const engine = new OawEngine({
    manifest,
    network,
    links,
    llmRouter,
    siteActions,
    memory,
    skills,
    ledger,
    requestConsent,
    fetchImpl,
    onEvent,
  });

  return {
    manifest,
    network,
    links,
    llmRouter,
    memory,
    skills,
    siteActions,
    ledger,
    engine,
    ask: (message, opts) => engine.run(message, opts),
    auditPeer: (url) => auditPeerSite(url, { fetchImpl }),
  };
}

export {
  HermesMemoryStore,
  SkillFoundry,
  ReceiptLedger,
  LlmRouter,
  SiteActionRegistry,
  OawEngine,
  auditPeerSite,
};
