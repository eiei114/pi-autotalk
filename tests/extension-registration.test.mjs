import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { default: registerAutoTalk } = await import("../extensions/index.ts");
const { formatEmptyPrompt, formatThoughtMemo } = await import("../lib/autotalk.ts");

test("extension registers AutoTalk commands", () => {
  const commands = [];
  const events = [];
  const fakePi = {
    on(event, handler) {
      events.push([event, handler]);
    },
    registerCommand(name, options) {
      commands.push([name, options]);
    },
    sendUserMessage() {},
  };

  registerAutoTalk(fakePi);

  assert.deepEqual(
    commands.map(([name]) => name).sort(),
    ["autotalk:mode", "autotalk:off", "autotalk:on", "autotalk:settings"],
  );
  assert.deepEqual(
    events.map(([event]) => event).sort(),
    ["session_shutdown", "session_start"],
  );
});

test("a due send reuses the editor snapshot from the change check", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let now = 1_000;
  let editorText = "memo";
  let editorReads = 0;
  const timers = [];
  const commands = new Map();
  const sentMessages = [];

  Date.now = () => now;
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = () => {};

  try {
    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage(...args) {
        sentMessages.push(args);
      },
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText() {
          editorReads++;
          return editorText;
        },
        setEditorText(text) {
          editorText = text;
        },
        setStatus() {},
        theme: { fg: (_color, text) => text },
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const tickTimer = timers.find((timer) => timer.delay === 10_000);
    assert.ok(tickTimer);

    editorReads = 0;
    now += 2_001;
    tickTimer.callback();

    assert.equal(editorReads, 2);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].length, 1);
    assert.equal(typeof sentMessages[0][0], "string");
    assert.equal(editorText, "");
    await commands.get("autotalk:off")("", ctx);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
});

for (const deliveryMode of ["followUp", "steer"]) {
  test(`a due send while busy forwards ${deliveryMode}`, async () => {
    const originalNow = Date.now;
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
    let now = 1_000;
    const timers = [];
    const commands = new Map();
    const sentMessages = [];

    Date.now = () => now;
    globalThis.setInterval = (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    };
    globalThis.clearInterval = () => {};
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    try {
      registerAutoTalk({
        on() {},
        registerCommand(name, options) {
          commands.set(name, options.handler);
        },
        sendUserMessage(...args) {
          sentMessages.push(args);
        },
      });

      const ctx = {
        hasUI: true,
        isIdle: () => false,
        ui: {
          getEditorText: () => "memo",
          setEditorText() {},
          setStatus() {},
          theme: { fg: (_color, text) => text },
          select: async () => deliveryMode,
        },
      };

      await commands.get("autotalk:mode")("", ctx);
      await commands.get("autotalk:on")("", ctx);
      const tickTimer = timers.find((timer) => timer.delay === 10_000);
      assert.ok(tickTimer);

      now += 2_001;
      tickTimer.callback();

      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].length, 2);
      assert.equal(typeof sentMessages[0][0], "string");
      assert.deepEqual(sentMessages[0][1], { deliverAs: deliveryMode });
      await commands.get("autotalk:off")("", ctx);
    } finally {
      Date.now = originalNow;
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("a due tick preserves slash commands and still sends ordinary editor text", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  let now = 1_000;
  let editorText = "";
  const timers = [];
  const commands = new Map();
  const sentMessages = [];

  Date.now = () => now;
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = () => {};
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage(...args) {
        sentMessages.push(args);
      },
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => editorText,
        setEditorText(text) {
          editorText = text;
        },
        setStatus() {},
        theme: { fg: (_color, text) => text },
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const editorWatcher = timers.find((timer) => timer.delay === 250);
    const tickTimer = timers.find((timer) => timer.delay === 10_000);
    assert.ok(editorWatcher);
    assert.ok(tickTimer);

    const slashCommand = "/autotalk:off  keep this\tbuffer  ";
    editorText = slashCommand;
    editorWatcher.callback();
    now += 2_001;
    tickTimer.callback();

    assert.equal(sentMessages.length, 0);
    assert.equal(editorText, slashCommand);

    const thought = "A regular thought to send";
    editorText = thought;
    editorWatcher.callback();
    now += 2_001;
    tickTimer.callback();

    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0][0].includes(thought), true);
    assert.equal(editorText, "");
    await commands.get("autotalk:off")("", ctx);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});

test("a successful send preserves an editor draft replaced during delivery", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const commands = new Map();
  const sentMessages = [];
  const editorWrites = [];
  const originalDraft = "Original memo";
  const replacementDraft = "  Updated memo\r\n\t次の案  \n";
  let editorText = originalDraft;

  registerAutoTalk({
    on() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage(text) {
      sentMessages.push(text);
      if (sentMessages.length === 1) editorText = replacementDraft;
    },
  });

  const ctx = {
    hasUI: true,
    isIdle: () => true,
    ui: {
      getEditorText: () => editorText,
      setEditorText(text) {
        editorWrites.push(text);
        editorText = text;
      },
      setStatus() {},
      theme: { fg: (_color, text) => text },
    },
  };

  await commands.get("autotalk:on")("", ctx);
  try {
    t.mock.timers.tick(10_000);
    assert.deepEqual(sentMessages, [formatThoughtMemo(originalDraft)]);
    assert.deepEqual(editorWrites, []);
    assert.equal(editorText, replacementDraft);

    t.mock.timers.tick(10_000);
    assert.deepEqual(sentMessages, [
      formatThoughtMemo(originalDraft),
      formatThoughtMemo(replacementDraft),
    ]);
    assert.deepEqual(editorWrites, [""]);
    assert.equal(editorText, "");
  } finally {
    await commands.get("autotalk:off")("", ctx);
  }
});

test("empty-editor follow-ups require a new memo in the current enable cycle", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const commands = new Map();
  const sentMessages = [];
  let editorText = "";

  registerAutoTalk({
    on() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage(text) {
      sentMessages.push(text);
    },
  });

  const ctx = {
    hasUI: true,
    isIdle: () => true,
    ui: {
      getEditorText: () => editorText,
      setEditorText(text) {
        editorText = text;
      },
      setStatus() {},
      theme: { fg: (_color, text) => text },
    },
  };

  const enable = () => commands.get("autotalk:on")("", ctx);
  const disable = () => commands.get("autotalk:off")("", ctx);
  const tick = () => t.mock.timers.tick(10_000);
  const sendMemo = (text) => {
    editorText = text;
    t.mock.timers.tick(250); // Let the editor watcher observe the edit before the send tick.
    tick();
    assert.equal(editorText, "");
  };

  await enable();
  tick();
  tick();
  assert.deepEqual(sentMessages, []);

  const followUp = formatEmptyPrompt();
  const first = formatThoughtMemo("First memo");
  const second = formatThoughtMemo("Second memo");
  const third = formatThoughtMemo("Third memo");
  sendMemo("First memo");
  assert.deepEqual(sentMessages, [first]);
  tick();
  assert.deepEqual(sentMessages, [first, followUp]);
  tick();
  tick();
  assert.deepEqual(sentMessages, [first, followUp]);

  sendMemo("Second memo");
  tick();
  assert.deepEqual(sentMessages, [first, followUp, second, followUp]);

  sendMemo("Third memo");
  await disable();
  await enable();
  tick();
  tick();
  assert.deepEqual(sentMessages, [first, followUp, second, followUp, third]);
  await disable();
});

for (const kind of ["memo", "empty follow-up"]) {
  test(`a failed timer send retries the ${kind} on a later tick`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval"] });
    const commands = new Map();
    const notifications = [];
    const attempts = [];
    const sentMessages = [];
    const draft = "Private draft";
    const memo = formatThoughtMemo(draft);
    const followUp = formatEmptyPrompt();
    let editorText = draft;
    let failNext = kind === "memo";

    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage(text) {
        attempts.push(text);
        if (failNext) {
          failNext = false;
          throw new Error(`Failed to deliver ${text}`);
        }
        sentMessages.push(text);
      },
    });

    const ctx = {
      hasUI: true,
      isIdle: () => kind === "memo",
      ui: {
        getEditorText: () => editorText,
        setEditorText(text) {
          editorText = text;
        },
        setStatus() {},
        theme: { fg: (_color, text) => text },
        notify: (...args) => notifications.push(args),
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const tick = () => t.mock.timers.tick(10_000);
    const isMemo = kind === "memo";
    if (!isMemo) {
      tick(); // Successfully send a memo to arm the empty follow-up.
      assert.equal(editorText, "");
      failNext = true;
    }

    tick();
    // Let node:test observe any unhandled rejection from the timer callback.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(editorText, isMemo ? draft : "");
    assert.deepEqual(sentMessages, isMemo ? [] : [memo]);
    assert.deepEqual(notifications, [["AutoTalk could not send the message.", "warning"]]);

    tick();
    assert.equal(editorText, "");
    assert.deepEqual(sentMessages, isMemo ? [memo] : [memo, followUp]);
    assert.deepEqual(attempts, isMemo ? [memo, memo] : [memo, followUp, followUp]);
    if (!isMemo) {
      tick();
      assert.deepEqual(attempts, [memo, followUp, followUp]);
    }
    await commands.get("autotalk:off")("", ctx);
  });
}

test("settings commands persist and reflect updates without changing timer behavior", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const now = 1_000;
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const statuses = [];
  const choices = ["steer", "followUp"];

  Date.now = () => now;
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => clearedTimers.push(timer);
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage() {},
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => "",
        setEditorText() {},
        setStatus: (_key, status) => statuses.push(status),
        theme: { fg: (_color, text) => text },
        input: async () => "15",
        select: async () => choices.shift(),
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const originalTimerCount = timers.length;

    await commands.get("autotalk:mode")("", ctx);
    assert.equal(timers.length, originalTimerCount);
    assert.equal(statuses.at(-1), "AutoTalk on 10s steer");

    await commands.get("autotalk:settings")("", ctx);
    assert.deepEqual(timers.slice(-2).map(({ delay }) => delay), [250, 15_000]);
    assert.deepEqual(clearedTimers, timers.slice(0, originalTimerCount).reverse());
    assert.equal(statuses.at(-1), "AutoTalk on 15s followUp");

    const settings = JSON.parse(
      await readFile(
        join(home, ".pi", "agent", "extensions", "autotalk", "settings.json"),
        "utf8",
      ),
    );
    assert.deepEqual(settings, { intervalSec: 15, deliveryMode: "followUp" });
    await commands.get("autotalk:off")("", ctx);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});

test("a failed settings save preserves the active timer, delivery mode, and footer", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  });

  // A directory at the settings file path makes the write fail without permission tricks.
  await mkdir(join(home, ".pi", "agent", "extensions", "autotalk", "settings.json"), {
    recursive: true,
  });

  const commands = new Map();
  const statuses = [];
  const notifications = [];
  const sentMessages = [];
  let editorText = "memo";
  registerAutoTalk({
    on() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (...args) => sentMessages.push(args),
  });

  const ctx = {
    hasUI: true,
    isIdle: () => false,
    ui: {
      getEditorText: () => editorText,
      setEditorText(text) {
        editorText = text;
      },
      setStatus: (_key, status) => statuses.push(status),
      theme: { fg: (_color, text) => text },
      input: async () => "15",
      select: async () => "steer",
      notify: (...args) => notifications.push(args),
    },
  };

  await commands.get("autotalk:on")("", ctx);
  t.mock.timers.tick(5_000);
  await commands.get("autotalk:settings")("", ctx);
  assert.deepEqual(notifications, [
    ["Could not save AutoTalk settings. No changes applied.", "warning"],
  ]);
  assert.deepEqual(statuses, ["AutoTalk on 10s followUp"]);

  t.mock.timers.tick(4_999);
  assert.deepEqual(sentMessages, []);
  t.mock.timers.tick(1);
  assert.deepEqual(sentMessages, [[formatThoughtMemo("memo"), { deliverAs: "followUp" }]]);

  // A fresh footer render still reads the original live settings.
  await commands.get("autotalk:off")("", ctx);
  await commands.get("autotalk:on")("", ctx);
  assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
  await commands.get("autotalk:off")("", ctx);
});

test("a non-decimal interval entry warns and keeps the saved and active interval", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
  const settingsPath = join(settingsDir, "settings.json");
  // Settings that already exist on disk: the hex entry below must leave these bytes untouched.
  const seededSettings = `{\n  "intervalSec": 20,\n  "deliveryMode": "steer"\n}\n`;
  const now = 1_000;
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const sessionStartHandlers = [];
  const notifications = [];
  const statuses = [];
  const prompts = [];
  let selectPrompts = 0;

  await mkdir(settingsDir, { recursive: true });
  await writeFile(settingsPath, seededSettings, "utf8");
  Date.now = () => now;
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => clearedTimers.push(timer);
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on(event, handler) {
        if (event === "session_start") sessionStartHandlers.push(handler);
      },
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage() {},
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => "",
        setEditorText() {},
        setStatus: (_key, status) => statuses.push(status),
        theme: { fg: (_color, text) => text },
        input: async (prompt, defaultValue) => {
          prompts.push([prompt, defaultValue]);
          return "0x10";
        },
        select: async () => {
          selectPrompts++;
          return "followUp";
        },
        notify: (...args) => notifications.push(args),
      },
    };

    for (const handler of sessionStartHandlers) await handler({}, ctx);
    await commands.get("autotalk:on")("", ctx);
    const activeDelays = timers.map(({ delay }) => delay);
    assert.deepEqual(activeDelays, [250, 20_000]);

    await commands.get("autotalk:settings")("", ctx);

    assert.deepEqual(notifications, [
      ["Interval must be an integer from 5 to 120 seconds.", "warning"],
    ]);
    // The prompt offered the still-active interval, not a coerced 16.
    assert.deepEqual(prompts, [["AutoTalk interval seconds (5-120):", "20"]]);
    // Rejection returns before the delivery-mode prompt and before any save.
    assert.equal(selectPrompts, 0);
    assert.deepEqual(timers.map(({ delay }) => delay), activeDelays);
    assert.deepEqual(clearedTimers, []);
    assert.equal(statuses.at(-1), "AutoTalk on 20s steer");
    assert.equal(await readFile(settingsPath, "utf8"), seededSettings);

    await commands.get("autotalk:off")("", ctx);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});

test("session start reports rejected persisted settings once and keeps today's defaults", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
  const settingsPath = join(settingsDir, "settings.json");
  // Both values are outside the documented contract and must be reported, not rewritten.
  const seededSettings = `{\n  "intervalSec": 3,\n  "deliveryMode": "interrupt"\n}\n`;
  const timers = [];
  const commands = new Map();
  const sessionStartHandlers = [];
  const notifications = [];
  const statuses = [];

  await mkdir(settingsDir, { recursive: true });
  await writeFile(settingsPath, seededSettings, "utf8");
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = () => {};
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on(event, handler) {
        if (event === "session_start") sessionStartHandlers.push(handler);
      },
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage() {},
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => "",
        setEditorText() {},
        setStatus: (_key, status) => statuses.push(status),
        theme: { fg: (_color, text) => text },
        notify: (...args) => notifications.push(args),
      },
    };

    for (const handler of sessionStartHandlers) await handler({}, ctx);

    assert.equal(notifications.length, 1, "one notification per session");
    const [body, level] = notifications[0];
    assert.equal(level, "warning");
    assert.match(body, /intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10/);
    assert.match(
      body,
      /deliveryMode: expected "followUp" or "steer", got "interrupt"; using "followUp"/,
    );

    // The session still starts with AutoTalk disabled and the documented defaults in effect.
    assert.deepEqual(statuses, [undefined]);
    assert.deepEqual(timers, []);
    await commands.get("autotalk:on")("", ctx);
    assert.deepEqual(timers.map(({ delay }) => delay), [250, 10_000]);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    assert.equal(await readFile(settingsPath, "utf8"), seededSettings);
    await commands.get("autotalk:off")("", ctx);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});

for (const [name, seed] of [
  ["a missing settings file", undefined],
  ["a valid settings file", `{\n  "intervalSec": 30,\n  "deliveryMode": "steer"\n}\n`],
]) {
  test(`session start stays silent for ${name}`, async () => {
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
    const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
    const timers = [];
    const commands = new Map();
    const sessionStartHandlers = [];
    const notifications = [];
    const statuses = [];

    if (seed !== undefined) {
      await mkdir(settingsDir, { recursive: true });
      await writeFile(join(settingsDir, "settings.json"), seed, "utf8");
    }
    globalThis.setInterval = (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    };
    globalThis.clearInterval = () => {};
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    try {
      registerAutoTalk({
        on(event, handler) {
          if (event === "session_start") sessionStartHandlers.push(handler);
        },
        registerCommand(name, options) {
          commands.set(name, options.handler);
        },
        sendUserMessage() {},
      });

      const ctx = {
        hasUI: true,
        isIdle: () => true,
        ui: {
          getEditorText: () => "",
          setEditorText() {},
          setStatus: (_key, status) => statuses.push(status),
          theme: { fg: (_color, text) => text },
          notify: (...args) => notifications.push(args),
        },
      };

      for (const handler of sessionStartHandlers) await handler({}, ctx);
      assert.deepEqual(notifications, []);

      await commands.get("autotalk:on")("", ctx);
      const expected = seed === undefined ? "AutoTalk on 10s followUp" : "AutoTalk on 30s steer";
      assert.equal(statuses.at(-1), expected);
      assert.deepEqual(
        timers.map(({ delay }) => delay),
        [250, seed === undefined ? 10_000 : 30_000],
      );
      await commands.get("autotalk:off")("", ctx);
    } finally {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(home, { recursive: true, force: true });
    }
  });
}

const NON_UI_WARNING = ["AutoTalk requires Pi interactive UI.", "warning"];

// A headless Pi session still has the notification channel but no editor, prompts or footer.
// Every side effect a guarded command could produce is recorded here so the assertions can
// prove that none of them happened.
function createNonUiContext() {
  const observed = {
    notifications: [],
    statuses: [],
    editorReads: 0,
    editorWrites: [],
    selectCalls: 0,
    inputCalls: 0,
  };
  const ctx = {
    hasUI: false,
    isIdle: () => true,
    ui: {
      getEditorText() {
        observed.editorReads++;
        return "memo";
      },
      setEditorText(text) {
        observed.editorWrites.push(text);
      },
      setStatus: (_key, status) => observed.statuses.push(status),
      theme: { fg: (_color, text) => text },
      notify: (...args) => observed.notifications.push(args),
      select: async () => {
        observed.selectCalls++;
        return "steer";
      },
      input: async () => {
        observed.inputCalls++;
        return "15";
      },
    },
  };
  return { ctx, observed };
}

test("/autotalk:on without UI warns, starts no timer, and leaves the footer unset", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const timers = [];
  const commands = new Map();
  const sentMessages = [];

  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = () => {};
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage: (...args) => sentMessages.push(args),
    });

    const { ctx, observed } = createNonUiContext();
    // Snapshot the observable state at the moment of the warning: nothing may follow it.
    const atWarning = [];
    const notify = ctx.ui.notify;
    ctx.ui.notify = (...args) => {
      atWarning.push({
        timers: timers.length,
        statuses: observed.statuses.length,
        editorReads: observed.editorReads,
      });
      notify(...args);
    };

    await commands.get("autotalk:on")("", ctx);

    assert.deepEqual(observed.notifications, [NON_UI_WARNING]);
    assert.deepEqual(atWarning, [{ timers: 0, statuses: 0, editorReads: 0 }]);
    // No tick timer and no editor watcher: AutoTalk never arms itself without a UI.
    assert.deepEqual(timers, []);
    // No editor poll and no footer write, before or after the warning.
    assert.equal(observed.editorReads, 0);
    assert.deepEqual(observed.editorWrites, []);
    assert.deepEqual(observed.statuses, []);
    assert.deepEqual(sentMessages, []);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});

for (const [command, label] of [
  ["autotalk:mode", "/autotalk:mode"],
  ["autotalk:settings", "/autotalk:settings"],
]) {
  test(`${label} without UI warns without prompting and creates no settings file`, async () => {
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
    const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
    const timers = [];
    const commands = new Map();
    const sentMessages = [];

    globalThis.setInterval = (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    };
    globalThis.clearInterval = () => {};
    process.env.HOME = home;
    process.env.USERPROFILE = home;

    try {
      registerAutoTalk({
        on() {},
        registerCommand(name, options) {
          commands.set(name, options.handler);
        },
        sendUserMessage: (...args) => sentMessages.push(args),
      });

      const { ctx, observed } = createNonUiContext();
      await commands.get(command)("", ctx);

      assert.deepEqual(observed.notifications, [NON_UI_WARNING]);
      assert.equal(observed.selectCalls, 0);
      assert.equal(observed.inputCalls, 0);
      assert.deepEqual(timers, []);
      assert.deepEqual(observed.statuses, []);
      assert.equal(observed.editorReads, 0);
      assert.deepEqual(sentMessages, []);
      // No settings file and no parent directory: the command returned before any save.
      await assert.rejects(readFile(join(settingsDir, "settings.json"), "utf8"), {
        code: "ENOENT",
      });
      await assert.rejects(readdir(settingsDir), { code: "ENOENT" });
    } finally {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = originalUserProfile;
      await rm(home, { recursive: true, force: true });
    }
  });
}

test("/autotalk:off without UI stops the active timers and does not throw", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const sentMessages = [];
  const uiStatuses = [];
  const uiNotifications = [];

  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => clearedTimers.push(timer);
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  try {
    registerAutoTalk({
      on() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage: (...args) => sentMessages.push(args),
    });

    const uiContext = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => "memo",
        setEditorText() {},
        setStatus: (_key, status) => uiStatuses.push(status),
        theme: { fg: (_color, text) => text },
        notify: (...args) => uiNotifications.push(args),
      },
    };

    await commands.get("autotalk:on")("", uiContext);
    assert.deepEqual(timers.map(({ delay }) => delay), [250, 10_000]);
    const activeTimers = timers.slice();
    const tickTimer = timers.find((timer) => timer.delay === 10_000);

    const { ctx, observed } = createNonUiContext();
    // Off needs no UI: it only clears the tick timer and the editor watcher, then bails out of
    // the footer update because a headless context has no footer.
    await commands.get("autotalk:off")("", ctx);

    assert.deepEqual(clearedTimers.map(({ delay }) => delay), [10_000, 250]);
    assert.equal(clearedTimers.length, activeTimers.length);
    for (const timer of clearedTimers) assert.ok(activeTimers.includes(timer));
    assert.deepEqual(observed.notifications, []);
    assert.deepEqual(observed.statuses, []);
    assert.deepEqual(uiStatuses, ["AutoTalk on 10s followUp"]);

    // A stale tick from the stopped timer cannot send anything after the headless off.
    tickTimer.callback();
    assert.deepEqual(sentMessages, []);
    assert.equal(observed.editorReads, 0);

    // A second headless off on an already-idle extension is a no-op, not a throw.
    await commands.get("autotalk:off")("", ctx);
    assert.equal(timers.length, 2);
    assert.equal(clearedTimers.length, activeTimers.length);
  } finally {
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  }
});
