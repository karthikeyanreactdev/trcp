// Speakers told apart by face (SFace) on the SFF "Asia's Financial Rewiring" panel: the speakers'
// photos are cut from the backdrop screen of the video itself, and each named clip must frame
// that person's seat. TEST_ASIA_VIDEO=…/Asia-s-Financial-Rewiring-….mp4 node tests/e2e-faces.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "./helpers.mjs";

const video = process.env.TEST_ASIA_VIDEO;
if (!video) {
  console.log("skip: set TEST_ASIA_VIDEO");
  process.exit(0);
}
const models = path.join(os.homedir(), ".cache", "recap-faces");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "faces-"));
const py = path.join(ROOT, "tts-env", "bin", "python");
// the four photos on the screen at 15:00 (1080p)
const cut = spawnSync(py, ["-c", `
import cv2
cap = cv2.VideoCapture(${JSON.stringify(video)}); cap.set(cv2.CAP_PROP_POS_MSEC, 900000); ok, fr = cap.read()
for n, (a, b) in zip(["holly", "jaclyn", "lito", "wilson"], [(290, 370), (390, 475), (490, 575), (593, 680)]):
    cv2.imwrite(${JSON.stringify(dir)} + "/" + n + ".jpg", fr[160:380, a * 2 - 10:b * 2 + 10])
`]);
if (cut.status !== 0) throw new Error(String(cut.stderr));
const seat = { "Holly Fang": 0.285, "Jaclyn Tsai": 0.425, "Lito Villanueva": 0.58, "Wilson Beh": 0.745 };
const photos = Object.fromEntries(Object.keys(seat).map((n) => [n, path.join(dir, `${n.split(" ")[0].toLowerCase()}.jpg`)]));
const clips = [
  { start: 1200, len: 8, speaker: "Wilson Beh" },
  { start: 1200, len: 8, speaker: "Jaclyn Tsai" },
  { start: 1700, len: 8, speaker: "Holly Fang" },
  { start: 300, len: 8, speaker: "Lito Villanueva" },
];
const job = { video, model: path.join(models, "face_detection_yunet_2023mar.onnx"), topK: 5000, loneSeat: true, step: 0.5, faceId: { model: path.join(models, "face_recognition_sface_2021dec.onnx"), photos }, clips };
const t0 = Date.now();
const r = spawnSync(py, [path.join(ROOT, "scripts", "faces5.py")], { input: JSON.stringify(job), encoding: "utf8", maxBuffer: 1 << 26 });
const out = JSON.parse(r.stdout);
let bad = 0;
out.forEach((tr, k) => {
  const x = tr.x.reduce((a, b) => a + b, 0) / tr.x.length;
  const ok = !tr.wide && Math.abs(x - seat[clips[k].speaker]) < 0.04;
  if (!ok) bad += 1;
  console.log(`${ok ? "ok " : "BAD"} ${clips[k].speaker}: x ${x.toFixed(3)} (seat ${seat[clips[k].speaker]}), ${tr.why}, similarity ${JSON.stringify(tr.faceSims)}`);
});
console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`);
fs.rmSync(dir, { recursive: true, force: true });
if (bad) process.exit(1);
