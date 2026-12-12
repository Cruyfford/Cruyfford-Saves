'use strict';
// Save Wizard-style codes and the Apollo ".savepatch" list format, for decrypted PS4 saves.
// Own implementation following the published Apollo Save Tool reference (docs/savewizard.rst):
//   0/1/2 write 8/16/32-bit   3 add/subtract   4 multi-write   5 copy   6 pointer maths
//   7 write if lower/higher   8 search forward  9 pointer ops  A write block
//   B search backward          C search with bytes from the save   D test and skip
// Numbers use the save's byte order (little-endian unless the cheat is tagged BE:).
// Search patterns and block data are the literal bytes as typed. Writes outside the file
// are skipped, a failed search skips to the next search, exactly like Apollo.

const SW_LINE = /^[0-9A-F]{8} [0-9A-F]{8}$/;

function swLines(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/;.*$/, '').trim().toUpperCase().replace(/\s+/, ' ');
    if (!line) continue;
    if (!SW_LINE.test(line)) return null;
    out.push(line);
  }
  return out;
}

function apply(input, text, opts = {}) {
  const lines = swLines(text);
  if (!lines) return { ok: false, error: 'NOT_SW' };
  const be = Boolean(opts.bigEndian);
  const data = Buffer.from(input);
  const size = data.length;
  let pointer = 0;
  let endPointer = 0;
  let ptrValue = 0;
  let missed = 0;
  let skipped = 0;
  const inb = (o, n) => Number.isInteger(o) && o >= 0 && n >= 0 && o + n <= size;
  const hx = (s) => parseInt(s, 16) >>> 0;
  const rd = (o, n) => (n === 1 ? data[o] : n === 2 ? (be ? data.readUInt16BE(o) : data.readUInt16LE(o)) : n === 4 ? (be ? data.readUInt32BE(o) : data.readUInt32LE(o)) : (be ? data.readBigUInt64BE(o) : data.readBigUInt64LE(o)));
  const wr = (o, n, v) => {
    if (!inb(o, n)) { skipped++; return; }
    if (n === 1) data[o] = Number(BigInt(v) & 0xffn);
    else if (n === 2) { const x = Number(BigInt(v) & 0xffffn); if (be) data.writeUInt16BE(x, o); else data.writeUInt16LE(x, o); }
    else if (n === 4) { const x = Number(BigInt(v) & 0xffffffffn); if (be) data.writeUInt32BE(x, o); else data.writeUInt32LE(x, o); }
    else { const x = BigInt(v) & 0xffffffffffffffffn; if (be) data.writeBigUInt64BE(x, o); else data.writeBigUInt64LE(x, o); }
  };
  // Typed bytes that continue over the following lines (types 8, A, B).
  const gather = (i, first, len) => {
    const buf = Buffer.alloc(Math.max(len, 4) + 8);
    if (first != null) Buffer.from(first, 'hex').copy(buf, 0);
    let pos = first != null ? 4 : 0;
    let used = 0;
    while (pos < len) {
      const l = lines[i + 1 + used];
      if (!l) return null;
      Buffer.from(l.slice(0, 8), 'hex').copy(buf, pos);
      if (pos + 4 < len) Buffer.from(l.slice(9), 'hex').copy(buf, pos + 4);
      pos += 8; used++;
    }
    return { bytes: buf.subarray(0, len), used };
  };
  const find = (pat, start, count) => {
    let k = 0;
    for (let p = data.indexOf(pat, Math.max(0, start)); p >= 0; p = data.indexOf(pat, p + 1)) if (++k === count) return p;
    return -1;
  };
  const findBack = (pat, start, count) => {
    let k = 0;
    for (let p = Math.min(start, size - pat.length); p >= 0; p--) if (data.compare(pat, 0, pat.length, p, p + pat.length) === 0 && ++k === count) return p;
    return -1;
  };
  // After a failed search: skip to the next normal search line.
  const skipToSearch = (i) => { let j = i + 1; while (j < lines.length && !(('8BC'.includes(lines[j][0])) && lines[j][1] !== '8')) j++; missed++; pointer = 0; return j - 1; };

  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    const type = L[0];
    const t = L[1];
    const off6 = hx(L.slice(2, 8));
    const val = hx(L.slice(9));
    switch (type) {
      case '0': case '1': case '2':
        wr(off6 + (t === '8' ? pointer : 0), 1 << Number(type), val);
        break;
      case '3': {
        const tv = hx(t);
        const n = [1, 2, 4, 8][tv & 3];
        const o = off6 + (tv & 8 ? pointer : 0);
        if (!inb(o, n)) { skipped++; break; }
        const cur = BigInt(rd(o, n));
        wr(o, n, tv & 4 ? cur - BigInt(val) : cur + BigInt(val));
        break;
      }
      case '4': {
        const ptr = '89ACDE'.includes(t);
        const n = '084C'.includes(t) ? 1 : '195D'.includes(t) ? 2 : 4;
        const second = lines[++i];
        if (!second) return { ok: false, error: 'BAD_CODE', line: i };
        const count = '456CDE'.includes(t) ? hx(second.slice(0, 4)) : hx(second.slice(1, 4));
        const step = hx(second.slice(4, 8));
        const inc = hx(second.slice(9));
        let v = val;
        const o = off6 + (ptr ? pointer : 0);
        for (let k = 0; k < count; k++) { wr(o + step * k, n, v); v = (v + inc) >>> 0; }
        break;
      }
      case '5': {
        const src = off6 + (t === '8' ? pointer : 0);
        const second = lines[++i];
        if (!second) return { ok: false, error: 'BAD_CODE', line: i };
        const dst = hx(second.slice(2, 8)) + (second[1] === '8' ? pointer : 0);
        if (inb(src, val) && inb(dst, val)) data.copy(data, dst, src, src + val); else skipped++;
        break;
      }
      case '6': {
        const w = L[2]; const x = L[3]; const y = L[5]; const z = L[7];
        const n = '08'.includes(t) ? 1 : '19'.includes(t) ? 2 : 4;
        const base = '89A'.includes(t) ? pointer : 0;
        let v = val;
        if (w === '0') {
          v = (v + (x === '1' ? ptrValue : 0)) >>> 0;
          if (y === '1') pointer = v;
          if (inb(v + base, n)) ptrValue = Number(rd(v + base, n));
        } else if (w === '1') {
          ptrValue = x === '0' ? ptrValue + v : x === '1' ? ptrValue - v : x === '2' ? ptrValue * v : ptrValue;
          ptrValue = (ptrValue + (z === '1' ? pointer : 0)) >>> 0;
          pointer = ptrValue;
        } else if (w === '2') {
          pointer = x === '0' ? pointer + v : x === '1' ? pointer - v : x === '2' ? pointer * v : pointer;
          if (y === '1') ptrValue = pointer;
        } else if (w === '4') {
          wr(pointer, n, v);
        } else return { ok: false, error: 'UNSUPPORTED', detail: L, line: i + 1 };
        break;
      }
      case '7': {
        const tv = hx(t);
        const n = [1, 2, 4, 4][tv & 3];
        const o = off6 + (tv & 8 ? pointer : 0);
        if (!inb(o, n)) { skipped++; break; }
        const cur = Number(rd(o, n));
        const want = n === 1 ? val & 0xff : n === 2 ? val & 0xffff : val;
        wr(o, n, tv & 4 ? Math.min(cur, want) : Math.max(cur, want));
        break;
      }
      case '8': case 'B': {
        const count = hx(L.slice(2, 4)) || 1;
        const len = hx(L.slice(4, 8));
        if (!len) return { ok: false, error: 'BAD_CODE', line: i + 1 };
        const g = gather(i, L.slice(9), len);
        if (!g) return { ok: false, error: 'BAD_CODE', line: i + 1 };
        i += g.used;
        let p;
        if (type === '8') p = find(g.bytes, t === '8' ? pointer : 0, count);
        else { if (!endPointer) endPointer = size - 1; p = findBack(g.bytes, t === '8' ? pointer : endPointer, count); }
        if (p < 0) { i = skipToSearch(i); break; }
        pointer = p;
        break;
      }
      case 'C': {
        const count = hx(L.slice(2, 4)) || 1;
        const len = hx(L.slice(4, 8));
        const addr = val + ('8C'.includes(t) ? pointer : 0);
        if (!inb(addr, len)) { i = skipToSearch(i); break; }
        const pat = Buffer.from(data.subarray(addr, addr + len));
        let p;
        if ('4C'.includes(t)) { const sub = data.subarray(0, addr + len); let k = 0; p = -1; for (let q = sub.indexOf(pat); q >= 0; q = sub.indexOf(pat, q + 1)) if (++k === count) { p = q; break; } }
        else p = find(pat, addr + len, count);
        if (p < 0) { i = skipToSearch(i); break; }
        pointer = p;
        break;
      }
      case '9': {
        const m = L[1];
        if (m === '0' || m === '1') { if (inb(val, 4)) pointer = m === '0' ? data.readUInt32BE(val) : data.readUInt32LE(val); }
        else if (m === '2') pointer += val;
        else if (m === '3') pointer -= val;
        else if (m === '4') pointer = size - val;
        else if (m === '5') pointer = val;
        else if (m === 'D') endPointer = val;
        else if (m === 'E') endPointer = pointer + val;
        break;
      }
      case 'A': {
        const o = off6 + (t === '8' ? pointer : 0);
        const g = gather(i, null, val);
        if (!g) return { ok: false, error: 'BAD_CODE', line: i + 1 };
        i += g.used;
        if (inb(o, val)) g.bytes.copy(data, o); else skipped++;
        break;
      }
      case 'D': {
        const o = off6 + (t === '8' ? pointer : 0);
        const skip = hx(L.slice(9, 11));
        const bit = L[11]; const op = L[12];
        let want = hx(L.slice(13, 17));
        const n = bit === '1' ? 1 : 2;
        if (!inb(o, n)) break;
        let have = 0;
        if (bit === '0') have = (data[o] << 8) | data[o + 1];
        else if (bit === '1') { want &= 0xff; have = data[o]; }
        else if (bit === '2') have = (data[o + 1] << 8) | data[o];
        const pass = op === '0' ? have === want : op === '1' ? have !== want : op === '2' ? have > want : op === '3' ? have < want : true;
        if (!pass) i += skip;
        break;
      }
      default:
        return { ok: false, error: 'UNSUPPORTED', detail: type, line: i + 1 };
    }
  }
  return { ok: true, data, missed, skipped };
}

// ---- Apollo .savepatch files ---------------------------------------------------------------
// ;comment  :target-file  [Name] with prefixes DEFAULT: INFO: PYTHON: SW: BSD: LE: BE:
// [Group:name] ... [Group:\]   {VAR}val=label;...{/VAR} option lists for {VAR} placeholders.
function parsePatch(text) {
  const out = { header: [], vars: {}, cheats: [], info: [] };
  let file = '*';
  let group = '';
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const t = raw.trim();
    if (!t) continue;
    const opt = t.match(/^\{([A-Z0-9_]+)\}(.*)\{\/\1\}$/i);
    if (opt) {
      out.vars[opt[1]] = opt[2].split(';').map((p) => { const i = p.indexOf('='); return i < 0 ? null : { v: p.slice(0, i).trim(), label: p.slice(i + 1).trim() }; }).filter(Boolean);
      continue;
    }
    if (t.startsWith(';')) { if (!cur && !out.cheats.length) out.header.push(t.replace(/^;+\s*/, '')); else if (cur) cur.code.push(t); continue; }
    if (t.startsWith(':')) { file = t.slice(1).trim() || '*'; cur = null; continue; }
    const h = t.match(/^\[(.*)\]$/);
    if (h) {
      let name = h[1].trim();
      if (/^GROUP:/i.test(name)) { const g = name.slice(6).trim(); group = g === '\\' ? '' : g; cur = null; continue; }
      const flags = {};
      for (;;) {
        const m = name.match(/^(DEFAULT|INFO|PYTHON|SW|BSD|LE|BE):/i);
        if (!m) break;
        flags[m[1].toLowerCase()] = true;
        name = name.slice(m[0].length);
      }
      cur = { name: name.trim(), group, file, flags, code: [] };
      out.cheats.push(cur);
      continue;
    }
    if (cur) cur.code.push(t);
  }
  const bsd = require('./bsd.cjs');
  for (const c of out.cheats) {
    const code = c.code.join('\n');
    c.code = code;
    c.vars = [...new Set((code.match(/\{([A-Z0-9_]+)\}/gi) || []).map((x) => x.slice(1, -1)))];
    const plain = code.replace(/([0-9A-F]*)\{[A-Z0-9_]+\}([0-9A-F]*)/gi, (m, pre, post) => pre + '0'.repeat(Math.max(1, 8 - pre.length - post.length)) + post);
    if (!code.replace(/;.*$/gm, '').trim()) c.kind = c.flags.info ? 'info' : 'empty';
    else if (c.flags.python || /^\s*import\s/m.test(code)) c.kind = 'python';
    else if (!c.flags.bsd && swLines(plain)) c.kind = 'sw';
    else c.kind = 'bsd';
    c.unsupported = c.kind === 'bsd' ? bsd.check(plain) : null;
    c.supported = c.kind === 'sw' || (c.kind === 'bsd' && !c.unsupported);
    c.required = Boolean(c.flags.default) || /\(required\)/i.test(c.name);
  }
  out.info = out.cheats.filter((c) => c.kind === 'info').map((c) => c.name);
  out.cheats = out.cheats.filter((c) => c.kind !== 'empty' && c.kind !== 'info');
  return out;
}

// Put chosen values into {VAR} placeholders. values: { VAR: 'hex' }
function fillVars(code, values, kind = 'sw') {
  return code.replace(/([0-9A-F]*)\{([A-Z0-9_]+)\}([0-9A-F]*)/gi, (m, pre, name, post) => {
    const v = String(values[name] == null ? '' : values[name]).toUpperCase();
    if (!/^[0-9A-F]+$/.test(v)) throw new Error(`VAR:${name}`);
    if (kind !== 'sw' && !pre && !post) return v;
    const width = Math.max(1, 8 - pre.length - post.length);
    return pre + v.padStart(width, '0').slice(-width) + post;
  });
}

function fileMatches(pattern, name) {
  const p = String(pattern || '*').replace(/\\/g, '/');
  if (p === '*') return true;
  const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
  const n = String(name).replace(/\\/g, '/');
  return re.test(n) || re.test(n.split('/').pop());
}

module.exports = { apply, parsePatch, fillVars, fileMatches, swLines };
