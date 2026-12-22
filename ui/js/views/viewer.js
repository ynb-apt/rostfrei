// Bildbetrachter: Bilder und Videos eines Chats groß ansehen, zoomen,
// verschieben, durchblättern, speichern.

import { copyText, formatFull, h, isTouch, mediaSrc } from '../util.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { mount, toast } from './overlay.js';
import { saveFile } from './download.js';
import { videoPlayer } from './player.js';

const MAX_ZOOM = 8;

/**
 * items: [{ src, thumb?, original?, name?, alt?, author?, date?, video? }]
 * opts: { onOpenExternal(url) } – fragt mit Tor nach, weil der Browser daran vorbei lädt
 */
export function openViewer(items, start = 0, { onOpenExternal } = {}) {
  let index = Math.min(Math.max(start, 0), items.length - 1);
  let item = null;
  let media = null;
  // Zustand der Ansicht: Vergrößerung und Verschiebung in Pixeln
  let zoom = 1;
  let x = 0;
  let y = 0;
  const pointers = new Map();
  let gesture = null;

  const stage = h('div.viewer-stage');
  const caption = h('div.viewer-caption');
  const button = (name, label, onClick, cls = '') => h(`button.icon-btn${cls}`, { type: 'button', title: label, 'aria-label': label, onClick }, icon(name));
  const prev = button('back', t('viewer.previous'), () => go(-1), '.viewer-prev');
  const next = button('back', t('viewer.next'), () => go(1), '.viewer-next');
  const zoomBtn = button('search', t('viewer.zoom'), () => (zoom > 1 ? reset() : zoomTo(2.5)));
  const external = button('external', t('link.openInBrowser'), () => onOpenExternal && onOpenExternal(item.original));
  const link = button('copy', t('common.copyLink'), async () => { if (await copyText(item.original)) toast(t('chat.linkCopied')); });
  const save = button('download', t('download.save'), () => saveFile(item.original, item.name));
  const root = h('div.overlay.viewer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('viewer.title') },
    stage, prev, next,
    h('div.viewer-bar', null, caption, zoomBtn, link, external, save, button('x', t('common.close'), () => close())));

  function apply(animate = false) {
    if (!media || item.video) return;
    media.style.transition = animate ? 'transform .15s ease-out' : 'none';
    media.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
    root.classList.toggle('zoomed', zoom > 1);
  }

  /** Verschiebung begrenzen: Der Bildrand bleibt am Fensterrand. */
  function clamp() {
    const w = media.offsetWidth * zoom;
    const hgt = media.offsetHeight * zoom;
    const mx = Math.max(0, (w - stage.clientWidth) / 2);
    const my = Math.max(0, (hgt - stage.clientHeight) / 2);
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
  }

  /** Vergrößern um einen Punkt (Fensterkoordinaten), der dabei stehen bleibt. */
  function zoomTo(value, px = window.innerWidth / 2, py = window.innerHeight / 2, animate = true) {
    if (!media || item.video) return;
    const to = Math.min(MAX_ZOOM, Math.max(1, value));
    const box = stage.getBoundingClientRect();
    const cx = px - (box.left + box.width / 2);
    const cy = py - (box.top + box.height / 2);
    x = cx - ((cx - x) / zoom) * to;
    y = cy - ((cy - y) / zoom) * to;
    zoom = to;
    clamp();
    apply(animate);
  }

  function reset(animate = true) {
    zoom = 1;
    x = 0;
    y = 0;
    apply(animate);
  }

  function show() {
    item = items[index];
    pointers.clear();
    gesture = null;
    reset(false);
    root.classList.remove('zoomed');
    if (item.video) {
      media = videoPlayer(item.src, { autoplay: true });
    } else {
      media = h('img', { src: item.src, alt: item.alt || '', draggable: 'false' });
      const spinner = h('span.spinner');
      if (item.thumb) media.style.backgroundImage = `url(${JSON.stringify(mediaSrc(item.thumb))})`;
      const done = () => spinner.remove();
      media.addEventListener('load', () => { done(); media.style.backgroundImage = ''; });
      media.addEventListener('error', () => { done(); media.replaceWith(h('p.viewer-error', { text: t('viewer.failed') })); });
      stage.replaceChildren(media, spinner);
    }
    if (item.video) stage.replaceChildren(media);
    const parts = [item.name, items.length > 1 ? t('viewer.position', { index: index + 1, count: items.length }) : null].filter(Boolean);
    caption.replaceChildren(...[
      item.author ? h('b', { text: item.author }) : null,
      item.date ? h('small', { text: formatFull(item.date) }) : null,
      parts.length ? h('small', { text: parts.join(' · ') }) : null,
      item.alt ? h('p', { text: item.alt }) : null,
    ].filter(Boolean));
    prev.hidden = index === 0;
    next.hidden = index === items.length - 1;
    zoomBtn.hidden = !!item.video;
    for (const b of [external, link, save]) b.hidden = !item.original;
    // Nachbarn schon laden, damit das Blättern nicht wartet
    for (const n of [index - 1, index + 1]) if (items[n] && !items[n].video) new Image().src = mediaSrc(items[n].src);
  }

  function go(step) {
    if (!items[index + step]) return;
    index += step;
    show();
  }

  // ------------------------------------------------------- Maus und Finger
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomTo(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY, false);
  }, { passive: false });
  stage.addEventListener('dblclick', (e) => {
    if (e.target === media) (zoom > 1 ? reset() : zoomTo(2.5, e.clientX, e.clientY));
  });

  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };
  let lastTap = 0;
  stage.addEventListener('pointerdown', (e) => {
    if (item.video || e.button > 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* Zeiger schon weg */ }
    if (pointers.size === 2) gesture = { pinch: spread().d, zoom, moved: true };
    else gesture = { startX: e.clientX, startY: e.clientY, x, y, moved: false, onImage: e.target === media, touch: e.pointerType !== 'mouse' };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !gesture) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && gesture.pinch) {
      const s = spread();
      zoomTo((gesture.zoom * s.d) / gesture.pinch, s.cx, s.cy, false);
      return;
    }
    if (gesture.pinch) return;
    const dx = e.clientX - gesture.startX;
    const dy = e.clientY - gesture.startY;
    if (Math.hypot(dx, dy) > 6) gesture.moved = true;
    if (!gesture.moved) return;
    if (zoom > 1) {
      x = gesture.x + dx;
      y = gesture.y + dy;
      clamp();
      apply();
    } else if (gesture.touch && media) {
      // Wischen: seitlich blättern, senkrecht schließen
      media.style.transition = 'none';
      media.style.transform = `translate(${dx}px, ${dy}px)`;
    }
  });
  const release = (e) => {
    if (!pointers.delete(e.pointerId) || !gesture) return;
    if (pointers.size) {
      // Von zwei Fingern auf einen: ab hier wieder verschieben
      const [p] = pointers.values();
      gesture = { startX: p.x, startY: p.y, x, y, moved: true, touch: true };
      return;
    }
    const g = gesture;
    gesture = null;
    if (g.pinch) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.moved) {
      if (!g.onImage) close();
      else if (g.touch) {
        // Doppeltippen vergrößert (dblclick kommt auf Touch nicht überall an)
        if (e.timeStamp - lastTap < 300) (zoom > 1 ? reset() : zoomTo(2.5, e.clientX, e.clientY));
        lastTap = e.timeStamp;
      }
      return;
    }
    if (zoom > 1 || !g.touch) return;
    if (Math.abs(dy) > 90 && Math.abs(dy) > Math.abs(dx)) close();
    else if (dx < -60 && items[index + 1]) go(1);
    else if (dx > 60 && items[index - 1]) go(-1);
    else apply(true);
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); gesture = null; apply(true); });

  const onKey = (e) => {
    if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === '+' || e.key === '=') zoomTo(zoom * 1.4);
    else if (e.key === '-') zoomTo(zoom / 1.4);
    else if (e.key === '0') reset();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener('keydown', onKey, true);
  const close = mount(root, () => {
    document.removeEventListener('keydown', onKey, true);
    stage.replaceChildren(); // hält ein laufendes Video an
  });
  if (isTouch()) root.classList.add('touch');
  show();
  return close;
}
