/**
 * runtime/oaw-engine.js
 *
 * Open Agentic Web MVP Profile 0.3 Multi-Agent Browser Execution Kernel.
 *
 * Implements:
 * - Declarative Neuro SAN network execution (`pico_foundry.network.json` + peer networks)
 * - Multi-agent internal delegation with `sly_data` allowlist filtering
 * - External peer-network loading & local execution on the caller's LLM router
 *   (peer NEVER receives the visitor's API key or overrides the caller's router)
 * - Explicit consent cards before any third-party contact (origin-scoped session memory)
 * - `peer_policy` enforcement (`closed` / `open` + `deny_origins`)
 * - Cycle detection (prevents recursive A -> B -> A cycles while allowing repeated valid calls)
 * - Finite execution budgets (`max_steps`, `max_depth`, `max_remote_calls`, `timeout_ms`)
 * - Observable real-time trace events + SHA-256 hash-chained receipts
 */

import { parseExternalAgentUrl, validateNetwork } from "./hocon-parser.js";
import { filterSlyData } from "./sly-firewall.js";
import { auditPeerSite, fetchPeerNetwork } from "./peer-bridge.js";

/**
 * Convert an agent or peer URL into a safe OpenAI function tool name.
 */
export function safeToolName(prefix, raw) {
  const clean = String(raw || "")
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-zA-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
  return `${prefix}_${clean}`;
}

export class OawEngine {
  /**
   * @param {{
   *   manifest: object,
   *   network: object,
   *   links?: object,
   *   llmRouter: import('./llm-router.js').LlmRouter,
   *   siteActions: import('./site-actions.js').SiteActionRegistry,
   *   memory: import('./hermes-memory.js').HermesMemoryStore,
   *   skills: import('./skill-foundry.js').SkillFoundry,
   *   ledger: import('./sly-firewall.js').ReceiptLedger,
   *   requestConsent?: (info: object) => Promise<{ approved: boolean, rememberOrigin?: boolean }>,
   *   fetchImpl?: typeof fetch,
   *   onEvent?: (event: object) => void,
   *   destinationSlyPolicies?: Record<string, string[]>,
   * }} config
   */
  constructor({
    manifest,
    network,
    links = {},
    llmRouter,
    siteActions,
    memory,
    skills,
    ledger,
    requestConsent = null,
    fetchImpl = globalThis.fetch,
    onEvent = () => {},
    destinationSlyPolicies = {},
  }) {
    this.manifest = manifest;
    this.links = links;
    this.llmRouter = llmRouter;
    this.siteActions = siteActions;
    this.memory = memory;
    this.skills = skills;
    this.ledger = ledger;
    this.requestConsent = requestConsent;
    // Unbound: native browser fetch throws "Illegal invocation" when called as a method.
    this.fetchImpl = (...args) => fetchImpl(...args);
    this.onEvent = onEvent;
    this.destinationSlyPolicies = destinationSlyPolicies;

    const primaryEntry = manifest?.networks?.[0];
    if (!primaryEntry) {
      throw new Error("Manifest must declare at least one network.");
    }
    this.primaryNetworkName = primaryEntry.name;
    this.frontMan = primaryEntry.front_man;

    const linkMap = links?.networks?.[this.primaryNetworkName] || {};
    this.validation = validateNetwork(network, {
      frontMan: this.frontMan,
      links: linkMap,
    });
    if (!this.validation.valid) {
      throw new Error(
        `Primary network "${this.primaryNetworkName}" failed validation: ${this.validation.errors.join("; ")}`
      );
    }

    this.network = network;
    this.peerPolicyMode = manifest?.peer_policy?.mode || "closed";
    this.allowedPeers = new Set(Array.isArray(manifest?.allowed_peers) ? manifest.allowed_peers : []);
    this.deniedPeers = new Set(
      Array.isArray(manifest?.peer_policy?.deny_origins) ? manifest.peer_policy.deny_origins : []
    );
    // Session-remembered user consents (scoped by origin per MVP 0.3 §5)
    this.sessionApprovedOrigins = new Set();
    // Runtime cache for fetched peer networks
    this.peerCache = new Map();
  }

  setConsentHandler(fn) {
    this.requestConsent = fn;
  }

  setPeerPolicy(mode) {
    if (mode !== "closed" && mode !== "open") {
      throw new Error(`Invalid peer policy mode "${mode}".`);
    }
    this.peerPolicyMode = mode;
  }

  addAllowedPeerOrigin(origin) {
    const normalized = new URL(origin).origin;
    this.allowedPeers.add(normalized);
    this.deniedPeers.delete(normalized);
  }

  revokeSessionConsents() {
    this.sessionApprovedOrigins.clear();
  }

  _emit(type, data = {}) {
    try {
      this.onEvent({ type, ts: new Date().toISOString(), ...data });
    } catch {
      // never fail execution on UI listener error
    }
  }

  /**
   * Check whether a target peer origin is permitted by manifest `peer_policy` & `allowed_peers`.
   */
  checkOriginPolicy(origin) {
    if (this.deniedPeers.has(origin)) {
      return { allowed: false, reason: `Origin ${origin} is explicitly denied by peer_policy.deny_origins.` };
    }
    if (this.peerPolicyMode === "closed" && !this.allowedPeers.has(origin)) {
      return {
        allowed: false,
        reason: `Origin ${origin} is not in allowed_peers while peer_policy is "closed" (MVP 0.3 §3.2/§5).`,
      };
    }
    return { allowed: true };
  }

  /**
   * Run a visitor request through the primary front agent with full budget,
   * cycle detection, consent, and sly_data enforcement.
   *
   * @param {string} userMessage
   * @param {{
   *   history?: Array<{ role: string, content: string }>,
   *   slyData?: object,
   *   budgets?: { maxSteps?: number, maxDepth?: number, maxRemoteCalls?: number, timeoutMs?: number },
   *   signal?: AbortSignal,
   * }} [options]
   */
  async run(userMessage, { history = [], slyData = {}, budgets = {}, signal } = {}) {
    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const startedAt = Date.now();

    const state = {
      runId,
      startedAt,
      steps: 0,
      remoteCalls: 0,
      maxSteps: Math.min(budgets.maxSteps ?? this.validation.summary.maxSteps ?? 14, 30),
      maxDepth: Math.min(budgets.maxDepth ?? this.validation.summary.maxDepth ?? 4, 8),
      maxRemoteCalls: Math.min(budgets.maxRemoteCalls ?? this.validation.summary.maxRemoteCalls ?? 4, 10),
      timeoutMs: Math.min(budgets.timeoutMs ?? this.validation.summary.timeoutMs ?? 60000, 120000),
      callStack: [],
      contactedOrigins: new Set(),
      agentsInvoked: [],
      toolsInvoked: [],
      signal,
    };

    const initialSly = {
      session_id: runId,
      nudge_due: this.memory.isNudgeDue(),
      active_skill_ids: this.skills.listIndex().map((s) => s.name),
      ...slyData,
    };

    await this.ledger.append("run_started", {
      runId,
      network: this.primaryNetworkName,
      frontMan: this.frontMan,
      router: this.llmRouter.getPublicConfig(),
      messagePreview: String(userMessage).slice(0, 140),
    });
    this._emit("run_started", { runId, frontMan: this.frontMan });

    try {
      const result = await this._runAgent({
        networkName: this.primaryNetworkName,
        agentsByName: this.validation.agentsByName,
        linkMap: this.links?.networks?.[this.primaryNetworkName] || {},
        agentName: this.frontMan,
        requestText: userMessage,
        history,
        slyData: initialSly,
        isPeer: false,
        peerOrigin: null,
        depth: 0,
        state,
      });

      const turnInfo = this.memory.recordTurn({
        title: String(userMessage).slice(0, 80),
        summary: `Agents: ${state.agentsInvoked.join(" → ")}. Outcome: ${result.text.slice(0, 260)}`,
        tags: [...new Set(state.agentsInvoked)],
      });

      const receipt = await this.ledger.append("run_completed", {
        runId,
        durationMs: Date.now() - startedAt,
        steps: state.steps,
        remoteCalls: state.remoteCalls,
        agentsInvoked: state.agentsInvoked,
        toolsInvoked: state.toolsInvoked,
        contactedOrigins: Array.from(state.contactedOrigins),
        nudgeDue: turnInfo.nudgeDue,
      });

      this._emit("run_completed", { runId, receipt, turnInfo });

      return {
        ok: true,
        runId,
        text: result.text,
        slyData: result.slyData,
        stats: {
          durationMs: Date.now() - startedAt,
          steps: state.steps,
          remoteCalls: state.remoteCalls,
          agentsInvoked: state.agentsInvoked,
          toolsInvoked: state.toolsInvoked,
          contactedOrigins: Array.from(state.contactedOrigins),
          nudgeDue: turnInfo.nudgeDue,
        },
        receiptHash: receipt.hash,
      };
    } catch (err) {
      await this.ledger.append("run_failed", {
        runId,
        error: err?.message || String(err),
        steps: state.steps,
      });
      this._emit("run_failed", { runId, error: err?.message || String(err) });
      throw err;
    }
  }

  /**
   * Execute a single agent node (local or peer) within the shared run state and budgets.
   */
  async _runAgent({
    networkName,
    agentsByName,
    linkMap,
    agentName,
    requestText,
    history = [],
    slyData = {},
    isPeer = false,
    peerOrigin = null,
    depth = 0,
    state,
  }) {
    // 1. Depth, timeout, and cycle checks (MVP Profile 0.3 §3.1)
    if (depth > state.maxDepth) {
      throw new Error(
        `Execution budget exceeded: composition depth ${depth} > max_depth ${state.maxDepth}.`
      );
    }
    if (Date.now() - state.startedAt > state.timeoutMs) {
      throw new Error(`Execution budget exceeded: elapsed time > ${state.timeoutMs}ms.`);
    }
    if (state.signal?.aborted) {
      throw new Error("Execution cancelled by visitor.");
    }

    const frameId = `${peerOrigin || "local"}::${networkName}::${agentName}`;
    // Prevent recursive cycles A -> B -> A, while allowing repeated non-nested invocations!
    if (state.callStack.includes(frameId)) {
      throw new Error(
        `Composition cycle detected: "${agentName}" is already active on call stack (${state.callStack.join(" -> ")} -> ${frameId}).`
      );
    }

    const agent = agentsByName.get(agentName);
    if (!agent) {
      throw new Error(`Agent "${agentName}" not found in network "${networkName}".`);
    }

    state.callStack.push(frameId);
    state.agentsInvoked.push(isPeer ? `${networkName}/${agentName}` : agentName);
    this._emit("agent_active", {
      runId: state.runId,
      agentName,
      networkName,
      isPeer,
      peerOrigin,
      depth,
    });

    try {
      // Build callable tool schemas for this agent
      const { modelTools, dispatchTable } = this._buildAgentTools({
        agent,
        agentsByName,
        linkMap,
        isPeer,
      });

      // Assemble system prompt:
      // CRITICAL SECURITY INVARIANT (MVP 0.3 §5):
      // Local SOUL.md / USER.md / MEMORY.md are injected ONLY for local (non-peer) agents!
      const systemParts = [agent.resolvedInstructions || agent.instructions];
      if (!isPeer) {
        systemParts.push(this.memory.buildLocalPromptContext());
        if (agentName === this.frontMan || agentName === "skill_foundry") {
          systemParts.push(this.skills.buildPromptIndex());
        }
      } else {
        systemParts.push(
          "You are a peer agent network running locally in the caller's browser. You do not have access to the caller's private context, history, or API keys. Answer only the scoped request."
        );
      }

      const messages = [
        { role: "system", content: systemParts.join("\n\n") },
        ...(!isPeer ? history.slice(-8) : []),
        { role: "user", content: String(requestText) },
      ];

      let returnedSly = {};

      // Bounded agent reasoning & tool loop
      while (true) {
        state.steps += 1;
        if (state.steps > state.maxSteps) {
          throw new Error(
            `Execution budget exceeded: steps (${state.steps}) > max_steps (${state.maxSteps}).`
          );
        }
        if (Date.now() - state.startedAt > state.timeoutMs) {
          throw new Error(`Execution budget exceeded: elapsed time > ${state.timeoutMs}ms.`);
        }

        const completion = await this.llmRouter.complete({
          messages,
          tools: modelTools,
          agentName,
          networkName,
          signal: state.signal,
        });

        const toolCalls = Array.isArray(completion.tool_calls) ? completion.tool_calls : [];

        if (toolCalls.length === 0) {
          this._emit("agent_finished", { runId: state.runId, agentName, networkName, isPeer });
          return {
            text: completion.content || "(No response returned)",
            slyData: returnedSly,
          };
        }

        // Push assistant tool_calls turn
        messages.push({
          role: "assistant",
          content: completion.content || "",
          tool_calls: toolCalls,
        });

        // Dispatch each tool call sequentially with full policy & schema checks
        for (const tc of toolCalls) {
          const fnName = tc.function?.name;
          let args = {};
          try {
            args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            args = {};
          }

          const target = dispatchTable.get(fnName);
          let toolOutput;

          if (!target) {
            toolOutput = { status: "error", error: `Tool "${fnName}" is not available to "${agentName}".` };
          } else if (target.kind === "site_action") {
            state.toolsInvoked.push(fnName);
            this._emit("tool_call", { runId: state.runId, agentName, tool: fnName, args });
            toolOutput = await this.siteActions.invoke(fnName, args, {
              agentName,
              runId: state.runId,
            });
            await this.ledger.append("site_action", {
              runId: state.runId,
              agent: agentName,
              action: fnName,
              status: toolOutput.status,
              effect: toolOutput.effect,
              requestId: toolOutput.requestId,
            });
          } else if (target.kind === "internal_agent") {
            // Apply sly_data allowlist across internal agent boundary
            const allowedOut = agent.allow?.to_downstream?.sly_data || [];
            const filteredOut = filterSlyData(slyData, {
              direction: "to_downstream",
              destinationId: target.name,
              isPeerBoundary: false,
              allowedFields: allowedOut,
              knownSecrets: this.llmRouter.getKnownSecrets(),
            });
            await this.ledger.append("agent_delegation", {
              runId: state.runId,
              from: agentName,
              to: target.name,
              slyPassed: filteredOut.passedKeys,
              slyBlocked: filteredOut.blockedKeys,
            });

            const delegatedPrompt =
              args.request || args.task || args.action || args.goal || JSON.stringify(args);
            try {
              const sub = await this._runAgent({
                networkName,
                agentsByName,
                linkMap,
                agentName: target.name,
                requestText: delegatedPrompt,
                slyData: filteredOut.passed,
                isPeer,
                peerOrigin,
                depth: depth + 1,
                state,
              });
              // Filter upstream sly_data back to parent
              const allowedBack = agent.allow?.from_downstream?.sly_data || [];
              const filteredBack = filterSlyData(sub.slyData, {
                direction: "from_downstream",
                destinationId: agentName,
                isPeerBoundary: false,
                allowedFields: allowedBack,
                knownSecrets: this.llmRouter.getKnownSecrets(),
              });
              Object.assign(returnedSly, filteredBack.passed);
              toolOutput = { status: "succeeded", agent: target.name, response: sub.text };
            } catch (err) {
              // Propagate budget/cycle errors cleanly; report other tool errors to caller
              if (/cycle|budget|cancelled/i.test(err.message)) throw err;
              toolOutput = { status: "error", agent: target.name, error: err.message };
            }
          } else if (target.kind === "peer_network") {
            toolOutput = await this._invokePeerNetwork({
              callerAgent: agent,
              peerUrl: target.url,
              requestText: String(args.request || JSON.stringify(args)).slice(0, 400),
              slyData,
              depth: depth + 1,
              state,
            });
          }

          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: fnName,
            content: typeof toolOutput === "string" ? toolOutput : JSON.stringify(toolOutput),
          });
        }
      }
    } finally {
      state.callStack.pop();
    }
  }

  /**
   * Build the model-visible tool list & dispatch map for a given agent node.
   */
  _buildAgentTools({ agent, agentsByName, linkMap, isPeer }) {
    const modelTools = [];
    const dispatchTable = new Map();

    // 1. Local site actions are exposed ONLY to same-origin (non-peer) agents!
    if (!isPeer && this.siteActions) {
      for (const tool of this.siteActions.toModelTools()) {
        modelTools.push(tool);
        dispatchTable.set(tool.function.name, {
          kind: "site_action",
          name: tool.function.name,
        });
      }
    }

    // 2. Declared downstream tools in the network JSON
    for (const ref of agent.tools || []) {
      if (typeof ref !== "string") continue;

      if (agentsByName.has(ref)) {
        const sub = agentsByName.get(ref);
        const fnName = `agent_${ref}`;
        modelTools.push({
          type: "function",
          function: {
            name: fnName,
            description: `[INTERNAL AGENT] ${sub.function?.description || ref}`,
            parameters: sub.function?.parameters || {
              type: "object",
              properties: { request: { type: "string" } },
              required: ["request"],
            },
          },
        });
        dispatchTable.set(fnName, { kind: "internal_agent", name: ref });
      } else {
        const resolvedUrl = /^https?:\/\//i.test(ref) ? ref : linkMap[ref];
        if (resolvedUrl) {
          const fnName = safeToolName("peer", resolvedUrl);
          const label = this.network.link_labels?.[resolvedUrl] || resolvedUrl;
          modelTools.push({
            type: "function",
            function: {
              name: fnName,
              description: `[EXTERNAL PEER NETWORK: ${label}] Call peer network at ${resolvedUrl} (requires visitor consent).`,
              parameters: {
                type: "object",
                properties: {
                  request: {
                    type: "string",
                    description: "Short, privacy-clean request (< 140 chars) with no personal data.",
                  },
                },
                required: ["request"],
              },
            },
          });
          dispatchTable.set(fnName, { kind: "peer_network", url: resolvedUrl, label });
        }
      }
    }

    return { modelTools, dispatchTable };
  }

  /**
   * Obtain the visitor's approval before contacting an external origin. Fails closed when no
   * consent prompt is available, and records the decision in the receipt ledger.
   */
  async _ensureConsent({ runId, ...info }) {
    if (this.sessionApprovedOrigins.has(info.origin)) return { approved: true };

    if (typeof this.requestConsent !== "function") {
      await this.ledger.append("consent_denied", {
        runId,
        origin: info.origin,
        reason: "no_consent_handler_fail_closed",
      });
      return {
        approved: false,
        error: `The user declined or no consent prompt is available for ${info.origin}.`,
      };
    }

    const decision = await this.requestConsent(info);
    await this.ledger.append(decision?.approved ? "consent_approved" : "consent_denied", {
      runId,
      origin: info.origin,
      peerUrl: info.peerUrl,
      rememberOrigin: Boolean(decision?.rememberOrigin),
    });

    if (!decision?.approved) {
      return { approved: false, error: `The user declined contacting ${info.origin}.` };
    }
    if (decision.rememberOrigin) {
      this.sessionApprovedOrigins.add(info.origin);
    }
    return { approved: true };
  }

  /**
   * Agent-initiated site audit. The model picks the URL, so the visitor approves each external
   * origin (the site itself, and any other origin its manifest points to) before it is contacted.
   */
  async auditPeerWithConsent(rawUrl, { runId } = {}) {
    const url = String(rawUrl).trim();
    let target;
    try {
      target = new URL(url);
    } catch {
      return auditPeerSite(url); // reports INVALID_URL without any request
    }
    if (!["http:", "https:"].includes(target.protocol)) return auditPeerSite(url);

    const decisions = new Map();
    const gate = async (contactUrl) => {
      const { origin } = new URL(contactUrl);
      if (origin === this.siteActions.origin) return;
      if (this.deniedPeers.has(origin)) {
        throw new Error(`Origin ${origin} is explicitly denied by peer_policy.deny_origins.`);
      }
      if (!decisions.has(origin)) {
        decisions.set(
          origin,
          await this._ensureConsent({
            runId,
            origin,
            peerUrl: contactUrl,
            networkName: "read-only",
            label: "Site conformance audit",
            requestPreview: `Read public agent files for ${contactUrl}`.slice(0, 140),
            purpose: "Read the site's public agent files to audit them. No personal data is sent.",
          })
        );
      }
      const decision = decisions.get(origin);
      if (!decision.approved) throw new Error(decision.error);
    };

    try {
      await gate(url);
    } catch (err) {
      return { ok: false, url, verdict: "NOT_CONTACTED", score: 0, checks: [], reason: err.message };
    }
    return auditPeerSite(url, {
      fetchImpl: async (contactUrl, init) => {
        await gate(contactUrl);
        return this.fetchImpl(contactUrl, init);
      },
    });
  }

  /**
   * Load and execute a peer Open Agentic Web network locally in the visitor's browser
   * (MVP Profile 0.3 §3.2 & §5).
   */
  async _invokePeerNetwork({ callerAgent, peerUrl, requestText, slyData, depth, state }) {
    let parsed;
    try {
      parsed = parseExternalAgentUrl(peerUrl);
    } catch (err) {
      return { status: "error", error: err.message };
    }

    // 1. Remote call budget check
    state.remoteCalls += 1;
    if (state.remoteCalls > state.maxRemoteCalls) {
      throw new Error(
        `Execution budget exceeded: remote peer calls (${state.remoteCalls}) > max_remote_calls (${state.maxRemoteCalls}).`
      );
    }

    // 2. Origin policy check (closed vs open + deny_origins)
    const policy = this.checkOriginPolicy(parsed.origin);
    if (!policy.allowed) {
      await this.ledger.append("peer_blocked", {
        runId: state.runId,
        peerUrl: parsed.url,
        origin: parsed.origin,
        reason: policy.reason,
      });
      this._emit("peer_blocked", { origin: parsed.origin, reason: policy.reason });
      return {
        status: "denied",
        error: `Blocked by peer policy: ${policy.reason}`,
      };
    }

    // 3. Explicit visitor consent BEFORE any third-party fetch (MVP 0.3 §3.2 step 4 & §5)
    const consent = await this._ensureConsent({
      runId: state.runId,
      origin: parsed.origin,
      peerUrl: parsed.url,
      networkName: parsed.networkName,
      label: this.network.link_labels?.[parsed.url] || parsed.networkName,
      requestPreview: requestText.slice(0, 140),
      purpose: `Fetch agent-manifest.json and run "${parsed.networkName}" locally in your browser using your active router.`,
    });
    if (!consent.approved) {
      return { status: "cancelled", error: consent.error };
    }

    // 4. Filter private context (`sly_data`) strictly deny-by-default across peer boundary
    const slyFilter = filterSlyData(slyData, {
      direction: "to_downstream",
      destinationId: parsed.url,
      isPeerBoundary: true,
      destinationPolicies: this.destinationSlyPolicies,
      knownSecrets: this.llmRouter.getKnownSecrets(),
    });

    await this.ledger.append("sly_boundary_filter", {
      runId: state.runId,
      destination: parsed.url,
      isPeerBoundary: true,
      passedKeys: slyFilter.passedKeys,
      blockedKeys: slyFilter.blockedKeys,
    });

    // 5. Fetch & validate peer manifest + exact named network (credentials: "omit", no API key sent!)
    state.contactedOrigins.add(parsed.origin);
    let peerBundle;
    try {
      peerBundle = this.peerCache.get(parsed.url);
      if (!peerBundle) {
        peerBundle = await fetchPeerNetwork(parsed.url, { fetchImpl: this.fetchImpl });
        this.peerCache.set(parsed.url, peerBundle);
      }
    } catch (err) {
      await this.ledger.append("peer_fetch_failed", {
        runId: state.runId,
        peerUrl: parsed.url,
        error: err.message,
      });
      return {
        status: "error",
        error: `Could not load peer network "${parsed.url}": ${err.message}`,
      };
    }

    // 6. Instantiate & execute the peer's front agent locally in the caller's browser!
    //    Notice: uses `this.llmRouter` (caller's router & policy) — peer manifest's `llm_router`
    //    is strictly ignored per MVP 0.3 §4 ("Router-only disclosure").
    this._emit("peer_executing", {
      runId: state.runId,
      origin: parsed.origin,
      networkName: peerBundle.manifestEntry.name,
      frontMan: peerBundle.manifestEntry.front_man,
    });

    const peerResult = await this._runAgent({
      networkName: peerBundle.manifestEntry.name,
      agentsByName: peerBundle.validation.agentsByName,
      linkMap: {},
      agentName: peerBundle.manifestEntry.front_man,
      requestText,
      slyData: slyFilter.passed,
      isPeer: true,
      peerOrigin: parsed.origin,
      depth,
      state,
    });

    await this.ledger.append("peer_completed", {
      runId: state.runId,
      origin: parsed.origin,
      networkName: peerBundle.manifestEntry.name,
      frontMan: peerBundle.manifestEntry.front_man,
      slyForwarded: slyFilter.passedKeys,
      routerUsed: this.llmRouter.getPublicConfig().provider,
      keyIsolated: true,
    });

    return {
      status: "succeeded",
      peerOrigin: parsed.origin,
      peerNetwork: peerBundle.manifestEntry.name,
      peerBrand: peerBundle.manifest.brand || parsed.networkName,
      slyForwarded: slyFilter.passedKeys,
      slyBlocked: slyFilter.blockedKeys,
      response: peerResult.text,
    };
  }
}
