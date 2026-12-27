#!/usr/bin/env node
'use strict';
// Native-Messaging-Host. Firefox startet dieses Programm; es verbindet die
// Erweiterung (stdin/stdout) mit beliebig vielen MCP-Servern (lokaler Socket).
// stdout gehört dem Native-Messaging-Protokoll: niemals console.log benutzen.
const net = require('net');
const fs = require('fs');
const crypto = require('crypto');
const { DIR, TOKEN_FILE, SOCKET, readLines } = require('./shared');

const MAX_TO_FIREFOX = 1024 * 1024; // Firefox verwirft größere Nachrichten.
const pending = new Map(); // interne id -> { socket, id }
let nextId = 1;
let listening = false;

function toFirefox(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  if (body.length > MAX_TO_FIREFOX) return false;
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length); // alle unterstützten Plattformen sind Little Endian
  process.stdout.write(Buffer.concat([head, body]));
  return true;
}

function send(socket, msg) {
  if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n');
}

function shutdown() {
  if (listening && process.platform !== 'win32') { try { fs.unlinkSync(SOCKET); } catch {} }
  process.exit(0);
}

// --- Firefox -> Bridge ---
let chunks = [];
let size = 0;
process.stdin.on('data', (chunk) => {
  chunks.push(chunk);
  size += chunk.length;
  if (size < 4) return;
  if (chunks[0].length < 4) chunks = [Buffer.concat(chunks)];
  if (size < 4 + chunks[0].readUInt32LE(0)) return;
  let buf = Buffer.concat(chunks);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
    const len = buf.readUInt32LE(0);
    const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
    buf = buf.subarray(4 + len);
    const p = pending.get(msg.id);
    if (!p) continue;
    pending.delete(msg.id);
    send(p.socket, { ...msg, id: p.id });
  }
  chunks = buf.length ? [buf] : [];
  size = buf.length;
});
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// --- MCP-Server -> Bridge ---
function start() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString('hex');

  const server = net.createServer((socket) => {
    let trusted = false;
    socket.on('error', () => {});
    socket.on('close', () => {
      for (const [id, p] of pending) if (p.socket === socket) pending.delete(id);
    });
    readLines(socket, (msg) => {
      if (!trusted) {
        const given = Buffer.from(String(msg.token || ''));
        const want = Buffer.from(token);
        trusted = given.length === want.length && crypto.timingSafeEqual(given, want);
        if (!trusted) return socket.destroy();
        return send(socket, { hello: true });
      }
      const id = nextId++;
      pending.set(id, { socket, id: msg.id });
      if (!toFirefox({ id, tool: msg.tool, args: msg.args })) {
        pending.delete(id);
        send(socket, { id: msg.id, error: 'Request is larger than 1 MB, which Firefox does not accept.' });
      }
    }, () => socket.destroy());
  });

  server.on('listening', () => {
    listening = true;
    fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(SOCKET, 0o600);
    toFirefox({ status: 'ready' });
  });

  let retried = false;
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') return fail(err.message);
    // Läuft schon eine Bridge (z. B. zweites Profil), oder ist der Socket nur ein Überrest?
    const probe = net.connect(SOCKET);
    probe.on('connect', () => { probe.destroy(); fail('Ein anderes Firefox-Profil ist bereits verbunden.'); });
    probe.on('error', () => {
      if (retried || process.platform === 'win32') return fail('Socket ist belegt.');
      retried = true;
      try { fs.unlinkSync(SOCKET); } catch {}
      server.listen(SOCKET);
    });
  });
  server.listen(SOCKET);
}

function fail(message) {
  toFirefox({ status: 'error', message });
  setTimeout(() => process.exit(1), 200);
}

start();
