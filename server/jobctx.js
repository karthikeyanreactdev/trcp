// Stopping a running job: each job runs inside its own context; the programs it starts
// (ffmpeg, Whisper, the Python helpers) are tracked there, so Stop can end them at once. A job
// also ends at its next step (update() throws once it is stopped). Jobs that start nothing
// tracked simply end at their next step.
import { AsyncLocalStorage } from "node:async_hooks";

export const jobCtx = new AsyncLocalStorage();
export const STOPPED = "Stopped: nothing was saved.";

// a new job's context
export const newCtx = () => ({ stopped: false, children: new Set(), cleanups: [], abort: new AbortController() });

// the current job's stop signal, for work that can be cut off at once (a download)
export const stopSignal = () => jobCtx.getStore()?.abort?.signal;

// a program the current job started (returned as is)
export function track(child) {
  const c = jobCtx.getStore();
  if (c && child) {
    c.children.add(child);
    child.once("close", () => c.children.delete(child));
    if (c.stopped) child.kill("SIGKILL");
  }
  return child;
}

// something to undo when the current job is stopped (e.g. remove its half-made files)
export function onStop(fn) {
  jobCtx.getStore()?.cleanups.push(fn);
}

// stop: end every program the job started (politely, then for sure)
export function stopCtx(c) {
  if (!c || c.stopped) return;
  c.stopped = true;
  c.abort?.abort(new Error(STOPPED));
  for (const ch of c.children) ch.kill("SIGTERM");
  setTimeout(() => {
    for (const ch of c.children) ch.kill("SIGKILL");
  }, 1500);
}
