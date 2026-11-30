import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SDK_NAMES } from "../scripts/pi-sdk-smoke-contract.mjs";

const repoRoot = new URL("..", import.meta.url);
const reportUrl = new URL("docs/verification/pi-sdk-smoke.json", repoRoot);

/** Absolute machine paths must not leak into a committed report; CI runs this smoke on Linux. */
const LOCAL_PATH_PATTERNS = [
  /^[A-Za-z]:\\/, // Windows drive path at the start of a value
  /[\s"'(][A-Za-z]:\\/, // Windows drive path after a boundary
  /file:\/\/\//, // file URL
  /\/Users\/[^\s/]+/, // macOS home
  /\/home\/[^\s/]+/, // Linux home
  /pi-autotalk-smoke-[A-Za-z0-9]+/, // mkdtemp agent directory
];

/** Collects every string value the report commits, so the scan sees paths, not JSON escapes. */
function collectStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => collectStrings(item, out));
  return out;
}

test("curated Pi SDK smoke report records all four SDK versions", async () => {
  const report = JSON.parse(await readFile(reportUrl, "utf8"));

  assert.deepEqual(Object.keys(report.sdk_versions).sort(), [...SDK_NAMES].sort());
  for (const name of SDK_NAMES) {
    assert.match(report.sdk_versions[name], /^[0-9]+\.[0-9]+\.[0-9]+$/, `${name} must record a released version`);
  }
});

test("curated Pi SDK smoke report matches the package.json devDependency pins", async () => {
  const [report, manifest] = await Promise.all([
    readFile(reportUrl, "utf8").then(JSON.parse),
    readFile(new URL("package.json", repoRoot), "utf8").then(JSON.parse),
  ]);

  for (const name of SDK_NAMES) {
    assert.equal(
      report.sdk_versions[name],
      manifest.devDependencies[name],
      `${name} in docs/verification/pi-sdk-smoke.json must equal the package.json devDependency pin`,
    );
  }
});

test("curated Pi SDK smoke report commits every required case as passing", async () => {
  const report = JSON.parse(await readFile(reportUrl, "utf8"));

  assert.deepEqual(report.cases.map((item) => item.name),
    ["extension_load", "happy_path", "error_path", "reload_cleanup", "host_shell"]);
  for (const item of report.cases) {
    assert.equal(item.passed, true, `${item.name} must be recorded as passing`);
    assert.equal(item.exit_code, 0, `${item.name} must record exit code 0`);
  }
  assert.equal(report.unhandled_errors, 0);
  assert.equal(report.extension_load_errors, 0);
});

test("curated Pi SDK smoke report stays portable", async () => {
  const report = JSON.parse(await readFile(reportUrl, "utf8"));
  const strings = collectStrings(report);

  for (const value of strings) {
    for (const pattern of LOCAL_PATH_PATTERNS) {
      assert.doesNotMatch(
        value,
        pattern,
        `committed evidence must not contain local paths (${pattern}), found ${value.match(pattern)?.[0]}`,
      );
    }
  }
});
