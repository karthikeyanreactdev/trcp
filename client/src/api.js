async function json(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

export const api = {
  voices: () => fetch("/api/voices").then(json),
  localMovie: (path) =>
    fetch("/api/movie/local", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) }).then(json),
  uploadMovie: (file, onProgress) =>
    new Promise((resolve, reject) => {
      const fd = new FormData();
      fd.append("movie", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/movie/upload");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        const body = JSON.parse(xhr.responseText || "{}");
        xhr.status < 300 ? resolve(body) : reject(new Error(body.error || "Upload failed"));
      };
      xhr.onerror = () => reject(new Error("Upload failed"));
      xhr.send(fd);
    }),
  post: (url, body) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json),
  get: (url) => fetch(url).then(json),
  del: (url) => fetch(url, { method: "DELETE" }).then(json),
  patch: (url, body) =>
    fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json),
  put: (url, body) =>
    fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(json),
  job: (id) => fetch(`/api/jobs/${id}`).then(json),
};

export async function waitForJob(id, onUpdate) {
  for (;;) {
    let job;
    try {
      job = await api.job(id);
    } catch (e) {
      // The server keeps jobs in memory: after it restarts, the job is gone.
      if (/No such job/.test(e.message))
        throw new Error("The app's server restarted, so this job stopped. Start it again: voiced scenes are saved and won't be voiced twice.");
      throw e;
    }
    onUpdate(job);
    if (job.status === "done") return job.result;
    if (job.status === "error") throw new Error(job.error);
    await new Promise((r) => setTimeout(r, 1200));
  }
}

export function fmt(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h, m, r].map((n) => String(n).padStart(2, "0")).join(":");
}

export function parseTs(t) {
  const p = String(t).trim().split(":").map(Number);
  if (p.some((n) => Number.isNaN(n))) return NaN;
  return p.reduce((a, n) => a * 60 + n, 0);
}
