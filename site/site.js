// Rostfrei – Website. Läuft im <head>: leitet von der englischen Startseite auf die
// Sprache des Browsers um (nur bis man selbst eine Sprache wählt), dann Kleinigkeiten.
// Kein Tracking, keine Cookies; gespeichert wird nur die gewählte Sprache (localStorage).
(() => {
  const KEY = 'rostfrei.site.language';
  const html = document.documentElement;
  const langs = (html.dataset.langs || 'en').split(' ');

  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const save = (code) => { try { localStorage.setItem(KEY, code); } catch { /* egal */ } };

  /** Passende Sprache zu den Browsersprachen (wie in der App). */
  function resolve(list) {
    for (const raw of list) {
      const tag = String(raw || '').replace(/_/g, '-').toLowerCase();
      if (!tag) continue;
      const exact = langs.find((c) => c.toLowerCase() === tag);
      if (exact) return exact;
      if (tag.startsWith('zh')) return /hant|tw|hk|mo/.test(tag) ? 'zh-TW' : 'zh-CN';
      const base = tag.split('-')[0];
      const same = langs.find((c) => c.toLowerCase().split('-')[0] === base);
      if (same) return same;
    }
    return 'en';
  }

  if (html.dataset.root === '1') {
    const saved = read();
    const wanted = saved && langs.includes(saved) ? saved
      : resolve(navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]);
    if (wanted !== 'en') {
      location.replace(`${wanted.toLowerCase()}/${location.hash}`);
      return;
    }
  }
  html.classList.add('js');

  document.addEventListener('DOMContentLoaded', () => {
    // Gewählte Sprache merken
    document.addEventListener('click', (event) => {
      const link = event.target.closest('a[data-lang]');
      if (link) save(link.dataset.lang);
    });

    // Sprachmenü: schließen bei Klick daneben oder Escape
    const menu = document.querySelector('.lang-menu');
    if (menu) {
      document.addEventListener('click', (event) => { if (menu.open && !menu.contains(event.target)) menu.open = false; });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); }
      });
    }

    // Designs ausprobieren
    const picks = [...document.querySelectorAll('.theme-picks button')];
    const view = document.querySelector('.theme-view img');
    const choose = (button, focus) => {
      for (const b of picks) {
        const on = b === button;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      if (focus) button.focus();
      if (!view || view.getAttribute('src') === button.dataset.src) return;
      view.classList.add('loading');
      const next = new Image();
      next.onload = next.onerror = () => {
        view.src = button.dataset.src;
        view.alt = button.dataset.alt;
        view.classList.remove('loading');
      };
      next.src = button.dataset.src;
    };
    picks.forEach((button, i) => {
      button.addEventListener('click', () => choose(button));
      button.addEventListener('keydown', (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const dir = getComputedStyle(button).direction === 'rtl' && event.key.startsWith('Arrow') && /Left|Right/.test(event.key) ? -step : step;
        choose(picks[(i + dir + picks.length) % picks.length], true);
      });
    });

    // Sanft einblenden
    const items = document.querySelectorAll('[data-reveal]');
    if (!('IntersectionObserver' in window)) {
      items.forEach((el) => el.classList.add('in'));
      return;
    }
    const seen = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('in');
        seen.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach((el) => seen.observe(el));
  });
})();
