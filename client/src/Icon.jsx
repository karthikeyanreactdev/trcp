// Small inline icon set (stroke icons, 24px grid) so the app needs no icon library.
const PATHS = {
  film: "M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4",
  sliders: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9.5a1.5 1.5 0 100-.01",
  phone: "M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2",
  sparkle: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3M4 20h6",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  plus: "M12 5v14M5 12h14",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3",
  redo: "M15 14l5-5-5-5M20 9H9a5 5 0 000 10h2",
  scissors: "M6 6a2.5 2.5 0 100 .01M6 18a2.5 2.5 0 100 .01M8 7.5L20 18M8 16.5L20 6",
  magnet: "M6 4v8a6 6 0 0012 0V4h-4v8a2 2 0 01-4 0V4zM6 8h4M14 8h4",
  zoomin: "M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.5L20 20M8 10.5h5M10.5 8v5",
  zoomout: "M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.5L20 20M8 10.5h5",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M8 12h8",
  play: "M7 4l13 8-13 8z",
  pause: "M7 4h3.5v16H7zM13.5 4H17v16h-3.5z",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  check: "M5 12l5 5 9-10",
  x: "M6 6l12 12M18 6L6 18",
  folder: "M3 6h6l2 2h10v11H3z",
  source: "M4 5h16v11H4zM8 20h8M12 16v4",
  script: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  mic: "M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3",
  disk: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  new: "M12 5v14M5 12h14",
  sun: "M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 119.5 4a6.5 6.5 0 0010.5 10.5z",
  monitor: "M3 5h18v11H3zM8 20h8M12 16v4",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 017 0v3",
  prev: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  chevdown: "M6 9l6 6 6-6",
  chevup: "M6 15l6-6 6 6",
  list: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  search: "M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.3 15.3L20 20",
  wand: "M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2M21 12h0",
  gear: "M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M4.9 4.9L7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1L7 17M17 7l2.1-2.1",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  volume: "M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12",
  mute: "M4 9h4l5-4v14l-5-4H4zM16 9l5 6M21 9l-5 6",
  volumelow: "M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 010 7",
  full: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  unfull: "M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5",
  pip: "M3 5h18v14H3zM12 12h7v5h-7z",
  cc: "M3 5h18v14H3zM10.5 10a2.5 2.5 0 100 4M17 10a2.5 2.5 0 100 4",
  back10: "M4 12a8 8 0 108-8H8M10 1L7 4l3 3M10 10v5M13 10h2v5h-2z",
  fwd10: "M20 12a8 8 0 11-8-8h4M14 1l3 3-3 3M10 10v5M13 10h2v5h-2z",
  quote: "M5 18c2-1 3-3 3-6H5V6h5v6c0 4-2 6-5 7zM14 18c2-1 3-3 3-6h-3V6h5v6c0 4-2 6-5 7z",
  send: "M4 12l16-8-6 16-2.5-6.5zM11.5 13.5L20 4",
  chat: "M4 5h16v11H9l-5 4zM8 9h8M8 12h5",
  stop: "M7 7h10v10H7z",
  clock: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  alert: "M12 4l9 16H3zM12 10v4M12 17v.5",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  shrink: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  user: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0",
};

export default function Icon({ name, size = 16, className = "" }) {
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="miter"
      aria-hidden="true"
    >
      <path d={PATHS[name] || ""} />
    </svg>
  );
}
