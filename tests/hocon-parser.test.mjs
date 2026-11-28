import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseHocon,
  parseExternalAgentUrl,
  validateManifest,
  validateNetwork,
} from "../runtime/hocon-parser.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("parses and validates Pico's published .network.json and canonical .hocon identically", async () => {
  const jsonText = await fs.readFile(path.join(ROOT, "pico_foundry.network.json"), "utf8");
  const hoconText = await fs.readFile(path.join(ROOT, "pico_foundry.hocon"), "utf8");
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, "agent-manifest.json"), "utf8"));

  const mCheck = validateManifest(manifest);
  assert.equal(mCheck.valid, true, `Manifest errors: ${mCheck.errors.join("; ")}`);

  const netJson = parseHocon(jsonText);
  const netHocon = parseHocon(hoconText);

  const checkJson = validateNetwork(netJson, { frontMan: "pico_orchestrator" });
  const checkHocon = validateNetwork(netHocon, { frontMan: "pico_orchestrator" });

  assert.equal(checkJson.valid, true, checkJson.errors.join("; "));
  assert.equal(checkHocon.valid, true, checkHocon.errors.join("; "));
  assert.equal(checkJson.summary.agentCount, 5);
  assert.equal(checkHocon.summary.agentCount, 5);
  assert.equal(checkJson.summary.reachableCount, 5);
});

test("rejects unresolved HOCON include and ${...} env substitutions (MVP 0.3 §2)", () => {
  assert.throws(
    () => parseHocon(`include "local_secret.hocon"\n{"tools":[]}`),
    /include/i
  );
  assert.throws(
    () => parseHocon(`{"tools":[{"name":"a","instructions":"\${SECRET_PROMPT}"}]}`),
    /substitution/i
  );
});

test("rejects malformed networks, duplicate agents, missing refs, invalid front_man, and server-side class", () => {
  const badDup = validateNetwork({
    tools: [
      { name: "a", function: { description: "d" }, instructions: "i", tools: [] },
      { name: "a", function: { description: "d2" }, instructions: "i2", tools: [] },
    ],
  }, { frontMan: "a" });
  assert.equal(badDup.valid, false);
  assert.ok(badDup.errors.some((e) => /duplicate/i.test(e)));

  const badRef = validateNetwork({
    tools: [
      { name: "a", function: { description: "d" }, instructions: "i", tools: ["ghost_agent"] },
    ],
  }, { frontMan: "a" });
  assert.equal(badRef.valid, false);
  assert.ok(badRef.errors.some((e) => /missing/i.test(e)));

  const badFront = validateNetwork({
    tools: [
      { name: "a", function: { description: "d" }, instructions: "i", tools: [] },
    ],
  }, { frontMan: "wrong_front" });
  assert.equal(badFront.valid, false);
  assert.ok(badFront.errors.some((e) => /front agent/i.test(e)));

  const badClass = validateNetwork({
    tools: [
      { name: "a", class: "server_python.Tool", function: { description: "d" }, instructions: "i", tools: [] },
    ],
  }, { frontMan: "a" });
  assert.equal(badClass.valid, false);
  assert.ok(badClass.errors.some((e) => /coded-tool class/i.test(e)));
});

test("parseExternalAgentUrl enforces MVP 0.3 §3.2 base/network split and HTTPS for non-loopback", () => {
  const httpsPeer = parseExternalAgentUrl("https://peer.example/agents/transit");
  assert.equal(httpsPeer.origin, "https://peer.example");
  assert.equal(httpsPeer.base, "https://peer.example/agents");
  assert.equal(httpsPeer.networkName, "transit");
  assert.equal(httpsPeer.manifestUrl, "https://peer.example/agents/agent-manifest.json");

  const localPeer = parseExternalAgentUrl("http://localhost:8081/field_notes");
  assert.equal(localPeer.networkName, "field_notes");
  assert.equal(localPeer.manifestUrl, "http://localhost:8081/agent-manifest.json");

  assert.throws(
    () => parseExternalAgentUrl("http://insecure.example/transit"),
    /HTTPS is required/i
  );
});
