'use strict';
const HOST = 'claude_firefox_connector';
const MAX_SIDE = 1500;       // längste Screenshot-Kante in Pixeln
const ACTION_TIMEOUT = 45_000;
const APPROVAL_TIMEOUT = 150_000;

const tabs = new Map();      // tabId -> { origin: 'claude'|'user', console: [], network: [], lastAction }
const sessionAllowed = new Set();
const approvals = new Map(); // id -> { origin, resolve, windowId }
const approvalByOrigin = new Map();
let settings = { allowed: [], allowAll: false, paused: false };
let claudeWindow = null;
let status = { state: 'connecting', message: '' };

const settingsReady = browser.storage.local.get('settings').then((s) => { Object.assign(settings, s.settings); });
const saveSettings = () => browser.storage.local.set({ settings });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t) => ({ type: 'text', text: t });

// ---------------------------------------------------------------- Verbindung

let port = null;
let retry = 2000;
let retryTimer = null;

function connect() {
  clearTimeout(retryTimer);
  if (port) return;
  status = { state: 'connecting', message: '' };
  const p = port = browser.runtime.connectNative(HOST);
  let reason = '';
  p.onMessage.addListener(async (msg) => {
    if (msg.status === 'ready') { status = { state: 'connected', message: '' }; retry = 2000; return; }
    if (msg.status === 'error') { reason = msg.message; return; }
    let reply;
    try {
      reply = { id: msg.id, content: await runTool(msg.tool, msg.args || {}) };
    } catch (e) {
      reply = { id: msg.id, error: e.message || String(e) };
    }
    try { p.postMessage(reply); } catch { /* Bridge inzwischen beendet */ }
  });
  p.onDisconnect.addListener(() => {
    if (port !== p) return;
    port = null;
    status = { state: 'error', message: reason || p.error?.message || 'Lokale Bridge wurde beendet.' };
    retryTimer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 60_000);
  });
}

// ---------------------------------------------------------------- Freigaben

function originOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch { return null; }
}

async function requireOrigin(url) {
  if (url === 'about:blank') return;
  const origin = originOf(url);
  if (!origin) throw new Error(`Only http and https pages can be used (this is ${String(url).split(':')[0]}:).`);
  if (settings.allowAll || settings.allowed.includes(origin) || sessionAllowed.has(origin)) return;
  if (!approvalByOrigin.has(origin)) {
    approvalByOrigin.set(origin, askUser(origin).finally(() => approvalByOrigin.delete(origin)));
  }
  if (!await approvalByOrigin.get(origin)) {
    throw new Error(`The user did not allow access to ${origin}. Do not retry; ask them how to proceed.`);
  }
}

async function askUser(origin) {
  const id = crypto.randomUUID();
  let resolve;
  const answer = new Promise((r) => { resolve = r; });
  const entry = { origin, resolve, windowId: null };
  approvals.set(id, entry);
  const timer = setTimeout(() => resolve('deny'), APPROVAL_TIMEOUT);
  try {
    const win = await browser.windows.create({ url: `approve.html?id=${id}`, type: 'popup', width: 480, height: 330 });
    entry.windowId = win.id;
    const choice = await answer;
    if (choice === 'always') { settings.allowed.push(origin); await saveSettings(); }
    if (choice === 'session') sessionAllowed.add(origin);
    return choice === 'always' || choice === 'session';
  } finally {
    clearTimeout(timer);
    approvals.delete(id);
    if (entry.windowId !== null) browser.windows.remove(entry.windowId).catch(() => {});
  }
}

browser.windows.onRemoved.addListener((id) => {
  if (id === claudeWindow) claudeWindow = null;
  for (const a of approvals.values()) if (a.windowId === id) { a.windowId = null; a.resolve('deny'); }
});

// ---------------------------------------------------------------- Tabs

function adopt(tabId, origin) {
  if (!tabs.has(tabId)) tabs.set(tabId, { origin, console: [], network: [], lastAction: 0 });
  browser.browserAction.setBadgeText({ tabId, text: 'AN' });
  browser.browserAction.setBadgeBackgroundColor({ tabId, color: '#2f4b7c' });
  hook(tabId);
}

function release(tabId) {
  tabs.delete(tabId);
  browser.browserAction.setBadgeText({ tabId, text: '' }).catch(() => {});
}

async function managed(tabId) {
  if (!tabs.has(tabId)) throw new Error(`Tab ${tabId} is not available to you. Call tabs_context for valid IDs; the user can share a tab from the extension's toolbar popup.`);
  return browser.tabs.get(tabId);
}

async function openTab(url) {
  if (claudeWindow !== null) {
    try {
      const tab = await browser.tabs.create({ windowId: claudeWindow, url });
      adopt(tab.id, 'claude');
      return tab;
    } catch { claudeWindow = null; }
  }
  const win = await browser.windows.create({ url: url || 'about:blank' });
  claudeWindow = win.id;
  const tab = win.tabs?.[0] || (await browser.tabs.query({ windowId: win.id }))[0];
  adopt(tab.id, 'claude');
  return tab;
}

browser.tabs.onRemoved.addListener((id) => tabs.delete(id));
browser.tabs.onCreated.addListener((tab) => {
  // Tabs, die durch eine Aktion von Claude entstehen, gehören dazu.
  const opener = tabs.get(tab.openerTabId);
  if (opener && Date.now() - opener.lastAction < 3000) adopt(tab.id, 'claude');
});

async function settle(tabId, first = 150, max = 20_000) {
  await sleep(first);
  const end = Date.now() + max;
  while (Date.now() < end) {
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === 'complete') return tab;
    await sleep(100);
  }
  return browser.tabs.get(tabId);
}

const describe = (tab) => {
  const known = settings.allowAll || settings.allowed.includes(originOf(tab.url)) || sessionAllowed.has(originOf(tab.url));
  return `tab ${tab.id}: ${known ? JSON.stringify(tab.title || '') + ' ' : ''}${tab.url}${tab.status === 'loading' ? ' (still loading)' : ''}`;
};

// ---------------------------------------------------------------- Konsole und Netzwerk

async function hook(tabId) {
  try {
    await browser.tabs.executeScript(tabId, { file: 'content.js', runAt: 'document_start', matchAboutBlank: true });
    await browser.tabs.executeScript(tabId, { code: '__cfx.hookConsole()', runAt: 'document_start', matchAboutBlank: true });
  } catch { /* geschützte Seite */ }
}

browser.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (frameId !== 0 || !tabs.has(tabId)) return;
  tabs.get(tabId).console = [];
  adopt(tabId); // die Plakette gilt pro Seite und verschwindet beim Navigieren
});

// Damit auch die ersten Meldungen einer Seite ankommen, muss der Mitschnitt vor ihrem ersten
// Skript stehen. Deshalb wird er kurz vor der Auslieferung für genau diesen Host angemeldet.
// Lädt zufällig ein anderer Tab denselben Host, verwirft der Hintergrund dessen Meldungen.
const early = new Map(); // tabId -> Abmeldefunktion
browser.webRequest.onHeadersReceived.addListener(async ({ tabId, url }) => {
  if (!tabs.has(tabId)) return;
  early.get(tabId)?.();
  try {
    const { protocol, hostname } = new URL(url);
    const script = await browser.contentScripts.register({
      matches: [`${protocol}//${hostname}/*`], js: [{ file: 'content.js' }, { code: '__cfx.hookConsole()' }], runAt: 'document_start',
    });
    const done = () => { clearTimeout(timer); early.delete(tabId); script.unregister(); };
    const timer = setTimeout(done, 10_000);
    early.set(tabId, done);
  } catch { /* dann greift hook() etwas später */ }
}, { urls: ['<all_urls>'], types: ['main_frame'] }, ['blocking']);
browser.webNavigation.onDOMContentLoaded.addListener(({ tabId, frameId }) => { if (frameId === 0) early.get(tabId)?.(); });

const push = (list, item) => { list.push(item); if (list.length > 1000) list.shift(); };

const ALL = { urls: ['<all_urls>'] };
browser.webRequest.onBeforeRequest.addListener((d) => {
  const t = tabs.get(d.tabId);
  if (!t) return;
  if (d.type === 'main_frame') t.network = [];
  const old = t.network.find((r) => r.id === d.requestId && r.status === 'pending');
  if (old) old.status = 'redirect';
  push(t.network, { id: d.requestId, method: d.method, url: d.url, type: d.type, status: 'pending' });
}, ALL);
const finish = (status) => (d) => {
  const r = tabs.get(d.tabId)?.network.findLast((x) => x.id === d.requestId);
  if (r) r.status = status(d);
};
browser.webRequest.onCompleted.addListener(finish((d) => d.statusCode), ALL);
browser.webRequest.onErrorOccurred.addListener(finish((d) => `failed (${d.error})`), ALL);

// ---------------------------------------------------------------- Aufrufe in die Seite

async function inPage(tab, fn, args = {}, frameId = 0) {
  const opts = { frameId, matchAboutBlank: true, runAt: 'document_start' };
  // Die Seite kann seit der Freigabeprüfung gewechselt haben: im Dokument nochmals prüfen.
  const expected = frameId === 0 ? originOf(tab.url) : null;
  let result;
  try {
    await browser.tabs.executeScript(tab.id, { ...opts, file: 'content.js' });
    [result] = await browser.tabs.executeScript(tab.id, {
      ...opts, code: `__cfx.run(${JSON.stringify(fn)}, ${JSON.stringify(args)}, ${JSON.stringify(expected)})`,
    });
  } catch (e) {
    throw new Error(`Firefox does not allow access to this page or frame, or it navigated away (${e.message}).`);
  }
  if (!result) throw new Error('The page navigated away during the call.');
  if (result.error) throw new Error(result.error);
  return result.value;
}

function splitRef(ref) {
  const m = /^(?:f(\d+):)?(ref_\d+)$/.exec(ref);
  if (!m) throw new Error(`Invalid ref: ${ref}`);
  return { frameId: Number(m[1] || 0), ref: m[2] };
}

async function scaleOf(tab) {
  const v = await inPage(tab, 'viewport');
  return { ...v, scale: Math.min(1, MAX_SIDE / Math.max(v.width, v.height)) };
}

/** Bildkoordinate -> Frame und CSS-Koordinate, auch durch verschachtelte iframes. */
async function locate(tab, [ix, iy]) {
  const { scale, width, height } = await scaleOf(tab);
  let x = ix / scale;
  let y = iy / scale;
  if (!(x >= 0 && y >= 0 && x < width && y < height)) throw new Error(`Coordinate is outside the ${Math.round(width * scale)}x${Math.round(height * scale)} screenshot.`);
  let frameId = 0;
  for (let depth = 0; depth < 10; depth++) {
    const inner = await inPage(tab, 'frameAt', { x, y }, frameId);
    if (!inner) break;
    ({ frameId, x, y } = inner);
  }
  return { frameId, x, y };
}

async function target(tab, args) {
  if (args.ref) return splitRef(args.ref);
  if (args.coordinate) return locate(tab, args.coordinate);
  throw new Error('This action needs ref or coordinate.');
}

/** Liest einen Frame und hängt den Inhalt seiner iframes an der passenden Stelle ein. */
async function readFrames(tab, args, frameId = 0, depth = 0) {
  const { lines, truncated } = await inPage(tab, 'readPage', { ...args, prefix: frameId ? `f${frameId}:` : '' }, frameId);
  const out = [];
  for (const line of lines) {
    out.push(line.text);
    if (line.frameId === undefined || depth >= 5) continue;
    const pad = /^ */.exec(line.text)[0] + '  ';
    try {
      const inner = await readFrames(tab, { ...args, ref: undefined }, line.frameId, depth + 1);
      out.push(...inner.lines.map((l) => pad + l));
    } catch { out.push(pad + '(frame not readable)'); }
  }
  return { lines: out, truncated };
}

async function focusedFrame(tab) {
  let frameId = 0;
  for (let depth = 0; depth < 10; depth++) {
    const inner = await inPage(tab, 'focusedFrame', {}, frameId);
    if (inner === null) break;
    frameId = inner;
  }
  return frameId;
}

// ---------------------------------------------------------------- Tools

async function capture(tab, region) {
  const v = await scaleOf(tab);
  const opts = { format: 'jpeg', quality: 85, scale: v.scale };
  let w = v.width;
  let h = v.height;
  if (region) {
    const [x0, y0, x1, y1] = region.map((n) => n / v.scale);
    w = x1 - x0; h = y1 - y0;
    if (!(w > 0 && h > 0)) throw new Error('region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0.');
    opts.rect = { x: x0 + v.scrollX, y: y0 + v.scrollY, width: w, height: h };
    opts.scale = Math.min(4, 1200 / Math.max(w, h));
  }
  const url = await browser.tabs.captureTab(tab.id, opts);
  // Zwischen Prüfung und Aufnahme darf die Seite nicht gewechselt haben.
  const now = await browser.tabs.get(tab.id);
  if (originOf(now.url) !== originOf(tab.url)) throw new Error('The tab navigated to another site while capturing. Try again.');
  return [
    { type: 'image', mimeType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) },
    text(region ? 'Enlarged region. Coordinates for actions still refer to the full screenshot.' : `Screenshot ${Math.round(w * v.scale)}x${Math.round(h * v.scale)}, tab ${tab.id}, ${tab.url}`),
  ];
}

async function report(tab, result, what) {
  const lines = [what || result?.what || 'Done.'];
  for (let i = 0; i < 2; i++) {
    const after = await settle(tab.id);
    if (!after) { lines.push('The tab was closed.'); break; }
    if (i === 0) {
      // Dialoge und blockierte Pop-ups, die während der Aktion auftraten.
      const notes = originOf(after.url) === originOf(tab.url)
        ? await inPage(after, 'notes', {}, result?.frameId || 0).catch(() => null) : null;
      for (const d of notes?.dialogs || []) lines.push(d);
      for (const url of notes?.popups || []) {
        if (!originOf(url)) continue;
        const t = tabs.get(tab.id)?.origin === 'user'
          ? await browser.tabs.create({ windowId: after.windowId, url, openerTabId: tab.id }) : await openTab(url);
        adopt(t.id, 'claude');
        lines.push(`Opened a new tab: ${t.id} (${url})`);
      }
      if (after.url !== tab.url) lines.push(`Page is now: ${describe(after)}`);
      break;
    }
  }
  return [text(lines.join('\n'))];
}

async function computer(tab, a) {
  const act = async (fn, args, frameId, what) => {
    const before = new Set(tabs.keys());
    tabs.get(tab.id).lastAction = Date.now();
    const r = await inPage(tab, fn, { ...args, accept: !!a.accept_dialogs }, frameId);
    const content = await report(tab, { ...r, frameId }, what);
    const fresh = [...tabs.keys()].filter((id) => !before.has(id) && !content[0].text.includes(`new tab: ${id} `));
    for (const id of fresh) content.push(text(`A new tab opened: ${id}`));
    return content;
  };
  switch (a.action) {
    case 'screenshot': return capture(tab);
    case 'zoom':
      if (!a.region) throw new Error('zoom needs region.');
      return capture(tab, a.region);
    case 'wait': {
      const s = Math.min(30, Math.max(0, Number(a.duration) || 1));
      await sleep(s * 1000);
      return [text(`Waited ${s} s.`)];
    }
    case 'left_click': case 'right_click': case 'double_click': case 'triple_click': case 'hover': {
      const { frameId, ...at } = await target(tab, a);
      return act('mouse', { ...at, action: a.action, modifiers: a.modifiers }, frameId);
    }
    case 'left_click_drag': {
      if (!a.start_coordinate || !a.coordinate) throw new Error('left_click_drag needs start_coordinate and coordinate.');
      const from = await locate(tab, a.start_coordinate);
      const to = await locate(tab, a.coordinate);
      if (from.frameId !== to.frameId) throw new Error('Dragging between frames is not supported.');
      return act('drag', { from, to }, from.frameId);
    }
    case 'scroll_to': {
      if (!a.ref) throw new Error('scroll_to needs ref.');
      const { frameId, ref } = splitRef(a.ref);
      return act('scrollTo', { ref }, frameId);
    }
    case 'scroll': {
      const { frameId, ...at } = a.ref || a.coordinate ? await target(tab, a) : { frameId: 0 };
      return act('scroll', { ...at, direction: a.scroll_direction || 'down', amount: a.scroll_amount ?? 3 }, frameId);
    }
    case 'type':
      if (typeof a.text !== 'string') throw new Error('type needs text.');
      return act('type', { text: a.text }, await focusedFrame(tab));
    case 'key':
      if (!a.text) throw new Error('key needs text.');
      return act('key', { keys: a.text, repeat: a.repeat || 1 }, await focusedFrame(tab));
    default: throw new Error(`Unknown action: ${a.action}`);
  }
}

const handlers = {
  async tabs_context() {
    const list = (await Promise.all([...tabs.keys()].map((id) => browser.tabs.get(id).catch(() => null)))).filter(Boolean);
    if (!list.length) return [text('No tabs available. Open one with tabs_create, or ask the user to share a tab from the extension\'s toolbar popup.')];
    return [text(list.map((t) => describe(t) + (tabs.get(t.id)?.origin === 'user' ? ' [shared by user]' : '')).join('\n'))];
  },
  async tabs_create({ url }) {
    if (url) { url = normalize(url); await requireOrigin(url); }
    const tab = await openTab(url);
    return [text('Opened ' + describe(await settle(tab.id, 400) || tab))];
  },
  async tabs_close({ tabId }) {
    await managed(tabId);
    const own = tabs.get(tabId).origin === 'claude';
    release(tabId);
    if (own) await browser.tabs.remove(tabId);
    return [text(own ? 'Tab closed.' : 'Tab released; it stays open for the user.')];
  },
  async navigate({ tabId, url }) {
    const tab = await managed(tabId);
    if (url === 'back' || url === 'forward') await browser.tabs[url === 'back' ? 'goBack' : 'goForward'](tabId);
    else if (url === 'reload') await browser.tabs.reload(tabId);
    else {
      url = normalize(url);
      await requireOrigin(url);
      await browser.tabs.update(tabId, { url });
    }
    return [text('Now at ' + describe(await settle(tabId, 400) || tab))];
  },
  async resize_window({ tabId, width, height }) {
    const tab = await managed(tabId);
    const win = await browser.windows.update(tab.windowId, { state: 'normal', width, height });
    return [text(`Window is now ${win.width}x${win.height}.`)];
  },
};

// Diese Tools lesen oder bedienen die Seite und brauchen deshalb die Freigabe der aktuellen Adresse.
const pageHandlers = {
  computer,
  async read_page(tab, a) {
    const { frameId, ref } = a.ref ? splitRef(a.ref) : { frameId: 0 };
    const max = Math.max(500, a.max_chars || 40_000);
    const { lines, truncated } = await readFrames(tab, { filter: a.filter || 'all', viewportOnly: !!a.viewport_only, ref, max }, frameId);
    let body = lines.join('\n');
    const cut = truncated || body.length > max;
    if (body.length > max) body = body.slice(0, body.lastIndexOf('\n', max));
    return [text(`${tab.url}\n${body || '(no matching elements)'}${cut ? '\n… truncated. Use ref for a subtree, filter "interactive" or viewport_only.' : ''}`)];
  },
  async find(tab, { query }) {
    const frames = (await browser.webNavigation.getAllFrames({ tabId: tab.id })).slice(0, 30);
    const lists = await Promise.all(frames.map((f) => inPage(tab, 'find', { query, prefix: f.frameId ? `f${f.frameId}:` : '' }, f.frameId).catch((e) => { if (!f.frameId) throw e; return []; })));
    const hits = lists.flat().sort((x, y) => y.score - x.score).slice(0, 20);
    return [text(hits.length ? hits.map((h) => h.text).join('\n') : 'No matches. Try other words, or read_page.')];
  },
  async form_input(tab, { ref: full, value }) {
    const { frameId, ref } = splitRef(full);
    tabs.get(tab.id).lastAction = Date.now();
    return report(tab, { ...await inPage(tab, 'formInput', { ref, value }, frameId), frameId });
  },
  async get_page_text(tab, { max_chars: max = 50_000 }) {
    const { title, body } = await inPage(tab, 'pageText');
    return [text(`${title}\n${tab.url}\n\n${body.slice(0, max)}${body.length > max ? '\n… truncated' : ''}`)];
  },
  async javascript(tab, { code }) {
    tabs.get(tab.id).lastAction = Date.now();
    const value = await inPage(tab, 'javascript', { code });
    return report(tab, {}, value);
  },
  async read_console_messages(tab, { pattern, only_errors, limit = 100, clear }) {
    const t = tabs.get(tab.id);
    const re = pattern ? new RegExp(pattern, 'i') : null;
    const list = t.console.filter((m) => (!only_errors || m.level === 'error') && (!re || re.test(m.text))).slice(-limit);
    if (clear) t.console = [];
    return [text(list.map((m) => `[${m.level}] ${m.text}`).join('\n') || 'No console messages.')];
  },
  async read_network_requests(tab, { url_pattern, limit = 100, clear }) {
    const t = tabs.get(tab.id);
    const list = t.network.filter((r) => !url_pattern || r.url.includes(url_pattern)).slice(-limit);
    if (clear) t.network = [];
    return [text(list.map((r) => `${r.method} ${r.status} ${r.type} ${r.url.slice(0, 500)}`).join('\n') || 'No requests recorded.')];
  },
};

function normalize(url) {
  url = String(url).trim();
  if (/^(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(url)) url = 'http://' + url;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^[\w.-]+:\d+([/?#]|$)/.test(url)) url = 'https://' + url;
  try { return new URL(url).href; } catch { throw new Error(`Invalid URL: ${url}`); }
}

async function runTool(name, args) {
  await settingsReady;
  if (settings.paused) throw new Error('The user paused the connector in Firefox. Ask them to resume it from the toolbar popup.');
  let work;
  if (Object.hasOwn(handlers, name)) work = handlers[name](args);
  else if (Object.hasOwn(pageHandlers, name)) {
    await requireOrigin((await managed(args.tabId)).url);
    // Erst nach der (evtl. langen) Freigabe den aktuellen Stand holen und nochmals prüfen.
    const tab = await managed(args.tabId);
    await requireOrigin(tab.url);
    if (settings.paused) throw new Error('The user paused the connector in Firefox.');
    work = Promise.race([
      pageHandlers[name](tab, args),
      sleep(ACTION_TIMEOUT).then(() => { throw new Error('The page did not respond within 45 s. It may be busy or showing a dialog the user has to close.'); }),
    ]);
  } else throw new Error(`Unknown tool: ${name}`);
  return work;
}

// ---------------------------------------------------------------- Nachrichten aus Popup, Freigabefenster und Seiten

const ui = {
  async state() {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return {
      status, settings, session: [...sessionAllowed],
      tab: tab && { id: tab.id, shareable: !!originOf(tab.url), shared: tabs.has(tab.id) },
    };
  },
  share: ({ tabId, on }) => (on ? adopt(tabId, 'user') : release(tabId)),
  revoke: ({ origin }) => {
    sessionAllowed.delete(origin);
    settings.allowed = settings.allowed.filter((o) => o !== origin);
    return saveSettings();
  },
  set: ({ key, value }) => {
    if (key !== 'allowAll' && key !== 'paused') return;
    settings[key] = !!value;
    return saveSettings();
  },
  reconnect: () => { retry = 2000; connect(); },
  approval: ({ id }) => approvals.get(id)?.origin,
  decide: ({ id, choice }) => { approvals.get(id)?.resolve(choice); },
};

browser.runtime.onMessage.addListener(async (msg, sender) => {
  if (msg.type === 'console') { // aus dem Inhaltsskript
    const t = tabs.get(sender.tab?.id);
    if (t && sender.frameId === 0) push(t.console, { level: msg.level, text: msg.text });
    return;
  }
  // Alles andere darf nur von den eigenen Seiten der Erweiterung kommen.
  if (!sender.url?.startsWith(browser.runtime.getURL('')) || !Object.hasOwn(ui, msg.type)) return;
  await settingsReady;
  return ui[msg.type](msg);
});

connect();
