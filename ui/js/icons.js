// Eigene, schlichte Strich-Icons (24×24). Werden per DOM erzeugt – kein innerHTML.

const PATHS = {
  hash: 'M5 9h14M4 15h14M10 3 8 21M16 3l-2 18',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM20 20l-4.8-4.8',
  shield: 'M12 3l7 3v5c0 4.6-2.9 8-7 10-4.1-2-7-5.4-7-10V6l7-3z',
  megaphone: 'M3 10.5v3a1 1 0 0 0 1 1h3l7 4.5v-14L7 9.5H4a1 1 0 0 0-1 1zM18 8.5a5 5 0 0 1 0 7',
  speaker: 'M11 5 6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13',
  stage: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  forum: 'M4 5h11v8H8l-4 3V5zM19 9h1v10l-3-2h-7v-2',
  chevron: 'M6 9l6 6 6-6',
  sliders: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  send: 'M4 12 20 4l-5 16-3.5-6.5L4 12zM11.5 13.5 20 4',
  clip: 'M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.9-8.9a3.3 3.3 0 0 1 4.7 4.7l-8.9 8.9a1.7 1.7 0 0 1-2.4-2.4l8.2-8.2',
  x: 'M6 6l12 12M18 6 6 18',
  reply: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v4',
  pencil: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  back: 'M15 5l-7 7 7 7',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  logout: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  check: 'M5 12.5l4.5 4.5L19 7',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  dots: 'M5 12h.01M12 12h.01M19 12h.01',
  down: 'M12 5v14M6 13l6 6 6-6',
  up: 'M12 19V5M6 11l6-6 6 6',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M7 7h10v10H7z',
  flag: 'M5 21V4h13l-2.5 4.5L18 13H5',
  bookmark: 'M7 4h10v16l-5-4-5 4z',
  translate: 'M3.5 6h10M8.5 3.5V6M11.5 6c-.9 4-3.6 7-7.5 8.6M6 9.2c1.2 2.2 3 3.9 5.4 4.9M12 20.5l4.3-10.5 4.3 10.5M13.5 17h5.6',
  star: 'M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.8l-5.1 2.7 1-5.7-4.1-4 5.7-.8z',
  join: 'M5 12h14M13 6l6 6-6 6',
  pin: 'M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5zM12 14v6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  thread: 'M5 5h14v10H9l-4 4V5zM9 9h6',
  warn: 'M12 4 2.5 20h19L12 4zM12 10v4M12 17h.01',
  wifi: 'M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z',
  key: 'M14.5 9.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM13 13l7 7M17 17l2-2M15 19l1.5-1.5',
  message: 'M20.5 12a8.5 8.5 0 0 1-12.3 7.6L3.5 21l1.4-4.6A8.5 8.5 0 1 1 20.5 12z',
  userPlus: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6',
  crown: 'M4 17 3 7l5 4 4-6 4 6 5-4-1 10zM5 20h14',
  bot: 'M12 3v3M6 7h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM9 12v1M15 12v1M9.5 16h5M2 12v3M22 12v3',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11z',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  slash: 'M15 4 9 20',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6.4 0 10 6 10 6a17 17 0 0 1-3.1 3.7M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 20.5a2 2 0 0 0 4 0',
  bellOff: 'M6 16V11a6 6 0 0 1 9.4-4.9M18 11v5l2 2H8M10 20.5a2 2 0 0 0 4 0M3 3l18 18',
  inbox: 'M4 13l2.5-8h11L20 13v6H4v-6zM4 13h4.5l1.5 2.5h4l1.5-2.5H20',
  sticker: 'M5 4h14v9l-6 7H5V4zM13 20v-5a2 2 0 0 1 2-2h4',
  forward: 'M14 5l6 6-6 6M20 11H9a5 5 0 0 0-5 5v3',
  plus: 'M12 5v14M5 12h14',
  poll: 'M4 20h16M7 16V10M12 16V5M17 16v-4',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  door: 'M4 20h16M6 20V4h9v16M15 4l4 2v14M11.5 12v.5',
  gavel: 'M13.5 4.5l6 6M11 7l6 6M12.2 5.8l-4.4 4.4M16.2 9.8l-4.4 4.4M9.5 12.5 3 19l2 2 6.5-6.5M14 20h7',
  micOff: 'M9 9v2a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.8-1M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18',
  headOff: 'M4 18v-6a8 8 0 0 1 13.7-5.6M20 12v6M4 15h3v5H4zM17 15h3v5h-3zM3 3l18 18',
  video: 'M3 7h12v10H3zM15 10.5l6-3.5v10l-6-3.5',
  screen: 'M3 5h18v11H3zM8 20h8M12 16v4',
  device: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18.5h2',
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  head: 'M4 18v-6a8 8 0 0 1 16 0v6M4 15h3v5H4zM17 15h3v5h-3z',
  videoOff: 'M9 7h6v6M15 10.5l6-3.5v10l-3-1.8M12 17H3V7h2M3 3l18 18',
  screenOff: 'M8 5h13v11h-2M14 16H3V5h1M8 20h8M12 16v4M3 3l18 18',
  phone: 'M6.6 3.5 9 4l1.2 4-2 1.6a12.5 12.5 0 0 0 6.2 6.2l1.6-2 4 1.2.5 2.4a3 3 0 0 1-3 3.6C10.3 21 3 13.7 3 6.5a3 3 0 0 1 3.6-3z',
  hangup: 'M3 15.6c0-1 .3-2 1-2.6C6 11.1 8.9 10 12 10s6 1.1 8 3c.7.6 1 1.6 1 2.6V17l-5 1-1-3.4a11 11 0 0 0-6 0L8 18l-5-1z',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7c-2.4 0-4-1-5.4-3.4L2.9 14.7A1.5 1.5 0 0 1 5.4 13L8 15.5',
  music: 'M9 18V5l11-2v13M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  shrink: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  lockOpen: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2',
  flip: 'M4 8h12l-3-3M20 16H8l3 3',
  volume: 'M11 5 6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 0 1 0 7',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z',
  palette: 'M12 3a9 9 0 0 0 0 18c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2a5 5 0 0 0 5-5c0-3.6-4-6.4-10-6.4zM7.5 11a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM10 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM14.5 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21a8 8 0 0 1 16 0',
  calendar: 'M5 6h14v14H5zM5 10h14M9 3.5V7M15 3.5V7',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  upload: 'M12 16V5M7 10l5-5 5 5M5 20h14',
  clockOff: 'M12 7v5l3 2M5.6 5.6A9 9 0 0 0 18.4 18.4M8 3.7A9 9 0 0 1 20.3 16M3 3l18 18',
};

const NS = 'http://www.w3.org/2000/svg';

export function icon(name, cls = '') {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name] || PATHS.dots);
  svg.appendChild(path);
  return svg;
}

export function channelIcon(kind) {
  switch (kind) {
    case 2: return icon('speaker');
    case 5: return icon('megaphone');
    case 13: return icon('stage');
    case 10:
    case 11:
    case 12: return icon('thread');
    case 15:
    case 16: return icon('forum');
    default: return icon('hash');
  }
}
