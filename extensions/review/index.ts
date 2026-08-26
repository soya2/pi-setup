/**
 * Review Extension
 *
 * /review — review the current git diff with a restricted subagent.
 *
 * The command does a git preflight (toast if the workspace is not a git
 * repo), then hands off to the main agent, which calls the `subagent` tool
 * with the `reviewer` agent. The reviewer subagent is restricted to `read`
 * and `bash` (git only): it reads the workspace AGENTS.md when present,
 * reviews the changes, summarizes them, and reports bugs. Every other tool,
 * slash command, and skill is blocked for the subagent.
 *
 * Delegating through the main agent (instead of spawning the subagent
 * process directly from the command) keeps the TUI responsive — the
 * subagent runs during a normal turn, exactly like the scout/searcher agents.
 *
 * Review rules (enforced inside the reviewer agent's system prompt):
 *   1. Always use the minimum implementation.
 *   2. Reduce unnecessary changes.
 *   3. Do not repeat already implemented code.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execSync } from "node:child_process";

// ── Git preflight ─────────────────────────────────────────────────────

function isGitRepo(cwd: string): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", {
      cwd,
      stdio: "ignore",
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

// ── Extension ──────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
  pi.registerCommand("review", {
    description: "Review current git diff via a restricted subagent (read + git only)",
    handler: async (_args, ctx) => {
      if (!isGitRepo(ctx.cwd)) {
        ctx.ui.notify(
          "Current workspace is not a git repository — /review requires git.",
          "warning",
        );
        return;
      }

      // Hand off to the main agent, which invokes the `subagent` tool with the
      // restricted `reviewer` agent. This keeps the TUI responsive.
      pi.sendUserMessage(
        'Use the `subagent` tool in single mode with agent="reviewer" and task="Review the current uncommitted git changes in this workspace, following your system prompt instructions." Do not perform the review yourself — only invoke the subagent tool.',
        { deliverAs: "followUp" },
      );
    },
  });
}
