/**
 * bridge/bridge-actions.js
 *
 * Public, strictly read-only actions shared by Pico with any calling Open Agentic Website
 * over the `nsdeploy-actions-v1` MessageChannel Action Bridge.
 *
 * Security boundary:
 * - Only `effect: "read"` actions are shared with `"*"` callers.
 * - Private browser files (`USER.md`, `MEMORY.md`, BYOK keys, private skills) are NEVER exposed.
 */

import { SkillFoundry } from "../runtime/skill-foundry.js";
import { parseHocon, validateNetwork } from "../runtime/hocon-parser.js";

export function registerActions(actions) {
  const foundry = new SkillFoundry();

  actions.register({
    name: "list_public_skills",
    description:
      "List public agentskills.io-compatible SKILL.md procedural skills published in Pico's Skill Foundry (progressive disclosure index).",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    execute: async () => ({
      brand: "Pico Skill Foundry",
      specProfile: "worldwide-agentic-web-mvp-0.3",
      skills: foundry.listIndex({ publicOnly: true }),
    }),
  });

  actions.register({
    name: "search_public_skills",
    description:
      "Run client-side BM25 search over Pico's public SKILL.md registry to find reusable agent procedures.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 160 },
        limit: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async ({ query, limit = 5 }) => ({
      query,
      matches: foundry.searchSkills(query, { publicOnly: true, limit }),
    }),
  });

  actions.register({
    name: "validate_network_json",
    description:
      "Validate any Neuro SAN .network.json or HOCON string against Worldwide Agentic Web MVP Profile 0.3 rules.",
    effect: "read",
    availability: "bridge",
    callerOrigins: ["*"],
    inputSchema: {
      type: "object",
      properties: {
        network_json: { type: "string", minLength: 2, maxLength: 50000 },
        front_man: { type: "string", maxLength: 100 },
      },
      required: ["network_json"],
      additionalProperties: false,
    },
    execute: async ({ network_json, front_man }) => {
      try {
        const parsed = parseHocon(network_json);
        const result = validateNetwork(parsed, { frontMan: front_man || undefined });
        return {
          valid: result.valid,
          errors: result.errors,
          warnings: result.warnings,
          summary: result.summary,
        };
      } catch (err) {
        return {
          valid: false,
          errors: [err.message],
          warnings: [],
        };
      }
    },
  });
}
