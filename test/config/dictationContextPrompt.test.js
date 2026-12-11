const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseScreenBrief,
  appendDictationContextSuffix,
  buildDictationContextLines,
} = require("../../src/config/prompts/dictationContext.ts");

test("parses JSON briefs, fenced or not", () => {
  const brief = parseScreenBrief(
    '```json\n{"activity":"Replying to Mira in Telegram","terms":["Mira","deploy.yml","Mira"]}\n```'
  );
  assert.equal(brief.activity, "Replying to Mira in Telegram");
  assert.deepEqual(brief.terms, ["Mira", "deploy.yml"]);
});

test("falls back to the first line of prose and to null when empty", () => {
  assert.deepEqual(parseScreenBrief("Editing a README\nmore"), {
    activity: "Editing a README",
    terms: [],
  });
  assert.equal(parseScreenBrief(""), null);
  assert.equal(parseScreenBrief('{"activity":"","terms":[]}'), null);
});

test("no context leaves the prompt untouched", () => {
  assert.equal(appendDictationContextSuffix("BASE", null), "BASE");
  assert.equal(appendDictationContextSuffix("BASE", {}), "BASE");
});

test("context lines name the target, the brief, switches and recent dictations", () => {
  const lines = buildDictationContextLines({
    target: { app: "ChatGPT", title: "New chat" },
    brief: { activity: "Writing to an AI chat", terms: ["useAudioRecording"] },
    previousBrief: {
      app: "Telegram",
      title: "Mira",
      activity: "A chat with Mira",
      terms: ["Mira"],
    },
    switches: [
      { app: "Telegram", title: "Mira", agoMs: 65_000 },
      { app: "ChatGPT", title: "New chat", agoMs: 5_000, current: true },
    ],
    recentDictations: [{ text: "hello there", app: "Telegram", agoMs: 120_000 }],
  });
  assert.match(lines, /Pasting into: ChatGPT — "New chat"/);
  assert.match(lines, /Terms on screen \(exact spelling\): useAudioRecording/);
  assert.match(lines, /Previously focused window: Telegram — "Mira"/);
  assert.match(lines, /- 1 min ago: Telegram — "Mira"/);
  assert.match(lines, /\(current window\)/);
  assert.match(lines, /- 2 min ago in Telegram: "hello there"/);
  const prompt = appendDictationContextSuffix("BASE", { brief: { activity: "x", terms: [] } });
  assert.ok(prompt.startsWith("BASE\n"));
  assert.match(prompt, /<context>\nScreen when dictation started: x\n<\/context>$/);
});

test("keeps the visible text the user is reading, capped, and passes it to cleanup", () => {
  const brief = parseScreenBrief(
    JSON.stringify({ activity: "Replying in a chat", terms: [], text: "B. 松手时补截一张\n  做 B" })
  );
  assert.equal(brief.text, "B. 松手时补截一张 做 B");
  const long = parseScreenBrief(
    JSON.stringify({ activity: "", terms: [], text: "字".repeat(2000) })
  );
  assert.ok(long.text.length <= 800);
  assert.equal(parseScreenBrief('{"activity":"x","terms":[],"text":""}').text, undefined);

  const prompt = appendDictationContextSuffix("BASE", {
    brief,
    previousBrief: { app: "Mail", title: "Re", activity: "", terms: [], text: "see you at 3" },
  });
  assert.match(prompt, /Text on screen \(verbatim\): B\. 松手时补截一张 做 B/);
  assert.match(prompt, /Text in it \(verbatim\): see you at 3/);
  assert.match(prompt, /homophones/);
});
