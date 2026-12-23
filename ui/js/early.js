// Läuft vor dem ersten Zeichnen (siehe index.html), damit beim Start nicht kurz das
// Standarddesign aufblitzt. Gleich danach übernimmt appearance.js.
(() => {
  try {
    const cache = JSON.parse(localStorage.getItem('rf.look') || 'null');
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const look = cache && cache.auto ? cache[dark ? 'dark' : 'light'] : cache;
    if (!look || !look.vars || !look.vars['--bg-2']) return;
    const { style } = document.documentElement;
    style.colorScheme = look.scheme;
    style.setProperty('--bg-2', look.vars['--bg-2']);
  } catch {
    /* kein oder kaputter Zwischenspeicher */
  }
})();
