// icons — one-colour line symbols on a 24×24 grid. They take the text colour,
// so they fit every theme; emoji bring their own colours and look different on
// every phone.

const PATHS = {
  map: 'M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14',
  ar: 'M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4M12 8.5l3 1.7v3.6l-3 1.7-3-1.7v-3.6z',
  nearby: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 12l5-6M12 16a4 4 0 1 0 0-8',
  settings: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  inventory: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2',
  chat: 'M4 5h16v11h-9l-5 4v-4H4z',
  friends: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6.5 6.5 0 0 1 3.5 5.5',
  quests: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  minimap: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5z',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  locate: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 2v5M12 17v5M2 12h5M17 12h5',
  layers: 'M12 4l9 5-9 5-9-5zM3 14l9 5 9-5',
  goggles: 'M3 8h18v8h-6l-3-3-3 3H3z',
  account: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
  language: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3.5 5 3.5 13 0 18M12 3c-3.5 5-3.5 13 0 18',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  tracking: 'M4 4h5v5H4zM15 4h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z',
  devices: 'M5 9a10 10 0 0 1 14 0M8 13a6 6 0 0 1 8 0M12 18v.5',
  system: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3v6M12 15v6M3 12h6M15 12h6',
  debug: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
  help: 'M9 9a3 3 0 1 1 4 2.8c-1 .5-1 1.2-1 2.2M12 17.5v.3M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  plane: 'M12 3c1 0 1.5 1 1.500 2.500V10l7.500 4.500v2L13.500 14v4l2.500 2v1.500L12 20.500 8 21.500V20l2.500-2v-4L3 16.500v-2L10.500 10V5.500C10.500 4 11 3 12 3z',
  ship: 'M4 14h16l-2.500 5h-11zM7 14V9h10v5M12 9V4M2 21.500h20',
  car: 'M3 16v-4l2.500-5h13L21 12v4zM3 12h18M7 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM17 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8',
  pocket: 'M5 4h14v9a7 7 0 0 1-14 0zM5 8.500h14',
  info: 'M12 11v6M12 7.2v.3M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
}

/** SVG markup for a symbol; `name` may also be a path (scan modes bring theirs). */
export function icon(name, size = 22) {
  const d = PATHS[name] || name
  return `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`
}
