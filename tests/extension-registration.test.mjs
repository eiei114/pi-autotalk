import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const { default: registerAutoTalk } = await import("../extensions/index.ts");
const {
  BUFFER_NO_UI_REASON,
  BUFFER_READ_FAILED_FALLBACK,
  BUFFER_TEXT_MAX_LENGTH,
  BUFFER_TOOL_NAME,
  DELIVERY_FAILURE_FALLBACK,
  formatBufferReadFailure,
  formatDeliveryFailure,
  formatEmptyPrompt,
  formatThoughtMemo,
  MEMO_TEMPLATE_OPTIONS,
} = await import("../lib/autotalk.ts");

// Widget writes from every `ctx.ui` mock, recorded next to the status writes they accompany: `[key,
// lines]` per `setWidget` call, with `undefined` lines for a clear.
const widgetWrites = [];
function recordWidget(key, content) {
  widgetWrites.push([key, content]);
}

//
// One registration of the buffer tool together with the commands and the sends of the same fake Pi,
// so a test can prove a pull neither sends a message nor consumes a memo the timer path owns.
function registerBufferTool() {
  const tools = [];
  const commands = new Map();
  const sentMessages = [];
  registerAutoTalk({
    on() {},
    registerTool(tool) {
      tools.push(tool);
    },
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (...args) => sentMessages.push(args),
  });
  const tool = tools.find(({ name }) => name === BUFFER_TOOL_NAME);
  assert.ok(tool, `${BUFFER_TOOL_NAME} must be registered`);
  return { tool, commands, sentMessages };
}

//
// The execution context one tool call receives. `read` replaces the editor read itself, so a test
// can hand the tool a buffer that throws instead of returning text.
function bufferContext({ text = "", hasUI = true, read, onWrite = () => {} } = {}) {
  return {
    hasUI,
    ui: {
      getEditorText: read ?? (() => text),
      setEditorText: onWrite,
    },
  };
}

test("extension registers AutoTalk commands", () => {
  const commands = [];
  const events = [];
  const fakePi = {
    on(event, handler) {
      events.push([event, handler]);
    },
    registerTool() {},
    registerCommand(name, options) {
      commands.push([name, options]);
    },
    sendUserMessage() {},
  };

  registerAutoTalk(fakePi);

  assert.deepEqual(
    commands.map(([name]) => name).sort(),
    [
      "autotalk:confirm",
      "autotalk:mode",
      "autotalk:off",
      "autotalk:on",
      "autotalk:pause",
      "autotalk:resume",
      "autotalk:settings",
    ],
  );
  assert.deepEqual(
    events.map(([event]) => event).sort(),
    ["session_shutdown", "session_start"],
  );
});

test("extension registers the read-only buffer tool with a name, a bound and no slash command", () => {
  const tools = [];
  const commands = [];

  registerAutoTalk({
    on() {},
    registerTool(tool) {
      tools.push(tool);
    },
    registerCommand(name) {
      commands.push(name);
    },
    sendUserMessage() {},
  });

  // Registered at load, exactly once: the pull is available whether or not AutoTalk is on, because
  // the user asked for it deliberately.
  assert.deepEqual(tools.map(({ name }) => name), [BUFFER_TOOL_NAME]);
  assert.equal(BUFFER_TOOL_NAME, "autotalk_read_buffer");

  const [tool] = tools;
  assert.equal(typeof tool.execute, "function");
  // The pull takes no arguments, so it is a tool and not a slash command with free-form input.
  assert.equal(tool.parameters?.type, "object");
  assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), []);
  assert.equal(commands.includes("autotalk:buffer"), false, "the buffer stays a tool, not a command");

  // The description states the read-only promise, the deliberate pull, the bound and both
  // outcomes: a model cannot read any of this from the code.
  const description = tool.description;
  assert.match(description, /Read the text currently in the Pi editor buffer/i);
  assert.match(description, /never clears, edits or replaces the buffer/);
  assert.match(description, /never writes the text to a file/);
  assert.match(description, /except back to you in this result/);
  assert.match(description, /whether or not AutoTalk is on/);
  assert.match(description, new RegExp(`At most ${BUFFER_TEXT_MAX_LENGTH} characters`));
  assert.match(description, /truncated: true/);
  assert.match(description, /An empty editor returns an empty `text` with `available: true`/);
  assert.match(description, /available: false/);
  assert.match(description, /one-line `reason` instead of an error/);

  // The tool opts into the system prompt's tool line and one guideline that names it, so the pull
  // is discoverable without the user or the model guessing it exists.
  assert.match(tool.promptSnippet, /editor buffer/);
  assert.match(tool.promptSnippet, /never clears it/);
  assert.equal(tool.promptGuidelines.length, 1);
  assert.match(tool.promptGuidelines[0], /Use autotalk_read_buffer when/);
});

test("a buffer call returns the editor text with available true and the code-point length", async () => {
  const { tool } = registerBufferTool();
  const editorWrites = [];
  const text = "typing a memo\nsecond line 😀";

  const result = await tool.execute(
    "call-text",
    {},
    undefined,
    undefined,
    bufferContext({ text, onWrite: (value) => editorWrites.push(value) }),
  );

  assert.deepEqual(result.details, {
    text,
    length: Array.from(text).length,
    available: true,
    truncated: false,
  });
  // The model-facing result carries the buffer itself, not a summary of it.
  assert.equal(result.content[0].type, "text");
  assert.equal(result.content[0].text, text);
  // Nothing followed the read: no clear, no edit, no send.
  assert.deepEqual(editorWrites, []);
});

test("an empty editor reads as an empty buffer that is still available", async () => {
  const { tool } = registerBufferTool();

  const result = await tool.execute(
    "call-empty",
    {},
    undefined,
    undefined,
    bufferContext({ text: "" }),
  );

  assert.deepEqual(result.details, {
    text: "",
    length: 0,
    available: true,
    truncated: false,
  });
  assert.match(result.content[0].text, /editor buffer is empty/);
  assert.match(result.content[0].text, /available: true/);
});

test("a session without a UI reads as unavailable with a reason and never throws", async () => {
  const { tool } = registerBufferTool();

  // A headless session has no editor at all: the read is not even attempted.
  const result = await tool.execute(
    "call-no-ui",
    {},
    undefined,
    undefined,
    bufferContext({ hasUI: false, read: () => assert.fail("no editor read without a UI") }),
  );

  assert.deepEqual(result.details, {
    text: "",
    length: 0,
    available: false,
    truncated: false,
    reason: BUFFER_NO_UI_REASON,
  });
  assert.match(result.content[0].text, /available: false/);
  assert.equal(result.content[0].text.includes(BUFFER_NO_UI_REASON), true);
});

test("a failing editor read reports why instead of failing the tool call", async () => {
  const { tool } = registerBufferTool();
  const failure = Object.assign(new Error("editor is detached"), { code: "E_NO_EDITOR" });

  const withCause = await tool.execute(
    "call-throws",
    {},
    undefined,
    undefined,
    bufferContext({
      read: () => {
        throw failure;
      },
    }),
  );

  assert.equal(withCause.details.available, false);
  assert.equal(withCause.details.text, "");
  assert.equal(withCause.details.length, 0);
  assert.equal(withCause.details.reason, formatBufferReadFailure(failure));
  assert.equal(
    withCause.details.reason,
    "The editor buffer could not be read: E_NO_EDITOR: editor is detached",
  );

  // A failure that reports no cause keeps the fixed one-line reason.
  const noCause = await tool.execute(
    "call-throws-opaque",
    {},
    undefined,
    undefined,
    bufferContext({
      read: () => {
        throw "boom";
      },
    }),
  );
  assert.equal(noCause.details.available, false);
  assert.equal(noCause.details.reason, BUFFER_READ_FAILED_FALLBACK);

  // A host that answers with something other than text has not read the buffer either.
  const notText = await tool.execute(
    "call-not-text",
    {},
    undefined,
    undefined,
    bufferContext({ read: () => undefined }),
  );
  assert.equal(notText.details.available, false);
  assert.equal(notText.details.text, "");
  assert.equal(notText.details.reason, BUFFER_READ_FAILED_FALLBACK);
});

test("a buffer longer than the bound is cut to 8000 code points and flagged as truncated", async () => {
  const { tool } = registerBufferTool();
  const editorWrites = [];
  // The first 8,000 UTF-16 units are 7,999 letters and one emoji, so a unit-based cut would leave
  // that emoji's high surrogate alone in front of the bound.
  const head = "a".repeat(BUFFER_TEXT_MAX_LENGTH - 1);
  const text = `${head}${"😀".repeat(5)} ${"b".repeat(4_000)}`;

  const result = await tool.execute(
    "call-long",
    {},
    undefined,
    undefined,
    bufferContext({ text, onWrite: (value) => editorWrites.push(value) }),
  );

  const details = result.details;
  assert.equal(details.available, true);
  assert.equal(details.truncated, true);
  assert.equal(Array.from(details.text).length, BUFFER_TEXT_MAX_LENGTH);
  assert.equal(details.length, BUFFER_TEXT_MAX_LENGTH);
  // The whole emoji at the bound survives, and the text is an exact prefix of the buffer.
  assert.equal(Array.from(details.text).at(-1), "😀");
  assert.equal(text.startsWith(details.text), true);
  // A lone surrogate does not survive a UTF-8 round trip; a whole emoji does.
  assert.equal(Buffer.from(details.text, "utf8").toString("utf8"), details.text);
  // The model-facing result states the bound, so a prefix is never mistaken for the whole buffer.
  assert.match(result.content[0].text, new RegExp(`${BUFFER_TEXT_MAX_LENGTH} characters`));
  assert.match(result.content[0].text, /truncated: true/);
  assert.equal(result.content[0].text.endsWith("😀"), false, "the bound note follows the text");
  assert.deepEqual(editorWrites, []);
});

test("a buffer call leaves the editor buffer byte-identical and sends nothing", async () => {
  const { tool, sentMessages } = registerBufferTool();
  let editorText = "a draft with\r\n next line 😀 and trailing  ";
  const writes = [];

  const before = Buffer.from(editorText, "utf8");
  const result = await tool.execute(
    "call-read-only",
    {},
    undefined,
    undefined,
    bufferContext({
      read: () => editorText,
      onWrite: (value) => {
        writes.push(value);
        editorText = value;
      },
    }),
  );

  assert.equal(result.details.text, "a draft with\r\n next line 😀 and trailing  ");
  assert.deepEqual(writes, []);
  assert.equal(Buffer.compare(Buffer.from(editorText, "utf8"), before), 0);
  assert.equal(editorText, before.toString("utf8"));
  assert.deepEqual(sentMessages, []);
});

test("a buffer pull does not touch the timer path, the guards or the next send", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let now = 1_000;
  const timers = [];
  const clearedTimers = [];

  Date.now = () => now;
  globalThis.setInterval = (callback, delay) => {
    const timer = { callback, delay };
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => clearedTimers.push(timer);

  try {
    const { tool, commands, sentMessages } = registerBufferTool();
    const editorWrites = [];
    const statuses = [];
    const memo = "memo waiting for the next tick";
    let editorText = memo;
    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => editorText,
        setEditorText(value) {
          editorWrites.push(value);
          editorText = value;
        },
        setStatus: (_key, status) => statuses.push(status),
        setWidget() {},
        theme: { fg: (_color, text) => text },
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const tickTimer = timers.find((timer) => timer.delay === 10_000);
    assert.ok(tickTimer);
    const timerCount = timers.length;
    const statusCount = statuses.length;

    // A pull before a due tick reads the text and changes nothing the timer path owns: no timer is
    // started or stopped, no footer line is rewritten, nothing is sent or cleared.
    const result = await tool.execute("call-timer", {}, undefined, undefined, ctx);
    assert.equal(result.details.text, memo);
    assert.equal(result.details.available, true);
    assert.equal(timers.length, timerCount, "the pull starts no timer");
    assert.deepEqual(clearedTimers, [], "the pull stops no timer");
    assert.equal(statuses.length, statusCount, "the pull rewrites no status line");
    assert.deepEqual(editorWrites, [], "the pull never clears the buffer");
    assert.deepEqual(sentMessages, [], "the pull never sends a message");

    // The memo the pull just read is still due, and the unchanged send path still owns it.
    now += 10_001;
    tickTimer.callback();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sentMessages, [[formatThoughtMemo(memo)]]);
    assert.deepEqual(editorWrites, [""], "the timer's own send still clears as before");
    await commands.get("autotalk:off")("", ctx);
  } finally {
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
  }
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
      registerTool() {},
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
        setWidget() {},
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
        registerTool() {},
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
          setWidget() {},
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
      registerTool() {},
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
        setWidget() {},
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
    registerTool() {},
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
      setWidget() {},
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
    registerTool() {},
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
      setWidget() {},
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
    const deliveryError = new Error("AutoTalk host refused the delivery");
    let editorText = draft;
    let failNext = kind === "memo";

    registerAutoTalk({
      on() {},
      registerTool() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage(text) {
        attempts.push(text);
        if (failNext) {
          failNext = false;
          // The host error never carries the memo text, so the retry expectation below stays
          // about the retry rather than about the warning wording.
          throw deliveryError;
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
        setWidget() {},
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
    assert.deepEqual(notifications, [[formatDeliveryFailure(deliveryError), "warning"]]);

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

const FAILED_SEND_DRAFT = "Private memo body";

// Drives one due memo tick whose send throws `thrown`, and reports what the user would see.
async function runFailedMemoSend(t, thrown) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const commands = new Map();
  const notifications = [];
  const sentMessages = [];
  const editorWrites = [];
  let editorText = FAILED_SEND_DRAFT;
  let failNext = true;

  registerAutoTalk({
    on() {},
    registerTool() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage(text) {
      if (failNext) {
        failNext = false;
        throw thrown;
      }
      sentMessages.push(text);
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
      setWidget() {},
      theme: { fg: (_color, text) => text },
      notify: (...args) => notifications.push(args),
    },
  };

  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const state = () => ({ notifications, sentMessages, editorWrites, editorText });

  await commands.get("autotalk:on")("", ctx);
  t.mock.timers.tick(10_000);
  // Let node:test observe any unhandled rejection from the timer callback.
  await settle();

  return {
    ...state(),
    // A later tick retries the same memo: the failure consumed nothing.
    retry: async () => {
      t.mock.timers.tick(10_000);
      await settle();
      return state();
    },
    off: () => commands.get("autotalk:off")("", ctx),
  };
}

for (const [name, thrown, expectedCause] of [
  ["an Error message", new Error("delivery mode rejected"), "delivery mode rejected"],
  [
    "an error code and message",
    Object.assign(new Error("queue is full"), { code: "E_QUEUE" }),
    "E_QUEUE: queue is full",
  ],
]) {
  test(`a failed timer send reports ${name}`, async (t) => {
    const run = await runFailedMemoSend(t, thrown);

    assert.equal(run.notifications.length, 1);
    const [warning, level] = run.notifications[0];
    assert.equal(level, "warning");
    // The fixed prefix keeps the line recognisable and the cause is actually readable.
    assert.equal(warning, `AutoTalk could not send the message: ${expectedCause}`);
    // The memo itself never reaches the transcript through the warning.
    assert.equal(warning.includes(FAILED_SEND_DRAFT), false);
    assert.doesNotMatch(warning, /[\r\n]/);

    // The failure still consumed nothing: the draft stays and the next tick sends it.
    assert.equal(run.editorText, FAILED_SEND_DRAFT);
    assert.deepEqual(run.sentMessages, []);
    assert.deepEqual(run.editorWrites, []);

    const retried = await run.retry();
    assert.deepEqual(retried.sentMessages, [formatThoughtMemo(FAILED_SEND_DRAFT)]);
    assert.deepEqual(retried.editorWrites, [""]);
    await run.off();
  });
}

for (const [name, thrown] of [
  ["an Error with an empty message", new Error("")],
  ["an Error with a whitespace message", new Error("  \n ")],
  ["a thrown string", "boom"],
  ["a thrown number", 42],
  ["a thrown null", null],
]) {
  test(`a failed timer send with ${name} keeps the existing warning`, async (t) => {
    const run = await runFailedMemoSend(t, thrown);

    assert.equal(DELIVERY_FAILURE_FALLBACK, "AutoTalk could not send the message.");
    assert.deepEqual(run.notifications, [[DELIVERY_FAILURE_FALLBACK, "warning"]]);
    assert.equal(run.editorText, FAILED_SEND_DRAFT);
    assert.deepEqual(run.sentMessages, []);
    await run.off();
  });
}

test("a failed timer send keeps a multi-line cause on one bounded line", async (t) => {
  // 161 filler units, then an emoji whose two units straddle the 200-unit bound, then more text:
  // a `slice()` cut would leave a lone high surrogate in front of the ellipsis.
  const longCause = `reason ${"x".repeat(154)}😀\nand\nmore\nlines ${"y".repeat(40)}`;
  const run = await runFailedMemoSend(t, new Error(longCause));

  assert.equal(run.notifications.length, 1);
  const [warning, level] = run.notifications[0];
  assert.equal(level, "warning");
  assert.ok(warning.length <= 200, `warning is ${warning.length} units`);
  assert.doesNotMatch(warning, /[\r\n\u2028\u2029]/);
  assert.equal(warning.startsWith("AutoTalk could not send the message: "), true);
  assert.equal(warning.endsWith("…"), true);
  // A lone surrogate does not survive a UTF-8 round trip; a whole emoji does.
  assert.equal(Buffer.from(warning, "utf8").toString("utf8"), warning);
  assert.equal(warning.includes(FAILED_SEND_DRAFT), false);
  // The bound applies to the message, not to the memo waiting in the editor.
  assert.equal(run.editorText, FAILED_SEND_DRAFT);
  await run.off();
});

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
  const choices = ["steer", "followUp", "summarise"];
  const inputs = ["15", "2"];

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
      registerTool() {},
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
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        input: async () => inputs.shift(),
        select: async () => choices.shift(),
        notify() {},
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
    assert.deepEqual(settings, {
      intervalSec: 15,
      deliveryMode: "followUp",
      confirmBeforeSend: false,
      minWords: 2,
      memoTemplate: "summarise",
    });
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

test("/autotalk:settings offers the memo templates and the chosen one reaches the sent memo", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsPath = join(home, ".pi", "agent", "extensions", "autotalk", "settings.json");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  });

  const commands = new Map();
  const sentMessages = [];
  const notifications = [];
  const selects = [];
  const statuses = [];
  let editorText = "memo";
  let answers = [];

  registerAutoTalk({
    on() {},
    registerTool() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (...args) => sentMessages.push(args),
  });

  const ctx = {
    hasUI: true,
    isIdle: () => true,
    ui: {
      getEditorText: () => editorText,
      setEditorText(text) {
        editorText = text;
      },
      setStatus: (_key, status) => statuses.push(status),
      setWidget: recordWidget,
      theme: { fg: (_color, text) => text },
      // The interval and minimum-word prompts keep their current values.
      input: async (title, initial) => (title.includes("interval") ? "10" : "1"),
      select: async (title, options) => {
        selects.push([title, options]);
        return answers.shift();
      },
      notify: (...args) => notifications.push(args),
    },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const dueSend = async () => {
    t.mock.timers.tick(250);
    t.mock.timers.tick(10_000);
    await settle();
  };

  await commands.get("autotalk:on")("", ctx);

  // The prompt lists the closed template enum and the confirmation names the chosen value.
  answers = ["followUp", "japanese"];
  await commands.get("autotalk:settings")("", ctx);
  assert.deepEqual(selects, [
    ["AutoTalk delivery mode:", ["followUp", "steer"]],
    ["AutoTalk memo template:", [...MEMO_TEMPLATE_OPTIONS]],
  ]);
  assert.deepEqual(notifications, [
    ["AutoTalk settings saved: interval 10s, followUp, minimum 1 words, japanese memo template.", "info"],
  ]);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
    intervalSec: 10,
    deliveryMode: "followUp",
    confirmBeforeSend: false,
    minWords: 1,
    memoTemplate: "japanese",
  });

  // The template that was chosen is the one the next due memo carries.
  editorText = "memo";
  await dueSend();
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0][0], formatThoughtMemo("memo", "japanese"));
  assert.equal(editorText, "");

  // Cancelling the template prompt saves nothing and keeps the previous template active.
  editorText = "another memo";
  const savedSettings = await readFile(settingsPath, "utf8");
  answers = ["steer", undefined];
  await commands.get("autotalk:settings")("", ctx);
  assert.equal(notifications.length, 1, "a cancelled prompt confirms nothing");
  assert.equal(await readFile(settingsPath, "utf8"), savedSettings);
  assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
  await commands.get("autotalk:off")("", ctx);
  await commands.get("autotalk:on")("", ctx);
  assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
  await dueSend();
  assert.equal(sentMessages.at(-1)[0], formatThoughtMemo("another memo", "japanese"));

  // A second choice of a different template is reported and used in place of the previous one.
  editorText = "third memo";
  answers = ["followUp", "summarise"];
  await commands.get("autotalk:settings")("", ctx);
  assert.equal(
    notifications.at(-1)[0],
    "AutoTalk settings saved: interval 10s, followUp, minimum 1 words, summarise memo template.",
  );
  assert.equal(
    JSON.parse(await readFile(settingsPath, "utf8")).memoTemplate,
    "summarise",
  );
  await dueSend();
  assert.equal(sentMessages.at(-1)[0], formatThoughtMemo("third memo", "summarise"));

  await commands.get("autotalk:off")("", ctx);
});

test("the opt-in send confirmation asks once per tick and sends only on confirm", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsPath = join(home, ".pi", "agent", "extensions", "autotalk", "settings.json");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  });

  const commands = new Map();
  const sentMessages = [];
  const confirmCalls = [];
  const notifications = [];
  const statuses = [];
  let editorText = "memo";
  let answer = false;

  registerAutoTalk({
    on() {},
    registerTool() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (...args) => sentMessages.push(args),
  });

  const ctx = {
    hasUI: true,
    isIdle: () => true,
    ui: {
      getEditorText: () => editorText,
      setEditorText(text) {
        editorText = text;
      },
      setStatus: (_key, status) => statuses.push(status),
      setWidget: recordWidget,
      theme: { fg: (_color, text) => text },
      confirm: async (title, message) => {
        confirmCalls.push([title, message]);
        return answer;
      },
      notify: (...args) => notifications.push(args),
    },
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  await commands.get("autotalk:on")("", ctx);

  // Off by default: the due send runs with no dialog, exactly as before the setting existed.
  t.mock.timers.tick(10_000);
  await settle();
  assert.deepEqual(confirmCalls, []);
  assert.equal(sentMessages.length, 1);
  assert.equal(editorText, "");

  // Opting in persists the setting and leaves the interval and mode in effect.
  await commands.get("autotalk:confirm")("", ctx);
  assert.deepEqual(notifications, [["AutoTalk asks before each memo send.", "info"]]);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
    intervalSec: 10,
    deliveryMode: "followUp",
    confirmBeforeSend: true,
    memoTemplate: "expand",
    minWords: 1,
  });
  assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");

  // Cancel: nothing is sent, the editor keeps the draft and no follow-up is armed.
  // The watcher poll observes the draft first, so the due tick is judged on the idle window.
  editorText = "half typed\nthought";
  answer = false;
  t.mock.timers.tick(250);
  t.mock.timers.tick(9_750);
  await settle();
  assert.deepEqual(confirmCalls, [["Send this AutoTalk memo?", "half typed thought"]]);
  assert.equal(sentMessages.length, 1);
  assert.equal(editorText, "half typed\nthought");

  // The next interval asks again, and confirming runs the unchanged send path.
  answer = true;
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(confirmCalls.length, 2);
  assert.equal(sentMessages.length, 2);
  assert.deepEqual(sentMessages[1], [formatThoughtMemo("half typed\nthought")]);
  assert.equal(editorText, "");

  // The empty-editor continuation is a fixed message, so it is never confirmed.
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(confirmCalls.length, 2);
  assert.deepEqual(sentMessages[2], [formatEmptyPrompt()]);

  await commands.get("autotalk:off")("", ctx);
});

test("a failed /autotalk:confirm save keeps the active send path unchanged", async (t) => {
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
  const notifications = [];
  const sentMessages = [];
  let confirmCalls = 0;
  let editorText = "memo";
  registerAutoTalk({
    on() {},
    registerTool() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (...args) => sentMessages.push(args),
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
      setWidget() {},
      theme: { fg: (_color, text) => text },
      confirm: async () => {
        confirmCalls++;
        return true;
      },
      notify: (...args) => notifications.push(args),
    },
  };

  await commands.get("autotalk:confirm")("", ctx);
  assert.deepEqual(notifications, [
    ["Could not save AutoTalk settings. No changes applied.", "warning"],
  ]);

  await commands.get("autotalk:on")("", ctx);
  t.mock.timers.tick(10_000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(confirmCalls, 0);
  assert.equal(sentMessages.length, 1);
  assert.equal(editorText, "");
  await commands.get("autotalk:off")("", ctx);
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
    registerTool() {},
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
      setWidget: recordWidget,
      theme: { fg: (_color, text) => text },
      input: async () => "15",
      select: async (title) => (title.includes("memo template") ? "summarise" : "steer"),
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
      registerTool() {},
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
        setWidget: recordWidget,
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
  // Every value here is outside the documented contract and must be reported, not rewritten.
  const seededSettings = `{\n  "intervalSec": 3,\n  "deliveryMode": "interrupt",\n  "memoTemplate": 42\n}\n`;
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
      registerTool() {},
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
        setWidget: recordWidget,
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
    // A non-string template is rejected once, naming the field, the value and the fallback.
    assert.match(
      body,
      /memoTemplate: expected "expand", "summarise", "japanese", got 42; using "expand"/,
    );
    assert.equal(
      body.split("\n").filter((line) => line.includes("memoTemplate")).length,
      1,
      "one warning line per rejected field",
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
        registerTool() {},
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
          setWidget: recordWidget,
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
      setWidget: recordWidget,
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
      registerTool() {},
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
  ["autotalk:confirm", "/autotalk:confirm"],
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
        registerTool() {},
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
      registerTool() {},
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
        setWidget: recordWidget,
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

test("/autotalk:pause stops sends and keeps the interval, mode, editor buffer and settings file", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
  const settingsPath = join(settingsDir, "settings.json");
  // Settings that already exist on disk: a pause must leave these bytes untouched.
  const seededSettings = `{\n  "intervalSec": 25,\n  "deliveryMode": "steer"\n}\n`;
  let now = 1_000;
  let editorText = "memo typed before the pause";
  let editorReads = 0;
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const sessionStartHandlers = [];
  const statuses = [];
  const notifications = [];
  const sentMessages = [];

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
      registerTool() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage: (...args) => sentMessages.push(args),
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
        setStatus: (_key, status) => statuses.push(status),
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify: (...args) => notifications.push(args),
      },
    };

    for (const handler of sessionStartHandlers) await handler({}, ctx);
    await commands.get("autotalk:on")("", ctx);
    // The disabled session start renders no footer, then the enabled line reflects the file.
    assert.deepEqual(statuses, [undefined, "AutoTalk on 25s steer"]);
    const tickTimer = timers.find((timer) => timer.delay === 25_000);
    assert.ok(tickTimer);

    editorReads = 0;
    now += 2_001;
    await commands.get("autotalk:pause")("", ctx);

    assert.equal(statuses.at(-1), "AutoTalk paused");
    assert.deepEqual(notifications, []);
    // The timers that were already armed keep running: pause arms and clears nothing.
    assert.deepEqual(clearedTimers, []);
    assert.equal(timers.length, 2);

    tickTimer.callback();
    assert.deepEqual(sentMessages, []);
    // A paused tick returns before reading the editor, so the buffer stays exactly as typed.
    assert.equal(editorReads, 0);
    assert.equal(editorText, "memo typed before the pause");
    // Pause is session-scoped state: the settings file is neither rewritten nor recreated.
    assert.equal(await readFile(settingsPath, "utf8"), seededSettings);
    assert.deepEqual(await readdir(settingsDir), ["settings.json"]);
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

test("/autotalk:resume restarts the timers from a fresh idle window", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  let now = 1_000;
  let editorText = "memo typed before the pause";
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const statuses = [];
  const sentMessages = [];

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
      registerTool() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage: (...args) => sentMessages.push(args),
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => editorText,
        setEditorText(text) {
          editorText = text;
        },
        setStatus: (_key, status) => statuses.push(status),
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify() {},
      },
    };

    await commands.get("autotalk:on")("", ctx);
    const pausedTick = timers.find((timer) => timer.delay === 10_000);
    assert.ok(pausedTick);
    const armedTimers = timers.slice();

    now += 2_001;
    await commands.get("autotalk:pause")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk paused");
    pausedTick.callback();
    assert.deepEqual(sentMessages, []);

    editorText = "memo typed during the pause";
    now += 4_000;
    await commands.get("autotalk:resume")("", ctx);

    // The footer returns to the interval/mode line the pause had replaced.
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    // Resume replaces both timers instead of leaving the paused pair armed.
    assert.deepEqual(clearedTimers.map(({ delay }) => delay), [10_000, 250]);
    for (const timer of clearedTimers) assert.ok(armedTimers.includes(timer));
    const resumedTimers = timers.slice(-2);
    assert.deepEqual(resumedTimers.map(({ delay }) => delay), [250, 10_000]);

    const resumedTick = resumedTimers[1];
    // A tick inside the idle window no longer fires immediately after a resume.
    now += 1_000;
    resumedTick.callback();
    assert.deepEqual(sentMessages, []);

    // The memo queued during the pause leaves once a fresh 2s idle window has elapsed.
    now += 1_001;
    resumedTick.callback();
    // The idle delivery mode survived the pause: an idle host gets the plain one-argument send.
    assert.deepEqual(sentMessages, [[formatThoughtMemo("memo typed during the pause")]]);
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

test("pause and resume report the existing state instead of erroring", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const statuses = [];
  const notifications = [];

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
      registerTool() {},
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
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify: (...args) => notifications.push(args),
      },
    };

    // Resume before AutoTalk was ever started is a no-op, not a throw.
    await commands.get("autotalk:resume")("", ctx);
    assert.deepEqual(notifications, [["AutoTalk is not paused.", "info"]]);
    assert.deepEqual(timers, []);
    assert.deepEqual(statuses, []);

    await commands.get("autotalk:on")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    await commands.get("autotalk:pause")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk paused");

    const afterPause = { timers: timers.length, cleared: clearedTimers.length, statuses: statuses.length };
    await commands.get("autotalk:pause")("", ctx);
    assert.deepEqual(notifications.at(-1), ["AutoTalk is already paused.", "info"]);
    assert.equal(timers.length, afterPause.timers);
    assert.equal(clearedTimers.length, afterPause.cleared);
    assert.equal(statuses.length, afterPause.statuses);
    assert.equal(statuses.at(-1), "AutoTalk paused");

    await commands.get("autotalk:resume")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    const afterResume = { timers: timers.length, statuses: statuses.length };
    await commands.get("autotalk:resume")("", ctx);
    assert.deepEqual(notifications.at(-1), ["AutoTalk is not paused.", "info"]);
    assert.equal(timers.length, afterResume.timers);
    assert.equal(statuses.length, afterResume.statuses);

    // Pause means nothing while AutoTalk is off: say so and change no state.
    await commands.get("autotalk:off")("", ctx);
    const afterOff = { timers: timers.length, statuses: statuses.length };
    await commands.get("autotalk:pause")("", ctx);
    assert.deepEqual(notifications.at(-1), ["AutoTalk is off. Use /autotalk:on to start it.", "info"]);
    assert.equal(timers.length, afterOff.timers);
    assert.equal(statuses.length, afterOff.statuses);
    assert.equal(statuses.at(-1), undefined);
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

test("/autotalk:on clears a pause, reports it, and leaves an already-on run alone", async () => {
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
  const settingsPath = join(settingsDir, "settings.json");
  let now = 1_000;
  let editorText = "memo typed during the pause";
  const timers = [];
  const clearedTimers = [];
  const commands = new Map();
  const sessionStartHandlers = [];
  const statuses = [];
  const notifications = [];
  const sentMessages = [];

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
      registerTool() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage: (...args) => sentMessages.push(args),
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => editorText,
        setEditorText(text) {
          editorText = text;
        },
        setStatus: (_key, status) => statuses.push(status),
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify: (...args) => notifications.push(args),
      },
    };

    for (const handler of sessionStartHandlers) await handler({}, ctx);
    await commands.get("autotalk:on")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    assert.deepEqual(notifications, []);

    await commands.get("autotalk:pause")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk paused");
    const pausedTickTimer = timers.find((timer) => timer.delay === 10_000);
    assert.ok(pausedTickTimer);

    // A paused tick returns early, so the memo typed before the pause is neither sent nor cleared.
    now += 2_001;
    pausedTickTimer.callback();
    assert.deepEqual(sentMessages, []);
    assert.equal(editorText, "memo typed during the pause");

    const beforeOn = { timers: timers.length, statuses: statuses.length };
    await commands.get("autotalk:on")("", ctx);

    // The pause was cleared, so the footer is the normal on line again and the notice says why.
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");
    assert.deepEqual(notifications.at(-1), ["AutoTalk is on. The pause is cleared.", "info"]);
    assert.equal(notifications.length, 1);
    // A fresh idle window is armed, so the memo waits the documented 2 seconds before sending.
    assert.ok(timers.length > beforeOn.timers);
    assert.equal(clearedTimers.length, beforeOn.timers);
    const resumedTickTimer = timers.at(-1);
    assert.equal(resumedTickTimer.delay, 10_000);

    now += 2_001;
    resumedTickTimer.callback();
    assert.deepEqual(sentMessages, [[formatThoughtMemo("memo typed during the pause")]]);
    assert.equal(editorText, "");

    // A second /autotalk:on is a state line, not a silent restart of the timers.
    const afterOn = {
      timers: timers.length,
      cleared: clearedTimers.length,
      statuses: statuses.length,
    };
    await commands.get("autotalk:on")("", ctx);
    assert.deepEqual(notifications.at(-1), ["AutoTalk is already on.", "info"]);
    assert.equal(timers.length, afterOn.timers);
    assert.equal(clearedTimers.length, afterOn.cleared);
    assert.equal(statuses.length, afterOn.statuses);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");

    // The pause and the enabled state are session-scoped: no command here touched the settings file.
    await assert.rejects(readFile(settingsPath, "utf8"), { code: "ENOENT" });
    await assert.rejects(readdir(settingsDir), { code: "ENOENT" });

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

test("pause does not survive /autotalk:off or a new session", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const timers = [];
  const commands = new Map();
  const sessionStartHandlers = [];
  const sessionShutdownHandlers = [];
  const statuses = [];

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
        if (event === "session_shutdown") sessionShutdownHandlers.push(handler);
      },
      registerTool() {},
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
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify() {},
      },
    };

    for (const handler of sessionStartHandlers) await handler({}, ctx);
    await commands.get("autotalk:on")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");

    await commands.get("autotalk:pause")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk paused");
    // Off clears the pause together with the timers, so the next on is an unpaused start.
    await commands.get("autotalk:off")("", ctx);
    assert.equal(statuses.at(-1), undefined);
    await commands.get("autotalk:on")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");

    // Shutdown and the following session start both begin unpaused as well.
    await commands.get("autotalk:pause")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk paused");
    for (const handler of sessionShutdownHandlers) await handler({}, ctx);
    for (const handler of sessionStartHandlers) await handler({}, ctx);
    assert.equal(statuses.at(-1), undefined);
    await commands.get("autotalk:on")("", ctx);
    assert.equal(statuses.at(-1), "AutoTalk on 10s followUp");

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

test("a memo below minWords is skipped and the empty continuation is not gated", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  });

  // A persisted threshold of 2 words, as a user who raised the setting would have.
  await mkdir(settingsDir, { recursive: true });
  await writeFile(
    join(settingsDir, "settings.json"),
    JSON.stringify({ intervalSec: 10, deliveryMode: "followUp", confirmBeforeSend: false, minWords: 2 }),
    "utf8",
  );

  const events = {};
  const commands = new Map();
  const sentMessages = [];
  const editorWrites = [];
  let editorText = "one";

  registerAutoTalk({
    on(event, handler) {
      events[event] = handler;
    },
    registerTool() {},
    registerCommand(name, options) {
      commands.set(name, options.handler);
    },
    sendUserMessage: (text) => sentMessages.push(text),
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
      setWidget() {},
      theme: { fg: (_color, text) => text },
      notify() {},
    },
  };
  const tick = () => t.mock.timers.tick(10_000);

  await events.session_start({}, ctx);
  await commands.get("autotalk:on")("", ctx);

  // Below the threshold: nothing is sent, the fragment stays and no follow-up is armed.
  tick();
  tick();
  assert.deepEqual(sentMessages, []);
  assert.deepEqual(editorWrites, []);
  assert.equal(editorText, "one");

  // At the threshold: the unchanged send path, including the editor clear.
  editorText = "one two";
  t.mock.timers.tick(250);
  tick();
  assert.deepEqual(sentMessages, [formatThoughtMemo("one two")]);
  assert.deepEqual(editorWrites, [""]);

  // The empty-editor continuation has no memo text, so minWords never gates it.
  tick();
  assert.deepEqual(sentMessages, [formatThoughtMemo("one two"), formatEmptyPrompt()]);

  await commands.get("autotalk:off")("", ctx);
});

test("/autotalk:settings rejects an out-of-range minimum without saving it", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_000 });
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const settingsPath = join(home, ".pi", "agent", "extensions", "autotalk", "settings.json");
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(async () => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    await rm(home, { recursive: true, force: true });
  });

  const commands = new Map();
  const notifications = [];
  const prompts = [];
  const inputs = ["15", "0"];

  registerAutoTalk({
    on() {},
    registerTool() {},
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
      setStatus() {},
      setWidget() {},
      theme: { fg: (_color, text) => text },
      input: async (title, initial) => {
        prompts.push([title, initial]);
        return inputs.shift();
      },
      select: async () => "followUp",
      notify: (...args) => notifications.push(args),
    },
  };

  await commands.get("autotalk:settings")("", ctx);

  assert.deepEqual(prompts, [
    ["AutoTalk interval seconds (5-120):", "10"],
    ["AutoTalk minimum words (1-50):", "1"],
  ]);
  assert.deepEqual(notifications, [
    ["Minimum words must be an integer from 1 to 50.", "warning"],
  ]);
  // Nothing was persisted, so the default threshold is still in effect.
  await assert.rejects(readFile(settingsPath, "utf8"), { code: "ENOENT" });
});

for (const [label, cancelAt, expectedPrompts] of [
  ["interval", "interval", ["interval"]],
  ["delivery-mode", "mode", ["interval", "mode"]],
  ["minimum-words", "minWords", ["interval", "mode", "minWords"]],
  ["memo-template", "memoTemplate", ["interval", "mode", "minWords", "memoTemplate"]],
]) {
  test(`cancelling the ${label} prompt of /autotalk:settings saves nothing and keeps timers and footer`, async () => {
    const originalNow = Date.now;
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalHome = process.env.HOME;
    const originalUserProfile = process.env.USERPROFILE;
    const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
    const settingsDir = join(home, ".pi", "agent", "extensions", "autotalk");
    const settingsPath = join(settingsDir, "settings.json");
    const seededSettings = `{\n  "intervalSec": 20,\n  "deliveryMode": "steer"\n}\n`;
    const timers = [];
    const clearedTimers = [];
    const commands = new Map();
    const sessionStartHandlers = [];
    const notifications = [];
    const statuses = [];
    const editorWrites = [];
    const asked = [];

    await mkdir(settingsDir, { recursive: true });
    await writeFile(settingsPath, seededSettings, "utf8");
    Date.now = () => 1_000;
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
        registerTool() {},
        registerCommand(name, options) {
          commands.set(name, options.handler);
        },
        sendUserMessage() {},
      });

      const answer = (step, value) => {
        asked.push(step);
        return step === cancelAt ? undefined : value;
      };
      const ctx = {
        hasUI: true,
        isIdle: () => true,
        ui: {
          getEditorText: () => "",
          setEditorText: (...args) => editorWrites.push(args),
          setStatus: (_key, status) => statuses.push(status),
          setWidget: recordWidget,
          theme: { fg: (_color, text) => text },
          input: async (prompt) =>
            prompt.includes("interval") ? answer("interval", "45") : answer("minWords", "7"),
          select: async (title) =>
            title.includes("memo template") ? answer("memoTemplate", "japanese") : answer("mode", "followUp"),
          notify: (...args) => notifications.push(args),
        },
      };

      for (const handler of sessionStartHandlers) await handler({}, ctx);
      await commands.get("autotalk:on")("", ctx);
      const activeDelays = timers.map(({ delay }) => delay);
      assert.deepEqual(activeDelays, [250, 20_000]);
      const notificationsBefore = notifications.length;
      const statusesBefore = statuses.length;

      // Resolves without throwing.
      await commands.get("autotalk:settings")("", ctx);

      assert.deepEqual(asked, expectedPrompts);
      assert.equal(notifications.length, notificationsBefore);
      assert.deepEqual(editorWrites, []);
      assert.deepEqual(timers.map(({ delay }) => delay), activeDelays);
      assert.deepEqual(clearedTimers, []);
      assert.equal(statuses.length, statusesBefore);
      assert.equal(statuses.at(-1), "AutoTalk on 20s steer");
      assert.equal(await readFile(settingsPath, "utf8"), seededSettings);
      assert.deepEqual(await readdir(settingsDir), ["settings.json"]);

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

test("one editor widget mirrors the footer and is cleared at every off and session boundary", async () => {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  const home = await mkdtemp(join(tmpdir(), "pi-autotalk-home-"));
  const commands = new Map();
  const sessionStartHandlers = [];
  const sessionShutdownHandlers = [];
  const statuses = [];
  let editorText = "memo typed while AutoTalk is on";

  globalThis.setInterval = (callback, delay) => ({ callback, delay });
  globalThis.clearInterval = () => {};
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  widgetWrites.length = 0;

  try {
    registerAutoTalk({
      on(event, handler) {
        if (event === "session_start") sessionStartHandlers.push(handler);
        if (event === "session_shutdown") sessionShutdownHandlers.push(handler);
      },
      registerTool() {},
      registerCommand(name, options) {
        commands.set(name, options.handler);
      },
      sendUserMessage() {},
    });

    const ctx = {
      hasUI: true,
      isIdle: () => true,
      ui: {
        getEditorText: () => editorText,
        setEditorText(text) {
          editorText = text;
        },
        setStatus: (_key, status) => statuses.push(status),
        setWidget: recordWidget,
        theme: { fg: (_color, text) => text },
        notify() {},
      },
    };

    const lastWidget = () => widgetWrites.at(-1);
    const onLine = "AutoTalk on 10s followUp";

    // A session start is a fresh, off extension: nothing may survive from the previous session.
    for (const handler of sessionStartHandlers) await handler({ reason: "startup" }, ctx);
    assert.deepEqual(lastWidget(), ["autotalk", undefined]);
    assert.deepEqual(statuses, [undefined]);

    await commands.get("autotalk:on")("", ctx);
    assert.deepEqual(lastWidget(), ["autotalk", [onLine]]);
    // The two surfaces carry the identical line, so neither disagrees with the other.
    assert.equal(statuses.at(-1), onLine);
    assert.deepEqual(widgetWrites.at(-1)[1], [statuses.at(-1)]);

    await commands.get("autotalk:pause")("", ctx);
    assert.deepEqual(lastWidget(), ["autotalk", ["AutoTalk paused"]]);
    assert.equal(statuses.at(-1), "AutoTalk paused");
    assert.deepEqual(widgetWrites.at(-1)[1], [statuses.at(-1)]);

    await commands.get("autotalk:resume")("", ctx);
    assert.deepEqual(lastWidget(), ["autotalk", [onLine]]);
    assert.equal(statuses.at(-1), onLine);

    await commands.get("autotalk:off")("", ctx);
    assert.deepEqual(lastWidget(), ["autotalk", undefined]);
    assert.equal(statuses.at(-1), undefined);

    // A new session clears the widget of the session before it, and the session end clears too.
    for (const handler of sessionStartHandlers) await handler({ reason: "new" }, ctx);
    assert.deepEqual(lastWidget(), ["autotalk", undefined]);
    for (const handler of sessionShutdownHandlers) await handler({ reason: "quit" }, ctx);
    assert.deepEqual(lastWidget(), ["autotalk", undefined]);

    // Exactly one widget key across every write, and no editor text ever reaches the widget.
    assert.deepEqual(new Set(widgetWrites.map(([key]) => key)), new Set(["autotalk"]));
    for (const [, lines] of widgetWrites) {
      if (lines === undefined) continue;
      assert.ok(Array.isArray(lines));
      assert.equal(lines.length, 1);
      for (const line of lines) assert.ok(!line.includes("memo typed"));
    }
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
