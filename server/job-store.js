// Jobs kept on disk (workspace/jobs/<id>.json), so a restart of the server does not lose them:
// a finished job's log and result can still be read, and a job that was running when the server
// stopped comes back as "interrupted" (with its log), instead of an unknown id.
import fs from "node:fs";
import path from "node:path";

const KEEP_DAYS = 7;
const KEEP_MAX = 300;

export function jobStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const timers = new Map();
  const file = (id) => path.join(dir, `${id}.json`);
  const write = (job) => {
    try {
      const tmp = `${file(job.id)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ ...job, savedAt: Date.now() }));
      fs.renameSync(tmp, file(job.id));
    } catch {
      // a full disk must not break the job itself
    }
  };
  return {
    // now: on start and at the end; otherwise at most once every 2 s while it runs
    save(job, now = false) {
      if (!/^[\w-]+$/.test(job.id)) return;
      clearTimeout(timers.get(job.id));
      timers.delete(job.id);
      if (now) return write(job);
      timers.set(job.id, setTimeout(() => (timers.delete(job.id), write(job)), 2000));
    },
    // every job on disk; those still "running" were cut off by a restart
    load() {
      const out = [];
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
      } catch {
        return out;
      }
      const old = Date.now() - KEEP_DAYS * 86400e3;
      for (const f of names) {
        try {
          const job = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
          if (!job?.id || (job.savedAt || 0) < old) {
            fs.rmSync(path.join(dir, f), { force: true });
            continue;
          }
          if (job.status === "running") {
            Object.assign(job, { status: "error", interrupted: true, step: "Interrupted", error: "The server was restarted while this was running. Start it again." });
            write(job);
          }
          out.push(job);
        } catch {
          // a half-written file is skipped
        }
      }
      out.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      for (const j of out.slice(KEEP_MAX)) fs.rmSync(file(j.id), { force: true });
      return out.slice(0, KEEP_MAX);
    },
  };
}
