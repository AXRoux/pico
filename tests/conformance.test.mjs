import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStaticServer } from "../scripts/serve.mjs";
import { auditPeerSite, fetchPeerNetwork } from "../runtime/peer-bridge.js";
import { createPicoHarness } from "../runtime/sdk.js";
import { MemoryStorageAdapter } from "../runtime/hermes-memory.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PEER_ROOT = path.join(ROOT, "demo-peer");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

test("Live HTTP + CORS + MVP Profile 0.3 conformance across Pico and Companion Peer", async () => {
  const picoServer = createStaticServer(ROOT, { label: "pico" });
  const peerServer = createStaticServer(PEER_ROOT, { label: "peer" });

  const picoOrigin = await listen(picoServer);
  const peerOrigin = await listen(peerServer);

  try {
    // 1. Check CORS headers on all public Open Agentic Web artifacts
    const publicPaths = [
      "/agent-manifest.json",
      "/pico_foundry.network.json",
      "/pico_foundry.hocon",
      "/links.json",
      "/agent-mcp.json",
      "/.well-known/nsdeploy.json",
      "/.well-known/nsdeploy-agent.json",
      "/.well-known/agent-card.json",
      "/bridge/action-bridge.html",
      "/bridge/agent-manifest.json",
    ];
    for (const p of publicPaths) {
      const res = await fetch(`${picoOrigin}${p}`, {
        headers: { Origin: "https://external-caller.example" },
      });
      assert.equal(res.status, 200, `Expected 200 for ${p}`);
      assert.equal(
        res.headers.get("access-control-allow-origin"),
        "*",
        `Expected Access-Control-Allow-Origin: * on ${p}`
      );
    }

    // 2. Audit both Pico and Companion Peer with auditPeerSite
    const picoReport = await auditPeerSite(`${picoOrigin}/pico_foundry`);
    assert.equal(picoReport.ok, true, JSON.stringify(picoReport));
    assert.equal(picoReport.verdict, "CONFORMANT_MVP_0_3");
    assert.equal(picoReport.agentCount, 5);
    assert.equal(picoReport.bridgeReady, true);

    const peerReport = await auditPeerSite(`${peerOrigin}/field_notes`);
    assert.equal(peerReport.ok, true, JSON.stringify(peerReport));
    assert.equal(peerReport.verdict, "CONFORMANT_MVP_0_3");
    assert.equal(peerReport.bridgeReady, true);

    // 3. Exact network name resolution fails closed if wrong name requested
    await assert.rejects(
      () => fetchPeerNetwork(`${peerOrigin}/nonexistent_network`),
      /does not publish exact network/i
    );

    // 4. End-to-end SDK boot from live HTTP manifest & execution
    const pico = await createPicoHarness({
      manifestUrl: `${picoOrigin}/agent-manifest.json`,
      storage: new MemoryStorageAdapter(),
      requestConsent: async () => ({ approved: true, rememberOrigin: true }),
      confirmAction: async () => true,
    });
    const out = await pico.ask("Search my memory for MVP 0.3 and verify SHA-256 receipts");
    assert.equal(out.ok, true);
    assert.ok(out.receiptHash && out.receiptHash.length === 64);
  } finally {
    await new Promise((r) => picoServer.close(r));
    await new Promise((r) => peerServer.close(r));
  }
});
