# Pico Browser Runtime (`runtime/`)

Zero-dependency ES module runtime conforming to **Worldwide Agentic Web MVP Profile 0.3** with a **Hermes-inspired closed learning loop** built natively for standard web browsers.

## Modules

| File | Responsibility |
| --- | --- |
| `hocon-parser.js` | Parses JSON & subset-HOCON Neuro SAN networks, rejects unresolved includes/`${...}`, validates MVP 0.3 manifests & agent graphs. |
| `sly-firewall.js` | Deny-by-default `sly_data` boundary filter, destination-scoped allowlists, secret/API-key scrubber, and Web Crypto SHA-256 hash-chained `ReceiptLedger`. |
| `hermes-memory.js` | Browser-local `SOUL.md`, `USER.md`, `MEMORY.md` store, client-side BM25 FTS cross-session recall, periodic memory nudges, and checkpoints/rollback. |
| `skill-foundry.js` | `agentskills.io`-compatible `SKILL.md` parser/writer, progressive disclosure index, usage curator, and `.network.json` compiler. |
| `site-actions.js` | Site-owned action registry with JSON Schema argument validation and runtime-owned `irreversible` confirmation gates. |
| `peer-bridge.js` | MVP 0.3 peer network loader, live site conformance auditor, and `nsdeploy-actions-v1` wire-compatible Action Bridge client & server. |
| `llm-router.js` | Pluggable BYOK inference router (Mozilla Otari US/EU, OpenRouter, OpenAI, Ollama, Custom, and transparent zero-key Local Demo Engine). |
| `oaw-engine.js` | Core multi-agent execution kernel with budgets (`max_steps`, `max_depth`, `max_remote_calls`, `timeout_ms`), cycle detection, consent cards, and key isolation. |
| `sdk.js` | 3-line drop-in community harness (`createPicoHarness`) for adding Hermes memory & `SKILL.md` skills to any Open Agentic Website. |

## 3-Line Community Drop-In

```js
import { createPicoHarness } from "./runtime/sdk.js";

const pico = await createPicoHarness({ manifestUrl: "./agent-manifest.json" });
const result = await pico.ask("Search my memory and distill a reusable SKILL.md");
console.log(result.text, result.receiptHash);
```
