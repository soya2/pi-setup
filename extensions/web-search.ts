/**
 * web-search - Web search tool using Tavily API.
 *
 * Registers a "web_search" tool callable by the LLM.
 * Calls the Tavily API directly — no external script dependencies.
 *
 * Authentication: set TAVILY_API_KEY environment variable.
 * Get a key at https://tavily.com/
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

const TAVILY_API_URL = "https://api.tavily.com/search";

const WebSearchParams = Type.Object({
  query: Type.String({ description: "Search query" }),
  max_results: Type.Optional(
    Type.Number({
      description: "Maximum results (max: 20)",
      maximum: 20,
      default: 5,
    }),
  ),
});

type WebSearchParamsT = Static<typeof WebSearchParams>;

interface TavilyResult {
  title?: string;
  url?: string;
  score?: number;
  content?: string;
}

interface TavilyResponse {
  results?: TavilyResult[];
}

interface FormattedResult {
  title: string;
  url: string;
  score: number;
  content: string;
}

function truncate(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  return (
    buf.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD/g, "") +
    "\n\n[Output truncated]"
  );
}

function getApiKey(): string {
  const key = process.env.TAVILY_API_KEY;
  if (!key) {
    throw new Error(
      "TAVILY_API_KEY environment variable is not set. " +
        "Set it in ~/.zshrc or your shell profile, e.g.:\n" +
        '  export TAVILY_API_KEY="your-key"\n' +
        "Get a key at https://tavily.com/",
    );
  }
  return key;
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit & { timeout?: number },
): Promise<Response> {
  const { timeout = 15000, ...fetchOptions } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, {
      ...fetchOptions,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      "Search the internet for real-time information, news, documentation, code examples, and facts.",
    promptSnippet: "Search the web for real-time information",
    promptGuidelines: [
      "Use web_search when you need up-to-date information from the internet, such as news, API docs, pricing, current events, or any web content.",
    ],
    parameters: WebSearchParams,
    async execute(
      _toolCallId: string,
      params: WebSearchParamsT,
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      _ctx: unknown,
    ) {
      const apiKey = getApiKey();

      // Combine external signal with our internal timeout
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);

      const onAbort = () => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        const response = await fetch(TAVILY_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            api_key: apiKey,
            query: params.query,
            search_depth: "basic",
            max_results: params.max_results ?? 5,
            include_answer: false,
            include_images: false,
          }),
        });

        if (!response.ok) {
          const err = await response.text();
          return {
            content: [
              {
                type: "text" as const,
                text: `Tavily API error (${response.status}): ${err}`,
              },
            ],
            details: { results: [] },
          };
        }

        const data = (await response.json()) as TavilyResponse;

        const results: FormattedResult[] = (data.results ?? []).map((r) => ({
          title: r.title ?? "",
          url: r.url ?? "",
          score: r.score ?? 0,
          content: r.content ?? "",
        }));

        if (results.length === 0) {
          return {
            content: [{ type: "text" as const, text: "No results found." }],
            details: { results: [] },
          };
        }

        let text = `Found ${results.length} results:\n\n`;
        for (const r of results) {
          text += `## ${r.title}\nURL: ${r.url}\n\n${r.content}\n\n---\n\n`;
        }

        return {
          content: [
            { type: "text" as const, text: truncate(text, 50 * 1024) },
          ],
          details: { results },
        };
      } catch (err: unknown) {
        const message =
          err instanceof Error
            ? err.name === "AbortError"
              ? "Request timed out or was aborted"
              : err.message
            : "Unknown error";
        return {
          content: [{ type: "text" as const, text: `Search failed: ${message}` }],
          details: { results: [] },
          isError: true,
        };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  });

  // Remove web_search from active tools so the main agent
  // delegates to subagent rather than calling it directly.
  pi.on("session_start", async (_event, _ctx) => {
    // Check if web_search was explicitly requested via --tools flag
    // (e.g., subagent spawning a child process). If so, keep it.
    const toolsArgIndex = process.argv.indexOf("--tools");
    if (toolsArgIndex !== -1) {
      const toolsVal = process.argv[toolsArgIndex + 1];
      if (toolsVal && toolsVal.split(",").includes("web_search")) {
        return;
      }
    }
    const active = pi.getActiveTools();
    pi.setActiveTools(active.filter((t) => t !== "web_search"));
  });
}
