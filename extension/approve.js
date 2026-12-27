'use strict';
const id = new URLSearchParams(location.search).get('id');
browser.runtime.sendMessage({ type: 'approval', id }).then((origin) => {
  if (!origin) return window.close();
  document.getElementById('origin').textContent = origin;
  // Kurze Sperre, damit ein gerade laufender Klick oder Tastendruck nicht versehentlich zustimmt.
  setTimeout(() => { for (const b of ['session', 'always']) document.getElementById(b).disabled = false; }, 700);
});
for (const choice of ['session', 'always', 'deny']) {
  document.getElementById(choice).onclick = () => browser.runtime.sendMessage({ type: 'decide', id, choice });
}
