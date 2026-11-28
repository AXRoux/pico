import test from "node:test";
import assert from "node:assert/strict";
import { MemoryStorageAdapter } from "../runtime/hermes-memory.js";
import {
  SkillFoundry,
  parseSkillMarkdown,
  compileSkillToNetworkJson,
} from "../runtime/skill-foundry.js";
import { validateNetwork } from "../runtime/hocon-parser.js";

test("seeds agentskills.io SKILL.md library, supports progressive disclosure & BM25 search", () => {
  const foundry = new SkillFoundry({ storage: new MemoryStorageAdapter() });
  const index = foundry.listIndex();
  assert.ok(index.length >= 3);
  // Progressive disclosure index omits full markdown body
  assert.equal("body" in index[0], false);

  const loaded = foundry.loadSkill("oaw-peer-conformance-audit");
  assert.ok(loaded.body.includes("agent-manifest.json"));
  assert.equal(loaded.usageCount, 2);

  const hits = foundry.searchSkills("conformance CORS manifest");
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].name, "oaw-peer-conformance-audit");
});

test("creates and refines SKILL.md with automatic patch version bump and compiles to valid .network.json", () => {
  const foundry = new SkillFoundry({ storage: new MemoryStorageAdapter() });

  const created = foundry.saveSkill({
    name: "harbor-tide-check",
    description: "Query Marrow Point harbor field notes safely with consent cards.",
    version: "1.0.0",
    tags: ["harbor", "peer"],
    triggers: ["tide check", "harbor notes"],
    body: "# Harbor Tide Check\n1. Request visitor consent.\n2. Fetch peer network.",
  });
  assert.equal(created.action, "created");
  assert.equal(created.skill.version, "1.0.0");

  // Refining body with same version string automatically bumps patch to 1.0.1
  const updated = foundry.saveSkill({
    name: "harbor-tide-check",
    description: "Query Marrow Point harbor field notes safely with consent cards.",
    version: "1.0.0",
    tags: ["harbor", "peer"],
    triggers: ["tide check", "harbor notes"],
    body: "# Harbor Tide Check\n1. Request visitor consent.\n2. Fetch peer network.\n3. Verify receipt.",
  });
  assert.equal(updated.action, "updated");
  assert.equal(updated.skill.version, "1.0.1");

  // Compile SKILL.md directly into a valid Open Agentic Web MVP 0.3 .network.json!
  const compiled = compileSkillToNetworkJson(updated.skill);
  const check = validateNetwork(compiled, { frontMan: "harbor_tide_check_agent" });
  assert.equal(check.valid, true, check.errors.join("; "));
});

test("rejects malformed SKILL.md without YAML frontmatter or invalid slug", () => {
  assert.throws(() => parseSkillMarkdown("# No frontmatter"), /frontmatter/i);
  assert.throws(
    () => parseSkillMarkdown("---\nname: Bad Slug!\ndescription: Valid description here\n---\nBody"),
    /kebab-case/i
  );
});
