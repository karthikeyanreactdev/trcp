// The Signals mark: the heartbeat (ECG) trace from the MyGFTN web app (its SignalsPulseMark).
// The file itself is assets/signals-pulse.svg; it is drawn inline here so its colour follows the
// theme (currentColor: lime on dark, navy on light, via .sigpulse in styles.css).
// SMIL, not CSS, for the motion, as MyGFTN does (Chrome froze a CSS one in resizing boxes).
const TRACE = "M2 18 H12 q1.5 -2.5 3 0 H18 l1 2.5 l2.2 -11 l2.4 13.5 l1.6 -5 H30 q2.5 -4 5 0 H45";

export default function SignalsPulse({ width = 30, still = false, className = "" }) {
  return (
    <svg className={`sigpulse ${className}`.trim()} viewBox="0 0 48 28" width={width} height={(width * 28) / 48} fill="none" aria-hidden="true">
      <path className="ghost" d={TRACE} pathLength="100" />
      <path className="trace" d={TRACE} pathLength="100" strokeDasharray={still ? undefined : "26 200"}>
        {!still && <animate attributeName="stroke-dashoffset" from="26" to="-100" dur="2.4s" repeatCount="indefinite" />}
      </path>
    </svg>
  );
}
