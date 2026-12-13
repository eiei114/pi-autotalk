import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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
    confirmBeforeSend: false,
    minWords: 1,
  });
});

test("normalizeSettings falls back for invalid values", () => {
  assert.deepEqual(autotalk.normalizeSettings({ intervalSec: 30, deliveryMode: "steer" }), {
    intervalSec: 30,
    deliveryMode: "steer",
    confirmBeforeSend: false,
    minWords: 1,
  });
  assert.deepEqual(autotalk.normalizeSettings({ intervalSec: 2, deliveryMode: "bad" }), {
    intervalSec: autotalk.DEFAULT_INTERVAL_SEC,
    deliveryMode: "followUp",
    confirmBeforeSend: false,
    minWords: 1,
  });
});

test("confirmBeforeSend defaults to false and only a real boolean turns it on", () => {
  assert.equal(autotalk.DEFAULT_SETTINGS.confirmBeforeSend, false);
  assert.equal(autotalk.normalizeSettings({}).confirmBeforeSend, false);
  assert.equal(autotalk.normalizeSettings({ confirmBeforeSend: true }).confirmBeforeSend, true);

  // Malformed persisted values fall back to the documented default instead of throwing.
  for (const value of ["true", 1, 0, null, [], {}]) {
    assert.equal(
      autotalk.normalizeSettings({ confirmBeforeSend: value }).confirmBeforeSend,
      false,
      `${JSON.stringify(value)} is not a boolean`,
    );
  }
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ confirmBeforeSend: "yes" }).warnings, [
    'confirmBeforeSend: expected true or false, got "yes"; using false',
  ]);
  // An absent key is the documented default, not a rejected value.
  assert.deepEqual(autotalk.normalizeSettingsWithReport({}).warnings, []);
});

test("minWords defaults to 1 and only an integer in range is accepted", () => {
  assert.equal(autotalk.DEFAULT_SETTINGS.minWords, 1);
  assert.equal(autotalk.DEFAULT_MIN_WORDS, 1);
  assert.equal(autotalk.MIN_WORDS, 1);
  assert.equal(autotalk.MAX_WORDS, 50);

  // Absent is the documented default, so a settings file from before the setting still works.
  assert.equal(autotalk.normalizeSettings({}).minWords, 1);

  for (const value of [1, 2, 50]) {
    assert.equal(autotalk.normalizeMinWords(value), value);
    assert.equal(autotalk.normalizeSettings({ minWords: value }).minWords, value);
  }
  // Plain decimal digit strings are accepted, exactly like the interval prompt.
  for (const [value, expected] of [
    ["1", 1],
    ["3", 3],
    ["50", 50],
    [" 4 ", 4],
    ["007", 7],
  ]) {
    assert.equal(autotalk.normalizeMinWords(value), expected, `${JSON.stringify(value)} in range`);
  }

  // Out of range, non-integer and non-decimal forms fall back to the default instead of throwing.
  for (const value of [0, 51, -1, 2.5, "0", "51", "0x10", "1e1", "+2", "2.0", "abc", "", " "]) {
    assert.equal(autotalk.normalizeMinWords(value), undefined, `${JSON.stringify(value)} invalid`);
    assert.equal(autotalk.normalizeSettings({ minWords: value }).minWords, 1);
  }
  for (const value of [null, true, [], {}]) {
    assert.equal(autotalk.normalizeMinWords(value), undefined);
    assert.equal(autotalk.normalizeSettings({ minWords: value }).minWords, 1);
  }
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ minWords: 0 }).warnings, [
    "minWords: expected an integer from 1 to 50 words, got 0; using 1",
  ]);
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ minWords: "many" }).warnings, [
    'minWords: expected an integer from 1 to 50 words, got "many"; using 1',
  ]);
});

test("countWords counts whitespace-separated words of the trimmed memo", () => {
  assert.equal(autotalk.countWords(""), 0);
  assert.equal(autotalk.countWords("   \n\t "), 0);
  assert.equal(autotalk.countWords("one"), 1);
  assert.equal(autotalk.countWords("  one  "), 1);
  assert.equal(autotalk.countWords("one two"), 2);
  assert.equal(autotalk.countWords("one\ttwo\r\nthree"), 3);
  assert.equal(autotalk.countWords("日本語のメモ です"), 2);
});

test("formatMemoPreview collapses newlines and caps the confirmation preview", () => {
  assert.equal(autotalk.MEMO_PREVIEW_MAX_LENGTH, 80);
  assert.equal(autotalk.formatMemoPreview("one line"), "one line");
  assert.equal(autotalk.formatMemoPreview("  padded  "), "padded");
  assert.equal(autotalk.formatMemoPreview("first\nsecond\r\nthird"), "first second third");
  assert.equal(autotalk.formatMemoPreview("a\n\n\nb"), "a b");

  const long = "x".repeat(120);
  assert.equal(autotalk.formatMemoPreview(long).length, autotalk.MEMO_PREVIEW_MAX_LENGTH);
  assert.equal(
    autotalk.formatMemoPreview(long),
    `${long.slice(0, autotalk.MEMO_PREVIEW_MAX_LENGTH - 1)}…`,
  );

  // Exactly at the limit is unchanged; one over is cut with an ellipsis.
  const atLimit = "w".repeat(autotalk.MEMO_PREVIEW_MAX_LENGTH);
  assert.equal(autotalk.formatMemoPreview(atLimit), atLimit);
  assert.equal(autotalk.formatMemoPreview(`${atLimit}w`).endsWith("…"), true);
  assert.equal(autotalk.formatMemoPreview(""), "");

  // Lone CR, CRLF, U+2028 and U+2029 each collapse to one space.
  assert.equal(autotalk.formatMemoPreview("a\rb"), "a b");
  assert.equal(autotalk.formatMemoPreview("a \r\n b"), "a b");
  assert.equal(autotalk.formatMemoPreview("a\u2028b\u2029c"), "a b c");
  assert.doesNotMatch(autotalk.formatMemoPreview("x\ry\u2028z\u2029w\r\nv"), /[\r\n\u2028\u2029]/);

  // The preview is a single line even when the cap lands after a collapsed newline.
  const multiLine = `${"y".repeat(60)}\n${"z".repeat(60)}`;
  const preview = autotalk.formatMemoPreview(multiLine);
  assert.doesNotMatch(preview, /\n/);
  assert.equal(preview, `${"y".repeat(60)} ${"z".repeat(18)}…`);
});

/** True when `text` holds a surrogate code unit whose partner is missing. */
function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (unit >= 0xdc00 && unit <= 0xdfff) return true;
  }
  return false;
}

test("formatMemoPreview drops a surrogate pair left at the cut instead of splitting it", () => {
  // 78 units, then the emoji's high and low unit at 78 and 79, then more text: the
  // 79-unit cut keeps only the high surrogate.
  const boundaryEmoji = `${"a".repeat(78)}😀tail`;
  assert.equal(boundaryEmoji.length > autotalk.MEMO_PREVIEW_MAX_LENGTH, true);
  assert.equal(hasLoneSurrogate(boundaryEmoji.slice(0, autotalk.MEMO_PREVIEW_MAX_LENGTH - 1)), true);

  const preview = autotalk.formatMemoPreview(boundaryEmoji);
  // The emoji is dropped whole, so the preview is 78 units plus the ellipsis.
  assert.equal(preview, `${"a".repeat(78)}…`);
  assert.equal(preview.length, 79);
  assert.equal(hasLoneSurrogate(preview), false);
  assert.equal(Buffer.from(preview, "utf8").toString("utf8"), preview);

  // An emoji that starts after the cut is not reached at all.
  const afterCut = `${"a".repeat(79)}😀tail`;
  assert.equal(autotalk.formatMemoPreview(afterCut), `${"a".repeat(79)}…`);

  // The preview and the cutter agree: both drop a high surrogate left at the cut.
  for (const text of [boundaryEmoji, "ab😀cd", "a".repeat(79) + "😀", "😀".repeat(60)]) {
    const singleLine = text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim();
    const cut = autotalk.cutCodePoints(singleLine, autotalk.MEMO_PREVIEW_MAX_LENGTH);
    assert.equal(autotalk.formatMemoPreview(text), cut);
    assert.equal(cut.length <= autotalk.MEMO_PREVIEW_MAX_LENGTH, true);
    assert.equal(hasLoneSurrogate(cut), false);
  }
});

test("cutCodePoints cuts at the bound without splitting a surrogate pair", () => {
  assert.equal(autotalk.cutCodePoints("abc", 5), "abc");
  assert.equal(autotalk.cutCodePoints("abcde", 5), "abcde");
  assert.equal(autotalk.cutCodePoints("abcdef", 5), "abcd…");
  // "ab😀cd" is a,b,high,low,c,d: a 4-unit cut would keep only the high surrogate.
  assert.equal(autotalk.cutCodePoints("ab😀cd", 4), "ab…");
  assert.equal(autotalk.cutCodePoints("ab😀cd", 5), "ab😀…");
  // A cut that lands on a trailing space does not keep it in front of the ellipsis.
  assert.equal(autotalk.cutCodePoints("ab cde", 5), "ab c…");
  assert.equal(Buffer.from(autotalk.cutCodePoints("ab😀cd", 4), "utf8").toString("utf8"), "ab…");
});

test("toSingleLine collapses line breaks into one space", () => {
  assert.equal(autotalk.toSingleLine("a\nb\r\nc"), "a b c");
  assert.equal(autotalk.toSingleLine("  padded\n\n\t text  "), "padded text");
  assert.equal(autotalk.toSingleLine("a\u2028b\u2029c"), "a b c");
  assert.equal(autotalk.toSingleLine("\n\n"), "");
});

test("formatDeliveryFailure reports the cause in one bounded line or keeps the old text", () => {
  assert.equal(autotalk.DELIVERY_FAILURE_MAX_LENGTH, 200);
  assert.equal(autotalk.DELIVERY_FAILURE_FALLBACK, "AutoTalk could not send the message.");

  // A readable message is folded into the fixed prefix.
  assert.equal(
    autotalk.formatDeliveryFailure(new Error("delivery mode rejected")),
    "AutoTalk could not send the message: delivery mode rejected",
  );
  // A string `code` gives the cause a stable label in front of the message.
  assert.equal(
    autotalk.formatDeliveryFailure(Object.assign(new Error("queue is full"), { code: "E_QUEUE" })),
    "AutoTalk could not send the message: E_QUEUE: queue is full",
  );
  assert.equal(
    autotalk.formatDeliveryFailure(Object.assign(new Error("  "), { code: "E_SESSION" })),
    "AutoTalk could not send the message: E_SESSION",
  );

  // No usable cause keeps today's text byte-for-byte.
  for (const thrown of [
    new Error(""),
    new Error(" \n "),
    Object.assign(new Error(""), { code: 42 }),
    { message: 42 },
    {},
    "boom",
    42,
    null,
    undefined,
  ]) {
    assert.equal(autotalk.formatDeliveryFailure(thrown), autotalk.DELIVERY_FAILURE_FALLBACK);
  }

  // A multi-line message stays one line.
  const multiline = new Error("first\nsecond\r\nthird\u2028fourth");
  const collapsed = autotalk.formatDeliveryFailure(multiline);
  assert.equal(collapsed, "AutoTalk could not send the message: first second third fourth");
  assert.doesNotMatch(collapsed, /[\r\n\u2028\u2029]/);

  // The whole warning, prefix included, never exceeds the documented bound.
  const long = autotalk.formatDeliveryFailure(new Error("x".repeat(400)));
  assert.equal(long.length, autotalk.DELIVERY_FAILURE_MAX_LENGTH);
  assert.equal(long.endsWith("…"), true);

  // An emoji straddling the bound is dropped whole instead of leaving a lone surrogate.
  const emojiCause = `reason ${"x".repeat(154)}😀 trailing text`;
  const cut = autotalk.formatDeliveryFailure(new Error(emojiCause));
  assert.ok(cut.length <= autotalk.DELIVERY_FAILURE_MAX_LENGTH);
  assert.equal(cut.endsWith("…"), true);
  assert.equal(Buffer.from(cut, "utf8").toString("utf8"), cut);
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
    settings: {
      intervalSec: autotalk.DEFAULT_INTERVAL_SEC,
      deliveryMode: "followUp",
      confirmBeforeSend: false,
      minWords: 1,
    },
    warnings: [
      "intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10",
      'deliveryMode: expected "followUp" or "steer", got "interrupt"; using "followUp"',
    ],
  });
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: 7, deliveryMode: "steer" }), {
    settings: { intervalSec: 7, deliveryMode: "steer", confirmBeforeSend: false, minWords: 1 },
    warnings: [],
  });
  // Absent keys are not rejections: they fall back to the documented default silently.
  assert.deepEqual(autotalk.normalizeSettingsWithReport({ intervalSec: 20 }), {
    settings: { intervalSec: 20, deliveryMode: "followUp", confirmBeforeSend: false, minWords: 1 },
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
      JSON.stringify({ intervalSec: 30, deliveryMode: "steer", confirmBeforeSend: true }),
      "utf8",
    );
    assert.deepEqual(await autotalk.loadSettingsWithReport(settingsPath), {
      settings: { intervalSec: 30, deliveryMode: "steer", confirmBeforeSend: true, minWords: 1 },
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

/**
 * A settings file written by 0.1.16 lists only `intervalSec` and `deliveryMode`.
 * Upgrading must load it as the documented `minWords` default rather than reporting a fallback.
 */
test("a settings file from 0.1.16 without minWords loads as the default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");

  try {
    await writeFile(settingsPath, '{\n  "intervalSec": 20,\n  "deliveryMode": "steer"\n}\n', "utf8");

    assert.deepEqual(await autotalk.loadSettingsWithReport(settingsPath), {
      settings: { intervalSec: 20, deliveryMode: "steer", confirmBeforeSend: false, minWords: 1 },
      warnings: [],
    });

    // The next save writes the migrated file, so the older shape is only read once.
    await autotalk.saveSettings(await autotalk.loadSettings(settingsPath), settingsPath);
    assert.equal(
      await readFile(settingsPath, "utf8"),
      '{\n  "intervalSec": 20,\n  "deliveryMode": "steer",\n  "confirmBeforeSend": false,\n  "minWords": 1\n}\n',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Records what `saveSettings` asks the filesystem to do, then does it for real. */
function recordingWriter(overrides = {}) {
  const calls = { written: [], renames: 0, unlinks: 0 };
  const writer = {
    writeFile: async (path, data, encoding) => {
      calls.written.push({ path, data, encoding });
      if (overrides.writeFile) return overrides.writeFile(path, data, encoding);
      await writeFile(path, data, encoding);
    },
    rename: async (from, to) => {
      calls.renames += 1;
      if (overrides.rename) return overrides.rename(from, to);
      await rename(from, to);
    },
    unlink: async (path) => {
      calls.unlinks += 1;
      await unlink(path);
    },
  };
  return { calls, writer };
}

test("saveSettings replaces settings.json through a sibling temporary file and rename", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");
  const settings = { intervalSec: 45, deliveryMode: "steer", confirmBeforeSend: true, minWords: 3 };
  const { calls, writer } = recordingWriter();

  try {
    await autotalk.saveSettings(settings, settingsPath, writer);

    assert.equal(calls.written.length, 1, "settings must be written exactly once, never in place");
    const [write] = calls.written;
    assert.notEqual(write.path, settingsPath, "the bytes must not be written to the live path");
    assert.equal(dirname(write.path), dirname(settingsPath), "the temporary file must be a sibling");
    assert.match(
      basename(write.path),
      /^settings\.json\.\d+\.[0-9a-f-]+\.tmp$/,
      "the temporary file must be settings.json.<pid>.<random>.tmp",
    );
    assert.equal(write.data, `${JSON.stringify(settings, null, 2)}\n`);
    assert.equal(calls.renames, 1, "the temporary file must be renamed into place");

    assert.deepEqual(
      await readdir(dir),
      ["settings.json"],
      "a successful save must leave no *.tmp file behind",
    );
    assert.deepEqual(await autotalk.loadSettings(settingsPath), settings);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a save interrupted at the replace step keeps the previous settings.json byte-for-byte", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");
  const previous = `${JSON.stringify({ intervalSec: 15, deliveryMode: "steer" }, null, 2)}\n`;

  const { calls, writer } = recordingWriter({
    rename: async () => {
      throw Object.assign(new Error("simulated crash before the replace"), { code: "EIO" });
    },
  });

  try {
    await writeFile(settingsPath, previous, "utf8");

    await assert.rejects(
      autotalk.saveSettings({ intervalSec: 90, deliveryMode: "followUp" }, settingsPath, writer),
      /simulated crash before the replace/,
      "a failed replace must be reported to the caller",
    );

    assert.equal(
      await readFile(settingsPath, "utf8"),
      previous,
      "the previous settings.json must stay byte-identical",
    );
    assert.deepEqual(await autotalk.loadSettings(settingsPath), {
      intervalSec: 15,
      deliveryMode: "steer",
      confirmBeforeSend: false,
      minWords: 1,
    });
    assert.equal(calls.unlinks, 1, "the temporary file must be removed when the replace fails");
    assert.deepEqual(
      await readdir(dir),
      ["settings.json"],
      "a failed save must not leave a temporary file or delete the live file",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a save that fails before the replace never touches the existing settings.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");
  const previous = `${JSON.stringify(autotalk.DEFAULT_SETTINGS, null, 2)}\n`;

  const { calls, writer } = recordingWriter({
    writeFile: async () => {
      throw Object.assign(new Error("simulated full disk"), { code: "ENOSPC" });
    },
  });

  try {
    await writeFile(settingsPath, previous, "utf8");

    await assert.rejects(
      autotalk.saveSettings({ intervalSec: 7, deliveryMode: "steer" }, settingsPath, writer),
      /simulated full disk/,
    );

    assert.equal(await readFile(settingsPath, "utf8"), previous);
    assert.equal(calls.renames, 0, "nothing may be renamed into place after a failed write");
    assert.deepEqual(await readdir(dir), ["settings.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("saveSettings writes readable global settings JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-autotalk-"));
  const settingsPath = join(dir, "settings.json");

  try {
    await autotalk.saveSettings(
      { intervalSec: 15, deliveryMode: "steer", confirmBeforeSend: true, minWords: 1 },
      settingsPath,
    );
    const saved = JSON.parse(await readFile(settingsPath, "utf8"));
    assert.deepEqual(saved, {
      intervalSec: 15,
      deliveryMode: "steer",
      confirmBeforeSend: true,
      minWords: 1,
    });
    assert.deepEqual(await autotalk.loadSettings(settingsPath), {
      intervalSec: 15,
      deliveryMode: "steer",
      confirmBeforeSend: true,
      minWords: 1,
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
    ["intervalSec", "deliveryMode", "confirmBeforeSend", "minWords"],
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

    assert.deepEqual(normalized, {
      intervalSec: 20,
      deliveryMode: "steer",
      confirmBeforeSend: false,
      minWords: 1,
    });
    assert.deepEqual(
      Object.keys(normalized),
      ["intervalSec", "deliveryMode", "confirmBeforeSend", "minWords"],
      "normalizeSettings must drop keys the interface does not declare",
    );
    assert.deepEqual(await autotalk.loadSettings(unknownKeyPath), {
      intervalSec: 20,
      deliveryMode: "steer",
      confirmBeforeSend: false,
      minWords: 1,
    });

    await autotalk.saveSettings(
      { intervalSec: 30, deliveryMode: "steer", confirmBeforeSend: false, minWords: 5 },
      settingsPath,
    );
    assert.deepEqual(await autotalk.loadSettings(settingsPath), {
      intervalSec: 30,
      deliveryMode: "steer",
      confirmBeforeSend: false,
      minWords: 5,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
