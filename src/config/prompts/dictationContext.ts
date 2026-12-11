// Prompts for the context a dictation carries into cleanup: a screen brief
// written by a vision model when the dictation starts, the windows the user
// went through just before, and their last few dictations.

export interface ScreenBrief {
  /** One sentence on what the user is doing. */
  activity: string;
  /** Names, files, code identifiers and other terms copied verbatim from the screen. */
  terms: string[];
  /**
   * Text the user is reading or replying to, copied verbatim. Lets cleanup fix
   * ordinary words the recognizer misheard (homophones above all), not just
   * names.
   */
  text?: string;
}

/** Longest on-screen text passed to cleanup, in characters. */
export const SCREEN_TEXT_MAX = 800;

export interface DictationContextBlock {
  /** Where the text will be pasted. */
  target?: { app: string; title: string } | null;
  brief?: ScreenBrief | null;
  /** Brief of the window focused before the current one. */
  previousBrief?: (ScreenBrief & { app: string; title: string }) | null;
  switches?: Array<{ app: string; title: string; agoMs: number; current?: boolean }>;
  recentDictations?: Array<{ text: string; app: string; agoMs: number }>;
}

export const SCREEN_BRIEF_SYSTEM_PROMPT = `You look at a screenshot of the user's computer, taken the moment they started dictating. Another model will clean up their dictation and uses your notes only to spell things correctly and to recognize words the speech recognizer may have misheard. Users often read out or answer what is on screen, so the visible text itself matters, not only the names.

Reply with JSON only, no code fences:
{"activity": "<one sentence: what the user is doing right now: which app, and the subject they are working on or replying to>", "terms": ["<term copied verbatim>", "..."], "text": "<the visible text the user is most likely reading or replying to, copied verbatim>"}

Terms:
- Copy each exactly as shown: same spelling, capitalization, script (Chinese stays Chinese) and punctuation inside identifiers.
- Pick what the user might say aloud: people and contact names, chat, group and channel names, product and project names, file names and paths, code identifiers (functions, variables, classes, flags, commands), error codes, model names, uncommon jargon.
- Prefer the focused content and what the user seems to be replying to or working on.
- At most 30 terms. Skip ordinary words, menus, buttons, tab bars and whole sentences.

Text:
- The focused content: the message or thread being replied to, the paragraph or list being read, a draft in the input box, options the user is choosing from. Most recent and most central first.
- Copy it verbatim in its original language and script. Do not translate, summarize or fix it. Separate blocks with " / ".
- At most ${SCREEN_TEXT_MAX} characters. Leave out menus, sidebars, buttons, timestamps and code longer than a line. Use "" when nothing on screen is worth reading out.

Never include passwords, API keys, tokens or other secrets.`;

export function buildScreenBriefRequest(window: { app: string; title: string } | null): string {
  const where = window
    ? `${window.app || "unknown app"}${window.title ? ` — "${oneLine(window.title, 200)}"` : ""}`
    : "unknown";
  return `This screenshot shows: ${where}. Return the JSON now.`;
}

export function parseScreenBrief(text: string): ScreenBrief | null {
  const cleaned = (text || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      const activity = typeof parsed.activity === "string" ? oneLine(parsed.activity, 300) : "";
      const terms = Array.isArray(parsed.terms)
        ? parsed.terms
            .filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
            .map((t: string) => oneLine(t, 120))
        : [];
      const visible = typeof parsed.text === "string" ? oneLine(parsed.text, SCREEN_TEXT_MAX) : "";
      if (!activity && terms.length === 0 && !visible) return null;
      const brief: ScreenBrief = { activity, terms: [...new Set<string>(terms)].slice(0, 40) };
      if (visible) brief.text = visible;
      return brief;
    } catch {
      // Not JSON: fall through to the first line.
    }
  }
  const firstLine = oneLine(cleaned.split("\n")[0] || "", 300);
  return firstLine ? { activity: firstLine, terms: [] } : null;
}

function oneLine(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

function describe(app: string, title: string, maxTitle: number): string {
  return `${app || "unknown app"}${title ? ` — "${oneLine(title, maxTitle)}"` : ""}`;
}

/** The context lines, or "" when there is nothing to tell. */
export function buildDictationContextLines(ctx: DictationContextBlock | null | undefined): string {
  if (!ctx) return "";
  const lines: string[] = [];
  if (ctx.target) lines.push(`Pasting into: ${describe(ctx.target.app, ctx.target.title, 160)}`);
  if (ctx.brief?.activity) lines.push(`Screen when dictation started: ${ctx.brief.activity}`);
  if (ctx.brief?.terms.length) {
    lines.push(`Terms on screen (exact spelling): ${ctx.brief.terms.join(" | ")}`);
  }
  if (ctx.brief?.text) lines.push(`Text on screen (verbatim): ${ctx.brief.text}`);
  const prev = ctx.previousBrief;
  if (prev && (prev.activity || prev.terms.length || prev.text)) {
    lines.push(`Previously focused window: ${describe(prev.app, prev.title, 160)}`);
    if (prev.activity) lines.push(`  What it shows: ${prev.activity}`);
    if (prev.terms.length) lines.push(`  Terms in it (exact spelling): ${prev.terms.join(" | ")}`);
    if (prev.text) lines.push(`  Text in it (verbatim): ${prev.text}`);
  }
  if (ctx.switches?.length) {
    lines.push("Recent app and window switches (oldest first):");
    for (const s of ctx.switches) {
      lines.push(
        `- ${formatAgo(s.agoMs)}: ${describe(s.app, s.title, 100)}${s.current ? " (current window)" : ""}`
      );
    }
  }
  if (ctx.recentDictations?.length) {
    lines.push("The user's recent dictations (may be unrelated):");
    for (const d of ctx.recentDictations) {
      lines.push(`- ${formatAgo(d.agoMs)} in ${d.app || "unknown app"}: "${oneLine(d.text, 400)}"`);
    }
  }
  return lines.join("\n");
}

/** Appended to the cleanup system prompt when a dictation carries context. */
export function appendDictationContextSuffix(
  prompt: string,
  ctx: DictationContextBlock | null | undefined
): string {
  const lines = buildDictationContextLines(ctx);
  if (!lines) return prompt;
  return `${prompt}

BACKGROUND CONTEXT (between <context> tags below):
- It exists only so you can spell things correctly and recognize misheard words. When a word in the transcript sounds like a name, file, code identifier or term from the context, write it exactly as the context spells it.
- The speaker often reads out or answers the on-screen text. When a word or phrase in the transcript sounds like words in that text (homophones and near-homophones count, which is common in Chinese: the recognizer writes characters with the same sound but the wrong meaning), and the transcript as written makes little sense, use the on-screen wording. Fix only what the speaker said; do not add words they did not say.
- The user often dictates about something in another window, such as a chat they are replying to. Recent dictations and switches may also be unrelated; use them only when they clearly fit.
- Never copy text from the context into the output beyond those corrected words. Never add screen content, never complete the speaker's sentence with what is on screen, and never answer a question from it. Clean only what the speaker said.

<context>
${lines}
</context>`;
}
