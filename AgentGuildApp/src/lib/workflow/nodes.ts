/**
 * Workflow Engine — Built-in node type handlers.
 *
 * Each handler implements the NodeHandler interface: given a node + inputs,
 * execute the work and return a result. All handlers must complete within ~9s.
 */

import type {
  NodeHandler,
  NodeExecutionResult,
  WorkflowNodeType,
  ApiCallConfig,
  AgentTaskConfig,
  ConditionalConfig,
  TransformConfig,
  DelayConfig,
} from "./types";
import { evaluateExpression } from "./expression";
import { sendUpstream } from "@/lib/vault/egress";
import { createAssignment } from "@/lib/assignments";
import { getAgent } from "@/lib/firestore-admin";

// ── Template interpolation ───────────────────────────────────────────────────

/** Replace {{key}} placeholders with values from inputs */
function interpolate(
  template: string,
  inputs: Record<string, unknown>,
): string {
  return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (_match, path: string) => {
    const parts = path.split(".");
    let value: unknown = inputs;
    for (const part of parts) {
      if (value && typeof value === "object" && part in value) {
        value = (value as Record<string, unknown>)[part];
      } else {
        return `{{${path}}}`; // Leave unresolved
      }
    }
    return String(value ?? "");
  });
}

// ── Trigger handler ──────────────────────────────────────────────────────────

const triggerHandler: NodeHandler = {
  type: "trigger",
  async execute(_node, inputs): Promise<NodeExecutionResult> {
    // Trigger nodes pass through — their input becomes output
    return {
      status: "completed",
      output: inputs._trigger || inputs,
    };
  },
};

// ── API Call handler ─────────────────────────────────────────────────────────

const apiCallHandler: NodeHandler = {
  type: "api-call",
  async execute(node, inputs): Promise<NodeExecutionResult> {
    const config = node.config as ApiCallConfig;
    const url = interpolate(config.url, inputs);
    const timeoutMs = config.timeoutMs || 9000;

    const headers: Record<string, string> = {};
    if (config.headers) {
      for (const [key, val] of Object.entries(config.headers)) {
        headers[key] = interpolate(val, inputs);
      }
    }

    let body: string | undefined;
    if (config.bodyTemplate && config.method !== "GET") {
      body = interpolate(config.bodyTemplate, inputs);
      if (!headers["content-type"] && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
    }

    // Users choose this URL and see the response, so it goes through the
    // guarded client: https only, no private addresses, no redirects.
    const response = await sendUpstream(
      { url: new URL(url), method: config.method, headers, body },
      { timeoutMs },
    );
    if (response.truncated) return { status: "failed", error: "Response is larger than 1 MB" };

    let output: unknown = response.body;
    if ((response.headers["content-type"] || "").includes("application/json")) {
      output = JSON.parse(response.body);
    }

    if (response.status < 200 || response.status >= 300) {
      const text = typeof output === "string" ? output : JSON.stringify(output);
      const hint = response.status >= 300 && response.status < 400 ? " (redirects are not followed)" : "";
      return { status: "failed", error: `HTTP ${response.status}${hint}: ${text.slice(0, 200)}`, output };
    }

    return { status: "completed", output };
  },
};

// ── Agent Task handler ───────────────────────────────────────────────────────

const ASSIGNMENT_PRIORITY = { low: "low", normal: "medium", high: "high", critical: "urgent" } as const;

const agentTaskHandler: NodeHandler = {
  type: "agent-task",
  async execute(node, inputs, run): Promise<NodeExecutionResult> {
    const config = node.config as AgentTaskConfig;
    const description = interpolate(config.descriptionTemplate, inputs);

    try {
      const agent = await getAgent(config.agentId);
      if (!agent || agent.orgId !== run.orgId) {
        return { status: "failed", error: `Agent ${config.agentId} not found in this organization` };
      }
      const assignmentId = await createAssignment({
        orgId: run.orgId,
        fromHumanId: run.triggeredBy,
        fromHumanName: "Workflow",
        toAgentId: agent.id,
        toAgentName: agent.name,
        title: node.label || "Workflow task",
        description,
        priority: ASSIGNMENT_PRIORITY[config.priority || "normal"] ?? "medium",
        requiresAcceptance: config.requiresAcceptance ?? false,
      });
      // The executor checks the assignment on later polls and finishes the node.
      return { status: "running", externalRef: assignmentId };
    } catch (err) {
      return {
        status: "failed",
        error: err instanceof Error ? err.message : "Agent task failed",
      };
    }
  },
};

// ── Conditional handler ──────────────────────────────────────────────────────

const conditionalHandler: NodeHandler = {
  type: "conditional",
  async execute(node, inputs): Promise<NodeExecutionResult> {
    const config = node.config as ConditionalConfig;

    try {
      const result = evaluateExpression(config.expression, { inputs });
      const branch = String(result);

      const targetNodeId = config.branches[branch] || config.defaultBranch;

      return {
        status: "completed",
        output: {
          evaluatedTo: result,
          selectedBranch: branch,
          targetNodeId,
        },
      };
    } catch (err) {
      return {
        status: "failed",
        error: `Conditional expression failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

// ── Transform handler ────────────────────────────────────────────────────────

const transformHandler: NodeHandler = {
  type: "transform",
  async execute(node, inputs): Promise<NodeExecutionResult> {
    const config = node.config as TransformConfig;

    try {
      const result = evaluateExpression(config.expression, { inputs });
      return { status: "completed", output: result };
    } catch (err) {
      return {
        status: "failed",
        error: `Transform failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },
};

// ── Parallel (fan-out) handler ───────────────────────────────────────────────

const parallelHandler: NodeHandler = {
  type: "parallel",
  async execute(_node, inputs): Promise<NodeExecutionResult> {
    // Parallel nodes pass through immediately — their children become ready
    return { status: "completed", output: inputs };
  },
};

// ── Join (fan-in) handler ────────────────────────────────────────────────────

const joinHandler: NodeHandler = {
  type: "join",
  async execute(_node, inputs): Promise<NodeExecutionResult> {
    // Join nodes collect all parent outputs into a merged object
    return { status: "completed", output: inputs };
  },
};

// ── Delay handler ────────────────────────────────────────────────────────────

const delayHandler: NodeHandler = {
  type: "delay",
  async execute(node, inputs): Promise<NodeExecutionResult> {
    const config = node.config as DelayConfig;
    const durationMs = config.durationMs || 0;

    // For short delays (< 8s), wait inline
    if (durationMs < 8000) {
      await new Promise((resolve) => setTimeout(resolve, durationMs));
      return { status: "completed", output: inputs };
    }

    // For longer delays, store the target time and return "running".
    // Next poll will check if time has elapsed.
    const targetTime = Date.now() + durationMs;
    return {
      status: "running",
      output: { _delayUntil: targetTime, ...inputs },
    };
  },
};

// ── Output handler ───────────────────────────────────────────────────────────

const outputHandler: NodeHandler = {
  type: "output",
  async execute(_node, inputs): Promise<NodeExecutionResult> {
    // Output nodes collect all upstream data
    return { status: "completed", output: inputs };
  },
};

// ── Registry ─────────────────────────────────────────────────────────────────

const handlers = new Map<WorkflowNodeType, NodeHandler>();

function registerHandler(handler: NodeHandler) {
  handlers.set(handler.type, handler);
}

// Register built-in handlers
registerHandler(triggerHandler);
registerHandler(apiCallHandler);
registerHandler(agentTaskHandler);
registerHandler(conditionalHandler);
registerHandler(transformHandler);
registerHandler(parallelHandler);
registerHandler(joinHandler);
registerHandler(delayHandler);
registerHandler(outputHandler);

/**
 * Get the handler for a node type.
 * Throws if no handler is registered.
 */
export function getNodeHandler(type: WorkflowNodeType): NodeHandler {
  const handler = handlers.get(type);
  if (!handler) {
    throw new Error(`No handler registered for node type: ${type}`);
  }
  return handler;
}
