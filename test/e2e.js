'use strict';
// Kompletter Durchlauf: MCP-Client -> MCP-Server -> Bridge -> Erweiterung -> Seite.
// Braucht geckodriver und Firefox; Pfade über GECKODRIVER und FIREFOX setzbar.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { readLines } = require('../host/shared');

const root = path.join(__dirname, '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cfx-'));
const env = { ...process.env, HOME: home, USERPROFILE: home };
delete env.CLAUDE_FIREFOX_DIR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];
const WD = 'http://127.0.0.1:4455';

const PAGE = `<!doctype html><title>Testseite</title><body style="margin:0;font:16px sans-serif">
<h1>Bestellung</h1><script>console.log('hallo', {a:1}); window.appState = {count: 7}; window.alert0 = alert; window.open0 = open;</script>
<form id=f onsubmit="event.preventDefault(); out.textContent='gesendet:'+n.value+':'+s.value+':'+c.checked">
<label>Name <input id=n name=name></label> <label>Farbe <select id=s><option value=r>Rot<option value=b>Blau</select></label>
<label><input type=checkbox id=c> Newsletter</label> <input type=password id=pw aria-label=Passwort value=geheim123><button>Absenden</button></form>
<p id=out></p><textarea id=ta aria-label=Notiz></textarea><div id=ed contenteditable aria-label=Editor></div>
<button onclick="out.textContent='confirm:'+confirm('Wirklich löschen?')">Löschen</button>
<button onclick="window.open('/zwei')">Popup</button> <a href="/zwei" target=_blank>Neuer Tab</a> <a href="/zwei">Weiter</a>
<div id=host></div><iframe src="http://localhost:PORT2/frame" title=Rahmen width=300 height=80></iframe>
<div id=drop style="width:100px;height:40px;background:#cde">Ziel</div><div id=dr draggable=true style="width:100px;height:40px;background:#edc">Zieh mich</div>
<div style="height:3000px"></div><button>Ganz unten</button>
<script>host.attachShadow({mode:'closed'}).innerHTML='<button onclick="document.getElementById(\\'out\\').textContent=\\'schatten\\'">Schattenknopf</button>';
dr.ondragstart=e=>e.dataTransfer.setData('text','x1'); drop.ondragover=e=>e.preventDefault(); drop.ondrop=e=>{out.textContent='drop:'+e.dataTransfer.getData('text')};
Object.defineProperty(n,'value',{configurable:true,get(){return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').get.call(this)},set(){window.trap=true}});
fetch('/api/daten'); setTimeout(()=>{throw new Error('kaputt')},50)</script>`;

function serve(port) {
  return http.createServer((q, r) => {
    const csp = q.url === '/csp' ? { 'content-security-policy': "script-src 'none'" } : {};
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...csp });
    r.end({ '/': PAGE.replace('PORT2', '4457'), '/frame': '<button onclick="this.textContent=\'geklickt\'">Im Rahmen</button><input aria-label=Rahmenfeld>', '/csp': '<title>CSP</title><p>streng' }[q.url] ?? `<title>Seite zwei</title><p>${q.url}`);
  }).listen(port);
}

async function wd(method, p, body) {
  const r = await (await fetch(WD + p, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  if (r.value?.error) throw new Error(`${p}: ${r.value.message}`);
  return r.value;
}

function mcp() {
  const child = spawn(process.execPath, [path.join(root, 'host/mcp-server.js')], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  kids.push(child);
  const wait = new Map();
  let id = 0;
  readLines(child.stdout, (m) => { wait.get(m.id)?.(m); wait.delete(m.id); });
  const rpc = (method, params) => new Promise((r) => { wait.set(++id, r); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { rpc, call: async (name, args) => { const { result } = await rpc('tools/call', { name, arguments: args }); return { err: !!result.isError, t: result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), img: result.content.find((c) => c.type === 'image')?.data }; } };
}

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log('ok   ', name); } catch (e) { failed++; console.log('FEHLT', name, '\n      ', e.message.slice(0, 1500)); }
}

(async () => {
  serve(4456); serve(4457);
  execFileSync(process.execPath, [path.join(root, 'install.js')], { env, stdio: 'ignore' });
  const { rpc, call } = mcp();

  await check('MCP-Handshake und Tool-Liste', async () => {
    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
    assert.equal((await rpc('tools/list')).result.tools.length, 13);
  });
  await check('klare Meldung ohne Firefox', async () => { const r = await call('tabs_context'); assert(r.err && /not connected/.test(r.t), r.t); });

  kids.push(spawn(process.env.GECKODRIVER || 'geckodriver', ['--port', '4455', '--allow-system-access'], { env, stdio: 'ignore' }));
  await sleep(1000);
  const s = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'moz:firefoxOptions': {
    args: process.env.HEADED ? [] : ['-headless'], ...(process.env.FIREFOX ? { binary: process.env.FIREFOX } : {}),
    prefs: { 'dom.disable_open_during_load': true, 'remote.active-protocols': 2 },
  } } } });
  const S = `/session/${s.sessionId}`;
  console.log('Firefox', s.capabilities.browserVersion);
  const xpi = path.join(home, 'x.xpi');
  execFileSync('zip', ['-qr', xpi, '.'], { cwd: path.join(root, 'extension') });
  await wd('POST', `${S}/moz/addon/install`, { addon: fs.readFileSync(xpi).toString('base64'), temporary: true });
  await sleep(1500);

  /** Führt Code mit Firefox-internen Rechten aus: WebDriver darf Erweiterungsseiten sonst nicht bedienen. */
  async function chrome(script, args = []) {
    await wd('POST', `${S}/moz/context`, { context: 'chrome' });
    try { return await wd('POST', `${S}/execute/async`, { script, args }); } finally { await wd('POST', `${S}/moz/context`, { context: 'content' }); }
  }

  /** Beantwortet das nächste Freigabefenster. */
  async function answer(choice) {
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      const done = await chrome(`
        const [choice, cb] = arguments;
        for (const w of Services.wm.getEnumerator('navigator:browser')) {
          const b = w.gBrowser?.selectedBrowser;
          if (!b?.currentURI.spec.includes('approve.html')) continue;
          w.setTimeout(() => {
            b.messageManager.loadFrameScript('data:,' + encodeURIComponent("content.document.getElementById('" + choice + "').click()"), false);
            cb(true);
          }, 1200);
          return;
        }
        cb(false);`, [choice]);
      if (done) return;
      await sleep(100);
    }
    throw new Error('Kein Freigabefenster erschienen');
  }

  let tab;
  const js = async (code) => (await call('javascript', { tabId: tab, code })).t;
  const ref = async (q) => { const r = await call('find', { tabId: tab, query: q }); const m = /\[((?:f\d+:)?ref_\d+)\]/.exec(r.t); assert(m, `find ${q}: ${r.t}`); return m[1]; };
  const click = async (q, extra) => call('computer', { tabId: tab, action: 'left_click', ref: await ref(q), ...extra });
  const out = () => js("document.getElementById('out').textContent");

  await check('anfangs keine fremden Tabs sichtbar', async () => assert.match((await call('tabs_context')).t, /No tabs/));
  await check('Ablehnen verhindert den Zugriff', async () => {
    const p = call('tabs_create', { url: 'http://127.0.0.1:4457/' }); await answer('deny');
    const r = await p; assert(r.err && /did not allow/.test(r.t), r.t);
  });
  await check('Freigeben öffnet den Tab', async () => {
    const p = call('tabs_create', { url: '127.0.0.1:4456/' }); await answer('session');
    const r = await p; assert.match(r.t, /Testseite/); tab = Number(/tab (\d+)/.exec(r.t)[1]);
  });
  if (!tab) throw new Error('Ohne Tab geht es nicht weiter');
  await check('read_page: Rollen, iframe, Shadow DOM, Passwort verborgen', async () => {
    const { t } = await call('read_page', { tabId: tab });
    if (process.env.SHOW) console.log(t);
    for (const re of [/heading "Bestellung"/, /textbox "Name"/, /combobox "Farbe".*Blau/, /button "Schattenknopf"/, /button "Im Rahmen" \[f\d+:ref_/, /type=password \(filled\)/]) assert.match(t, re);
    assert(!t.includes('geheim123'));
  });
  await check('Screenshot und Zoom', async () => {
    for (const a of [{ action: 'screenshot' }, { action: 'zoom', region: [0, 0, 300, 100] }]) {
      const r = await call('computer', { tabId: tab, ...a }); assert(r.img?.length > 1000, r.t);
      if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, a.action + '.jpg'), Buffer.from(r.img, 'base64'));
    }
  });
  await check('Tippen, Auswahl, Checkbox, Enter sendet ab', async () => {
    await click('textbox Name'); const r = await call('computer', { tabId: tab, action: 'type', text: 'Jörg' }); assert(!r.err, r.t);
    await call('form_input', { tabId: tab, ref: await ref('combobox Farbe'), value: 'Blau' });
    await call('form_input', { tabId: tab, ref: await ref('checkbox Newsletter'), value: true });
    await click('textbox Name'); await call('computer', { tabId: tab, action: 'key', text: 'Enter' });
    assert.equal(await out(), '"gesendet:Jörg:b:true"');
  });
  await check('form_input umgeht überschriebene Setter (React)', async () => {
    await call('form_input', { tabId: tab, ref: await ref('textbox Name'), value: 'Ada' });
    assert.equal(await js('[n.value, window.trap]'), '[\n  "Ada",\n  null\n]');
  });
  await check('Tastenkürzel: ctrl+a, Backspace, Textarea-Zeilen', async () => {
    await click('textbox Notiz'); await call('computer', { tabId: tab, action: 'type', text: 'eins\nzwei' });
    assert.equal(await js('ta.value'), '"eins\\nzwei"');
    await call('computer', { tabId: tab, action: 'key', text: 'ctrl+a Backspace' }); assert.equal(await js('ta.value'), '""');
  });
  await check('contenteditable', async () => {
    await click('textbox Editor'); await call('computer', { tabId: tab, action: 'type', text: 'Hallo Welt' });
    assert.match(await js('ed.innerText'), /Hallo Welt/);
  });
  await check('Passwortfeld wird nicht befüllt', async () => { const r = await call('form_input', { tabId: tab, ref: await ref('Passwort'), value: 'x' }); assert(r.err, r.t); });
  await check('confirm: standardmäßig abgelehnt, mit accept_dialogs bestätigt', async () => {
    const r = await click('button Löschen'); assert.match(r.t, /answered Cancel/); assert.equal(await out(), '"confirm:false"');
    await click('button Löschen', { accept_dialogs: true }); assert.equal(await out(), '"confirm:true"');
  });
  await check('Klick im Shadow DOM', async () => { await click('Schattenknopf'); assert.equal(await out(), '"schatten"'); });
  await check('Klick und Tippen im fremden iframe, auch per Koordinate', async () => {
    await click('button Rahmen'); assert.match((await call('read_page', { tabId: tab })).t, /button "geklickt"/);
    const r = JSON.parse(await js("(()=>{const f=document.querySelector('iframe');f.scrollIntoView({block:'center'});const r=f.getBoundingClientRect();return [r.left,r.top,innerWidth,innerHeight]})()"));
    const k = Math.min(1, 1500 / Math.max(r[2], r[3]));
    const c = await call('computer', { tabId: tab, action: 'left_click', coordinate: [(r[0] + 150) * k, (r[1] + 22) * k] }); assert.match(c.t, /Rahmenfeld/);
    await call('computer', { tabId: tab, action: 'type', text: 'innen' }); assert.match((await call('read_page', { tabId: tab })).t, /Rahmenfeld.*innen/);
  });
  await check('Ziehen und Ablegen', async () => {
    const [a, b, c, d, w, h] = JSON.parse(await js("(()=>{dr.scrollIntoView({block:'center'});const a=dr.getBoundingClientRect(),b=drop.getBoundingClientRect();return [a.left+20,a.top+20,b.left+20,b.top+20,innerWidth,innerHeight]})()"));
    const k = Math.min(1, 1500 / Math.max(w, h));
    await call('computer', { tabId: tab, action: 'left_click_drag', start_coordinate: [a * k, b * k], coordinate: [c * k, d * k] }); assert.equal(await out(), '"drop:x1"');
  });
  await check('Scrollen', async () => {
    await js('scrollTo(0,0)'); await call('computer', { tabId: tab, action: 'scroll', scroll_direction: 'down', scroll_amount: 5 }); assert.equal(await js('scrollY'), '500');
    await call('computer', { tabId: tab, action: 'scroll_to', ref: await ref('Ganz unten') }); assert(Number(await js('scrollY')) > 1500);
    if (process.env.SHOTS) assert((await call('computer', { tabId: tab, action: 'zoom', region: [0, 0, 400, 300] })).img);
  });
  await check('JavaScript: Seitenvariablen, await, Fehler', async () => {
    assert.equal(await js('const q = 1; appState.count + q'), '8'); assert.equal(await js('await Promise.resolve(5)'), '5');
    assert.match(await js("const r = await fetch('/x'); return r.status"), /200/); assert.match(await js('gibtsnicht()'), /ReferenceError/);
  });
  await check('Konsole und Netzwerk', async () => {
    const c = (await call('read_console_messages', { tabId: tab })).t; assert.match(c, /\[log\] hallo \{"a":1\}/); assert.match(c, /\[error\].*kaputt/); assert(!/denied/.test(c), c);
    assert.match((await call('read_network_requests', { tabId: tab, url_pattern: '/api/' })).t, /GET 200 xmlhttprequest .*\/api\/daten/);
  });
  for (const q of ['link Neuer Tab', 'button Popup']) await check(`${q} öffnet genau einen freigegebenen Tab`, async () => {
    const before = (await call('tabs_context')).t.split('\n').length; const r = await click(q); assert.match(r.t, /new tab/i);
    await sleep(500); const now = (await call('tabs_context')).t.split('\n'); assert.equal(now.length, before + 1, now.join('\n') + r.t); assert.match(now.at(-1), /\/zwei/);
  });
  await check('Schutzfunktionen werden nach der Aktion zurückgebaut', async () => {
    await js("setTimeout(() => { window.restored = alert === alert0 && open === open0 }, 1900)"); await sleep(3300); assert.equal(await js('restored'), 'true');
  });
  await check('Link folgen, zurück', async () => {
    const r = await click('link Weiter'); assert.match(r.t, /Page is now.*\/zwei/); assert.match((await call('navigate', { tabId: tab, url: 'back' })).t, /Testseite/);
  });
  await check('Seite mit strenger CSP', async () => { await call('navigate', { tabId: tab, url: 'http://127.0.0.1:4456/csp' }); assert.match(await js('document.title'), /"CSP"/); });
  await check('neue Website fragt erneut; Umleitung per Skript wird abgefangen', async () => {
    await call('navigate', { tabId: tab, url: 'http://127.0.0.1:4456/' }); await js("setTimeout(()=>{location.href='http://localhost:4457/geheim'},300)"); await sleep(1200);
    const p = call('get_page_text', { tabId: tab }); await answer('deny'); const r = await p; assert(r.err && !/geheim<|Seite zwei/.test(r.t), r.t);
  });
  await check('file: und about: sind gesperrt', async () => { for (const url of ['file:///etc/passwd', 'about:config', 'javascript:alert(1)']) { const r = await call('navigate', { tabId: tab, url }); assert(r.err, r.t); } });
  await check('fremde Tab-ID wird abgelehnt', async () => assert((await call('get_page_text', { tabId: 1 })).err));
  await check('zweite Claude-Sitzung parallel', async () => assert.match((await mcp().call('tabs_context')).t, /tab \d+/));
  await check('Socket ohne Token wird getrennt', async () => {
    const sock = require('net').connect(path.join(home, '.claude-firefox/bridge.sock')); sock.write('{"token":"falsch"}\n');
    await new Promise((r, j) => { sock.on('close', r); setTimeout(() => j(new Error('blieb offen')), 2000); });
  });
  await check('vom Nutzer freigegebener Tab: sichtbar, bedienbar, bleibt beim Loslassen offen', async () => {
    await wd('POST', `${S}/url`, { url: 'http://127.0.0.1:4456/' });
    const id = await chrome(`
      const cb = arguments[0];
      const { ExtensionParent } = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
      const w = [...Services.wm.getEnumerator('navigator:browser')].find((x) => x.gBrowser?.selectedBrowser.currentURI.spec === 'http://127.0.0.1:4456/');
      const id = ExtensionParent.apiManager.global.tabTracker.getId(w.gBrowser.selectedTab);
      const url = WebExtensionPolicy.getByID('claude-connector@firefox.local').getURL('popup.html');
      const t = w.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
      w.setTimeout(() => {
        t.linkedBrowser.messageManager.loadFrameScript('data:,' + encodeURIComponent("content.wrappedJSObject.browser.runtime.sendMessage(Components.utils.cloneInto({ type: 'share', tabId: " + id + ", on: true }, content))"), false);
        w.setTimeout(() => { w.gBrowser.removeTab(t); cb(id); }, 500);
      }, 1000);`);
    assert.match((await call('tabs_context')).t, new RegExp(`tab ${id}:.*shared by user`));
    assert.match((await call('get_page_text', { tabId: id })).t, /Bestellung/);
    assert.match((await call('tabs_close', { tabId: id })).t, /stays open/);
    assert.equal(await wd('GET', `${S}/url`), 'http://127.0.0.1:4456/');
    assert((await call('get_page_text', { tabId: id })).err);
  });
  await check('Tab schließen', async () => { assert(!(await call('tabs_close', { tabId: tab })).err); assert((await call('read_page', { tabId: tab })).err); });
  await wd('DELETE', S);
  await sleep(800);
  await check('Bridge räumt nach Firefox-Ende auf', async () => { assert(!fs.existsSync(path.join(home, '.claude-firefox/bridge.sock'))); assert.match((await call('tabs_context')).t, /not connected/); });
})().catch((e) => { failed++; console.error(e); }).finally(() => {
  for (const k of kids) k.kill();
  fs.rmSync(home, { recursive: true, force: true });
  console.log(failed ? `${failed} fehlgeschlagen` : 'Alles bestanden');
  process.exit(failed ? 1 : 0);
});
