import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = new URL("..", import.meta.url);
const repoRootPath = fileURLToPath(repoRoot);
const publishGuardScript = join(repoRootPath, "scripts", "check-no-npm-token.mjs");

function runPublishGuard(root) {
  return spawnSync(process.execPath, [publishGuardScript, root], {
    encoding: "utf8",
  });
}

const workflowPaths = [
  ".github/workflows/auto-release.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/publish.yml",
];
const nodeSetupWorkflowPaths = [
  ".github/workflows/ci.yml",
  ".github/workflows/publish.yml",
];

test("GitHub workflows pin actions/checkout@v7", async () => {
  const workflows = await Promise.all(
    workflowPaths.map((relativePath) =>
      readFile(new URL(relativePath, repoRoot), "utf8"),
    ),
  );

  for (const [index, workflow] of workflows.entries()) {
    assert.match(
      workflow,
      /actions\/checkout@v7\b/,
      `${workflowPaths[index]} should use actions/checkout@v7`,
    );
    assert.doesNotMatch(
      workflow,
      /actions\/checkout@v6\b/,
      `${workflowPaths[index]} should not keep actions/checkout@v6`,
    );
  }
});

test("Node setup workflows pin actions/setup-node@v7", async () => {
  const workflows = await Promise.all(
    nodeSetupWorkflowPaths.map((relativePath) =>
      readFile(new URL(relativePath, repoRoot), "utf8"),
    ),
  );

  for (const [index, workflow] of workflows.entries()) {
    assert.match(
      workflow,
      /actions\/setup-node@v7\b/,
      `${nodeSetupWorkflowPaths[index]} should use actions/setup-node@v7`,
    );
    assert.doesNotMatch(
      workflow,
      /actions\/setup-node@v6\b/,
      `${nodeSetupWorkflowPaths[index]} should not keep actions/setup-node@v6`,
    );
  }
});

test("npm run ci enforces the npm token publish guard", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("package.json", repoRoot), "utf8"),
  );

  assert.equal(
    manifest.scripts?.["publish:guard"],
    "node scripts/check-no-npm-token.mjs",
    "publish:guard should run scripts/check-no-npm-token.mjs",
  );
  assert.match(
    manifest.scripts?.ci ?? "",
    /npm run publish:guard\b/,
    "npm run ci should run publish:guard so CI cannot drop it quietly",
  );
});

test("publish guard rejects a workflow that references a long-lived npm token", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "pi-autotalk-publish-guard-"));

  try {
    const workflowDirectory = join(tempRoot, ".github", "workflows");
    await mkdir(workflowDirectory, { recursive: true });
    await writeFile(
      join(workflowDirectory, "leaky-publish.yml"),
      "env:\n  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n",
      "utf8",
    );

    const result = runPublishGuard(tempRoot);

    assert.notEqual(
      result.status,
      0,
      "guard should exit non-zero on a token reference",
    );
    assert.match(
      result.stderr,
      /leaky-publish\.yml/,
      "guard should name the offending workflow",
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("publish guard passes on the workflow files in this repository", () => {
  const result = runPublishGuard(repoRootPath);

  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /no long-lived npm token references in \d+ workflow file\(s\)/,
  );
});
