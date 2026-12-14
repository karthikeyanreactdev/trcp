// A calm virtual camera for the 9:16 speaker crop (from short-video's reframe.py).
//
// The face finder gives the speaker's place every half second. Following every one of them makes
// the crop drift and twitch. A camera operator would:
//   - hold still while the face moves less than `hold` (5% of the frame) from where the camera is;
//   - move only when the face has settled somewhere new (it stays there for `settle` seconds),
//     easing over `ease` seconds (slow out, slow in);
//   - cut (jump) instead of panning when the new place is far (`jump`, e.g. another seat).
// Input and output are the track's own form: times t[] (seconds into the clip) and x[] (the
// face's centre as a share of the frame width); ffmpeg goes in a straight line between points.

const median = (a) => {
  const s = [...a].sort((p, q) => p - q);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const smooth = (f) => f * f * (3 - 2 * f); // ease in and out

export function calmPoints(t, x, { hold = 0.05, ease = 0.8, jump = 0.2, settle = 1.0 } = {}) {
  const n = Math.min(t?.length || 0, x?.length || 0);
  if (n <= 1) return { t: n ? [t[0]] : [0], x: n ? [x[0]] : [0.5] };
  const window = (i) => {
    const out = [];
    for (let j = i; j < n && t[j] <= t[i] + settle; j++) out.push(x[j]);
    return out;
  };
  const T = [];
  const X = [];
  const push = (tt, xx) => {
    const r = Math.round(tt * 1000) / 1000;
    if (T.length && r <= T[T.length - 1]) return;
    T.push(r);
    X.push(Math.round(xx * 10000) / 10000);
  };
  let cur = median(window(0));
  push(t[0], cur);
  let busyUntil = -Infinity;
  for (let i = 1; i < n; i++) {
    if (t[i] < busyUntil || Math.abs(x[i] - cur) <= hold) continue;
    const w = window(i);
    const away = w.filter((v) => Math.abs(v - cur) > hold && Math.sign(v - cur) === Math.sign(x[i] - cur));
    // a glance or a wrong detection: the face is not settled there
    if (w.length < 2 || away.length < 0.75 * w.length) continue;
    const target = median(away);
    if (Math.abs(target - cur) > jump) {
      push(t[i] - 0.04, cur);
      push(t[i], target);
      busyUntil = t[i] + 0.5;
    } else {
      for (let k = 0; k <= 4; k++) push(t[i] + (ease * k) / 4, cur + (target - cur) * smooth(k / 4));
      busyUntil = t[i] + ease;
    }
    cur = target;
  }
  push(t[n - 1], cur);
  return { t: T, x: X };
}

// The same for a whole track from the face finder (and each camera shot inside it).
export function calmTrack(tr, opts) {
  if (!tr || tr.wide || !Array.isArray(tr.t) || tr.t.length < 2 || tr.why === "hand") return tr;
  const out = { ...tr, ...calmPoints(tr.t, tr.x, opts) };
  if (Array.isArray(tr.shots)) out.shots = tr.shots.map((sh) => calmTrack(sh, opts));
  return out;
}
