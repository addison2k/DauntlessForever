// Dauntless Forever - launcher
// Copyright (C) 2026 Addison2k. https://github.com/addison2k/DauntlessForever
// Licence: AGPL-3.0-only. Keep this notice: the licence requires it.
// filebox.js - DF-FILEBOX (Nov 30): where updates come from since 0.5.0. The launcher's own updates and the server files
// are listed in one signed update list on the Dauntless Forever file servers (two names, tried in turn):
//   <name>/df/v1/list.json                      { "signed": "<base64 of the list text>", "sig": "<base64 signature>" }
//   <name>/df/v1/launcher/app-<version>.asar
//   <name>/df/v1/packages/<id>-<packageVersion>.zip
// The list text is JSON: { "serial": 12, "time": "...", "launcher": { version, url, notes, date, app: { path, sha256,
// size, minShell } }, "packages": [ { id, packageVersion, path, sha256, date, note } ] }.
// Rules: the signature must fit the key built into this launcher (filebox-key.js); "serial" never goes down (an old
// list is refused); every download is checked against the sha256 in the list by its caller; a list that fails a check
// is ignored and the last good one (kept in the data folder) is used. Nothing here ever falls back to another source.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

let BASES = ['https://files1.dauntlessforever.com/df/v1/', 'https://files2.dauntlessforever.com/df/v1/'];
let KEY = (() => { try { return String(require('./filebox-key').PUBLIC_KEY || ''); } catch { return ''; } })();
const PATH_OK = /^(launcher\/app-\d+(\.\d+){1,3}\.asar|packages\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.zip)$/;
const LIST_MAX = 1024 * 1024;
const TIMEOUT_MS = 15000;
let lastBase = '';   // the name that answered last: downloads start there

// tests only (a local folder and a test key); nothing in the launcher calls this
function _configure(o) { if (o.bases) BASES = o.bases.slice(); if (typeof o.key === 'string') KEY = o.key; lastBase = ''; }

function get(url, onResponse, timeoutMs) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(url, { headers: { 'User-Agent': 'DauntlessForever' }, timeout: timeoutMs || TIMEOUT_MS }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }   // no redirects: the file servers never send one
      onResponse(res, resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}
function getText(url, max) {
  return get(url, (res, resolve, reject) => {
    const parts = []; let n = 0;
    res.on('data', (d) => { n += d.length; if (n > max) { res.destroy(); reject(new Error('answer too large')); } else parts.push(d); });
    res.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    res.on('error', reject);
  });
}

// the envelope text -> the list, or an error that says why not
function openList(text) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(KEY)) throw new Error('this launcher has no update key');
  let env; try { env = JSON.parse(String(text).replace(/^﻿/, '')); } catch { throw new Error('the update list is not readable'); }
  if (!env || typeof env.signed !== 'string' || typeof env.sig !== 'string') throw new Error('the update list is not readable');
  const body = Buffer.from(env.signed, 'base64'), sig = Buffer.from(env.sig, 'base64');
  const pub = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(KEY, 'base64')]), format: 'der', type: 'spki' });
  if (sig.length !== 64 || !crypto.verify(null, body, pub, sig)) throw new Error('the update list failed its signature check');
  let list; try { list = JSON.parse(body.toString('utf8')); } catch { throw new Error('the update list is not readable'); }
  if (!list || !Number.isSafeInteger(list.serial) || list.serial < 1) throw new Error('the update list has no serial');
  if (!Array.isArray(list.packages)) list.packages = [];
  return list;
}
function cacheFile(dataDir) { return path.join(dataDir, 'update-list.json'); }
function readCache(dataDir) { try { return openList(fs.readFileSync(cacheFile(dataDir), 'utf8')); } catch { return null; } }

// The newest good list: from the file servers when one answers with a list that passes, else the last good one kept
// in the data folder. Throws only when there is neither. log(text) hears why a name was passed over.
async function getList(dataDir, log) {
  const say = (t) => { try { if (log) log(t); } catch {} };
  const kept = readCache(dataDir);
  let best = null, bestText = '', bestBase = '';
  for (const base of BASES) {
    const name = base.replace(/^https?:\/\//, '').split('/')[0];
    try {
      const text = await getText(base + 'list.json', LIST_MAX);
      const list = openList(text);
      if (kept && list.serial < kept.serial) { say(`update list from ${name} is older than the one this PC already has (${list.serial} < ${kept.serial}); not used`); continue; }
      if (!best || list.serial > best.serial) { best = list; bestText = text; bestBase = base; }
      if (!kept || list.serial >= kept.serial) break;   // one good answer is enough; the next name is only asked when this one failed
    } catch (e) { say(`update list: ${name} did not give a usable list (${e.message})`); }
  }
  if (best) {
    lastBase = bestBase;
    if (!kept || best.serial > kept.serial) {
      try { const f = cacheFile(dataDir); fs.writeFileSync(f + '.tmp', bestText); fs.renameSync(f + '.tmp', f); } catch {}
    }
    return best;
  }
  if (kept) { say('update list: no file server answered; using the last list this PC has'); return kept; }
  throw new Error('no file server answered and this PC has no update list yet');
}

// One file of the list, by its path, into toFile. The caller checks the sha256. fsImpl: original-fs for *.asar files.
async function download(rel, toFile, fsImpl, timeoutMs) {
  rel = String(rel || '');
  if (!PATH_OK.test(rel)) throw new Error('the update list names a file this launcher does not accept');
  const f = fsImpl || fs;
  const order = lastBase && BASES.includes(lastBase) ? [lastBase, ...BASES.filter((x) => x !== lastBase)] : BASES.slice();
  let lastErr = null;
  for (const base of order) {
    try {
      await get(base + rel, (res, resolve, reject) => {
        const out = f.createWriteStream(toFile);
        res.pipe(out); out.on('finish', () => out.close(() => resolve())); out.on('error', reject); res.on('error', reject);
      }, timeoutMs || 30000);
      lastBase = base;
      return toFile;
    } catch (e) { lastErr = e; try { f.rmSync(toFile, { force: true }); } catch {} }
  }
  throw new Error((lastErr && lastErr.message) || 'download failed');
}

module.exports = { getList, download, openList, PATH_OK, _configure };
