import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MemoryStorageAdapter } from "../runtime/hermes-memory.js";
import { createPicoHarness } from "../runtime/sdk.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (file) => JSON.parse(await fs.readFile(path.join(ROOT, file), "utf8"));

/** A harness whose peer publishes its manifest on one origin and its network on another. */
async function makeAuditHarness(requestConsent) {
  const network = await readJson("pico_foundry.network.json");
  const contacted = [];
  const fetchImpl = async (url) => {
    contacted.push(new URL(url).origin);
    const body = String(url).endsWith("/agent-manifest.json")
      ? {
          networks: [
            { name: "pico_foundry", front_man: "pico_orchestrator", hocon: "https://cdn.example/n.network.json" },
          ],
        }
      : network;
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const pico = await createPicoHarness({
    manifest: await readJson("agent-manifest.json"),
    network,
    links: await readJson("links.json"),
    storage: new MemoryStorageAdapter(),
    fetchImpl,
    requestConsent,
  });
  const audit = () => pico.siteActions.invoke("audit_peer_manifest", { url: "https://peer.example/" });
  return { audit, contacted };
}

test("agent-initiated audits contact nothing when the visitor declines or cannot be asked", async () => {
  const asked = [];
  const declined = await makeAuditHarness(async (info) => {
    asked.push(info.origin);
    return { approved: false };
  });
  assert.equal((await declined.audit()).result.verdict, "NOT_CONTACTED");
  assert.deepEqual(asked, ["https://peer.example"]);
  assert.deepEqual(declined.contacted, []);

  const noPrompt = await makeAuditHarness(null);
  assert.equal((await noPrompt.audit()).result.verdict, "NOT_CONTACTED");
  assert.deepEqual(noPrompt.contacted, []);
});

test("agent-initiated audits ask once per external origin, including origins the manifest points to", async () => {
  const asked = [];
  const { audit, contacted } = await makeAuditHarness(async (info) => {
    asked.push(info.origin);
    return { approved: info.origin === "https://peer.example" };
  });
  await audit();
  assert.deepEqual(asked, ["https://peer.example", "https://cdn.example"]);
  assert.ok(contacted.includes("https://peer.example"));
  assert.ok(!contacted.includes("https://cdn.example"));
});
