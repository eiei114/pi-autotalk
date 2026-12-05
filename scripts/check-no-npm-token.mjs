import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

// This package publishes with npm Trusted Publishing (GitHub Actions OIDC), which
// needs no long-lived npm token. A workflow that reads `NPM_TOKEN` or exposes
// `NODE_AUTH_TOKEN` is the documented way back to a stored secret, so fail on it.
const forbidden = /NPM_TOKEN|NODE_AUTH_TOKEN/;
const root =
  process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url));
const workflowDirectory = join(root, ".github", "workflows");

let scanned = 0;
let violations = 0;

for (const name of readdirSync(workflowDirectory)) {
  const path = join(workflowDirectory, name);
  if (!statSync(path).isFile()) {
    continue;
  }
  scanned += 1;
  const content = readFileSync(path, "utf8");
  if (forbidden.test(content)) {
    violations += 1;
    console.error(
      `${name}: workflow references a long-lived npm token (NPM_TOKEN or NODE_AUTH_TOKEN)`,
    );
  }
}

if (scanned === 0) {
  console.error(`publish guard: no workflow files found in ${workflowDirectory}`);
  process.exit(1);
}

if (violations > 0) {
  process.exit(1);
}

console.log(
  `publish guard: no long-lived npm token references in ${scanned} workflow file(s)`,
);
