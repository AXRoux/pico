import test from "node:test";
import assert from "node:assert/strict";
import { filterSlyData, scrubSecrets, ReceiptLedger } from "../runtime/sly-firewall.js";

test("sly_data is strictly deny-by-default across peer boundaries unless explicitly allowed per destination", () => {
  const input = {
    session_id: "sess_1",
    user_email: "alice@example.com",
    api_key: "sk-proj-supersecretkey1234567890",
    shareable_topic: "tides",
  };

  // Default peer call with no policy -> blocks everything
  const blockedAll = filterSlyData(input, {
    direction: "to_downstream",
    destinationId: "http://localhost:8081/field_notes",
    isPeerBoundary: true,
    allowedFields: ["session_id", "shareable_topic"], // ignored across peer boundary!
    destinationPolicies: {},
  });
  assert.deepEqual(blockedAll.passedKeys, []);
  assert.equal(blockedAll.blockedKeys.length, 4);

  // Explicit destination-scoped policy -> forwards ONLY named non-credential field
  const selective = filterSlyData(input, {
    direction: "to_downstream",
    destinationId: "http://localhost:8081/field_notes",
    isPeerBoundary: true,
    destinationPolicies: {
      "http://localhost:8081/field_notes": ["shareable_topic", "api_key"],
    },
  });
  assert.deepEqual(selective.passedKeys, ["shareable_topic"]);
  assert.equal(selective.passed.shareable_topic, "tides");
  assert.ok(selective.blocked.some((b) => b.field === "api_key" && b.reason === "credential_field_hard_blocked"));
});

test("scrubSecrets redacts known keys and common token patterns deeply", () => {
  const key = "otari_live_998877665544332211";
  const dirty = {
    note: `Calling router with ${key} and sk-abcdefghijklmnop12345`,
    authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.abcdef",
    nested: ["safe", `Bearer token_1234567890abcdef`],
  };
  const clean = scrubSecrets(dirty, [key]);
  assert.ok(!JSON.stringify(clean).includes(key));
  assert.ok(!JSON.stringify(clean).includes("sk-abcdefghijklmnop12345"));
  assert.equal(clean.authorization, "[REDACTED]");
});

test("ReceiptLedger builds a verifiable SHA-256 hash chain and detects 1-byte tampering", async () => {
  const secret = "otari_secret_1234567890";
  const ledger = new ReceiptLedger({ getKnownSecrets: () => [secret] });

  await ledger.append("run_started", { msg: `hello ${secret}` });
  await ledger.append("peer_completed", { origin: "http://localhost:8081", ok: true });

  // Secret must never appear in ledger
  assert.ok(!ledger.exportJsonl().includes(secret));

  const validBefore = await ledger.verifyChain();
  assert.equal(validBefore.valid, true);
  assert.equal(validBefore.count, 2);

  // Simulate 1-byte tampering on entry #1
  ledger.entries[0].payload.msg += "!";
  const validAfter = await ledger.verifyChain();
  assert.equal(validAfter.valid, false);
  assert.equal(validAfter.brokenAtSeq, 1);
  assert.equal(validAfter.reason, "digest_mismatch");
});
