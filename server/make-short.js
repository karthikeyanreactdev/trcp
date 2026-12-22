// "Create Short" from the Ask AI chat's plan, as one job: the AI picks the moments (draftShort),
// then one video per chosen shape (renderShort). Each finished video is kept in the project's
// renders with what it was made from (made), for the project's Shorts tab.
// The kinds of Short:
//   speaker:   one speaker's strongest moments (their Signals as lines, the AI adds more of theirs)
//   summary:   the whole session's key points, in order, as a highlight reel
//   signals:   the chosen Signals play as lines (all when none are named); the AI fills the rest
//   topic:     the key points about one topic, wherever it comes up
//   chapter:   one stretch of the session (from–to), summarised; the AI only sees that stretch
//   narrative: the session told as a story (the question, the tension, the turn, the answer)
//   insights:  (older plans) the boldest statements, no Signals
// Which Signals a Short uses is applied in memory for its own run only: the project's Signals
// (their on/off ticks) are never changed, so a stopped or interrupted run leaves nothing behind.
import { draftShort, renderShort, ASPECTS } from "./signals1.js";

// each kind → draftShort's mode
export const MAKE_KINDS = { speaker: "insights", summary: "summary", signals: "insights", topic: "summary", chapter: "summary", narrative: "summary", insights: "insights" };
const secs = (t) => {
  if (Number.isFinite(Number(t)) && String(t).trim() !== "") return Number(t);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(String(t || "").trim());
  return m ? +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : NaN;
};
const sameName = (a, b) => {
  const n = (x) => String(x || "").toLowerCase().split(",")[0].replace(/[^a-z\u0080-\uffff ]/g, "").trim();
  return n(a) && n(b) && (n(a) === n(b) || n(a).includes(n(b)) || n(b).includes(n(a)));
};
const ENGINES = { claude: "claude-cli", grok: "grok-cli" };

// the Signals as the chat numbers them: S1, S2… over the quotes that have text, in project order
// the parts of the style's broadcast graphics a plan can switch on
export const GRAPHICS = ["opener", "closer", "headline", "ticker"];
export const signalList = (p) => (p.short?.quotes || []).filter((q) => q.text);

export function tidyPlan(body = {}) {
  const kind = MAKE_KINDS[body.kind] ? body.kind : "signals";
  const from = secs(body.from), to = secs(body.to);
  const seconds = Math.max(15, Math.min(180, Math.round(Number(body.seconds) || 45)));
  const aspects = [...new Set((Array.isArray(body.aspects) ? body.aspects : [body.aspects]).filter((a) => ASPECTS[a]))].slice(0, 4);
  return {
    kind,
    seconds,
    aspects: aspects.length ? aspects : ["9:16"],
    focus: String(body.focus || "").trim().slice(0, 500),
    title: String(body.title || "").trim().slice(0, 90),
    signals: (Array.isArray(body.signals) ? body.signals : []).map(String).slice(0, 40),
    speaker: String(body.speaker || "").trim().slice(0, 120),
    topic: String(body.topic || "").trim().slice(0, 200),
    from: Number.isFinite(from) && from >= 0 ? from : null,
    to: Number.isFinite(to) && to > 0 ? to : null,
    provider: ENGINES[body.provider] ? body.provider : "claude",
    // the name strap (who is speaking) on or off, and which broadcast graphics the Short gets
    strap: body.strap !== false,
    graphics: Array.isArray(body.graphics) ? GRAPHICS.filter((g) => body.graphics.includes(g)) : ["opener", "closer"],
  };
}

export async function makeShort(store, inStep, id, body, update) {
  const plan = tidyPlan(body);
  const p0 = store.load(id);
  const all = signalList(p0);
  // "S3" (as the chat numbers them) or a Signal's own id
  const named = new Set(plan.signals.map((s) => (/^S\d+$/i.test(s) ? all[+s.slice(1) - 1]?.id : s)).filter(Boolean));
  if (plan.kind === "speaker" && !plan.speaker) throw new Error("Say which speaker the Short is about.");
  if (plan.kind === "topic" && !plan.topic) throw new Error("Say which topic the Short is about.");
  if (plan.kind === "chapter" && !(plan.from != null && plan.to > plan.from + 20)) throw new Error("Give the chapter's start and end (at least 20 seconds apart).");
  // the Signals that play as lines: the chosen ones (signals), the speaker's own (speaker), none (the rest)
  const use =
    plan.kind === "signals" ? (named.size ? named : new Set(all.map((q) => q.id)))
    : plan.kind === "speaker" ? new Set(all.filter((q) => sameName(q.speaker, plan.speaker) && (!named.size || named.has(q.id))).map((q) => q.id))
    : new Set();
  // what the editor is told, by kind (with the user's own focus after it)
  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  const brief = {
    speaker: `Only moments where ${plan.speaker} is speaking: their strongest, most distinctive points. Leave out everyone else.`,
    topic: `Only the topic "${plan.topic}": the key points about it, wherever it comes up in the session.`,
    chapter: `This is one chapter of the session (${clock(plan.from ?? 0)}–${clock(plan.to ?? 0)}): summarise what happens in it.`,
    narrative: "Tell the session as one story: the question or problem it opens with, the tension or disagreement, the turn, and where it lands. Pick the moments that carry that arc, in order.",
    summary: "The whole session's key points, in order.",
  }[plan.kind];
  const focus = [brief, plan.focus].filter(Boolean).join(" ");
  // this Short's Signals, on top of the project's (never saved)
  const withUse = (short) => ({ ...short, quotes: (short?.quotes || []).map((q) => ({ ...q, off: !use.has(q.id) })) });
  const part = (from, to, tag = "") => (u) => update({ ...u, ...(u.step ? { step: tag + u.step } : {}), ...(Number.isFinite(u.progress) ? { progress: from + (to - from) * u.progress } : {}) });

  const made = [];
  {
    const STEP = { speaker: `Picking ${plan.speaker}'s moments`, summary: "Picking the key moments", signals: "Building around the Signals", topic: `Picking the moments about ${plan.topic}`, chapter: "Summarising the chapter", narrative: "Finding the story", insights: "Picking the boldest statements" };
    update({ step: STEP[plan.kind], progress: 0.02 });
    if (use.size) update({ log: `Signals as lines: ${use.size} of ${all.length}.` });
    const loaded = await inStep(store.load(id), update);
    const ready = { ...loaded, short: withUse(loaded.short) };
    // a chapter: the AI sees only that stretch (a topic made for this run only, never saved)
    const range = plan.kind === "chapter" ? { id: "_chapter", title: plan.title || "Chapter", about: "the chosen stretch of the session", start: plan.from, end: plan.to } : null;
    const input = range ? { ...ready, topics: [...(ready.topics || []), range] } : ready;
    const drafted = await draftShort(input, { engine: ENGINES[plan.provider], seconds: plan.seconds, focus, mode: MAKE_KINDS[plan.kind], topicIds: range ? [range.id] : [] }, part(0.02, 0.3));
    if (range) drafted.topics = null; // keep the project's own topics
    const title = plan.title || drafted.title;
    // the plan is saved with the project's own Signals as they were
    store.setShort(id, { ...drafted, quotes: store.load(id).short?.quotes || [], title, look: { ...drafted.look, aspect: plan.aspects[0], makeAspects: plan.aspects } });
    for (const [i, aspect] of plan.aspects.entries()) {
      const q = store.load(id);
      // this Short's name strap and graphics, for its own run only
      const parts = { ...q.short.look.parts, ...Object.fromEntries(GRAPHICS.map((g) => [g, plan.graphics.includes(g)])) };
      const one = { ...q, short: { ...withUse(q.short), look: { ...q.short.look, aspect, strap: plan.strap, parts } } };
      const share = 0.7 / plan.aspects.length;
      const tag = plan.aspects.length > 1 ? `${aspect} (${i + 1} of ${plan.aspects.length}): ` : "";
      update({ step: `${tag}Making the video`, log: `Making the ${aspect} video${plan.aspects.length > 1 ? ` (${i + 1} of ${plan.aspects.length})` : ""}` });
      const r = await renderShort(one, store.dirOf(id), part(0.3 + share * i, 0.3 + share * (i + 1), tag), { ai: { engine: ENGINES[plan.provider] }, review: true });
      store.addRender(id, { ...r, title, made: { kind: plan.kind, seconds: plan.seconds, focus: plan.focus, speaker: plan.speaker, topic: plan.topic, from: plan.from, to: plan.to, aspects: plan.aspects, strap: plan.strap, graphics: plan.graphics, signals: use.size, by: plan.provider, at: new Date().toISOString() } });
      made.push(r.id);
    }
  }
  update({ step: "Done", progress: 1 });
  return { renders: made };
}
