import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CODEGRAPH_COMMAND = "codegraph";

type JsonRpcRequest = {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
};

type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
};

type JsonRpcSuccess<T> = {
  jsonrpc: "2.0";
  id: number;
  result: T;
};

type JsonRpcFailure = {
  jsonrpc: "2.0";
  id: number;
  error: {
    code: number;
    message: string;
  };
};

type JsonRpcMessage<T> = JsonRpcSuccess<T> | JsonRpcFailure;

export type CodegraphRunResult = {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type CodegraphToolResult = {
  content: Array<{
    type: string;
    text?: string;
  }>;
  isError?: boolean;
  details?: unknown;
};

export class CodegraphCliError extends Error {
  readonly args: string[];
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly code?: string;

  constructor(message: string, options: {
    args: string[];
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    code?: string;
  }) {
    super(message);
    this.name = "CodegraphCliError";
    this.args = options.args;
    this.stdout = options.stdout ?? "";
    this.stderr = options.stderr ?? "";
    this.exitCode = options.exitCode ?? 1;
    this.code = options.code;
  }
}

export function resolveProjectPath(projectPath: string | undefined, cwd: string): string {
  return path.resolve(projectPath?.trim() || cwd);
}

async function assertDirectoryExists(targetPath: string, label: string): Promise<void> {
  try {
    const details = await stat(targetPath);
    if (!details.isDirectory()) {
      throw new CodegraphCliError(`${label} is not a directory: ${targetPath}`, {
        args: [],
        code: label === "Project path" ? "INVALID_PROJECT_PATH" : "INVALID_CWD",
      });
    }
  } catch (error) {
    if (error instanceof CodegraphCliError) {
      throw error;
    }

    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "ENOENT") {
      throw new CodegraphCliError(`${label} does not exist: ${targetPath}`, {
        args: [],
        code: label === "Project path" ? "INVALID_PROJECT_PATH" : "INVALID_CWD",
      });
    }

    throw error;
  }
}

export async function runCodegraph(
  args: string[],
  options: { cwd: string; signal?: AbortSignal },
): Promise<CodegraphRunResult> {
  await assertDirectoryExists(options.cwd, "Working directory");

  return await new Promise<CodegraphRunResult>((resolve, reject) => {
    const child = spawn(CODEGRAPH_COMMAND, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
      reject(new CodegraphCliError(error.message, { args, stdout, stderr, code }));
    });

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      const command = [CODEGRAPH_COMMAND, ...args].join(" ");
      if (exitCode === 0) {
        resolve({ command, stdout, stderr, exitCode });
        return;
      }

      const summary = stderr.trim() || stdout.trim() || `codegraph exited with status ${exitCode}`;
      reject(new CodegraphCliError(summary, { args, stdout, stderr, exitCode }));
    });
  });
}

export async function callCodegraphTool(
  toolName: string,
  argumentsObject: Record<string, unknown>,
  options: { cwd: string; projectPath: string; signal?: AbortSignal },
): Promise<CodegraphToolResult> {
  await assertDirectoryExists(options.cwd, "Working directory");
  await assertDirectoryExists(options.projectPath, "Project path");

  const args = ["serve", "--mcp", "--no-watch", "--path", options.projectPath];

  return await new Promise<CodegraphToolResult>((resolve, reject) => {
    const child = spawn(CODEGRAPH_COMMAND, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      signal: options.signal,
    });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    let stdout = "";
    let stderr = "";
    let buffer = "";
    let settled = false;
    let nextId = 1;

    const pending = new Map<number, {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }>();

    const finish = (handler: () => void): void => {
      if (settled) return;
      settled = true;
      pending.clear();
      try {
        child.stdin.end();
      } catch {
        // child may already be closing
      }
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
      handler();
    };

    const rejectPending = (error: Error): void => {
      if (settled) return;
      for (const entry of pending.values()) {
        entry.reject(error);
      }
      finish(() => reject(error));
    };

    const send = (message: JsonRpcRequest | JsonRpcNotification): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const request = <T>(method: string, params?: unknown): Promise<T> => {
      const id = nextId++;
      send({ jsonrpc: "2.0", id, method, params });
      return new Promise<T>((resolveRequest, rejectRequest) => {
        pending.set(id, {
          resolve: resolveRequest as (value: unknown) => void,
          reject: rejectRequest,
        });
      });
    };

    const handleLine = (line: string): void => {
      let message: JsonRpcMessage<unknown>;
      try {
        message = JSON.parse(line) as JsonRpcMessage<unknown>;
      } catch (error) {
        rejectPending(new CodegraphCliError(
          `Failed to parse CodeGraph MCP response: ${error instanceof Error ? error.message : String(error)}`,
          { args, stdout, stderr },
        ));
        return;
      }

      if (!("id" in message)) return;
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);

      if ("error" in message) {
        waiter.reject(new CodegraphCliError(message.error.message, { args, stdout, stderr }));
        return;
      }

      waiter.resolve(message.result);
    };

    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      buffer += chunk;

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line.length > 0) {
          handleLine(line);
        }
        newlineIndex = buffer.indexOf("\n");
      }
    });

    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
      rejectPending(new CodegraphCliError(error.message, { args, stdout, stderr, code }));
    });

    child.on("close", (code) => {
      if (settled) return;
      const exitCode = code ?? 1;
      const summary = stderr.trim() || stdout.trim() || `codegraph exited with status ${exitCode}`;
      rejectPending(new CodegraphCliError(summary, { args, stdout, stderr, exitCode }));
    });

    void (async () => {
      try {
        await request("initialize", {
          capabilities: {},
          rootUri: pathToFileURL(options.projectPath).href,
        });
        send({ jsonrpc: "2.0", method: "initialized", params: {} });

        const result = await request<CodegraphToolResult>("tools/call", {
          name: toolName,
          arguments: {
            ...argumentsObject,
            projectPath: options.projectPath,
          },
        });

        finish(() => resolve(result));
      } catch (error) {
        rejectPending(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

export function formatCodegraphError(error: unknown): string {
  if (error instanceof CodegraphCliError) {
    if (error.code === "INVALID_PROJECT_PATH" || error.code === "INVALID_CWD") {
      return error.message;
    }

    if (error.code === "ENOENT") {
      return [
        "The `codegraph` CLI is not on PATH.",
        "Install CodeGraph first, then retry.",
        "Example: `npm i -g @colbymchenry/codegraph` or use CodeGraph's bundled installer.",
      ].join("\n");
    }

    if (/Unknown tool: codegraph_(explore|node)/.test(error.message)) {
      return [
        "Your installed CodeGraph CLI is too old for pi-codegraph's structural tools.",
        "Upgrade CodeGraph and retry.",
      ].join("\n");
    }

    return error.message;
  }

  if (error instanceof Error) {
    if (error.name === "AbortError") {
      return "The CodeGraph command was cancelled.";
    }
    return error.message;
  }

  return String(error);
}
