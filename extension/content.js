'use strict';
// Läuft in der isolierten Welt der Erweiterung; die Seite kann nicht darauf zugreifen.
if (!window.__cfx) window.__cfx = (() => {
  const page = window.wrappedJSObject;
  const refs = new Map();
  const ids = new WeakMap();
  let nextRef = 1;
  const pageNotes = { dialogs: [], popups: [] };

  const refOf = (el) => {
    if (!ids.has(el)) { ids.set(el, `ref_${nextRef++}`); refs.set(ids.get(el), new WeakRef(el)); }
    return ids.get(el);
  };
  const byRef = (ref) => {
    const el = refs.get(ref)?.deref();
    if (!el?.isConnected) throw new Error(`${ref} no longer exists on the page. Call read_page or find again.`);
    return el;
  };
  const squash = (s, n = 120) => {
    s = (s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  };

  // -------------------------------------------------------------- Elemente beschreiben

  const INPUT_ROLES = { button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox' };
  const TAG_ROLES = { button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button', nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', aside: 'complementary', form: 'form', table: 'table', tr: 'row', td: 'cell', th: 'columnheader', ul: 'list', ol: 'list', li: 'listitem', img: 'image', dialog: 'dialog', article: 'article', section: 'section', iframe: 'iframe', frame: 'iframe', video: 'video', audio: 'audio', option: 'option' };
  const WIDGETS = new Set(['button', 'link', 'checkbox', 'radio', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem', 'gridcell']);
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'br']);

  function roleOf(el) {
    const explicit = el.getAttribute('role')?.trim().split(/\s+/)[0];
    if (explicit && explicit !== 'presentation' && explicit !== 'none') return explicit;
    const tag = el.localName;
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (tag === 'input') return INPUT_ROLES[el.type] || 'textbox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    return TAG_ROLES[tag] || '';
  }
  const isInteractive = (el, role) => WIDGETS.has(role) || el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && el.tabIndex >= 0);

  function nameOf(el, role) {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = squash(by.split(/\s+/).map((id) => el.getRootNode().getElementById?.(id)?.textContent || '').join(' '));
      if (t) return t;
    }
    const direct = squash(el.getAttribute('aria-label'));
    if (direct) return direct;
    if (el.labels?.length) {
      const t = squash([...el.labels].map((l) => l.innerText).join(' '));
      if (t) return t;
    }
    if (el.localName === 'input' && ['submit', 'button', 'reset'].includes(el.type)) return squash(el.value || el.type);
    const attr = squash(el.getAttribute('alt') || el.getAttribute('placeholder') || el.getAttribute('title'));
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return attr || squash(el.getAttribute('name'));
    if (role === 'heading' || isInteractive(el, role)) return squash(el.innerText || el.textContent) || attr || squash(el.querySelector('img[alt],svg title')?.getAttribute('alt') || el.querySelector('svg title')?.textContent);
    return attr;
  }

  const visible = (el) => el.checkVisibility({ visibilityProperty: true });
  function inView(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  function details(el, role) {
    const d = [];
    const tag = el.localName;
    if (tag === 'input' || tag === 'textarea') {
      if (el.type === 'checkbox' || el.type === 'radio') d.push(el.checked ? 'checked' : 'unchecked');
      else if (el.type === 'password') d.push(`type=password${el.value ? ' (filled)' : ''}`);
      else if (INPUT_ROLES[el.type] !== 'button') {
        if (!['text', 'textarea'].includes(el.type)) d.push(`type=${el.type}`);
        if (el.value) d.push(`value=${JSON.stringify(squash(el.value, 200))}`);
      }
    } else if (tag === 'select') {
      d.push(`selected=${JSON.stringify([...el.selectedOptions].map((o) => squash(o.label)).join(', '))}`);
      const options = [...el.options];
      d.push(`options=${JSON.stringify(options.slice(0, 30).map((o) => squash(o.label, 60)))}${options.length > 30 ? ` +${options.length - 30} more` : ''}`);
    }
    if (role === 'link' && el.href) d.push(`href=${squash(el.href, 200)}`);
    if (role === 'heading' && /^h\d$/.test(tag)) d.push(`level=${tag[1]}`);
    for (const a of ['checked', 'expanded', 'selected', 'pressed', 'current']) {
      const v = el.getAttribute(`aria-${a}`);
      if (v) d.push(`${a}=${v}`);
    }
    if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') d.push('disabled');
    if (document.activeElement === el) d.push('focused');
    return d;
  }
  const lineFor = (el, role, prefix) => [role || el.localName, JSON.stringify(nameOf(el, role)), `[${prefix}${refOf(el)}]`, ...details(el, role)].filter((p) => p !== '""').join(' ');

  const childrenOf = (el) => {
    if (el.localName === 'slot') { const a = el.assignedNodes(); return a.length ? a : el.childNodes; }
    return (el.openOrClosedShadowRoot || el).childNodes;
  };

  function readPage({ filter, viewportOnly, ref, max, prefix }) {
    const lines = [];
    let chars = 0;
    let truncated = false;
    const add = (depth, text, extra) => {
      const t = '  '.repeat(Math.min(depth, 20)) + text;
      chars += t.length + 1;
      if (chars > max) truncated = true; else lines.push({ text: t, ...extra });
    };
    const walk = (node, depth, parentName) => {
      if (truncated) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = squash(node.data, 1000);
        if (filter === 'all' && t && !(parentName && parentName.includes(squash(t))) && (!viewportOnly || inView(node.parentElement))) add(depth, `text ${JSON.stringify(t)}`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.localName) || node.getAttribute('aria-hidden') === 'true') return;
      const contents = getComputedStyle(node).display === 'contents';
      if (!contents && !node.checkVisibility()) return;
      const shown = contents || visible(node);
      const role = roleOf(node);
      let next = depth;
      let name = parentName;
      if (role === 'iframe') {
        if (shown && inFrameView(node, viewportOnly)) add(depth, `iframe ${JSON.stringify(nameOf(node, role))}`, { frameId: browser.runtime.getFrameId(node) });
        return;
      }
      const interactive = isInteractive(node, role);
      if (shown && (interactive || (filter === 'all' && role)) && (!viewportOnly || inView(node))) {
        // Reine Gliederungselemente ohne Namen kosten nur Platz.
        const structural = ['section', 'listitem', 'cell', 'row'].includes(role) && !nameOf(node, role);
        add(depth, structural ? role : lineFor(node, role, prefix));
        next++;
        name = nameOf(node, role);
      }
      if (['select', 'textarea', 'svg'].includes(node.localName)) return;
      for (const c of childrenOf(node)) walk(c, next, name);
    };
    walk(ref ? byRef(ref) : document.body || document.documentElement, 0, '');
    return { lines, truncated };
  }
  const inFrameView = (el, only) => !only || inView(el);

  function* allElements(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.openOrClosedShadowRoot) yield* allElements(el.openOrClosedShadowRoot);
    }
  }

  function find({ query, prefix }) {
    const q = squash(query, 300).toLowerCase();
    const words = q.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
    if (!words.length) words.push(q);
    const hits = [];
    for (const el of allElements(document)) {
      if (SKIP.has(el.localName)) continue;
      const role = roleOf(el);
      const interactive = isInteractive(el, role);
      const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
      if (!interactive && !role && !own) continue;
      const name = nameOf(el, role) || (own ? squash(el.textContent) : '');
      const hay = [role, name, el.type, el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('title')].join(' ').toLowerCase();
      const n = words.filter((w) => hay.includes(w)).length;
      if (!n || !visible(el)) continue;
      const score = n / words.length * 10 + (name.toLowerCase().includes(q) ? 5 : 0) + (name.toLowerCase() === q ? 5 : 0) + (interactive ? 3 : 0) - name.length / 100;
      hits.push({ el, role, name, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, 20).map(({ el, role, name, score }) => ({
      score, text: lineFor(el, role, prefix) + (role ? '' : ` ${JSON.stringify(name)}`),
    }));
  }

  // -------------------------------------------------------------- Dialoge und Pop-ups während einer Aktion

  let restore = null;
  function guard(accept) {
    restore?.();
    pageNotes.dialogs = [];
    pageNotes.popups = [];
    const patched = {};
    let live = true;
    const patch = (name, fn) => {
      const original = page[name];
      const replacement = fn(original);
      // Hat die Seite sich unsere Fassung gemerkt, reicht diese nach der Aktion nur noch durch.
      page[name] = exportFunction((...args) => (live ? replacement(...args) : Reflect.apply(original, page, args)), window);
      // Zurücklesen: exportFunction liefert einen anderen Wrapper, als page[name] später zeigt.
      patched[name] = { original, ours: page[name] };
    };
    patch('alert', () => (m) => { pageNotes.dialogs.push(`The page showed alert(${JSON.stringify(squash(String(m), 500))}).`); });
    patch('confirm', () => (m) => { pageNotes.dialogs.push(`The page asked confirm(${JSON.stringify(squash(String(m), 500))}); answered ${accept ? 'OK' : 'Cancel'}.`); return accept; });
    patch('prompt', () => (m) => { pageNotes.dialogs.push(`The page asked prompt(${JSON.stringify(squash(String(m), 500))}); it was cancelled.`); return null; });
    patch('open', (original) => (url, ...rest) => {
      const win = Reflect.apply(original, page, [url, ...rest]);
      // Ohne echte Nutzergeste blockiert Firefox Pop-ups; dann öffnet die Erweiterung den Tab.
      if (!win && url) { try { pageNotes.popups.push(new URL(String(url), document.baseURI).href); } catch {} }
      return win;
    });
    const timer = setTimeout(() => restore?.(), 1500);
    restore = () => {
      clearTimeout(timer);
      restore = null;
      live = false;
      for (const [name, { original, ours }] of Object.entries(patched)) if (page[name] === ours) page[name] = original;
    };
  }

  // -------------------------------------------------------------- Maus

  function deepAt(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el?.openOrClosedShadowRoot) {
      const inner = el.openOrClosedShadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }
  const isFrame = (el) => el?.localName === 'iframe' || el?.localName === 'frame';

  function frameAt({ x, y }) {
    const el = deepAt(x, y);
    if (!isFrame(el)) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return { frameId: browser.runtime.getFrameId(el), x: x - r.left - el.clientLeft - parseFloat(s.paddingLeft), y: y - r.top - el.clientTop - parseFloat(s.paddingTop) };
  }

  const contains = (outer, inner) => {
    for (let n = inner; n; n = n.parentNode || n.host) if (n === outer) return true;
    return false;
  };

  function aim({ ref, x, y }) {
    if (!ref) {
      const el = deepAt(x, y);
      if (!el) throw new Error('There is no element at this position.');
      return { el, x, y, note: '' };
    }
    const el = byRef(ref);
    if (!inView(el) || !contains(el, deepAt(...center(el)))) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const [cx, cy] = center(el);
    const hit = deepAt(cx, cy);
    const ok = hit && contains(el, hit);
    return { el: ok ? hit : el, x: cx, y: cy, note: ok || !hit ? '' : ` Note: the element is covered by <${hit.localName}> ${JSON.stringify(squash(hit.textContent, 60))}; the event was sent to it anyway.` };
  }
  const center = (el) => {
    const r = [...el.getClientRects()].find((c) => c.width && c.height) || el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };

  const mods = (s) => {
    const m = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    for (const p of (s || '').toLowerCase().split('+').filter(Boolean)) {
      const key = { ctrl: 'ctrlKey', control: 'ctrlKey', strg: 'ctrlKey', shift: 'shiftKey', alt: 'altKey', option: 'altKey', cmd: 'metaKey', meta: 'metaKey', win: 'metaKey' }[p];
      if (!key) throw new Error(`Unknown modifier: ${p}`);
      m[key] = true;
    }
    return m;
  };

  function fire(el, type, x, y, extra = {}) {
    const pointer = type.startsWith('pointer');
    const Ctor = pointer ? PointerEvent : MouseEvent;
    const flat = /enter$|leave$/.test(type);
    return el.dispatchEvent(new Ctor(type, {
      bubbles: !flat, cancelable: !flat, composed: true, view: window, clientX: x, clientY: y, screenX: window.mozInnerScreenX + x, screenY: window.mozInnerScreenY + y,
      ...(pointer ? { pointerId: 1, pointerType: 'mouse', isPrimary: true } : {}), ...extra,
    }));
  }

  let hovered = null;
  function moveTo(el, x, y, extra) {
    if (hovered !== el) {
      if (hovered?.isConnected) for (const t of ['pointerout', 'mouseout']) fire(hovered, t, x, y, { ...extra, relatedTarget: el });
      for (let n = hovered; n; n = n.parentElement) if (!contains(n, el)) { fire(n, 'pointerleave', x, y, extra); fire(n, 'mouseleave', x, y, extra); }
      for (const t of ['pointerover', 'mouseover']) fire(el, t, x, y, extra);
      for (let n = el; n; n = n.parentElement) if (!hovered || !contains(n, hovered)) { fire(n, 'pointerenter', x, y, extra); fire(n, 'mouseenter', x, y, extra); }
      hovered = el;
    }
    fire(el, 'pointermove', x, y, extra);
    fire(el, 'mousemove', x, y, extra);
  }

  function focusOn(el) {
    let n = el;
    while (n && !(n.matches?.('a[href],button,input,select,textarea,summary,[tabindex],iframe') || (n.isContentEditable && !n.parentElement?.isContentEditable))) n = n.parentElement || n.getRootNode().host;
    const label = el.closest('label');
    if (!n && label?.control) n = label.control;
    if (!n) return deepActive()?.blur?.();
    setFocus(n);
  }
  function setFocus(el) {
    const before = deepActive();
    if (before === el) return;
    el.focus({ preventScroll: true });
    // Ist das Fenster im Hintergrund, meldet Firefox der Seite den Fokuswechsel nicht selbst.
    if (!document.hasFocus()) {
      if (before && before !== document.body) for (const [t, bubbles] of [['blur', false], ['focusout', true]]) before.dispatchEvent(new FocusEvent(t, { bubbles, composed: true, relatedTarget: el }));
      for (const [t, bubbles] of [['focus', false], ['focusin', true]]) el.dispatchEvent(new FocusEvent(t, { bubbles, composed: true, relatedTarget: before }));
    }
  }
  function deepActive() {
    let el = document.activeElement;
    while (el?.openOrClosedShadowRoot?.activeElement) el = el.openOrClosedShadowRoot.activeElement;
    return el;
  }
  const label = (el) => { const r = roleOf(el); return squash(`${r || `<${el.localName}>`} ${JSON.stringify(nameOf(el, r) || squash(el.textContent, 60))}`, 160); };

  function press(el, x, y, m, button, detail) {
    const buttons = button === 2 ? 2 : 1;
    fire(el, 'pointerdown', x, y, { ...m, button, buttons });
    if (fire(el, 'mousedown', x, y, { ...m, button, buttons, detail })) focusOn(el);
    if (!el.isConnected) el = deepAt(x, y) || el;
    fire(el, 'pointerup', x, y, { ...m, button });
    fire(el, 'mouseup', x, y, { ...m, button, detail });
    return el;
  }

  function click(el, x, y, m, detail) {
    // Links in neue Tabs würde Firefox als Pop-up blockieren: selbst öffnen.
    const link = el.closest('a[href],area[href]');
    const base = document.querySelector('base[target]')?.target;
    const target = link?.target || base || '';
    const newTab = link && /^https?:$/.test(link.protocol) && (m.ctrlKey || m.metaKey || (target && !['_self', '_top', '_parent'].includes(target)));
    const takeOver = (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      pageNotes.popups.push(link.href);
    };
    if (newTab) window.addEventListener('click', takeOver, { once: true });
    fire(el, 'click', x, y, { ...m, detail });
    window.removeEventListener('click', takeOver);
  }

  function mouse(args) {
    const { action, accept } = args;
    guard(accept);
    const { el, x, y, note } = aim(args);
    const m = mods(args.modifiers);
    const what = label(args.ref ? byRef(args.ref) : el.closest('a,button,label,[role]') || el);
    if (el.matches(':disabled')) return { what: `${what} is disabled; nothing was clicked.` };
    moveTo(el, x, y, m);
    if (action === 'hover') return { what: `Hovering over ${what}. CSS :hover styles are not triggered.${note}` };
    if (action === 'right_click') {
      fire(press(el, x, y, m, 2, 1), 'contextmenu', x, y, { ...m, button: 2 });
      return { what: `Right-clicked ${what}. Firefox's own context menu does not open.${note}` };
    }
    const times = { left_click: 1, double_click: 2, triple_click: 3 }[action];
    if (el.localName === 'select' && times === 1) { setFocus(el); return { what: `Focused ${what}. Its native list cannot be opened; use form_input to choose an option.` }; }
    for (let i = 1; i <= times; i++) {
      const t = press(el, x, y, m, 0, i);
      click(t, x, y, m, i);
      if (i === 2) fire(t, 'dblclick', x, y, { ...m, detail: 2 });
    }
    if (times > 1) {
      if (typeof el.select === 'function') el.select();
      else if (times === 3) getSelection().selectAllChildren(el);
      else {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos) { const s = getSelection(); s.collapse(pos.offsetNode, pos.offset); s.modify('move', 'backward', 'word'); s.modify('extend', 'forward', 'word'); }
      }
    }
    return { what: `Clicked ${what}.${note}` };
  }

  async function drag({ from, to, accept }) {
    guard(accept);
    const start = deepAt(from.x, from.y);
    if (!start) throw new Error('There is no element at the start position.');
    const src = start.closest('[draggable="true"]');
    const held = { button: 0, buttons: 1 };
    moveTo(start, from.x, from.y);
    fire(start, 'pointerdown', from.x, from.y, held);
    fire(start, 'mousedown', from.x, from.y, held);
    const data = src && new DataTransfer();
    const dnd = (el, type, x, y) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }));
    if (src) dnd(src, 'dragstart', from.x, from.y);
    let last = null;
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const x = from.x + (to.x - from.x) * i / steps;
      const y = from.y + (to.y - from.y) * i / steps;
      const over = deepAt(x, y) || start;
      if (src) {
        if (over !== last) { dnd(over, 'dragenter', x, y); if (last) dnd(last, 'dragleave', x, y); }
        dnd(over, 'dragover', x, y);
      } else {
        // Regler und ähnliche Elemente erwarten die Bewegungen beim Startelement (Pointer Capture).
        const dest = start.localName === 'input' ? start : over;
        fire(dest, 'pointermove', x, y, held);
        fire(dest, 'mousemove', x, y, held);
      }
      last = over;
      await new Promise((r) => setTimeout(r, 16));
    }
    if (src) { dnd(last, 'drop', to.x, to.y); dnd(src, 'dragend', to.x, to.y); }
    fire(last, 'pointerup', to.x, to.y, { button: 0 });
    fire(last, 'mouseup', to.x, to.y, { button: 0 });
    return { what: `Dragged ${label(src || start)}${start.type === 'range' ? '. For sliders, form_input is more reliable' : ''}.` };
  }

  function scrollTo({ ref }) {
    const el = byRef(ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    return { what: `Scrolled to ${label(el)}.` };
  }

  function scroll({ ref, x, y, direction, amount }) {
    const px = 100 * amount;
    const dx = { left: -px, right: px }[direction] || 0;
    const dy = { up: -px, down: px }[direction] || 0;
    const el = (ref ? byRef(ref) : deepAt(x ?? innerWidth / 2, y ?? innerHeight / 2)) || document.documentElement;
    if (!el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, deltaX: dx, deltaY: dy, clientX: x || 0, clientY: y || 0 }))) return { what: 'The page handled the scroll itself.' };
    const root = document.scrollingElement || document.documentElement;
    const moved = (n) => {
      const before = [n.scrollLeft, n.scrollTop];
      n.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      return n.scrollLeft !== before[0] || n.scrollTop !== before[1];
    };
    for (let n = el; n && n !== root; n = n.parentElement || n.getRootNode().host) {
      if (/auto|scroll|overlay/.test(getComputedStyle(n)[dx ? 'overflowX' : 'overflowY']) && moved(n)) return { what: `Scrolled ${label(n)} ${direction}.` };
    }
    if (moved(root)) return { what: `Scrolled the page ${direction}, now at ${Math.round(root.scrollTop)} of ${root.scrollHeight - root.clientHeight} px.` };
    return { what: `Nothing scrolled ${direction}; already at the end.` };
  }

  // -------------------------------------------------------------- Tastatur

  const isText = (el) => el && ((el.localName === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color'].includes(el.type)) || el.localName === 'textarea' || el.isContentEditable);
  const CODES = { Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36 };
  const ALIASES = { return: 'Enter', enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', del: 'Delete', esc: 'Escape', escape: 'Escape', space: ' ', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' };

  function keyEvent(el, type, key, m) {
    const upper = key.length === 1 ? key.toUpperCase() : '';
    const code = key === ' ' ? 'Space' : /^[A-Z]$/.test(upper) ? `Key${upper}` : /^\d$/.test(key) ? `Digit${key}` : key.length > 1 ? key : '';
    const f = /^F(\d+)$/.exec(key);
    const keyCode = CODES[key] || (f ? 111 + Number(f[1]) : /^[A-Z0-9]$/.test(upper) ? upper.charCodeAt(0) : 0);
    const charCode = type === 'keypress' && key.length === 1 ? key.codePointAt(0) : 0;
    return el.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, key, code, keyCode: charCode || keyCode, charCode, ...m }));
  }

  function insert(el, text) {
    if (el.matches(':disabled') || el.readOnly) throw new Error('The focused field is read-only or disabled.');
    if (document.execCommand('insertText', false, text)) return;
    if (el.isContentEditable) throw new Error('The editor did not accept the text.');
    let ok = true;
    try { el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end'); } catch { ok = false; }
    if (!ok) el.value += text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
  }

  async function type({ text, accept }) {
    guard(accept);
    let el = deepActive();
    if (!isText(el)) throw new Error('No text field is focused. Click one first.');
    if (el.type === 'password') throw new Error('Passwords must be entered by the user in Firefox.');
    if (text.length > 300 || ['date', 'time', 'month', 'week', 'datetime-local'].includes(el.type)) {
      if (el.localName === 'input' && ['date', 'time', 'month', 'week', 'datetime-local'].includes(el.type)) throw new Error('Use form_input for date and time fields.');
      insert(el, text);
    } else {
      for (const ch of text.replace(/\r\n?/g, '\n')) {
        el = deepActive();
        if (!isText(el)) throw new Error('The text field lost focus while typing; the text may be incomplete.');
        if (ch === '\n') doKey('Enter', mods(''));
        else {
          const go = keyEvent(el, 'keydown', ch, {}) && keyEvent(el, 'keypress', ch, {});
          if (go) insert(el, ch);
          keyEvent(el, 'keyup', ch, {});
        }
        if (text.length < 80) await new Promise((r) => setTimeout(r, 5));
      }
    }
    el = deepActive();
    const now = isText(el) ? squash(el.isContentEditable ? el.innerText : el.value, 200) : null;
    return { what: `Typed ${text.length} characters.${now === null ? '' : ` Field now contains ${JSON.stringify(now)}`}` };
  }

  function tabbables() {
    return [...allElements(document)].filter((n) => n.tabIndex >= 0 && (n.matches('a[href],button,input,select,textarea,summary,iframe,[tabindex]') || n.isContentEditable) && !n.matches(':disabled') && visible(n))
      .map((el, i) => ({ el, i })).sort((a, b) => (a.el.tabIndex || 1e9) - (b.el.tabIndex || 1e9) || a.i - b.i).map((t) => t.el);
  }

  function submit(el) {
    const form = el.form;
    if (!form) return;
    const button = [...form.elements].find((b) => (b.localName === 'button' && b.type === 'submit') || (b.localName === 'input' && ['submit', 'image'].includes(b.type)));
    if (button) { if (!button.disabled) { const [x, y] = center(button); fire(button, 'click', x, y); } } else if ([...form.elements].filter(isText).length === 1) form.requestSubmit();
  }

  function defaultAction(el, key, m) {
    const text = isText(el);
    const edit = el.isContentEditable;
    const field = text && !edit;
    if (m.ctrlKey || m.metaKey) {
      const k = key.toLowerCase();
      if (k === 'a') { if (field) el.select(); else if (edit) getSelection().selectAllChildren(el); else document.execCommand('selectAll'); } else if (k === 'z') document.execCommand(m.shiftKey ? 'redo' : 'undo');
      else if (k === 'y') document.execCommand('redo');
      else if (['c', 'x', 'v'].includes(k)) throw new Error('Clipboard shortcuts are not supported. Use type to insert text.');
      else if (field && (k === 'home' || k === 'end')) { const p = k === 'home' ? 0 : el.value.length; el.setSelectionRange(p, p); }
      return;
    }
    if (m.altKey) return;
    const arrow = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[key];
    switch (key) {
      case 'Enter':
        if (edit) document.execCommand(m.shiftKey ? 'insertLineBreak' : 'insertParagraph');
        else if (el.localName === 'textarea') insert(el, '\n');
        else if (el.matches('a[href],button,summary,input[type=submit],input[type=button],input[type=reset],input[type=image]')) { const [x, y] = center(el); click(el, x, y, m, 0); } else if (el.localName === 'input') submit(el);
        return;
      case ' ':
        if (text) insert(el, ' ');
        else if (el.matches('button,summary,input')) { const [x, y] = center(el); click(el, x, y, m, 0); } else window.scrollBy({ top: innerHeight * 0.9, behavior: 'instant' });
        return;
      case 'Tab': {
        const list = tabbables();
        const i = list.indexOf(el);
        const next = list[(i + (m.shiftKey ? -1 : 1) + list.length) % list.length];
        if (next) { setFocus(next); if (isText(next) && next.select) next.select(); }
        return;
      }
      case 'Backspace': if (text) document.execCommand('delete'); return;
      case 'Delete': if (text) document.execCommand('forwardDelete'); return;
      default:
    }
    if (key.length === 1) { if (text) insert(el, key); return; }
    if (el.localName === 'select' && arrow) {
      const i = el.selectedIndex + arrow;
      if (i >= 0 && i < el.options.length) { el.selectedIndex = i; changed(el); }
    } else if (el.localName === 'input' && ['number', 'range'].includes(el.type) && (key === 'ArrowUp' || key === 'ArrowDown' || (arrow && el.type === 'range'))) {
      if (key === 'ArrowUp' || key === 'ArrowRight') el.stepUp(); else el.stepDown();
      changed(el);
    } else if (el.localName === 'input' && el.type === 'radio' && arrow) {
      const group = [...(el.form || document).querySelectorAll('input[type=radio]')].filter((r) => r.name === el.name && !r.disabled);
      const next = group[(group.indexOf(el) + arrow + group.length) % group.length];
      setFocus(next); const [x, y] = center(next); fire(next, 'click', x, y);
    } else if (edit && (arrow || key === 'Home' || key === 'End')) {
      const unit = key === 'Home' || key === 'End' ? 'lineboundary' : /Up|Down/.test(key) ? 'line' : 'character';
      getSelection().modify(m.shiftKey ? 'extend' : 'move', arrow < 0 || key === 'Home' ? 'backward' : 'forward', unit);
    } else if (field && el.selectionStart !== null && (/Left|Right/.test(key) || key === 'Home' || key === 'End')) {
      const back = el.selectionDirection === 'backward';
      const head = back ? el.selectionStart : el.selectionEnd;
      const anchor = back ? el.selectionEnd : el.selectionStart;
      const pos = key === 'Home' ? 0 : key === 'End' ? el.value.length : Math.max(0, Math.min(el.value.length, head + arrow));
      if (m.shiftKey) el.setSelectionRange(Math.min(anchor, pos), Math.max(anchor, pos), pos < anchor ? 'backward' : 'forward');
      else el.setSelectionRange(pos, pos);
    } else if (!text) {
      const by = { ArrowUp: [0, -40], ArrowDown: [0, 40], ArrowLeft: [-40, 0], ArrowRight: [40, 0], PageUp: [0, -innerHeight * 0.9], PageDown: [0, innerHeight * 0.9], Home: [0, -1e7], End: [0, 1e7] }[key];
      if (by) window.scrollBy({ left: by[0], top: by[1], behavior: 'instant' });
    }
  }

  function doKey(key, m) {
    const el = deepActive() || document.body;
    if (el.type === 'password' && key.length === 1 && !m.ctrlKey && !m.metaKey) throw new Error('Passwords must be entered by the user in Firefox.');
    let go = keyEvent(el, 'keydown', key, m);
    if (go && (key.length === 1 || key === 'Enter') && !m.ctrlKey && !m.metaKey) go = keyEvent(el, 'keypress', key, m);
    if (go) defaultAction(el, key, m);
    keyEvent(el.isConnected ? deepActive() || el : document.body, 'keyup', key, m);
  }

  function key({ keys, repeat, accept }) {
    guard(accept);
    const combos = keys.trim().split(/\s+/).map((combo) => {
      const parts = combo === '+' ? ['+'] : combo.split('+');
      const raw = parts.pop() || '+';
      const m = mods(parts.filter(Boolean).join('+'));
      const name = ALIASES[raw.toLowerCase()] || (/^f\d+$/i.test(raw) ? raw.toUpperCase() : raw);
      if (name.length > 1 && !CODES[name] && !/^F\d+$/.test(name)) throw new Error(`Unknown key: ${raw}`);
      return [m.shiftKey && name.length === 1 ? name.toUpperCase() : name, m];
    });
    for (let i = 0; i < repeat; i++) for (const [k, m] of combos) doKey(k, m);
    const el = deepActive();
    return { what: `Pressed ${keys}${repeat > 1 ? ` x${repeat}` : ''}.${el && el !== document.body ? ` Focus: ${label(el)}` : ''}` };
  }

  // -------------------------------------------------------------- Formulare

  function changed(el) {
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function formInput({ ref, value }) {
    guard(false);
    let el = byRef(ref);
    if (el.localName === 'label' && el.control) el = el.control;
    if (el.matches(':disabled') || el.readOnly) throw new Error('This field is disabled or read-only.');
    if (el.type === 'password') throw new Error('Passwords must be entered by the user in Firefox.');
    if (el.type === 'file') throw new Error('File uploads are not supported; ask the user to choose the file.');
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    setFocus(el);
    if (el.localName === 'select') {
      const want = String(value).trim().toLowerCase();
      const options = [...el.options];
      const o = options.find((x) => x.value === String(value)) || options.find((x) => x.label.trim().toLowerCase() === want) || options.find((x) => want && x.label.toLowerCase().includes(want));
      if (!o) throw new Error(`No option ${JSON.stringify(value)}. Available: ${options.slice(0, 50).map((x) => x.label.trim()).join(', ')}`);
      if (el.multiple) o.selected = true; else el.value = o.value;
      if (!el.multiple && !o.selected) el.selectedIndex = o.index;
      changed(el);
      return { what: `Selected ${JSON.stringify(o.label.trim())}.` };
    }
    if (el.type === 'checkbox' || el.type === 'radio' || ['checkbox', 'switch', 'radio'].includes(el.getAttribute('role'))) {
      const state = () => ('checked' in el ? el.checked : el.getAttribute('aria-checked') === 'true');
      const want = value === true || /^(true|on|yes|1|ja)$/i.test(String(value));
      if (state() !== want) { const [x, y] = center(el); fire(el, 'click', x, y); }
      return { what: `${label(el)} is ${state() ? 'checked' : 'unchecked'}.${state() !== want ? ' The page did not accept the change yet; check it.' : ''}` };
    }
    if (el.isContentEditable) {
      getSelection().selectAllChildren(el);
      if (!document.execCommand('insertText', false, String(value))) throw new Error('The editor did not accept the text.');
      return { what: `Set the editor to ${JSON.stringify(squash(el.innerText, 200))}.` };
    }
    if (el.localName !== 'input' && el.localName !== 'textarea') throw new Error(`${label(el)} is not a form field.`);
    // Über die Xray-Sicht greift der native Setter, den auch React & Co. als Eingabe erkennen.
    el.value = String(value);
    changed(el);
    if (el.value !== String(value)) return { what: `The field now contains ${JSON.stringify(el.value)}, not the requested value. Dates need YYYY-MM-DD, times HH:MM.` };
    return { what: `Set ${label(el)} to ${JSON.stringify(squash(el.value, 200))}.` };
  }

  // -------------------------------------------------------------- Text, JavaScript, Konsole

  function pageText() {
    const candidates = [...document.querySelectorAll('article,main,[role=main]')].filter(visible).map((e) => e.innerText.trim());
    const all = document.body?.innerText.trim() || '';
    const best = candidates.sort((a, b) => b.length - a.length)[0] || '';
    return { title: document.title, body: (best.length > 400 || best.length > all.length / 2 ? best : all).replace(/\n{3,}/g, '\n\n') };
  }

  async function javascript({ code }) {
    guard(false);
    let world = page;
    try { page.eval('1'); } catch { world = null; } // die CSP der Seite verbietet eval
    const isAsync = /\bawait\b/.test(code);
    // Das Ergebnis wird in derselben Welt zu Text gemacht, damit keine fremden Objekte herüberkommen.
    const show = `(v) => { if (v === undefined) return 'undefined'; if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') return String(v); if (typeof Node !== 'undefined' && v instanceof Node) return v.outerHTML || v.textContent; const seen = new WeakSet(); try { return JSON.stringify(v, (k, x) => { if (typeof x === 'bigint') return String(x); if (x && typeof x === 'object') { if (seen.has(x)) return '[circular]'; seen.add(x); } return x; }, 2) ?? String(v); } catch (e) { return String(v); } }`;
    const inner = isAsync ? `(async () => { ${/\breturn\b/.test(code) ? code : `return (${code.replace(/;\s*$/, '')}\n)`}\n})()` : `(0, eval)(${JSON.stringify(code)})`;
    const program = `(async () => { try { const v = await ${inner}; return 'ok' + (${show})(v); } catch (e) { return 'er' + (e && e.name ? e.name + ': ' + e.message : String(e)); } })()`;
    let result;
    try {
      result = world
        ? await new Promise((resolve, reject) => world.eval(program).then(exportFunction((v) => resolve(String(v)), window), exportFunction((e) => reject(new Error(String(e))), window)))
        : await (0, eval)(program);
    } catch (e) { throw new Error(`${e.name}: ${e.message}${isAsync ? ' (async code with several statements needs an explicit return)' : ''}`); }
    if (result.startsWith('er')) throw new Error(result.slice(2));
    const text = result.slice(2);
    return (text.length > 50_000 ? text.slice(0, 50_000) + '\n… truncated' : text) + (world ? '' : '\n(The page\'s CSP blocks eval; the code ran in an isolated world: same DOM, but page variables only via window.wrappedJSObject.)');
  }

  let hooked = false;
  function hookConsole() {
    if (hooked) return;
    hooked = true;
    const send = (level, text) => browser.runtime.sendMessage({ type: 'console', level, text: text.slice(0, 2000) }).catch(() => {});
    const show = (a) => {
      if (typeof a === 'string') return a;
      try {
        if (a instanceof Error || (a && typeof a === 'object' && 'stack' in a && 'message' in a)) return `${a.name}: ${a.message}`;
        return page.JSON.stringify(a) ?? String(a);
      } catch { try { return String(a); } catch { return '[object]'; } }
    };
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      const original = page.console[level];
      page.console[level] = exportFunction((...args) => {
        try { send(level, args.map(show).join(' ')); } catch {}
        Reflect.apply(original, page.console, args);
      }, window);
    }
    window.addEventListener('error', (e) => { if (e.message) send('error', `${e.message} (${e.filename}:${e.lineno})`); });
    window.addEventListener('unhandledrejection', (e) => send('error', `Unhandled rejection: ${show(e.reason)}`));
  }

  const api = {
    readPage, find, frameAt, mouse, drag, scroll, scrollTo, type, key, formInput, pageText, javascript,
    viewport: () => ({ width: innerWidth, height: innerHeight, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY) }),
    focusedFrame: () => { const el = deepActive(); return isFrame(el) ? browser.runtime.getFrameId(el) : null; },
    notes: () => { const n = { dialogs: [...pageNotes.dialogs], popups: [...pageNotes.popups] }; pageNotes.dialogs = []; pageNotes.popups = []; return n; },
  };

  return {
    hookConsole,
    async run(fn, args, expectedOrigin) {
      try {
        if (expectedOrigin && location.origin !== expectedOrigin) throw new Error('The tab navigated to another site before the action. Nothing was done.');
        return { value: await api[fn](args) };
      } catch (e) { return { error: e.message || String(e) }; }
    },
  };
})();
undefined; // executeScript braucht einen klonbaren Rückgabewert
