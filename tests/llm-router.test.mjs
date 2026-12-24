import test from "node:test";
import assert from "node:assert/strict";

import { LlmRouter } from "../runtime/llm-router.js";
import { MemoryStorageAdapter } from "../runtime/hermes-memory.js";

test("LlmRouter calls fetch unbound (browsers throw Illegal invocation otherwise) and sends the key only as a Bearer header", async () => {
  const requests = [];
  // Mimics the browser's native fetch, which rejects any receiver but the global object.
  function browserLikeFetch(url, init) {
    if (this !== undefined && this !== globalThis) {
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    }
    requests.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), { status: 200 })
    );
  }

  const router = new LlmRouter({ storage: new MemoryStorageAdapter(), fetchImpl: browserLikeFetch });
  router.updateProfile({ provider: "otari", apiKey: "test-key-123456" });
  const reply = await router.complete({ messages: [{ role: "user", content: "hi" }] });

  assert.equal(reply.content, "hello");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.otari.ai/api/v1/chat/completions");
  assert.equal(requests[0].init.headers.Authorization, "Bearer test-key-123456");
  assert.ok(!requests[0].init.body.includes("test-key-123456"));
});
