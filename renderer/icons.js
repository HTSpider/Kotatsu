// Line icons, drawn in the text colour.
const svg = (body, extra = '') => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${body}</svg>`

export const icons = {
  more: svg('<circle cx="5" cy="12" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="19" cy="12" r=".9"/>', 'stroke-width="2"'),
  flag: svg('<path d="M6 21V4h11l-2 4 2 4H6"/>', 'stroke-width="2"'),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 20c1-4 4-6 8-6s7 2 8 6"/>'),
  phone: svg('<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>'),
  filter: svg('<path d="M4 6h16M7 12h10M10 18h4"/>'),
  home: svg('<path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>'),
  // A clapperboard, a face with big anime eyes, an open book: easy to tell apart.
  movies: svg('<path d="M3 10.5h18v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19z"/><path d="M2.6 6.6l16.3-3.9.9 3.7-16.3 3.9z"/><path d="M7.2 5.5l2.3 3M11.6 4.4l2.3 3M16 3.4l2.3 3"/><path d="M3 10.5l1.6-.4"/>'),
  anime: svg('<circle cx="12" cy="12" r="9"/><ellipse cx="8.7" cy="11.2" rx="1.5" ry="2.3" fill="currentColor"/><ellipse cx="15.3" cy="11.2" rx="1.5" ry="2.3" fill="currentColor"/><path d="M10.2 16c1.1.7 2.5.7 3.6 0"/>'),
  library: svg('<path d="M5 4v16M10 4v16M14.5 5l4.5 15"/>'),
  manga: svg('<path d="M12 6.5C10 5 7 4.5 3.5 5v13.5c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5z"/><path d="M12 6.5V20"/>'),
  downloads: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  // Ask: a speech bubble with a spark (ask Claude for something to watch or read).
  ask: svg('<path d="M20 12.5a7.5 7.5 0 0 1-11 6.6L4 20.5l1.4-4.6A7.5 7.5 0 1 1 20 12.5z"/><path d="M12.5 8.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="currentColor"/>'),
  settings: svg('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>', 'stroke-width="2"'),
  download: svg('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', 'stroke-width="2"'),
  play: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>',
  pause: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  seen: svg('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', 'stroke-width="2"'),
  // A bookmark: Planning (watch it later).
  plan: svg('<path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4.5-6.5 4.5v-16a1 1 0 0 1 1-1z"/>', 'stroke-width="2"'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'),
  mini: svg('<rect x="2.5" y="4.5" width="19" height="15" rx="2"/><rect x="11.5" y="11" width="7.5" height="6" rx="1.2" fill="currentColor" stroke="none"/>'),
  expand: svg('<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>'),
  // A clock with its hands turning back: what you watched and read lately.
  history: svg('<path d="M3.6 12.5A8.5 8.5 0 1 0 6.2 5.8"/><path d="M3.5 4v4.2h4.2"/><path d="M12 7.6V12l3 1.9"/>', 'stroke-width="2"'),
  check: svg('<path d="M5 12.5l4.2 4.2L19 7"/>', 'stroke-width="2.4"'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 'stroke-width="2.4"'),
  out: svg('<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  minus: svg('<path d="M5 12h14"/>', 'stroke-width="2.4"'),
  words: svg('<rect x="3" y="4" width="18" height="16" rx="3"/><text x="12" y="16" font-size="11" text-anchor="middle" fill="currentColor" stroke="none" font-family="Noto Sans JP, Yu Gothic UI, Meiryo, sans-serif" font-weight="700">あ</text>'),
  trash: svg('<path d="M4 7h16M9.5 7V4h5v3M6.5 7l.8 13h9.4l.8-13M10 11v5.5M14 11v5.5"/>', 'stroke-width="2"'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 'stroke-width="2.2"'),
  back: svg('<path d="M15 5l-7 7 7 7"/>', 'stroke-width="2.2"'),
  back10: svg('<path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v4h4"/><text x="12" y="15.5" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="sans-serif" font-weight="700">10</text>'),
  forward10: svg('<path d="M20 12a8 8 0 1 1-3-6.2"/><path d="M20 4v4h-4"/><text x="12" y="15.5" font-size="7" text-anchor="middle" fill="currentColor" stroke="none" font-family="sans-serif" font-weight="700">10</text>'),
  nextEpisode: svg('<path d="M5 5l10 7-10 7z" fill="currentColor"/><path d="M19 5v14"/>', 'stroke-width="2.2"'),
  volume: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>'),
  muted: svg('<path d="M11 5L6 9H3v6h3l5 4z"/><path d="M16 9l5 6M21 9l-5 6"/>'),
  audio: svg('<path d="M4 7h10M4 12h10M4 17h6"/><circle cx="18" cy="16" r="2.5"/><path d="M20.5 16V6l-3 1"/>'),
  subtitles: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 12h4M13 12h4M7 15.5h7"/>'),
  fullscreen: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  save: svg('<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8V3M8 21v-7h8v7"/>'),
}
