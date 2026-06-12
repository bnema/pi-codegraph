import path from "node:path";

export type CodegraphStatusDetails = {
  initialized: boolean;
  projectPath?: string;
  version?: string;
  indexPath?: string;
  lastIndexed?: string | null;
  fileCount?: number;
  nodeCount?: number;
  edgeCount?: number;
  backend?: string;
  journalMode?: string;
  languages?: string[];
  pendingChanges?: {
    added?: number;
    modified?: number;
    removed?: number;
  };
};

export function parseStatusDetails(stdout: string): CodegraphStatusDetails {
  let parsed: unknown;

  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(`CodeGraph status did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (typeof parsed !== "object" || parsed === null || !("initialized" in parsed)) {
    throw new Error("CodeGraph status JSON is missing the required `initialized` field.");
  }

  return parsed as CodegraphStatusDetails;
}

export function formatStatus(details: CodegraphStatusDetails): string {
  if (!details.initialized) {
    const projectPath = details.projectPath ?? "unknown";
    const indexPath = details.indexPath ?? (details.projectPath ? path.join(details.projectPath, ".codegraph") : "unknown");

    return [
      `CodeGraph is not initialized for ${projectPath}.`,
      `Index path: ${indexPath}`,
      "Create a local index with `codegraph init -i` if you want to enable it.",
    ].join("\n");
  }

  const pending = details.pendingChanges
    ? (details.pendingChanges.added ?? 0) + (details.pendingChanges.modified ?? 0) + (details.pendingChanges.removed ?? 0)
    : 0;

  const languages = details.languages && details.languages.length > 0
    ? details.languages.join(", ")
    : "unknown";

  const syncLine = pending > 0
    ? `Pending changes: ${pending} file(s)`
    : "Pending changes: none";

  return [
    `CodeGraph is ready for ${details.projectPath ?? "unknown"}.`,
    `Files: ${details.fileCount ?? 0} · Symbols: ${details.nodeCount ?? 0} · Edges: ${details.edgeCount ?? 0}`,
    `Languages: ${languages}`,
    `Backend: ${details.backend ?? "unknown"} · Journal: ${details.journalMode ?? "unknown"}`,
    syncLine,
    `Last indexed: ${details.lastIndexed ?? "unknown"}`,
  ].join("\n");
}
