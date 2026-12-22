import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Icon from "./Icon.jsx";

// The app's own dialogs, in place of the browser's alert / confirm / prompt (never used here):
//   await ask("Delete this Short?", { ok: "Delete", danger: true })  → true / false
//   await choose("Replace the text?", [{ label: "Replace all", value: "all" }, …]) → a value / null
//   await askText("Template name", { value: "Mine" })                 → the text / null
//   notice("Couldn't save the Short.")                                → shown until OK
// One dialog at a time; later ones wait their turn. Escape cancels, Enter confirms.

let host = null;
let show = null;
const queue = [];

function open(d) {
  return new Promise((resolve) => {
    queue.push({ ...d, resolve });
    if (!host) {
      const el = document.createElement("div");
      document.body.appendChild(el);
      host = createRoot(el);
      host.render(<Dialogs />);
    }
    show?.();
  });
}

// split "Title? More words." into a title and the rest, when no title is given
function parts(message, opts) {
  if (opts.title || opts.body) return [opts.title || message, opts.body || (opts.title ? message : "")];
  const m = /^(.{8,140}?[?.!])\s+(.+)$/s.exec(String(message || ""));
  return m ? [m[1], m[2]] : [String(message || ""), ""];
}

export function ask(message, opts = {}) {
  const [title, body] = parts(message, opts);
  return open({ kind: "ask", title, body, choices: [{ label: opts.cancel || "Cancel", value: false }, { label: opts.ok || "OK", value: true, main: true, danger: !!opts.danger }] });
}
export function choose(message, choices, opts = {}) {
  const [title, body] = parts(message, opts);
  return open({ kind: "choose", title, body, choices: [{ label: opts.cancel || "Cancel", value: null }, ...choices.map((c, i) => ({ ...c, main: i === choices.length - 1 }))] });
}
export function askText(message, opts = {}) {
  const [title, body] = parts(message, opts);
  return open({ kind: "text", title, body, value: opts.value || "", placeholder: opts.placeholder || "", choices: [{ label: opts.cancel || "Cancel", value: null }, { label: opts.ok || "Save", value: "text", main: true }] });
}
export function notice(message, opts = {}) {
  const [title, body] = parts(message, opts);
  return open({ kind: "notice", title, body, error: opts.error !== false, choices: [{ label: opts.ok || "OK", value: undefined, main: true }] });
}

function Dialogs() {
  const [, tick] = useState(0);
  show = () => tick((n) => n + 1);
  const d = queue[0];
  const [text, setText] = useState("");
  const box = useRef(null);
  const input = useRef(null);
  const back = useRef(null);
  useEffect(() => {
    if (!d) return;
    back.current = document.activeElement;
    setText(d.value || "");
    // focus on the answer: the text box, else the main button, but Cancel when it deletes or stops
    const safe = d.choices.some((c) => c.danger) ? "button.ghost" : "button.main";
    const t = setTimeout(() => (input.current || box.current?.querySelector(safe) || box.current)?.focus(), 20);
    return () => clearTimeout(t);
  }, [d]);
  if (!d) return null;
  const close = (value) => {
    if (d.kind === "text" && value === "text") value = text.trim() || null;
    queue.shift();
    d.resolve(value);
    tick((n) => n + 1);
    if (!queue.length) back.current?.focus?.();
  };
  const cancel = () => close(d.kind === "notice" ? undefined : d.kind === "ask" ? false : null);
  const key = (e) => {
    if (e.key === "Escape") (e.preventDefault(), cancel());
    // Enter: in the text box, saves; on a button, presses that button (the browser's own way)
    if (e.key === "Enter" && e.target === input.current) (e.preventDefault(), text.trim() && close("text"));
    if (e.key === "Tab") {
      // focus stays inside the dialog
      const f = [...box.current.querySelectorAll("button, input")].filter((x) => !x.disabled);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) (e.preventDefault(), f[f.length - 1].focus());
      else if (!e.shiftKey && i === f.length - 1) (e.preventDefault(), f[0].focus());
    }
  };
  const danger = d.choices.some((c) => c.danger);
  const icon = d.kind === "notice" ? (d.error ? "alert" : "check") : d.kind === "text" ? "edit" : danger ? "trash" : "alert";
  return (
    <div className="gq qdlgroot" onKeyDown={key}>
      <div className="qdlgback" onMouseDown={cancel} />
      <div className={`qdlg${danger ? " danger" : ""}`} role={d.kind === "notice" ? "alertdialog" : "dialog"} aria-modal="true" aria-labelledby="qdlgtitle" aria-describedby={d.body ? "qdlgbody" : undefined} ref={box} tabIndex={-1}>
        <div className="qdlghead">
          <span className={`qdlgmark ${d.kind}${danger ? " danger" : ""}`} aria-hidden="true"><Icon name={icon} size={17} /></span>
          <h2 id="qdlgtitle">{d.title}</h2>
        </div>
        {d.body && <p id="qdlgbody">{d.body}</p>}
        {d.kind === "text" && <input ref={input} value={text} placeholder={d.placeholder} aria-labelledby="qdlgtitle" onChange={(e) => setText(e.target.value)} />}
        <div className="qdlgacts">
          {d.choices.map((c, i) => (
            <button key={i} type="button" className={`${c.main ? "main" : "ghost"}${c.danger ? " danger" : ""}`} disabled={d.kind === "text" && c.value === "text" && !text.trim()} onClick={() => close(c.value)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
