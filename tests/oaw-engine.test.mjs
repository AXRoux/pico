import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OawEngine } from "../runtime/oaw-engine.js";
import { LlmRouter } from "../runtime/llm-router.js";
import { HermesMemoryStore, MemoryStorageAdapter } from "../runtime/hermes-memory.js";
import { SkillFoundry } from "../runtime/skill-foundry.js";
import { ReceiptLedger } from "../runtime/sly-firewall.js";
import { SiteActionRegistry, registerPicoSiteActions } from "../runtime/site-actions.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function makeHarness({ requestConsent = null, confirmAction = null, fetchImpl = globalThis.fetch } = {}) {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, "agent-manifest.json"), "utf8"));
  const network = JSON.parse(await fs.readFile(path.join(ROOT, "pico_foundry.network.json"), "utf8"));
  const links = JSON.parse(await fs.readFile(path.join(ROOT, "links.json"), "utf8"));

  const storage = new MemoryStorageAdapter();
  const llmRouter = new LlmRouter({ storage, fetchImpl });
  const ledger = new ReceiptLedger({ getKnownSecrets: () => llmRouter.getKnownSecrets() });
  const memory = new HermesMemoryStore({ storage, getKnownSecrets: () => llmRouter.getKnownSecrets() });
  const skills = new SkillFoundry({ storage, getKnownSecrets: () => llmRouter.getKnownSecrets() });
  const siteActions = new SiteActionRegistry({ confirmAction, origin: "http://localhost:8080" });

  registerPicoSiteActions(siteActions, {
    memory,
    skills,
    ledger,
    auditPeer: async (url) => ({ ok: true, verdict: "CONFORMANT_MVP_0_3", url, score: 100 }),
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
  });

  return { engine, llmRouter, memory, skills, siteActions, ledger };
}

test("executes multi-agent internal delegation, distills SKILL.md, and records valid SHA-256 receipts", async () => {
  const { engine, skills, ledger } = await makeHarness();
  const beforeCount = skills.listIndex().length;

  const res = await engine.run("Audit this site and distill a reusable SKILL.md workflow");
  assert.equal(res.ok, true);
  assert.ok(res.stats.agentsInvoked.includes("pico_orchestrator"));
  assert.ok(res.stats.agentsInvoked.includes("skill_foundry"));
  assert.ok(skills.listIndex().length >= beforeCount + 1);

  const chain = await ledger.verifyChain();
  assert.equal(chain.valid, true);
});

test("enforces runtime-owned confirmation on irreversible actions (decline & approve)", async () => {
  const { memory, siteActions } = await makeHarness({ confirmAction: async () => false });
  memory.createCheckpoint("Before change");
  memory.updateFile("MEMORY.md", "New temp note", { mode: "append" });

  // Visitor declines -> cancelled, nothing changes
  const declined = await siteActions.invoke("rollback_checkpoint", {});
  assert.equal(declined.status, "cancelled");
  assert.ok(memory.readFile("MEMORY.md").includes("New temp note"));

  // Visitor confirms -> succeeds, state restored
  siteActions.setConfirmHandler(async () => true);
  const approved = await siteActions.invoke("rollback_checkpoint", {});
  assert.equal(approved.status, "succeeded");
  assert.ok(!memory.readFile("MEMORY.md").includes("New temp note"));
});

test("detects recursive composition cycles (A -> B -> A) while allowing repeated sequential calls (A -> B, A -> B)", async () => {
  const storage = new MemoryStorageAdapter();
  const memory = new HermesMemoryStore({ storage });
  const skills = new SkillFoundry({ storage });
  const ledger = new ReceiptLedger();

  const cyclicNetwork = {
    tools: [
      { name: "alpha", function: { description: "A" }, instructions: "Call beta", tools: ["beta"] },
      { name: "beta", function: { description: "B" }, instructions: "Call alpha", tools: ["alpha"] },
    ],
  };

  // Recursive cycle must fail closed
  const cyclicEngine = new OawEngine({
    manifest: { networks: [{ name: "cyc", front_man: "alpha", hocon: "./cyc.json" }], peer_policy: { mode: "closed" } },
    network: cyclicNetwork,
    llmRouter: {
      getPublicConfig: () => ({ provider: "test" }),
      getKnownSecrets: () => [],
      complete: async ({ agentName }) => ({
        content: "",
        tool_calls: [{ id: "1", type: "function", function: { name: agentName === "alpha" ? "agent_beta" : "agent_alpha", arguments: '{"request":"loop"}' } }],
      }),
    },
    siteActions: null,
    memory,
    skills,
    ledger,
  });

  await assert.rejects(() => cyclicEngine.run("start"), /cycle detected/i);

  // Repeated non-nested sequential invocation of beta MUST succeed (MVP 0.3 §3.1)
  let alphaTurns = 0;
  const repeatEngine = new OawEngine({
    manifest: { networks: [{ name: "rep", front_man: "alpha", hocon: "./rep.json" }], peer_policy: { mode: "closed" } },
    network: cyclicNetwork,
    llmRouter: {
      getPublicConfig: () => ({ provider: "test" }),
      getKnownSecrets: () => [],
      complete: async ({ agentName }) => {
        if (agentName === "beta") return { content: "beta-ok", tool_calls: [] };
        alphaTurns += 1;
        if (alphaTurns <= 2) {
          return {
            content: "",
            tool_calls: [{ id: `c${alphaTurns}`, type: "function", function: { name: "agent_beta", arguments: '{"request":"call"}' } }],
          };
        }
        return { content: "both sequential beta calls succeeded", tool_calls: [] };
      },
    },
    siteActions: null,
    memory,
    skills,
    ledger,
  });

  const repRes = await repeatEngine.run("call beta twice sequentially");
  assert.equal(repRes.ok, true);
  assert.equal(repRes.stats.agentsInvoked.filter((a) => a === "beta").length, 2);
});

test("enforces max_steps budget and blocks unlisted origins under closed peer_policy", async () => {
  const { engine } = await makeHarness();

  const policyCheck = engine.checkOriginPolicy("https://rogue-peer.example");
  assert.equal(policyCheck.allowed, false);
  assert.match(policyCheck.reason, /allowed_peers/i);

  await assert.rejects(
    () => engine.run("Audit this site and distill a skill", { budgets: { maxSteps: 1 } }),
    /budget exceeded/i
  );
});

test("invokes peer network locally after consent, never sends API key, and strips private sly_data", async () => {
  const peerManifest = JSON.parse(await fs.readFile(path.join(ROOT, "demo-peer/agent-manifest.json"), "utf8"));
  const peerNet = JSON.parse(await fs.readFile(path.join(ROOT, "demo-peer/field_notes.network.json"), "utf8"));

  const seenRequests = [];
  const mockFetch = async (url, opts) => {
    seenRequests.push({ url: String(url), opts });
    if (String(url).endsWith("/agent-manifest.json")) {
      return new Response(JSON.stringify(peerManifest), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (String(url).endsWith("/field_notes.network.json")) {
      return new Response(JSON.stringify(peerNet), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("Not found", { status: 404 });
  };

  let consentShown = null;
  const { engine, ledger } = await makeHarness({
    fetchImpl: mockFetch,
    requestConsent: async (info) => {
      consentShown = info;
      return { approved: true, rememberOrigin: true };
    },
  });

  const res = await engine.run("Call the companion peer site Marrow Field Notes for today's harbor observations", {
    slyData: { private_user_ssn: "123-45-6789", api_key: "sk-never-leak-this" },
  });

  assert.equal(res.ok, true);
  assert.ok(consentShown, "Consent card MUST be presented before contacting peer");
  assert.equal(consentShown.origin, "https://axroux.github.io");

  // Verify zero credentials sent to peer origin
  for (const req of seenRequests) {
    assert.equal(req.opts?.credentials, "omit");
    assert.equal(req.opts?.headers?.Authorization, undefined);
  }

  // Verify sly_boundary_filter blocked private fields
  const slyEntry = ledger.entries.find((e) => e.type === "sly_boundary_filter");
  assert.ok(slyEntry);
  assert.deepEqual(slyEntry.payload.passedKeys, []);
  assert.ok(slyEntry.payload.blockedKeys.includes("private_user_ssn"));
  assert.ok(slyEntry.payload.blockedKeys.includes("api_key"));
});
