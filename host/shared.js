'use strict';
// Gemeinsame Pfade und das Zeilenprotokoll zwischen Bridge und MCP-Server.
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOST_NAME = 'claude_firefox_connector';
const EXTENSION_ID = 'claude-connector@firefox.local';
const DIR = process.env.CLAUDE_FIREFOX_DIR || path.join(os.homedir(), '.claude-firefox');
const TOKEN_FILE = path.join(DIR, 'token');
const SOCKET = process.platform === 'win32'
  ? '\\\\.\\pipe\\claude-firefox-' + crypto.createHash('sha256').update(DIR).digest('hex').slice(0, 16)
  : path.join(DIR, 'bridge.sock');

/** Ruft onMessage für jede vollständige JSON-Zeile eines Streams auf. */
function readLines(stream, onMessage, onBad = () => {}) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    // Nur im neuen Stück nach Zeilenenden suchen: Screenshots kommen in vielen Teilen.
    let from = buf.length;
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n', from)) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      from = 0;
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { onBad(e); continue; }
      onMessage(msg);
    }
  });
}

module.exports = { HOST_NAME, EXTENSION_ID, DIR, TOKEN_FILE, SOCKET, readLines };
