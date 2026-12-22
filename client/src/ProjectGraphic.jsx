import { useEffect, useState } from "react";
import { api } from "./api.js";
import Icon from "./Icon.jsx";
import { SignalsGraphicVideo1 } from "./SignalsGraphicVideo1.jsx";

// A project's Graphic video, on the Programs pages: the same Graphic video as the Signals studio
// (scenes planned by the AI from the talk, a layout, a preview, the final video), with the AI
// picked here and its messages shown above it.
export default function ProjectGraphic({ id, p, provider = "claude" }) {
  const [engines, setEngines] = useState([]);
  const [cfg, setCfg] = useState({ engine: provider === "grok" ? "grok-cli" : "claude-cli", ollamaModel: "" });
  const [msg, setMsg] = useState(null); // { text, error }
  useEffect(() => {
    api.get("/api/engines").then((x) => setEngines(Array.isArray(x) ? x : [])).catch(() => {});
  }, []);
  const ais = engines.filter((e) => e.installed && /^(claude|grok)-cli$/.test(e.id));
  const picker = (
    <div className="qgfxai">
      <Icon name="sparkle" size={14} />
      <span>AI</span>
      <div className="qgfxseg" role="group" aria-label="AI for the scenes">
        {(ais.length ? ais : [{ id: "claude-cli", label: "Claude" }, { id: "grok-cli", label: "Grok" }]).map((e) => (
          <button key={e.id} type="button" className={cfg.engine === e.id ? "on" : ""} aria-pressed={cfg.engine === e.id} onClick={() => setCfg((c) => ({ ...c, engine: e.id }))}>
            {/grok/.test(e.id) ? "Grok" : "Claude"}
          </button>
        ))}
      </div>
    </div>
  );
  return (
    <div className="qgraphic">
      {msg?.text && (
        <p className={`qgfxmsg${msg.error ? " err" : ""}`} role={msg.error ? "alert" : "status"}>
          <Icon name={msg.error ? "alert" : "check"} size={14} />
          <span>{msg.text}</span>
          <button type="button" className="iconbtn" aria-label="Close" onClick={() => setMsg(null)}><Icon name="x" size={13} /></button>
        </p>
      )}
      <SignalsGraphicVideo1
        id={id}
        p={p}
        cfg={cfg}
        setCfg={setCfg}
        engines={engines}
        ollama={{ running: false, models: [] }}
        setError={(text) => setMsg(text ? { text, error: true } : null)}
        setNotice={(text) => setMsg(text ? { text, error: false } : null)}
        outerBusy={false}
        aiPicker={picker}
      />
    </div>
  );
}
