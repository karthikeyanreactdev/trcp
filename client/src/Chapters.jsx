import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";

// YouTube-style chapters beside the finished video: thumbnail, title and start time per
// chapter. Add, remove, rename and re-time them; Save updates the thumbnails and the
// chapter lines in the YouTube description (youtube.txt).

export function ytTime(sec) {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
// "1:23", "1:02:03" or plain seconds.
function parseTime(text) {
  const p = String(text).trim().split(":").map((x) => x.trim());
  if (!p.length || p.some((x) => !/^\d+(\.\d+)?$/.test(x))) return NaN;
  return p.reduce((a, x) => a * 60 + Number(x), 0);
}

let uid = 0;
const withKeys = (list) => (list || []).map((c) => ({ ...c, key: ++uid }));
const plain = (list) => JSON.stringify(list.map(({ start, title }) => ({ start: Math.round(start * 10) / 10, title: title.trim() })));

// chapters: saved list; base: URL prefix for thumbnails; total: video length in seconds;
// onSave(list) stores the list and resolves to the saved chapters (with thumbnails).
export function Chapters({ chapters, base, total: totalProp, videoRef, onSave, title = "video" }) {
  const [list, setList] = useState(() => withKeys(chapters));
  const [savedList, setSavedList] = useState(() => chapters || []);
  // A new list from outside (the AI made chapters): start from it.
  useEffect(() => {
    setList(withKeys(chapters));
    setSavedList(chapters || []);
  }, [chapters]);
  const saved = plain(savedList);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [cur, setCur] = useState(0);
  const [focusKey, setFocusKey] = useState(null);
  const [editing, setEditing] = useState(false);
  const total = totalProp || videoRef.current?.duration || 0;
  const dirty = plain(list) !== saved;
  const sorted = [...list].sort((a, b) => a.start - b.start);

  // Highlight the chapter that is playing.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTime = () => {
      let k = 0;
      sorted.forEach((c, i) => v.currentTime >= c.start && (k = i));
      setCur(sorted[k]?.key);
    };
    v.addEventListener("timeupdate", onTime);
    return () => v.removeEventListener("timeupdate", onTime);
  });

  const seek = (t) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
    v.play().catch(() => {});
  };
  const edit = (key, patch) => {
    setList((l) => l.map((c) => (c.key === key ? { ...c, ...patch } : c)));
    setNote("");
  };
  const remove = (key) => setList((l) => l.filter((c) => c.key !== key));
  function add() {
    const v = videoRef.current;
    let t = v ? v.currentTime : 0;
    // Already a chapter here (or the video hasn't been played): split the longest chapter.
    if (sorted.some((c) => Math.abs(c.start - t) < 2)) {
      let best = 0;
      let at = total / 2;
      sorted.forEach((c, i) => {
        const end = sorted[i + 1]?.start ?? total;
        if (end - c.start > best) {
          best = end - c.start;
          at = c.start + best / 2;
        }
      });
      t = at;
    }
    const c = { start: Math.round(t), title: "New chapter", key: ++uid };
    setList((l) => [...l, c].sort((a, b) => a.start - b.start));
    setFocusKey(c.key);
  }

  async function save() {
    setErr("");
    setBusy("save");
    try {
      const saved = await onSave(sorted.map(({ start, title }) => ({ start, title })));
      setList(withKeys(saved));
      setSavedList(saved);
      setEditing(false);
      setNote("Saved.");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy("");
    }
  }
  const text = () => sorted.map((c, i) => `${ytTime(i === 0 ? 0 : c.start)} ${c.title.trim()}`).join("\n");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text());
      setNote("Copied. Paste it into your YouTube description.");
    } catch {
      setErr("Couldn't copy here. Use Download instead.");
    }
  }
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text() + "\n"], { type: "text/plain" }));
    a.download = `${title.replace(/[^\w\- ]+/g, "").trim() || "chapters"} - chapters.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // What YouTube needs before it shows chapters.
  const problems = [];
  if (sorted.length < 3) problems.push("YouTube needs at least 3 chapters.");
  sorted.forEach((c, i) => {
    const end = sorted[i + 1]?.start ?? total;
    if (end - c.start < 10) problems.push(`“${c.title.trim() || "Untitled"}” is under 10 s. YouTube needs 10 s or more per chapter.`);
    if (!c.title.trim()) problems.push(`The chapter at ${ytTime(c.start)} has no title.`);
  });

  // Keep the playing chapter in view (not while editing, so the list doesn't jump under the cursor).
  const listRef = useRef(null);
  useEffect(() => {
    if (editing) return;
    const el = listRef.current?.querySelector("li.on");
    const box = listRef.current;
    if (!el || !box) return;
    if (el.offsetTop < box.scrollTop || el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTo({ top: el.offsetTop - 8, behavior: "smooth" });
  }, [cur, editing]);

  const startEdit = () => {
    setNote("");
    setEditing(true);
  };
  const cancel = () => {
    setList(withKeys(savedList));
    setEditing(false);
  };

  return (
    <div className="chpanel">
      <div className="chhead">
        {editing ? (
          <>
            <span className="chmode">Editing · {sorted.length}</span>
            <div className="row">
              <button className="ghost sm" onClick={add} title="Add a chapter where the video is playing">
                <Icon name="plus" size={14} /> Add here
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="muted">{sorted.length} chapters</span>
            <div className="row">
              <button className="ghost sm" onClick={startEdit} title="Rename, re-time, add or remove chapters">
                <Icon name="edit" size={14} /> Edit
              </button>
              <button className="ghost sm" onClick={copy} disabled={!sorted.length} title="Copy the chapter lines for the YouTube description">
                Copy
              </button>
              <button className="ghost sm" onClick={download} disabled={!sorted.length} title="Download the chapters as a .txt file">
                <Icon name="download" size={14} /> .txt
              </button>
            </div>
          </>
        )}
      </div>
      <ol className={`chlist${editing ? " editing" : ""}`} ref={listRef}>
        {sorted.map((c, i) => {
          const end = sorted[i + 1]?.start ?? total;
          const thumb = c.thumb ? <img src={base + c.thumb} alt="" loading="lazy" /> : <span>new</span>;
          if (!editing) {
            return (
              <li key={c.key} className={cur === c.key ? "on" : ""}>
                <button className="chrowbtn" onClick={() => seek(c.start)} title="Play from here">
                  <span className="chthumb">{thumb}</span>
                  <span className="chinfo">
                    <b>{c.title}</b>
                    <span>
                      <span className="chpill">{ytTime(c.start)}</span>
                      <span className="chlen">{ytTime(end - c.start)}</span>
                    </span>
                  </span>
                </button>
              </li>
            );
          }
          return (
            <li key={c.key} className={cur === c.key ? "on" : ""}>
              <button className="chthumb" onClick={() => seek(c.start)} title="Play from here">{thumb}</button>
              <div className="chbody">
                <input
                  className="chtitle"
                  value={c.title}
                  autoFocus={focusKey === c.key}
                  onFocus={(e) => focusKey === c.key && (e.target.select(), setFocusKey(null))}
                  onChange={(e) => edit(c.key, { title: e.target.value })}
                  placeholder="Chapter title"
                  maxLength={100}
                />
                <div className="chrow">
                  <TimeInput value={i === 0 ? 0 : c.start} locked={i === 0} max={total} onChange={(t) => edit(c.key, { start: t, thumb: null })} />
                  {i === 0 && <span className="muted">always 0:00</span>}
                </div>
              </div>
              <button className="iconbtn danger" onClick={() => remove(c.key)} disabled={sorted.length <= 1} title="Remove chapter">
                <Icon name="trash" />
              </button>
            </li>
          );
        })}
      </ol>
      {(problems.length > 0 || err || note) && (
        <div className="chnotes">
          {problems.length > 0 && <p className="hint warn">{problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}</p>}
          {err && <p className="hint warn">{err}</p>}
          {note && !editing && <p className="hint">{note}</p>}
        </div>
      )}
      {editing && (
        <div className="row chsave">
          <button className="sm" onClick={save} disabled={!!busy || !dirty}>{busy === "save" ? "Saving…" : "Save chapters"}</button>
          <button className="ghost sm" onClick={cancel} disabled={!!busy}>Cancel</button>
        </div>
      )}
    </div>
  );
}

function TimeInput({ value, locked, max, onChange }) {
  const [text, setText] = useState(ytTime(value));
  const [bad, setBad] = useState(false);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) setText(ytTime(value));
    last.current = value;
  }, [value]);
  const commit = () => {
    const t = parseTime(text);
    if (!Number.isFinite(t) || (max && t >= max)) return setBad(true);
    setBad(false);
    if (Math.round(t) !== Math.round(value)) onChange(t);
    setText(ytTime(t));
  };
  return (
    <input
      className={`chtime${bad ? " bad" : ""}`}
      value={text}
      disabled={locked}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.target.blur()}
      title={bad ? `Use m:ss, within the video (${ytTime(max)})` : "Start time, m:ss"}
    />
  );
}
