/**
 * Subagent Tool - Delegate tasks to specialized agents
 *
 * Spawns a separate `pi` process for each subagent invocation,
 * giving it an isolated context window.
 *
 * Supports three modes:
 *   - Single: { agent: "name", task: "..." }
 *   - Parallel: { tasks: [{ agent: "name", task: "..." }, ...] }
 *   - Chain: { chain: [{ agent: "name", task: "... {previous} ..." }, ...] }
 *
 * Uses JSON mode to capture structured output from subagents.
 */

import { Type } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, CONFIG_DIR_NAME, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type AgentScope, discoverAgents } from "./agents.ts";
import { runSingleAgent, mapWithConcurrencyLimit } from "./runner.ts";
import { renderCall, renderResult } from "./render.ts";
import {
  getFinalOutput,
  getResultOutput,
  isFailedResult,
  truncateParallelOutput,
} from "./format.ts";
import type { SingleResult, SubagentDetails, OnUpdateCallback } from "./types.ts";

// ── Constants ──────────────────────────────────────────────────────────

const DEFAULT_MAX_PARALLEL_TASKS = 8;
const DEFAULT_MAX_CONCURRENCY = 4;

// ── Parameter schemas ──────────────────────────────────────────────────

const TaskItem = Type.Object({
  agent: Type.String({ description: "Name of the agent to invoke" }),
  task: Type.String({ description: "Task to delegate to the agent" }),
  cwd: Type.Optional(
    Type.String({ description: "Working directory for the agent process" }),
  ),
});

const ChainItem = Type.Object({
  agent: Type.String({ description: "Name of the agent to invoke" }),
  task: Type.String({
    description:
      "Task with optional {previous} placeholder for prior output",
  }),
  cwd: Type.Optional(
    Type.String({ description: "Working directory for the agent process" }),
  ),
});

const AgentScopeSchema = StringEnum(["user", "project", "both"] as const, {
  description:
    'Which agent directories to use. Default: "user". Use "both" to include project-local agents.',
  default: "user",
});

const SubagentParams = Type.Object({
  // Single mode
  agent: Type.Optional(
    Type.String({ description: "Name of the agent to invoke (for single mode)" }),
  ),
  task: Type.Optional(
    Type.String({ description: "Task to delegate (for single mode)" }),
  ),
  // Parallel mode
  tasks: Type.Optional(
    Type.Array(TaskItem, {
      description: "Array of {agent, task} for parallel execution",
    }),
  ),
  // Chain mode
  chain: Type.Optional(
    Type.Array(ChainItem, {
      description:
        "Array of {agent, task} for sequential execution with {previous} placeholder",
    }),
  ),
  // Common options
  agentScope: Type.Optional(AgentScopeSchema),
  confirmProjectAgents: Type.Optional(
    Type.Boolean({
      description:
        "Prompt before running project-local agents. Default: true.",
      default: true,
    }),
  ),
  cwd: Type.Optional(
    Type.String({
      description: "Working directory for the agent process (single mode)",
    }),
  ),
  maxParallelTasks: Type.Optional(
    Type.Number({
      description: "Maximum number of parallel tasks allowed",
      default: DEFAULT_MAX_PARALLEL_TASKS,
    }),
  ),
  maxConcurrency: Type.Optional(
    Type.Number({
      description: "Maximum concurrent agent processes",
      default: DEFAULT_MAX_CONCURRENCY,
    }),
  ),
});

// ── Extension ──────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description: [
      "Delegate tasks to specialized subagents with isolated context.",
      "Modes: single (agent + task), parallel (tasks array), chain (sequential with {previous} placeholder).",
      `Default agent scope is "user" (from ${getAgentDir()}/agents).`,
      `To enable project-local agents in ${CONFIG_DIR_NAME}/agents, set agentScope: "both" (or "project").`,
    ].join(" "),
    parameters: SubagentParams,

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const agentScope: AgentScope = params.agentScope ?? "user";
      const discovery = discoverAgents(ctx.cwd, agentScope);
      const agents = discovery.agents;
      const confirmProjectAgents = params.confirmProjectAgents ?? true;
      const maxParallelTasks = params.maxParallelTasks ?? DEFAULT_MAX_PARALLEL_TASKS;
      const maxConcurrency = params.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;

      // Validate exactly one mode
      const hasChain = (params.chain?.length ?? 0) > 0;
      const hasTasks = (params.tasks?.length ?? 0) > 0;
      const hasSingle = Boolean(params.agent && params.task);
      const modeCount = Number(hasChain) + Number(hasTasks) + Number(hasSingle);

      const makeDetails =
        (mode: "single" | "parallel" | "chain") =>
        (results: SingleResult[]): SubagentDetails => ({
          mode,
          agentScope,
          projectAgentsDir: discovery.projectAgentsDir,
          results,
        });

      if (modeCount !== 1) {
        const available =
          agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
        return {
          content: [
            {
              type: "text",
              text: `Invalid parameters. Provide exactly one mode (agent+task, tasks[], or chain[]).\nAvailable agents: ${available}`,
            },
          ],
          details: makeDetails("single")([]),
        };
      }

      // ── Confirm project agents (security check) ──
      const confirmResult = await confirmProjectAgentExecution(
        params,
        agents,
        discovery,
        agentScope,
        confirmProjectAgents,
        ctx,
        hasChain,
        hasTasks,
        makeDetails,
      );
      if (confirmResult) return confirmResult;

      // ── Chain mode ──
      if (params.chain && params.chain.length > 0) {
        return executeChain(params.chain, agents, ctx, signal, onUpdate, makeDetails);
      }

      // ── Parallel mode ──
      if (params.tasks && params.tasks.length > 0) {
        return executeParallel(
          params.tasks,
          agents,
          ctx,
          signal,
          onUpdate,
          makeDetails,
          maxParallelTasks,
          maxConcurrency,
        );
      }

      // ── Single mode ──
      if (params.agent && params.task) {
        return executeSingle(
          params.agent,
          params.task,
          params.cwd,
          agents,
          ctx,
          signal,
          onUpdate,
          makeDetails,
        );
      }

      // Fallback (shouldn't reach here)
      const available =
        agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
      return {
        content: [
          { type: "text", text: `Invalid parameters. Available agents: ${available}` },
        ],
        details: makeDetails("single")([]),
      };
    },

    renderCall,
    renderResult,
  });
}

// ── Security: project agent confirmation ───────────────────────────────

async function confirmProjectAgentExecution(
  params: any,
  agents: any[],
  discovery: any,
  agentScope: AgentScope,
  confirmProjectAgents: boolean,
  ctx: any,
  hasChain: boolean,
  hasTasks: boolean,
  makeDetails: (mode: "single" | "parallel" | "chain") => (results: SingleResult[]) => SubagentDetails,
): Promise<any> {
  if (agentScope !== "project" && agentScope !== "both") return null;

  const requestedAgentNames = new Set<string>();
  if (params.chain) for (const step of params.chain) requestedAgentNames.add(step.agent);
  if (params.tasks) for (const t of params.tasks) requestedAgentNames.add(t.agent);
  if (params.agent) requestedAgentNames.add(params.agent);

  const projectAgentsRequested = Array.from(requestedAgentNames)
    .map((name) => agents.find((a) => a.name === name))
    .filter((a): a is any => a?.source === "project");

  if (projectAgentsRequested.length === 0) return null;

  const names = projectAgentsRequested.map((a: any) => a.name).join(", ");
  const dir = discovery.projectAgentsDir ?? "(unknown)";

  // If no UI (headless mode), require explicit env var
  if (!ctx.hasUI) {
    if (!confirmProjectAgents) return null; // user explicitly opted out
    if (process.env.PI_ALLOW_HEADLESS_PROJECT_AGENTS === "true") return null;
    return {
      content: [
        {
          type: "text",
          text: `Canceled: project-local agents (${names}) require interactive confirmation.\n` +
            `To allow in headless mode, set PI_ALLOW_HEADLESS_PROJECT_AGENTS=true.\n` +
            `Source: ${dir}`,
        },
      ],
      details: makeDetails(
        hasChain ? "chain" : hasTasks ? "parallel" : "single",
      )([]),
    };
  }

  if (!confirmProjectAgents) return null;

  const ok = await ctx.ui.confirm(
    "Run project-local agents?",
    `Agents: ${names}\nSource: ${dir}\n\nProject agents are repo-controlled. Only continue for trusted repositories.`,
  );
  if (!ok) {
    return {
      content: [
        { type: "text", text: "Canceled: project-local agents not approved." },
      ],
      details: makeDetails(
        hasChain ? "chain" : hasTasks ? "parallel" : "single",
      )([]),
    };
  }

  return null;
}

// ── Chain execution ────────────────────────────────────────────────────

async function executeChain(
  chain: any[],
  agents: any[],
  ctx: any,
  signal: AbortSignal | undefined,
  onUpdate: OnUpdateCallback | undefined,
  makeDetails: (mode: "single" | "parallel" | "chain") => (results: SingleResult[]) => SubagentDetails,
) {
  const results: SingleResult[] = [];
  let previousOutput = "";

  for (let i = 0; i < chain.length; i++) {
    const step = chain[i];
    const taskWithContext = step.task.replace(/\{previous\}/g, previousOutput);

    const chainUpdate: OnUpdateCallback | undefined = onUpdate
      ? (partial) => {
          const currentResult = partial.details?.results[0];
          if (currentResult) {
            const allResults = [...results, currentResult];
            onUpdate({
              content: partial.content,
              details: makeDetails("chain")(allResults),
            });
          }
        }
      : undefined;

    const result = await runSingleAgent(
      ctx.cwd,
      agents,
      step.agent,
      taskWithContext,
      step.cwd,
      i + 1,
      signal,
      chainUpdate,
      makeDetails("chain"),
    );
    results.push(result);

    if (isFailedResult(result)) {
      const errorMsg = getResultOutput(result);
      return {
        content: [
          {
            type: "text",
            text: `Chain stopped at step ${i + 1} (${step.agent}): ${errorMsg}`,
          },
        ],
        details: makeDetails("chain")(results),
        isError: true,
      };
    }
    previousOutput = getFinalOutput(result.messages);
  }

  return {
    content: [
      {
        type: "text",
        text:
          getFinalOutput(results[results.length - 1].messages) || "(no output)",
      },
    ],
    details: makeDetails("chain")(results),
  };
}

// ── Parallel execution ─────────────────────────────────────────────────

async function executeParallel(
  tasks: any[],
  agents: any[],
  ctx: any,
  signal: AbortSignal | undefined,
  onUpdate: OnUpdateCallback | undefined,
  makeDetails: (mode: "single" | "parallel" | "chain") => (results: SingleResult[]) => SubagentDetails,
  maxParallelTasks: number,
  maxConcurrency: number,
) {
  if (tasks.length > maxParallelTasks) {
    return {
      content: [
        {
          type: "text",
          text: `Too many parallel tasks (${tasks.length}). Max is ${maxParallelTasks}.`,
        },
      ],
      details: makeDetails("parallel")([]),
    };
  }

  const allResults: SingleResult[] = new Array(tasks.length);

  // Initialize placeholder results
  for (let i = 0; i < tasks.length; i++) {
    allResults[i] = {
      agent: tasks[i].agent,
      agentSource: "unknown",
      task: tasks[i].task,
      exitCode: -1,
      messages: [],
      stderr: "",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
    };
  }

  const emitParallelUpdate = () => {
    if (onUpdate) {
      const done = allResults.filter((r) => r.exitCode !== -1).length;
      const running = tasks.length - done;
      onUpdate({
        content: [
          { type: "text", text: `Parallel: ${done}/${allResults.length} done, ${running} running...` },
        ],
        details: makeDetails("parallel")([...allResults]),
      });
    }
  };

  const results = await mapWithConcurrencyLimit(tasks, maxConcurrency, async (t, index) => {
    const result = await runSingleAgent(
      ctx.cwd,
      agents,
      t.agent,
      t.task,
      t.cwd,
      undefined,
      signal,
      (partial) => {
        if (partial.details?.results[0]) {
          allResults[index] = partial.details.results[0];
          emitParallelUpdate();
        }
      },
      makeDetails("parallel"),
    );
    allResults[index] = result;
    emitParallelUpdate();
    return result;
  });

  const successCount = results.filter((r) => !isFailedResult(r)).length;
  const summaries = results.map((r) => {
    const output = truncateParallelOutput(getResultOutput(r));
    const status = isFailedResult(r)
      ? `failed${r.stopReason && r.stopReason !== "end" ? ` (${r.stopReason})` : ""}`
      : "completed";
    return `### [${r.agent}] ${status}\n\n${output}`;
  });

  return {
    content: [
      {
        type: "text",
        text: `Parallel: ${successCount}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}`,
      },
    ],
    details: makeDetails("parallel")(results),
  };
}

// ── Single execution ───────────────────────────────────────────────────

async function executeSingle(
  agentName: string,
  task: string,
  cwd: string | undefined,
  agents: any[],
  ctx: any,
  signal: AbortSignal | undefined,
  onUpdate: OnUpdateCallback | undefined,
  makeDetails: (mode: "single" | "parallel" | "chain") => (results: SingleResult[]) => SubagentDetails,
) {
  const result = await runSingleAgent(
    ctx.cwd,
    agents,
    agentName,
    task,
    cwd,
    undefined,
    signal,
    onUpdate,
    makeDetails("single"),
  );

  if (isFailedResult(result)) {
    const errorMsg = getResultOutput(result);
    return {
      content: [
        {
          type: "text",
          text: `Agent ${result.stopReason || "failed"}: ${errorMsg}`,
        },
      ],
      details: makeDetails("single")([result]),
      isError: true,
    };
  }

  return {
    content: [
      { type: "text", text: getFinalOutput(result.messages) || "(no output)" },
    ],
    details: makeDetails("single")([result]),
  };
}
