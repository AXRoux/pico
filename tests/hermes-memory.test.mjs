import test from "node:test";
import assert from "node:assert/strict";
import { HermesMemoryStore, MemoryStorageAdapter } from "../runtime/hermes-memory.js";

test("manages SOUL.md, USER.md, MEMORY.md with auto-checkpoints, rollback, and secret scrubbing", () => {
  const storage = new MemoryStorageAdapter();
  const secret = "sk-test-mysecretkey987654";
  const mem = new HermesMemoryStore({
    storage,
    nudgeInterval: 2,
    getKnownSecrets: () => [secret],
  });

  const originalMemory = mem.readFile("MEMORY.md");
  assert.ok(originalMemory.includes("MVP Profile 0.3"));

  // Append scrubs secrets automatically
  mem.updateFile("MEMORY.md", `Always use Otari; key=${secret}`, { mode: "append" });
  const afterAppend = mem.readFile("MEMORY.md");
  assert.ok(afterAppend.includes("Always use Otari"));
  assert.ok(!afterAppend.includes(secret));

  // Replace creates an automatic rollback checkpoint
  mem.updateFile("MEMORY.md", "# MEMORY.md\n- Clean fresh note\n", { mode: "replace", reason: "compaction" });
  assert.ok(mem.readFile("MEMORY.md").includes("Clean fresh note"));
  assert.ok(mem.listCheckpoints().length >= 1);

  // Rollback restores prior content
  const rb = mem.rollback();
  assert.equal(rb.ok, true);
  assert.ok(mem.readFile("MEMORY.md").includes("Always use Otari"));
});

test("BM25 FTS recall searches across context files and past session summaries", () => {
  const mem = new HermesMemoryStore({ storage: new MemoryStorageAdapter() });
  mem.recordTurn({
    title: "XRPL Escrow Verification",
    summary: "Audited Three Numbers peer site using read-only MCP lookup.",
    tags: ["xrpl", "audit"],
  });

  const hits = mem.searchFts("XRPL escrow audit");
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].title, "XRPL Escrow Verification");
  assert.ok(hits[0].score > 0);
});

test("periodic memory nudge triggers after configured turn interval and resets on memory write", () => {
  const mem = new HermesMemoryStore({ storage: new MemoryStorageAdapter(), nudgeInterval: 2 });
  assert.equal(mem.isNudgeDue(), false);
  mem.recordTurn({ title: "Turn 1", summary: "First turn" });
  assert.equal(mem.isNudgeDue(), false);
  const t2 = mem.recordTurn({ title: "Turn 2", summary: "Second turn" });
  assert.equal(t2.nudgeDue, true);
  assert.ok(mem.buildLocalPromptContext().includes("MEMORY NUDGE DUE"));

  mem.updateFile("MEMORY.md", "Consolidated user preference", { mode: "append" });
  assert.equal(mem.isNudgeDue(), false);
});
