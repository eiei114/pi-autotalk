import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const autotalk = await import("../lib/autotalk.ts");

test("normalizeInterval accepts only integer seconds in range", () => {
  assert.equal(autotalk.normalizeInterval("5"), 5);
  assert.equal(autotalk.normalizeInterval(120), 120);
  assert.equal(autotalk.normalizeInterval("4"), undefined);
  assert.equal(autotalk.normalizeInterval(121), undefined);
  assert.equal(autotalk.normalizeInterval(10.5), undefined);
  assert.equal(autotalk.normalizeInterval("abc"), undefined);
});

test("normalizeInterval reads string input as plain decimal digits, never via Number()", () => {
  // Accepted: decimal digit strings in range, including surrounding spaces and leading zeros.
  for (const [value, expected] of [
    ["5", 5],
    ["10", 10],
    ["120", 120],
    [" 10 ", 10],
    ["007", 7],
  ]) {
    assert.equal(autotalk.normalizeInterval(value), expected, `${JSON.stringify(value)} in range`);
  }

  // Rejected: integer values out of range, so the range check still applies after parsing.
  for (const value of ["4", "121"]) {
    assert.equal(autotalk.normalizeInterval(value), undefined, `${JSON.stringify(value)} out of range`);
  }

  // Rejected: Number() would coerce every one of these to a plausible interval in range.
  for (const value of ["0x10", "1e1", "+10", "10.0", "-10", "0b1010", "1_0", "Infinity", "10s", "", " "]) {
    assert.equal(
      autotalk.normalizeInterval(value),
      undefined,
      `${JSON.stringify(value)} is not a decimal digit string`,
    );
  }
});

test("normalizeInterval keeps accepting real numbers from persisted settings", () => {
  for (const value of [5, 10, 120]) {
    assert.equal(autotalk.normalizeInterval(value), value, `${value} is a valid interval number`);
  }
  for (const value of [4, 121, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(autotalk.normalizeInterval(value), undefined, `${value} is not a valid interval`);
  }
  assert.equal(autotalk.normalizeInterval(null), undefined);
  assert.equal(autotalk.normalizeInterval(undefined), undefined);
  assert.deepEqual(autotalk.normalizeSettings({ intervalSec: 20 }), {
    intervalSec: 20,
    deliveryMode: "followUp",
  });
});

test("normalizeSettings falls back for invalid values", () => {
  assert.deepEqual(autotalk.normalizeSettings({ intervalSec: 30, deliveryMode: "steer" }), {
    intervalSec: 30,
    deliveryMode: "steer",
  });
  assert.deepEqual(autotalk.normalizeSettings({ intervalSec: 2, deliveryMode: "bad" }), {
    intervalSec: autotalk.DEFAULT_INTERVAL_SEC,
    deliveryMode: "followUp",
  });
});

test("formatThoughtMemo wraps text with AutoTalk safety prefix", () => {
  const message = autotalk.formatThoughtMemo("still thinking");
  assert.match(message, /^\[AutoTalk\]/);
  assert.match(message, /Thought memo/);
  assert.match(message, /Unless explicitly requested/);
  assert.match(message, /still thinking$/);
});

test("isDeliveryMode validates only followUp and steer", () => {
  assert.equal(autotalk.isDeliveryMode("followUp"), true);
  assert.equal(autotalk.isDeliveryMode("steer"), true);
  assert.equal(autotalk.isDeliveryMode("other"), false);
  assert.equal(autotalk.isDeliveryMode(undefined), false);
  assert.equal(autotalk.isDeliveryMode(""), false);
});

test("formatEmptyPrompt returns the one-shot continuation message", () => {
  const message = autotalk.formatEmptyPrompt();
  assert.match(message, /^\[AutoTalk\]/);
  assert.match(message, /editor is empty/);
  assert.match(message, /one question/);
});

test("withAutoTalkPrefix shares the AutoTalk tag across prompt formatters", () => {
  assert.equal(autotalk.withAutoTalkPrefix("body"), `${autotalk.AUTOTALK_PREFIX}\nbody`);
  assert.equal(
    autotalk.formatThoughtMemo("memo"),
    autotalk.withAutoTalkPrefix(`This is an automatically sent user thought memo.
Expand the ideas, organize the key points, and ask one follow-up question.
Unless explicitly requested, do not edit files, run commands, or send external messages.

--- Thought memo ---
memo`),
  );
  assert.equal(
    autotalk.formatEmptyPrompt(),
    autotalk.withAutoTalkPrefix(
      "The editor is empty. From the conversation so far, ask one question to think about next.",
    ),
  );
});

test("DELIVERY_MODE_OPTIONS lists supported delivery modes", () => {
  assert.deepEqual(autotalk.DELIVERY_MODE_OPTIONS, ["followUp", "steer"]);
  for (const mode of autotalk.DELIVERY_MODE_OPTIONS) {
    assert.equal(autotalk.isDeliveryMode(mode), true);
  }
});

test("loadSettings falls back to defaults when persisted JSON is malformed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");

  try {
    await writeFile(settingsPath, '{"intervalSec":', "utf8");
    assert.deepEqual(await autotalk.loadSettings(settingsPath), autotalk.DEFAULT_SETTINGS);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("normalizeSettingsWithReport names each rejected persisted value", () => {
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: 3, deliveryMode: "interrupt" }), {
    settings: { intervalSec: autotalk.DEFAULT_INTERVAL_SEC, deliveryMode: "followUp" },
    warnings: [
      "intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10",
      'deliveryMode: expected "followUp" or "steer", got "interrupt"; using "followUp"',
    ],
  });
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: 7, deliveryMode: "steer" }), {
    settings: { intervalSec: 7, deliveryMode: "steer" },
    warnings: [],
  });
  // Absent keys are not rejections: they fall back to the documented default silently.
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: 20 }), {
    settings: { intervalSec: 20, deliveryMode: "followUp" },
    warnings: [],
  });
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: "nope" }).warnings, [
    'intervalSec: expected an integer from 5 to 120 seconds, got "nope"; using 10',
  ]);
});

test("loadSettingsWithReport warns on rejected values and stays silent when the file is absent or valid", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");

  try {
    assert.deepEqual(await autotalk.loadSettingsWithReport(settingsPath), {
      settings: { ...autotalk.DEFAULT_SETTINGS },
      warnings: [],
    });

    await writeFile(
      settingsPath,
      JSON.stringify({ intervalSec: 3, deliveryMode: "interrupt" }),
      "utf8",
    );
    const rejected = await autotalk.loadSettingsWithReport(settingsPath);
    assert.deepEqual(rejected.settings, autotalk.DEFAULT_SETTINGS);
    assert.deepEqual(rejected.warnings, [
      "intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10",
      'deliveryMode: expected "followUp" or "steer", got "interrupt"; using "followUp"',
    ]);

    await writeFile(
      settingsPath,
      JSON.stringify({ intervalSec: 30, deliveryMode: "steer" }),
      "utf8",
    );
    assert.deepEqual(await autotalk.loadSettingsWithReport(settingsPath), {
      settings: { intervalSec: 30, deliveryMode: "steer" },
      warnings: [],
    });

    // A truncated file is damaged, not missing, so it reports one line naming the file.
    await writeFile(settingsPath, '{"intervalSec":', "utf8");
    const truncated = await autotalk.loadSettingsWithReport(settingsPath);
    assert.deepEqual(truncated.settings, autotalk.DEFAULT_SETTINGS);
    assert.deepEqual(truncated.warnings, [
      "settings.json: expected valid JSON, got a file that does not parse; using defaults",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveSettings writes readable global settings JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");

  try {
    await autotalk.saveSettings({ intervalSec: 15, deliveryMode: "steer" }, settingsPath);
    const saved = JSON.parse(await readFile(settingsPath, "utf8"));
    assert.deepEqual(saved, { intervalSec: 15, deliveryMode: "steer" });
    assert.deepEqual(await autotalk.loadSettings(settingsPath), {
      intervalSec: 15,
      deliveryMode: "steer",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Reads the JSON example from README's "Settings persistence" section. */
function documentedSettingsExample(readme) {
  const section = readme.split("## Settings persistence")[1] ?? "";
  const example = section.match(/```json\r?\n([\s\S]*?)```/);

  assert.ok(example, "README Settings persistence must document a JSON settings example");
  return JSON.parse(example[1]);
}

test("settings persistence matches the documented path and file shape", async () => {
  const documentedPath = ["~", ".pi", "agent", "extensions", "autotalk", "settings.json"].join("/");
  const documentedSuffix = join("agent", "extensions", "autotalk", "settings.json");
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const documented = documentedSettingsExample(readme);

  assert.ok(
    readme.includes(documentedPath),
    `README must document the settings path as ${documentedPath}`,
  );
  assert.ok(
    autotalk.getSettingsPath().endsWith(documentedSuffix),
    `getSettingsPath() must end with ${documentedSuffix}`,
  );
  assert.deepEqual(
    Object.keys(documented),
    ["intervalSec", "deliveryMode"],
    "the documented keys must follow the AutoTalkSettings declaration order",
  );

  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");
  const unknownKeyPath = join(dir, "settings-with-unknown-key.json");

  try {
    await autotalk.saveSettings(autotalk.DEFAULT_SETTINGS, settingsPath);
    const saved = await readFile(settingsPath, "utf8");

    assert.equal(
      saved,
      `${JSON.stringify(documented, null, 2)}\n`,
      "saved settings must be the documented two-space JSON with exactly one trailing newline",
    );
    assert.ok(saved.endsWith("\n"), "saved settings must end with a trailing newline");
    assert.ok(!saved.endsWith("\n\n"), "saved settings must have exactly one trailing newline");
    for (const line of saved.slice(0, -1).split("\n").slice(1, -1)) {
      assert.match(line, /^ {2}"/, "settings fields must be indented with two spaces");
    }
    assert.doesNotMatch(saved, /enabled/, "enabled state must never be persisted");

    await writeFile(
      unknownKeyPath,
      JSON.stringify({ intervalSec: 20, deliveryMode: "steer", enabled: true }),
      "utf8",
    );
    const withUnknownKey = JSON.parse(await readFile(unknownKeyPath, "utf8"));
    const normalized = autotalk.normalizeSettings(withUnknownKey);

    assert.deepEqual(normalized, { intervalSec: 20, deliveryMode: "steer" });
    assert.deepEqual(
      Object.keys(normalized),
      ["intervalSec", "deliveryMode"],
      "normalizeSettings must drop keys the interface does not declare",
    );
    assert.deepEqual(await autotalk.loadSettings(unknownKeyPath), {
      intervalSec: 20,
      deliveryMode: "steer",
    });

    await autotalk.saveSettings({ intervalSec: 30, deliveryMode: "steer" }, settingsPath);
    assert.deepEqual(await autotalk.loadSettings(settingsPath), {
      intervalSec: 30,
      deliveryMode: "steer",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
