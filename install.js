#!/usr/bin/env node
'use strict';
// Meldet die Bridge bei Firefox an (nur für den aktuellen Benutzer, ohne Adminrechte).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { HOST_NAME, EXTENSION_ID, DIR } = require('./host/shared');

const win = process.platform === 'win32';
const REG = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${HOST_NAME}`;
const manifestDir = win ? DIR
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/Mozilla/NativeMessagingHosts')
    : path.join(os.homedir(), '.mozilla/native-messaging-hosts');
const manifest = path.join(manifestDir, `${HOST_NAME}.json`);
const launcher = path.join(DIR, win ? 'bridge.bat' : 'bridge.sh');
const server = path.join(__dirname, 'host', 'mcp-server.js');

if (process.argv.includes('--uninstall')) {
  fs.rmSync(manifest, { force: true });
  fs.rmSync(DIR, { recursive: true, force: true });
  if (win) { try { execFileSync('reg', ['delete', REG, '/f'], { stdio: 'ignore' }); } catch {} }
  console.log('Bridge entfernt. Die Erweiterung entfernst du in Firefox unter about:addons, den MCP-Server mit: claude mcp remove -s user firefox');
  process.exit(0);
}

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(manifestDir, { recursive: true });
// Firefox kennt den PATH der Shell oft nicht: Node mit vollem Pfad aufrufen.
const bridge = path.join(__dirname, 'host', 'bridge.js');
if (win) {
  const esc = (s) => s.replace(/%/g, '%%');
  fs.writeFileSync(launcher, `@echo off\r\nchcp 65001 >nul\r\n"${esc(process.execPath)}" "${esc(bridge)}"\r\n`);
} else {
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(launcher, `#!/bin/sh\nexec ${q(process.execPath)} ${q(bridge)}\n`, { mode: 0o700 });
}
fs.writeFileSync(manifest, JSON.stringify({
  name: HOST_NAME, description: 'Verbindet Firefox mit dem lokalen MCP-Server für Claude', path: launcher, type: 'stdio', allowed_extensions: [EXTENSION_ID],
}, null, 2));
if (win) execFileSync('reg', ['add', REG, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { stdio: 'ignore' });

console.log(`Bridge eingerichtet: ${manifest}

Nächste Schritte
1. Erweiterung laden: about:debugging#/runtime/this-firefox > "Temporäres Add-on laden" >
   ${path.join(__dirname, 'extension', 'manifest.json')}
2. In Claude Code anmelden:
   claude mcp add -s user firefox -- "${process.execPath}" "${server}"

Für Claude Desktop in claude_desktop_config.json eintragen:
${JSON.stringify({ mcpServers: { firefox: { command: process.execPath, args: [server] } } }, null, 2)}

Diesen Ordner danach nicht verschieben, sonst install.js erneut ausführen.`);
