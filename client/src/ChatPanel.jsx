// The AI chat docked on the right of a project: questions about this session, answered by an AI
// CLI on this computer (Claude Code or Grok, with the model picked) from the session's transcript, speakers and Signals
// (server/project-chat.js). Answers stream in as they are written; a time like [12:31] in an
// answer is a button that plays the video there. The chat is kept by the page (closing the panel
// keeps it), and is gone when the page is left.
import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { api } from "./api.js";

const SUGGEST = [
  "Summarise this session in 5 points",
  "What did each speaker argue? One line each",
  "The best moments for a Short, with times",
  "Numbers and facts mentioned, with times",
];

// The AIs the chat can use (server/project-chat.js): [{ id, label, installed, models: [{ id, name, note }] }].
// A choice is "provider:model", e.g. "claude:sonnet" or "grok:" (Grok's own default).
let providersCache = null;
const FALLBACK = [{ id: "claude", label: "Claude", installed: true, models: [{ id: "", name: "Default", note: "" }] }];
const split = (pick) => {
  const k = String(pick || "claude:").indexOf(":");
  return k < 0 ? ["claude", ""] : [pick.slice(0, k), pick.slice(k + 1)];
};
function pickName(providers, pick) {
  const [pv, m] = split(pick);
  const p = providers.find((x) => x.id === pv);
  const model = p?.models.find((x) => x.id === m);
  return `${p?.label || pv} · ${model?.name || m || "Default"}`;
}

const toSec = (t) => t.split(":").reduce((a, b) => a * 60 + +b, 0);
const TIME = /\[(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*[-–]\s*(\d{1,2}:\d{2}(?::\d{2})?))?\]/g;

// **bold** and [m:ss] (or [m:ss–m:ss]) inside one line of an answer
function inline(text, onSeek, key) {
  const out = [];
  let k = 0;
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      out.push(<b key={`${key}-${k++}`}>{part.slice(2, -2)}</b>);
      continue;
    }
    let from = 0;
    for (const m of part.matchAll(TIME)) {
      out.push(part.slice(from, m.index));
      const times = [m[1], m[2]].filter(Boolean);
      out.push(
        <span key={`${key}-${k++}`} className="qchattimes">
          {times.map((t, i) => (
            <button key={i} type="button" className="qchattime" onClick={() => onSeek(toSec(t))} title={`Play from ${t}`}>
              <Icon name="play" size={10} /> {t}
            </button>
          ))}
        </span>,
      );
      from = m.index + m[0].length;
    }
    out.push(part.slice(from));
  }
  return out;
}

// paragraphs and "- " bullets
function Answer({ text, onSeek }) {
  const blocks = [];
  let list = null;
  text.split("\n").forEach((line, i) => {
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) blocks.push((list = { ul: [] }));
      list.ul.push(inline(bullet[1], onSeek, i));
    } else if (line.trim()) {
      list = null;
      blocks.push({ p: inline(line.replace(/^#+\s*/, ""), onSeek, i) });
    } else list = null;
  });
  return blocks.map((b, i) => (b.ul ? <ul key={i}>{b.ul.map((x, j) => <li key={j}>{x}</li>)}</ul> : <p key={i}>{b.p}</p>));
}

export default function ChatPanel({ projectId, src, title, onSeek, onClose, chat, model: pick }) {
  const own = useState([]);
  const ownModel = useState("claude:");
  const [model, setModel] = pick || ownModel;
  const [providers, setProviders] = useState(providersCache || FALLBACK);
  useEffect(() => {
    if (providersCache) return;
    api.get("/api/ai-chat/providers").then((x) => x?.providers?.length && setProviders((providersCache = x.providers))).catch(() => {});
  }, []);
  const [msgs, setMsgs] = chat || own; // { role, text, error? }
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const stopper = useRef(null);
  const list = useRef(null);
  const box = useRef(null);
  const stuck = useRef(true); // keep the newest words in view unless the reader scrolled up

  useEffect(() => () => stopper.current?.abort(), []);
  useEffect(() => {
    const el = list.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  async function ask(text) {
    const q = text.trim();
    if (!q || busy) return;
    const history = [...msgs.filter((m) => !m.error), { role: "user", text: q }];
    setMsgs([...msgs, { role: "user", text: q }, { role: "assistant", text: "", model }]);
    setDraft("");
    setBusy(true);
    stuck.current = true;
    const ctl = new AbortController();
    stopper.current = ctl;
    const put = (fn) => setMsgs((all) => all.map((m, i) => (i === all.length - 1 ? fn(m) : m)));
    try {
      const r = await fetch(`/api/signals1/${projectId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history.map(({ role, text }) => ({ role, text })), src, provider: split(model)[0], model: split(model)[1] }),
        signal: ctl.signal,
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(r.status === 401 ? "Sign in again to use the chat." : e.error || `The chat answered ${r.status}.`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const piece = dec.decode(value, { stream: true });
        put((m) => ({ ...m, text: m.text + piece }));
      }
      put((m) => (m.text.trim() ? m : { ...m, text: "No answer came back. Try again.", error: true }));
    } catch (e) {
      if (e.name === "AbortError") put((m) => ({ ...m, text: m.text ? `${m.text}\n\n(stopped)` : "Stopped.", stopped: true, error: !m.text }));
      else put((m) => ({ ...m, text: m.text ? `${m.text}\n\n${e.message}` : e.message, error: true }));
    } finally {
      setBusy(false);
      stopper.current = null;
      box.current?.focus();
    }
  }

  return (
    <aside className="qchat" aria-label="AI chat">
      <header className="qchathead">
        <span className="qchatmark" aria-hidden="true"><Icon name="chat" size={16} /></span>
        <span className="qchattitle">
          <b>Ask AI</b>
          <small>About this session</small>
        </span>
        <label className="qchatmodel" title="The AI and model that answer">
          <span className="sr-only">AI and model</span>
          <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="AI and model">
            {providers.map((pv) => (
              <optgroup key={pv.id} label={pv.installed ? pv.label : `${pv.label} (not installed)`}>
                {pv.models.map((m) => (
                  <option key={m.id} value={`${pv.id}:${m.id}`} disabled={!pv.installed}>
                    {pv.label} · {m.name}{m.note ? ` (${m.note})` : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <b aria-hidden="true">{pickName(providers, model)}</b>
          <Icon name="chevdown" size={12} />
        </label>
        {msgs.length > 0 && (
          <button type="button" className="iconbtn" title="New chat" aria-label="New chat" disabled={busy} onClick={() => setMsgs([])}>
            <Icon name="new" size={15} />
          </button>
        )}
        <button type="button" className="iconbtn" title="Close" aria-label="Close the chat" onClick={onClose}>
          <Icon name="x" size={15} />
        </button>
      </header>

      <div className="qchatlist" ref={list} onScroll={(e) => (stuck.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)} aria-live="polite">
        {!msgs.length && (
          <div className="qchatempty">
            <p>
              Ask anything about <b>{title}</b>: what was said, by whom and when. Answers come from the transcript, the speakers and the Signals; times play the video.
            </p>
            <div className="qchatsuggest">
              {SUGGEST.map((s) => (
                <button key={s} type="button" onClick={() => ask(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="qmsg me">{m.text}</div>
          ) : (
            <div key={i} className={`qmsg ai${m.error ? " err" : ""}`}>
              {m.text ? <Answer text={m.text} onSeek={onSeek} /> : <span className="qchatdots" aria-label="Thinking"><i /><i /><i /></span>}
              {m.text && !m.error && <small className="qmsgby">{pickName(providers, m.model)}</small>}
            </div>
          ),
        )}
      </div>

      <form className="qchatask" onSubmit={(e) => (e.preventDefault(), ask(draft))}>
        <textarea
          ref={box}
          rows={1}
          value={draft}
          placeholder="Ask about this session…"
          aria-label="Your question"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), ask(draft))}
        />
        {busy ? (
          <button type="button" className="qchatsend stop" title="Stop" aria-label="Stop the answer" onClick={() => stopper.current?.abort()}>
            <Icon name="stop" size={14} />
          </button>
        ) : (
          <button type="submit" className="qchatsend" title="Send" aria-label="Send" disabled={!draft.trim()}>
            <Icon name="send" size={15} />
          </button>
        )}
      </form>
    </aside>
  );
}
