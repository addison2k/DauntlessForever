// Dauntless Forever - launcher
// Copyright (C) 2026 Addison2k. https://github.com/addison2k/DauntlessForever
// Licence: AGPL-3.0-only. Keep this notice: the licence requires it.
// joincode.js - DF-ARGDATA (Nov 29): the one check for join codes and town addresses, used wherever one arrives
// (Friends join answers, the Forever service's worlds and towns). The same forms the join scripts accept:
//   address            192.168.1.50
//   address:port       209.145.57.41:21000
//   either + |UUK_...  209.145.57.41:21000|UUK_abc123
// Both return the checked text, or '' when it is not in that form.
'use strict';
const RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{2,5}))?(?:\|(UUK_[0-9A-Za-z]{1,128}))?$/;
function parse(x) {
  if (typeof x !== 'string' || x.length > 200) return null;
  const m = RE.exec(x);
  if (!m) return null;
  for (let i = 1; i <= 4; i++) if (Number(m[i]) > 255) return null;
  if (m[5] !== undefined && (Number(m[5]) < 1 || Number(m[5]) > 65535)) return null;
  return m;
}
function joinCode(x) { return parse(x) ? x : ''; }
// a town or backend address: address:port, nothing after it
function townAddress(x) { const m = parse(x); return m && m[5] !== undefined && m[6] === undefined ? x : ''; }
module.exports = { joinCode, townAddress };
