import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { formatCodegraphError, runCodegraph } from "../extensions/codegraph-cli.ts";
import { formatStatus, parseStatusDetails } from "../extensions/status.ts";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function installedCodegraphVersion(): string | undefined {
  const result = spawnSync("codegraph", ["--version"], { encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.trim() || undefined;
}

test("formats the uninitialized CodeGraph status fixture without undefined fields", () => {
  const details = parseStatusDetails('{"initialized":false,"projectPath":"/tmp/example-project"}');
  const output = formatStatus(details);

  assert.match(output, /CodeGraph is not initialized/);
  assert.doesNotMatch(output, /undefined/);
  assert.match(output, /\/tmp\/example-project\/.codegraph/);
});

test("reports invalid project paths without claiming the CodeGraph CLI is missing", async () => {
  try {
    await runCodegraph(["status", ".", "--json"], {
      cwd: "/definitely/not/a/real/path",
    });
    assert.fail("expected runCodegraph to fail");
  } catch (error) {
    const message = formatCodegraphError(error);
    assert.doesNotMatch(message, /not on PATH/);
    assert.match(message, /project path|working directory|does not exist|not a directory/i);
  }
});

test("matches released CodeGraph 0.9.9 uninitialized status output when that CLI is available", {
  skip: installedCodegraphVersion() !== "0.9.9",
}, async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "pi-codegraph-"));

  try {
    const result = await runCodegraph(["status", tempDir, "--json"], { cwd: process.cwd() });
    const details = parseStatusDetails(result.stdout);
    const output = formatStatus(details);

    assert.match(output, /CodeGraph is not initialized/);
    assert.doesNotMatch(output, /undefined/);
    assert.match(output, new RegExp(escapeRegExp(path.join(tempDir, ".codegraph"))));
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
