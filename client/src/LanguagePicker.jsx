import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { LANGUAGES } from "./languages.js";

// Type-to-filter language picker. Tamil and English stay on top when nothing is typed;
// matches that start with the typed text come before ones that only contain it.
export function LanguagePicker({ value, onChange, id }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const box = useRef(null);
  const listRef = useRef(null);
  const input = useRef(null);

  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return LANGUAGES.map(([name, code], k) => ({ name, code, sepBefore: k === 2 }));
    const starts = [];
    const has = [];
    for (const [name, code] of LANGUAGES) {
      const n = name.toLowerCase();
      if (n.startsWith(t) || code === t) starts.push({ name, code });
      else if (n.includes(t)) has.push({ name, code });
    }
    return [...starts, ...has];
  }, [q]);

  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    if (!open) return;
    const off = (e) => !box.current?.contains(e.target) && close();
    document.addEventListener("mousedown", off);
    return () => document.removeEventListener("mousedown", off);
  });
  useEffect(() => {
    listRef.current?.querySelector("li.on")?.scrollIntoView({ block: "nearest" });
  }, [hi, open]);

  function close() {
    setOpen(false);
    setQ("");
  }
  function pick(name) {
    onChange(name);
    close();
    input.current?.blur();
  }
  function key(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      const d = e.key === "ArrowDown" ? 1 : -1;
      setHi((h) => (items.length ? (h + d + items.length) % items.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && items[hi]) pick(items[hi].name);
      else setOpen(true);
    } else if (e.key === "Escape") {
      close();
      input.current?.blur();
    } else if (e.key === "Tab") {
      close();
    }
  }

  return (
    <div className="combo" ref={box}>
      <input
        id={id}
        ref={input}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        value={open ? q : value}
        placeholder={open ? value || "Type a language" : "Type a language"}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={key}
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        className="chev"
        tabIndex={-1}
        aria-label="Show languages"
        onMouseDown={(e) => {
          e.preventDefault();
          if (open) close();
          else {
            setOpen(true);
            input.current?.focus();
          }
        }}
      >
        <Icon name={open ? "chevup" : "chevdown"} size={14} />
      </button>
      {open && (
        <ul role="listbox" ref={listRef}>
          {items.length === 0 && <li className="none">No language matches “{q}”</li>}
          {items.map((it, k) => [
            it.sepBefore && <li key={`sep${k}`} className="sep" aria-hidden />,
            <li
              key={it.name}
              role="option"
              aria-selected={it.name === value}
              className={k === hi ? "on" : ""}
              onMouseEnter={() => setHi(k)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(it.name);
              }}
            >
              <span>{it.name}{it.name === value ? "  ✓" : ""}</span>
              <small>{it.code}</small>
            </li>,
          ])}
        </ul>
      )}
    </div>
  );
}
