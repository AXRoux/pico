#!/usr/bin/env node
/**
 * scripts/validate.mjs
 *
 * Standalone CLI conformance validator for Pico and any Open Agentic Website
 * (Worldwide Agentic Web MVP Profile 0.3).
 *
 * Usage:
 *   node scripts/validate.mjs              # validates local Pico & demo-peer artifacts
 *   node scripts/validate.mjs <url>        # audits a live remote Open Agentic Website
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHocon, validateManifest, validateNetwork } from "../runtime/hocon-parser.js";
import { auditPeerSite } from "../runtime/peer-bridge.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function validateLocalSite(dir, label) {
  const errors = [];
  const warnings = [];

  const manifestPath = path.join(dir, "agent-manifest.json");
  const manifestRaw = await fs.readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestRaw);

  const mCheck = validateManifest(manifest);
  errors.push(...mCheck.errors);
  warnings.push(...mCheck.warnings);

  let links = {};
  try {
    links = JSON.parse(await fs.readFile(path.join(dir, "links.json"), "utf8"));
  } catch {
    warnings.push("No links.json found.");
  }

  for (const net of manifest.networks || []) {
    const netPath = path.resolve(dir, net.hocon);
    const rawNet = await fs.readFile(netPath, "utf8");
    const parsedNet = parseHocon(rawNet);
    const nCheck = validateNetwork(parsedNet, {
      frontMan: net.front_man,
      links: links?.networks?.[net.name] || {},
    });
    errors.push(...nCheck.errors);
    warnings.push(...nCheck.warnings);
    console.log(
      `[${label}] Network "${net.name}" (front_man="${net.front_man}"): ${nCheck.summary?.agentCount || 0} agents, ${nCheck.summary?.externalPeers?.length || 0} external peer refs`
    );

    // Also verify canonical .hocon if present alongside .network.json
    const hoconCandidate = netPath.replace(/\.network\.json$/, ".hocon");
    try {
      const hoconRaw = await fs.readFile(hoconCandidate, "utf8");
      const parsedHocon = parseHocon(hoconRaw);
      const hCheck = validateNetwork(parsedHocon, {
        frontMan: net.front_man,
        links: links?.networks?.[net.name] || {},
      });
      if (!hCheck.valid) {
        errors.push(`Canonical HOCON ${path.basename(hoconCandidate)} failed: ${hCheck.errors.join("; ")}`);
      } else {
        console.log(`[${label}] Canonical HOCON "${path.basename(hoconCandidate)}" parsed & validated OK`);
      }
    } catch (err) {
      if (err.code !== "ENOENT") errors.push(`HOCON check error: ${err.message}`);
    }
  }

  // Verify bridge file if declared
  if (manifest.actions?.bridge) {
    const bridgePath = path.resolve(dir, manifest.actions.bridge);
    try {
      await fs.access(bridgePath);
      console.log(`[${label}] Action bridge present: ${manifest.actions.bridge}`);
    } catch {
      errors.push(`Declared action bridge missing at ${manifest.actions.bridge}`);
    }
  }

  for (const w of warnings) console.log(`  WARNING: ${w}`);
  for (const e of errors) console.error(`  ERROR: ${e}`);

  return errors.length === 0;
}

async function main() {
  const targetUrl = process.argv[2];
  if (targetUrl) {
    const report = await auditPeerSite(targetUrl);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  const okMain = await validateLocalSite(ROOT, "Pico");
  const okPeer = await validateLocalSite(path.join(ROOT, "demo-peer"), "Marrow Field Notes");

  if (okMain && okPeer) {
    console.log("\nOK: All Open Agentic Web MVP Profile 0.3 local artifacts validated cleanly.");
    process.exit(0);
  } else {
    console.error("\nFAILED: One or more artifacts failed validation.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
