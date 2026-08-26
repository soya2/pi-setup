/**
 * Slim UI extension.
 *
 * 1. Minimal header: replaces built-in startup header with version-only ("pi v0.80.3")
 * 2. Minimal footer: shows only context window percentage and model name
 * 3. Compact tool results: one-line format for built-in tools
 *    ✓ edit path +N −M
 *    ✓ write path (N lines)
 *    ✓ run command (exit 0, N lines)
 *
 * Pair with `quietStartup: true` and `collapseChangelog: true` in settings.json.
 */

import { VERSION, type ExtensionAPI, type BashToolDetails, type EditToolDetails } from "@earendil-works/pi-coding-agent";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

export default function (pi: ExtensionAPI) {
  const cwd = process.cwd();

  // ================================================================
  // Compact built-in tool rendering
  // ================================================================

  // ── Bash: ✓ run command (exit 0, 3 lines) ──
  const originalBash = createBashTool(cwd);
  pi.registerTool({
    name: "bash",
    label: "bash",
    description: originalBash.description,
    parameters: originalBash.parameters,

    async execute(toolCallId, params, signal, onUpdate) {
      return originalBash.execute(toolCallId, params, signal, onUpdate);
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("run "));
      const cmd = args.command.length > 60 ? `${args.command.slice(0, 57)}...` : args.command;
      text += theme.fg("accent", cmd);
      if (args.timeout) text += theme.fg("dim", ` (timeout: ${args.timeout}s)`);
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) return new Text(theme.fg("warning", "Running..."), 0, 0);

      const details = result.details as BashToolDetails | undefined;
      const content = result.content[0];
      const output = content?.type === "text" ? content.text : "";

      const exitMatch = output.match(/exit code: (\d+)/);
      const exitCode = exitMatch ? parseInt(exitMatch[1], 10) : null;
      const lineCount = output.split("\n").filter((l) => l.trim()).length;

      let text = theme.fg("success", "✓ run ");
      text += theme.fg("accent", details?.command ?? "");

      if (exitCode === 0 || exitCode === null) {
        text += theme.fg("dim", ` (ok, ${lineCount} lines)`);
      } else {
        text += theme.fg("error", ` (exit ${exitCode}, ${lineCount} lines)`);
      }

      if (details?.truncation?.truncated) {
        text += theme.fg("warning", " [truncated]");
      }

      if (expanded) {
        const lines = output.split("\n").slice(0, 15);
        for (const line of lines) {
          text += `\n${theme.fg("dim", line)}`;
        }
        if (output.split("\n").length > 15) {
          text += `\n${theme.fg("muted", "... more output")}`;
        }
      }

      return new Text(text, 0, 0);
    },
  });

  // ── Edit: ✓ edit path +N −M ──
  const originalEdit = createEditTool(cwd);
  pi.registerTool({
    name: "edit",
    label: "edit",
    description: originalEdit.description,
    parameters: originalEdit.parameters,
    renderShell: "self",

    async execute(toolCallId, params, signal, onUpdate) {
      return originalEdit.execute(toolCallId, params, signal, onUpdate);
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("edit "));
      text += theme.fg("accent", args.path);
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) return new Text(theme.fg("warning", "Editing..."), 0, 0);

      const details = result.details as EditToolDetails | undefined;
      const content = result.content[0];

      if (content?.type === "text" && content.text.startsWith("Error")) {
        return new Text(theme.fg("error", `✗ edit ${details?.filePath ?? ""} — ${content.text.split("\n")[0]}`), 0, 0);
      }

      if (!details?.diff) {
        return new Text(theme.fg("success", "✓ edit Applied"), 0, 0);
      }

      const diffLines = details.diff.split("\n");
      let additions = 0;
      let removals = 0;
      for (const line of diffLines) {
        if (line.startsWith("+") && !line.startsWith("+++")) additions++;
        if (line.startsWith("-") && !line.startsWith("---")) removals++;
      }

      let text = theme.fg("success", `✓ edit ${details.filePath ?? ""}`);
      text += theme.fg("success", ` +${additions}`);
      text += theme.fg("error", ` −${removals}`);

      if (expanded) {
        for (const line of diffLines.slice(0, 30)) {
          if (line.startsWith("+") && !line.startsWith("+++")) {
            text += `\n${theme.fg("success", line)}`;
          } else if (line.startsWith("-") && !line.startsWith("---")) {
            text += `\n${theme.fg("error", line)}`;
          } else {
            text += `\n${theme.fg("dim", line)}`;
          }
        }
        if (diffLines.length > 30) {
          text += `\n${theme.fg("muted", `... ${diffLines.length - 30} more diff lines`)}`;
        }
      }

      return new Text(text, 0, 0);
    },
  });

  // ── Write: ✓ write path (N lines) ──
  const originalWrite = createWriteTool(cwd);
  pi.registerTool({
    name: "write",
    label: "write",
    description: originalWrite.description,
    parameters: originalWrite.parameters,

    async execute(toolCallId, params, signal, onUpdate) {
      return originalWrite.execute(toolCallId, params, signal, onUpdate);
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("write "));
      text += theme.fg("accent", args.path);
      return new Text(text, 0, 0);
    },

    renderResult(result, { isPartial }, theme, _context) {
      if (isPartial) return new Text(theme.fg("warning", "Writing..."), 0, 0);

      const content = result.content[0];
      if (content?.type === "text" && content.text.startsWith("Error")) {
        return new Text(theme.fg("error", `✗ write ${content.text.split("\n")[0]}`), 0, 0);
      }

      return new Text(theme.fg("success", "✓ Written"), 0, 0);
    },
  });

  // ── Read: path + line count ──
  const originalRead = createReadTool(cwd);
  pi.registerTool({
    name: "read",
    label: "read",
    description: originalRead.description,
    parameters: originalRead.parameters,

    async execute(toolCallId, params, signal, onUpdate) {
      return originalRead.execute(toolCallId, params, signal, onUpdate);
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("read "));
      text += theme.fg("accent", args.path);
      if (args.offset || args.limit) {
        const parts: string[] = [];
        if (args.offset) parts.push(`offset=${args.offset}`);
        if (args.limit) parts.push(`limit=${args.limit}`);
        text += theme.fg("dim", ` (${parts.join(", ")})`);
      }
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) return new Text(theme.fg("warning", "Reading..."), 0, 0);

      const content = result.content[0];

      if (content?.type === "image") {
        return new Text(theme.fg("success", "Image loaded"), 0, 0);
      }

      if (content?.type !== "text") {
        return new Text(theme.fg("error", "No content"), 0, 0);
      }

      const lineCount = content.text.split("\n").length;
      let text = theme.fg("success", `${lineCount} lines`);

      if (expanded) {
        const lines = content.text.split("\n").slice(0, 15);
        for (const line of lines) {
          text += `\n${theme.fg("dim", line)}`;
        }
        if (lineCount > 15) {
          text += `\n${theme.fg("muted", `... ${lineCount - 15} more lines`)}`;
        }
      }

      return new Text(text, 0, 0);
    },
  });

  // ================================================================
  // Slim header & footer (existing)
  // ================================================================

  pi.on("session_start", async (_event, ctx) => {
    // ── Slim header: version only ──
    ctx.ui.setHeader((_tui, theme) => {
      const logo =
        theme.bold(theme.fg("accent", "pi")) +
        theme.fg("dim", ` v${VERSION}`);
      return new Text(logo, 1, 0);
    });

    // ── Slim footer: usage % + model ──
    ctx.ui.setFooter((tui, theme, footerData) => {
      const unsub = footerData.onBranchChange(() => tui.requestRender());

      return {
        dispose: unsub,
        invalidate() {},
        render(_width: number): string[] {
          const usage = ctx.getContextUsage();

          let left = "";
          if (usage?.percent != null) {
            const cw = usage.contextWindow;
            const size =
              cw >= 1_000_000
                ? `${(cw / 1_000_000).toFixed(0)}m`
                : `${(cw / 1_000).toFixed(0)}k`;
            left = `${usage.percent.toFixed(1)}% [${size}]`;
          }

          const modelId = ctx.model?.id ?? "";
          const parts: string[] = [];
          if (left) parts.push(theme.fg("muted", left));
          if (modelId) parts.push(theme.fg("accent", modelId));

          return [parts.join("  ")];
        },
      };
    });
  });
}
