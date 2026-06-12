import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { callCodegraphTool, formatCodegraphError, resolveProjectPath, runCodegraph } from "./codegraph-cli.js";
import { formatStatus, parseStatusDetails } from "./status.js";

const ProjectPathSchema = Type.Optional(
  Type.String({
    description: "Optional project path. Defaults to Pi's current working directory.",
  }),
);

const DEFAULT_EXPLORE_MAX_FILES = 6;

const ExploreParamsSchema = Type.Object({
  query: Type.String({
    description: "Architecture question, flow, or one or more symbol/file names written directly into a single query string. There is no separate `names` parameter.",
  }),
  projectPath: ProjectPathSchema,
  maxFiles: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Optional cap on how many files CodeGraph includes in the explore response. pi-codegraph defaults to ${DEFAULT_EXPLORE_MAX_FILES} when omitted.`,
    }),
  ),
});

const NodeParamsSchema = Type.Object({
  symbol: Type.String({
    description: "Symbol to inspect through CodeGraph.",
  }),
  file: Type.Optional(
    Type.String({
      description: "Optional file path used only to disambiguate a same-named symbol in a specific file.",
    }),
  ),
  projectPath: ProjectPathSchema,
});

const StatusParamsSchema = Type.Object({
  projectPath: ProjectPathSchema,
});

type ExploreParams = Static<typeof ExploreParamsSchema>;
type NodeParams = Static<typeof NodeParamsSchema>;
type StatusParams = Static<typeof StatusParamsSchema>;

export default function piCodegraphExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "codegraph_explore",
    label: "CodeGraph Explore",
    description: "Ask CodeGraph a structural question and get the relevant indexed source plus call paths in one response.",
    promptSnippet: "Use CodeGraph to answer architecture and code-flow questions from a prebuilt local index.",
    promptGuidelines: [
      "Use codegraph_explore for architecture questions, code-flow tracing, or surveying a feature when the project already has a .codegraph/ index.",
      "Put symbol names directly inside the `query` string; there is no separate names argument for codegraph_explore.",
      "Prefer codegraph_node for a single exact symbol and keep codegraph_explore for broader questions, multiple names, or flow tracing.",
      `When \`maxFiles\` is omitted, codegraph_explore defaults to ${DEFAULT_EXPLORE_MAX_FILES} files to keep output breadth safer by default; increase it only when the first answer is too narrow.`,
      "Treat codegraph_explore output as already-explored context; do not immediately follow it with duplicate file-path exploration or read/grep of the same files unless you still need raw file contents.",
    ],
    parameters: ExploreParamsSchema,
    async execute(_toolCallId, params: ExploreParams, signal, _onUpdate, ctx) {
      const projectPath = resolveProjectPath(params.projectPath, ctx.cwd);
      try {
        const result = await callCodegraphTool("codegraph_explore", {
          query: params.query,
          maxFiles: params.maxFiles ?? DEFAULT_EXPLORE_MAX_FILES,
        }, { cwd: projectPath, projectPath, signal });
        return {
          isError: result.isError,
          content: result.content.map((item) => ({
            type: "text" as const,
            text: item.text ?? "",
          })),
          details: {
            projectPath,
            transport: "mcp",
            tool: "codegraph_explore",
            resultDetails: result.details,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: formatCodegraphError(error) }],
          details: { projectPath },
        };
      }
    },
  });

  pi.registerTool({
    name: "codegraph_node",
    label: "CodeGraph Node",
    description: "Inspect one symbol through CodeGraph, optionally pinned to a specific file when several definitions share the same name.",
    promptSnippet: "Use CodeGraph for one named symbol when you want its source plus nearby relationships.",
    promptGuidelines: [
      "Use codegraph_node for one named symbol when the project already has a .codegraph/ index.",
      "Use codegraph_node with file only to disambiguate a same-named symbol to a specific file; use Pi's normal read tool for raw file reads.",
    ],
    parameters: NodeParamsSchema,
    async execute(_toolCallId, params: NodeParams, signal, _onUpdate, ctx) {
      const projectPath = resolveProjectPath(params.projectPath, ctx.cwd);
      try {
        const result = await callCodegraphTool("codegraph_node", {
          symbol: params.symbol,
          includeCode: true,
          ...(params.file ? { file: params.file } : {}),
        }, { cwd: projectPath, projectPath, signal });
        return {
          isError: result.isError,
          content: result.content.map((item) => ({
            type: "text" as const,
            text: item.text ?? "",
          })),
          details: {
            projectPath,
            transport: "mcp",
            tool: "codegraph_node",
            resultDetails: result.details,
          },
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: formatCodegraphError(error) }],
          details: { projectPath },
        };
      }
    },
  });

  pi.registerTool({
    name: "codegraph_status",
    label: "CodeGraph Status",
    description: "Check whether CodeGraph is installed and initialized for the current project, with index freshness details.",
    promptSnippet: "Check whether CodeGraph is available and whether the local index looks ready.",
    promptGuidelines: [
      "Use codegraph_status when you need to confirm whether the current project has a usable .codegraph/ index before leaning on CodeGraph tools.",
    ],
    parameters: StatusParamsSchema,
    async execute(_toolCallId, params: StatusParams, signal, _onUpdate, ctx) {
      const projectPath = resolveProjectPath(params.projectPath, ctx.cwd);
      const args = ["status", projectPath, "--json"];

      try {
        const result = await runCodegraph(args, { cwd: projectPath, signal });
        const details = parseStatusDetails(result.stdout);
        return {
          content: [{ type: "text", text: formatStatus(details) }],
          details,
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: formatCodegraphError(error) }],
          details: { projectPath },
        };
      }
    },
  });
}
