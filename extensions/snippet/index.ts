/**
 * Snippet Extension
 *
 * /snippet — combine a prompt snippet from the extension's `snippet/` folder
 * with the user's prompt and send it immediately. No staging.
 *
 * Each .md file may start with a YAML frontmatter block that carries a `desc`
 * field. The `desc` is shown after the snippet name in the selection list and
 * in argument autocomplete; the frontmatter itself is stripped from the prompt.
 *
 *   ---
 *   desc: 审查代码改动
 *   ---
 *   <prompt content>
 *
 * Usage:
 *   /snippet plan 测试  -> send "<plan content> 测试" immediately
 *   /snippet plan       -> send the snippet content alone
 *   /snippet            -> selection list, then send the snippet content alone
 *
 * Combination rule: preset prompt first, user prompt after, joined by a single
 * space: `<snippet content> <user prompt>`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";

const baseDir = dirname(fileURLToPath(import.meta.url));
const SNIPPET_DIR = join(baseDir, "snippet");

interface Snippet {
  name: string; // file name without .md extension
  desc?: string; // optional frontmatter description
  path: string;
  content: string; // prompt content without frontmatter
}

function parseSnippet(name: string, path: string): Snippet {
  const raw = readFileSync(path, "utf8");

  let desc: string | undefined;
  let content = raw;

  const fm = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (fm) {
    const descMatch = fm[1].match(/^desc:[ \t]*(.+?)[ \t]*$/m);
    if (descMatch) desc = descMatch[1];
    content = raw.slice(fm[0].length);
  }

  return { name, desc, path, content: content.trim() };
}

function listSnippets(): Snippet[] {
  const entries = readdirSync(SNIPPET_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".md"))
    .map((e) => parseSnippet(e.name.replace(/\.md$/i, ""), join(SNIPPET_DIR, e.name)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function normalizeArg(arg: string): string {
  return arg.trim().toLowerCase().replace(/\.md$/i, "");
}

function combine(snippet: string, userText: string): string {
  const t = userText.trim();
  return t ? `${snippet} ${t}` : snippet;
}

function displayLabel(s: Snippet): string {
  return s.desc ? `${s.name} — ${s.desc}` : s.name;
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("snippet", {
    description: "Combine a snippet from snippet/ with your prompt and send",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      // Once a space is present, the user is typing their prompt, not the
      // snippet name. Return null to hide the completion list.
      if (prefix.includes(" ")) return null;

      let snippets: Snippet[];
      try {
        snippets = listSnippets();
      } catch {
        return null;
      }
      const p = normalizeArg(prefix);
      const items = snippets
        .filter((s) => s.name.toLowerCase().startsWith(p))
        .map((s) => ({
          value: s.name,
          label: s.name,
          ...(s.desc ? { description: s.desc } : {}),
        }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      const raw = args?.trim() ?? "";

      // First whitespace-separated token = snippet name, rest = user prompt.
      const [nameToken = "", ...restParts] = raw.split(/\s+/);
      const userText = restParts.join(" ");

      let snippets: Snippet[];
      try {
        snippets = listSnippets();
      } catch {
        ctx.ui.notify(`Snippet folder not found: ${SNIPPET_DIR}`, "error");
        return;
      }

      if (snippets.length === 0) {
        ctx.ui.notify(`No .md snippets found in ${SNIPPET_DIR}`, "warning");
        return;
      }

      // Resolve target snippet: direct name, or selection list.
      let target: Snippet | undefined;

      if (nameToken) {
        const wanted = normalizeArg(nameToken);
        target = snippets.find((s) => s.name.toLowerCase() === wanted);
        if (!target) {
          ctx.ui.notify(
            `Snippet "${nameToken}" not found. Available: ${snippets.map((s) => s.name).join(", ")}`,
            "error",
          );
          return;
        }
      } else {
        if (!ctx.hasUI) {
          ctx.ui.notify(
            "Selection requires interactive UI; pass a name, e.g. /snippet plan",
            "error",
          );
          return;
        }
        const choice = await ctx.ui.select(
          "Choose a snippet:",
          snippets.map(displayLabel),
        );
        if (!choice) return;
        target = snippets.find((s) => displayLabel(s) === choice);
      }

      if (!target) return;

      // Combine and send directly. With no user prompt, the snippet is sent alone.
      const combined = combine(target.content, userText);
      pi.sendUserMessage(combined);
      ctx.ui.notify(`Sent snippet "${target.name}"`, "info");
    },
  });
}
