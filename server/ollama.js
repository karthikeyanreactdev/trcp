// Local script writer: a model running in Ollama on this computer (no login, no key).
const OLLAMA = process.env.OLLAMA_URL || "http://localhost:11434";

export async function listOllamaModels() {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { running: false, models: [] };
    const j = await r.json();
    return { running: true, models: (j.models || []).map((m) => ({ name: m.name, size: m.size })) };
  } catch {
    return { running: false, models: [] };
  }
}

/**
 * Generate with a local model. `schema` makes Ollama return JSON in exactly that shape.
 * The context window is sized to the prompt: a full movie's subtitles can be 30-50k tokens.
 */
export async function runOllama(model, prompt, { schema, log = () => {}, maxOutputTokens = 16000 } = {}) {
  const promptTokens = Math.ceil(prompt.length / 3); // rough estimate
  const numCtx = Math.min(65536, Math.max(8192, Math.ceil((promptTokens + maxOutputTokens) / 1024) * 1024));
  if (promptTokens + maxOutputTokens > 65536) {
    log(`Warning: the prompt is very long (~${promptTokens} tokens); the start may be cut off. Shorter subtitles help.`);
  }
  log(`Running ${model} locally (context ${numCtx} tokens). Reading the prompt can take a few minutes...`);

  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: true,
      format: schema,
      messages: [{ role: "user", content: prompt }],
      options: { num_ctx: numCtx, num_predict: maxOutputTokens, temperature: 0.6 },
    }),
  }).catch((e) => {
    throw new Error(`Can't reach Ollama at ${OLLAMA}. Open the Ollama app and try again. (${e.message})`);
  });
  if (!res.ok) throw new Error(`Ollama error ${res.status}: ${(await res.text()).slice(0, 300)}`);

  const decoder = new TextDecoder();
  let buf = "";
  let out = "";
  let lastLog = 0;
  const t0 = Date.now();
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const j = JSON.parse(line);
      if (j.error) throw new Error(`Ollama: ${j.error}`);
      if (j.message?.content) out += j.message.content;
      if (out.length - lastLog > 1500) {
        lastLog = out.length;
        log(`Writing... ${out.length} characters so far (${Math.round((Date.now() - t0) / 1000)}s)`);
      }
      if (j.done) {
        if (j.done_reason === "length") throw new Error("The local model ran out of room before finishing. Try a shorter recap length.");
        log(`Local model finished in ${Math.round((Date.now() - t0) / 1000)}s.`);
      }
    }
  }
  return out;
}
