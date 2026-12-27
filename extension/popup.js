'use strict';
const $ = (id) => document.getElementById(id);
const send = (type, data) => browser.runtime.sendMessage({ type, ...data });

async function render() {
  const { status, settings, session, tab } = await send('state');
  const connected = status.state === 'connected';
  $('status').textContent = settings.paused ? 'Pausiert' : connected ? 'Verbunden' : status.state === 'connecting' ? 'Verbindung wird aufgebaut' : 'Nicht verbunden';
  $('hint').hidden = connected || !status.message;
  $('hint').textContent = `${status.message} Führe „node install.js“ aus, falls die Bridge noch nicht eingerichtet ist.`;
  $('reconnect').hidden = connected;
  $('reconnect').onclick = act('reconnect');
  $('pause').textContent = settings.paused ? 'Fortsetzen' : 'Claude pausieren';
  $('pause').onclick = act('set', { key: 'paused', value: !settings.paused });
  $('share').disabled = !tab?.shared && !tab?.shareable;
  $('share').textContent = tab?.shared ? 'Freigabe dieses Tabs beenden' : 'Diesen Tab für Claude freigeben';
  $('share').onclick = act('share', { tabId: tab?.id, on: !tab?.shared });
  $('sharehint').textContent = tab?.shared ? 'Claude kann diesen Tab sehen und bedienen.' : tab?.shareable ? 'Claude sieht nur freigegebene und selbst geöffnete Tabs.' : 'Diese Firefox-Seite kann nicht freigegeben werden.';
  $('all').checked = settings.allowAll;
  $('all').onchange = act('set', { key: 'allowAll', value: !settings.allowAll });
  const sites = [...settings.allowed.map((o) => [o, 'immer']), ...session.map((o) => [o, 'bis Firefox schließt'])];
  $('sites').replaceChildren(...sites.map(([origin, scope]) => {
    const li = document.createElement('li');
    li.className = 'row';
    const name = document.createElement('span');
    name.textContent = `${origin} (${scope})`;
    const b = document.createElement('button');
    b.textContent = 'Entfernen';
    b.setAttribute('aria-label', `${origin} entfernen`);
    b.onclick = act('revoke', { origin });
    li.append(name, b);
    return li;
  }));
  if (!sites.length) $('sites').innerText = 'Noch keine. Claude fragt beim ersten Zugriff.';
}
const act = (type, data) => async () => { await send(type, data); setTimeout(render, type === 'reconnect' ? 600 : 0); };
render();
