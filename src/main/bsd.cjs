'use strict';
// BSD scripts (the script form of Apollo .savepatch codes): checksum updates, search /
// insert / delete edits. Own implementation of the documented commands (docs/bsd.rst),
// following Apollo's number rules:
//   - numbers are hex unless written as (decimal) after at/next; "eof" is the last byte;
//   - "set range:a,b" includes b (unless the pointer came from eof, as in Apollo);
//   - a 2/4/8-byte variable is a number written big-endian; endian_swap reverses it;
//     read() keeps the bytes as they are in the file; hashes are kept as numbers.
// Unknown commands are refused before anything runs, never guessed.
const crypto = require('node:crypto');
const sw = require('./sw.cjs');

const HASHES = ['crc32big', 'crc32', 'crc16', 'crc64_ecma', 'crc64', 'crc', 'md5_xor', 'md5', 'sha1_xor64', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512',
  'adler32', 'murmur3_32', 'jhash', 'hmac_sha1', 'qwadd', 'dwadd_le', 'dwadd', 'wadd_le', 'wadd', 'add', 'xor', 'read', 'endian_swap', 'right', 'left'];
const LINE_RULES = [
  /^carry\(\d+\)$/i,
  /^set\s+pointer:/i, /^set\s+range:.+,.+/i, /^set\s+crc_(bandwidth|polynomial|initial_value|output_xor|reflection_input|reflection_output):/i,
  /^set\s+\[[^\]]+\]:/i,
  /^write\s+(at|next)\s+.+:/i, /^insert\s+(at|next)\s+.+:/i, /^delete\s+(at|next)\s+.+:/i,
  /^search\s+/i, /^copy\s+.+:.+:.+/i, /^endian_swap\(\d+\)$/i, /^msgbox\s/i,
  /^[0-9A-F]{8}\s[0-9A-F]{8}$/i,
];

function stripComment(line) {
  let q = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') q = !q;
    else if (line[i] === ';' && !q) return line.slice(0, i).trim();
  }
  return line.trim();
}

// Returns null when every line is understood, otherwise the first line that is not.
function check(code) {
  for (const raw of String(code).split(/\r?\n/)) {
    const line = stripComment(raw);
    if (!line) continue;
    if (!LINE_RULES.some((r) => r.test(line))) return line;
    const m = line.match(/^set\s+\[[^\]]+\]:\s*(.*)$/i);
    if (m) {
      const v = m[1].trim();
      const word = (v.match(/^[a-z_0-9]+/i) || [''])[0].toLowerCase();
      const plainValue = /^(0x)?[0-9a-f]*$/i.test(v) || /^"/.test(v) || /^\[/.test(v) || /^eof/i.test(v) || /^(xor|and|or):/i.test(v);
      if (!plainValue && !HASHES.includes(word)) return line;
    }
  }
  return null;
}

// ---- hashes ----------------------------------------------------------------------------------
function crcGeneric(buf, { width, poly, init, refIn, refOut, xorOut }) {
  const W = BigInt(width); const mask = (1n << W) - 1n; const top = 1n << (W - 1n);
  const reflect = (v, n) => { let r = 0n; for (let i = 0n; i < n; i++) { if (v & (1n << i)) r |= 1n << (n - 1n - i); } return r; };
  let crc = BigInt(init) & mask;
  const P = BigInt(poly) & mask;
  for (const byte of buf) {
    let b = BigInt(byte);
    if (refIn) b = reflect(b, 8n);
    crc ^= b << (W - 8n);
    for (let k = 0; k < 8; k++) crc = (crc & top) ? ((crc << 1n) ^ P) & mask : (crc << 1n) & mask;
  }
  if (refOut) crc = reflect(crc, W);
  return (crc ^ BigInt(xorOut)) & mask;
}
// Fast standard CRC-32 (zlib).
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf, init = 0xffffffff) { let c = init >>> 0; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function murmur3(buf, seed) {
  let h = seed >>> 0;
  const n = buf.length & ~3;
  const mul = Math.imul;
  const scr = (k) => mul(((mul(k, 0xcc9e2d51) << 15) | (mul(k, 0xcc9e2d51) >>> 17)), 0x1b873593);
  for (let i = 0; i < n; i += 4) {
    const k = buf.readUInt32LE(i);
    h ^= scr(k); h = (h << 13) | (h >>> 19); h = (mul(h, 5) + 0xe6546b64) | 0;
  }
  let k = 0;
  for (let i = buf.length - 1; i >= n; i--) k = (k << 8) | buf[i];
  h ^= scr(k);
  h ^= buf.length; h ^= h >>> 16; h = mul(h, 0x85ebca6b); h ^= h >>> 13; h = mul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}
function jhash(buf, init) { // Bob Jenkins lookup2 (Linux jhash)
  let a = 0x9e3779b9, b = 0x9e3779b9, c = init >>> 0;
  const mix = () => {
    a -= b; a -= c; a ^= c >>> 13; b -= c; b -= a; b ^= a << 8; c -= a; c -= b; c ^= b >>> 13;
    a -= b; a -= c; a ^= c >>> 12; b -= c; b -= a; b ^= a << 16; c -= a; c -= b; c ^= b >>> 5;
    a -= b; a -= c; a ^= c >>> 3; b -= c; b -= a; b ^= a << 10; c -= a; c -= b; c ^= b >>> 15;
    a >>>= 0; b >>>= 0; c >>>= 0;
  };
  let len = buf.length; let i = 0;
  while (len >= 12) { a = (a + buf.readUInt32LE(i)) >>> 0; b = (b + buf.readUInt32LE(i + 4)) >>> 0; c = (c + buf.readUInt32LE(i + 8)) >>> 0; mix(); i += 12; len -= 12; }
  c = (c + buf.length) >>> 0;
  const k = (j) => buf[i + j];
  switch (len) { /* eslint-disable no-fallthrough */
    case 11: c = (c + (k(10) << 24)) >>> 0; case 10: c = (c + (k(9) << 16)) >>> 0; case 9: c = (c + (k(8) << 8)) >>> 0;
    case 8: b = (b + (k(7) << 24)) >>> 0; case 7: b = (b + (k(6) << 16)) >>> 0; case 6: b = (b + (k(5) << 8)) >>> 0; case 5: b = (b + k(4)) >>> 0;
    case 4: a = (a + (k(3) << 24)) >>> 0; case 3: a = (a + (k(2) << 16)) >>> 0; case 2: a = (a + (k(1) << 8)) >>> 0; case 1: a = (a + k(0)) >>> 0;
    default: break;
  }
  mix();
  return c >>> 0;
}

// ---- variables: { bytes: Buffer, num: bool } (num = 2/4/8-byte number, bytes big-endian) ---
const numVar = (value, width = 4) => {
  const b = Buffer.alloc(width);
  let v = BigInt.asUintN(width * 8, BigInt(value));
  for (let i = width - 1; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
  return { bytes: b, num: true };
};
const varValue = (v) => { if (!v || !v.bytes.length || v.bytes.length > 8) return 0; let x = 0n; for (const c of v.bytes) x = (x << 8n) | BigInt(c); return Number(x & 0xffffffffn); };

function run(input, code, vars = new Map(), opts = {}) {
  let data = Buffer.from(input);
  let pointer = 0;
  let rs = 0;
  let re = data.length;
  let eof = 0;
  let carry = 0;
  const custom = { width: 32, poly: 0, init: 0, refIn: 0, refOut: 0, xorOut: 0 };
  const lines = String(code).split(/\r?\n/).map(stripComment).filter(Boolean);
  const size = () => data.length;
  const inb = (o, n) => Number.isInteger(o) && o >= 0 && n >= 0 && o + n <= size();
  const fail = (n, error, detail) => ({ ok: false, error, line: n + 1, detail });

  // Number expression: hex, pointer±x, eof±x, [var]±x (Apollo's _parse_int_value).
  function num(expr, ptr = pointer) {
    let s = String(expr).trim();
    let neg = false;
    if (s.startsWith('+')) s = s.slice(1).trim();
    if (s.startsWith('-')) { neg = true; s = s.slice(1).trim(); }
    let r = 0;
    if (!s) return 0;
    if (/^pointer/i.test(s)) r = ptr + num(s.slice(7), ptr);
    else if (/^(eof|lastbyte)/i.test(s)) { const w = /^eof/i.test(s) ? 3 : 8; r = size() - 1 + num(s.slice(w), ptr); }
    else if (s.startsWith('[')) { const e = s.indexOf(']'); const v = vars.get(s.slice(1, e)); r = (v ? varValue(v) : 0) + num(s.slice(e + 1), ptr); }
    else { const m = s.match(/^(0x)?([0-9a-f]+)/i); r = m ? parseInt(m[2], 16) : 0; }
    return neg ? -r : r;
  }
  // Data operand: "text", [var], or hex bytes.
  function bytesOf(expr) {
    const s = String(expr).trim();
    if (s.startsWith('"')) return Buffer.from(s.slice(1, s.lastIndexOf('"')), 'latin1');
    if (s.startsWith('[')) { const v = vars.get(s.slice(1, s.indexOf(']'))); return v ? Buffer.from(v.bytes) : Buffer.alloc(0); }
    const h = s.replace(/^0x/i, '').replace(/\s+/g, '');
    if (!/^[0-9a-f]*$/i.test(h)) return null;
    return Buffer.from(h.slice(0, h.length - (h.length % 2)), 'hex'); // Apollo reads whole byte pairs
  }
  // "at 0x10" / "next (4)" -> absolute offset
  function where(spec) {
    const m = spec.trim().match(/^(at|next)\s*(.*)$/i);
    if (!m) return null;
    const v = m[2].trim();
    const n = /^\(.*\)$/.test(v) ? parseInt(v.slice(1, -1), 10) : parseInt(v.replace(/^0x/i, ''), 16);
    return (Number.isFinite(n) ? n : 0) + (m[1].toLowerCase() === 'next' ? pointer : 0);
  }
  const rangeBuf = () => data.subarray(rs, Math.max(rs, re));
  const startEnd = (args) => { const [a, b] = args.split(','); let s = num(a); let e = num(b); if (s < 0) s = 0; if (s >= size()) return Buffer.alloc(0); if (e < 0 || e >= size()) e = size() - 1; return e < s ? Buffer.alloc(0) : data.subarray(s, e + 1); };

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    let m;
    // a run of Save Wizard lines
    if (/^[0-9A-F]{8}\s[0-9A-F]{8}$/i.test(line)) {
      const run_ = [];
      while (n < lines.length && /^[0-9A-F]{8}\s[0-9A-F]{8}$/i.test(lines[n])) run_.push(lines[n++]);
      n--;
      const r = sw.apply(data, run_.join('\n'), opts);
      if (!r.ok) return fail(n, r.error, r.detail);
      data = r.data;
      continue;
    }
    if ((m = line.match(/^carry\((\d+)\)$/i))) { carry = Math.max(0, Math.min(4, Number(m[1]))); continue; }
    if ((m = line.match(/^set\s+pointer:\s*(.*)$/i))) {
      const v = m[1].trim();
      if (/^(eof|lastbyte)/i.test(v)) { eof = 1; pointer = size() - 1 + num(v.replace(/^(eof|lastbyte)/i, '')); }
      else if (/^pointer/i.test(v)) pointer += num(v.slice(7), 0);
      else if ((m = v.match(/^read\(\s*([^,]+),\s*([^)]+)\)/i))) { const a = parseInt(m[1].replace(/^0x/i, ''), 16); pointer = inb(a, 4) ? data.readUInt32BE(a) : 0; }
      else pointer = num(v);
      continue;
    }
    if ((m = line.match(/^set\s+range:\s*([^,]+),(.+)$/i))) {
      rs = Math.min(Math.max(num(m[1]), 0), size());
      re = Math.min(num(m[2], pointer - eof) + 1, size());
      if (re < rs) re = rs;
      continue;
    }
    if ((m = line.match(/^set\s+crc_(\w+):\s*(.+)$/i))) {
      const k = m[1].toLowerCase(); const v = m[2].trim();
      if (k === 'bandwidth') custom.width = parseInt(v, 10);
      else if (k === 'polynomial') custom.poly = BigInt('0x' + v.replace(/^0x/i, ''));
      else if (k === 'initial_value') custom.init = v.startsWith('[') ? BigInt(num(v)) : BigInt('0x' + v.replace(/^0x/i, ''));
      else if (k === 'output_xor') custom.xorOut = BigInt('0x' + v.replace(/^0x/i, ''));
      else if (k === 'reflection_input') custom.refIn = parseInt(v, 10);
      else if (k === 'reflection_output') custom.refOut = parseInt(v, 10);
      continue;
    }
    if ((m = line.match(/^set\s+\[([^\]]+)\]:\s*(.*)$/i))) {
      const name = m[1]; const v = m[2].trim();
      const old = vars.get(name);
      const oldVal = varValue(old);
      let out;
      const lower = v.toLowerCase();
      if ((m = v.match(/^(xor|and|or):(.*)$/i))) {
        const w = old && old.num ? old.bytes.length : 4;
        const operand = BigInt(num(m[2]));
        const cur = BigInt(oldVal);
        out = numVar(m[1].toLowerCase() === 'xor' ? cur ^ operand : m[1].toLowerCase() === 'and' ? cur & operand : cur | operand, w);
      } else if (lower.startsWith('endian_swap')) {
        if (!old || ![2, 4, 8].includes(old.bytes.length)) return fail(n, 'BAD_VAR', name);
        out = { bytes: Buffer.from(old.bytes).reverse(), num: true };
      } else if (lower.startsWith('[') || lower.startsWith('eof')) out = numVar(num(v), 4);
      else if (lower.startsWith('crc32big') || lower.startsWith('crc32')) {
        const big = lower.startsWith('crc32big');
        const initM = v.match(/:\s*(?:0x)?([0-9a-f]+)/i);
        const init = initM ? parseInt(initM[1], 16) : 0xffffffff;
        out = numVar(big ? crcGeneric(rangeBuf(), { width: 32, poly: 0x04c11db7, init, refIn: 0, refOut: 0, xorOut: 0xffffffff }) : (init === 0xffffffff ? crc32(rangeBuf()) : Number(crcGeneric(rangeBuf(), { width: 32, poly: 0x04c11db7, init, refIn: 1, refOut: 1, xorOut: 0xffffffff }))), 4);
      } else if (lower.startsWith('crc16')) out = numVar(crcGeneric(rangeBuf(), { width: 16, poly: 0x1021, init: 0, refIn: 0, refOut: 0, xorOut: 0 }), 2);
      else if (lower.startsWith('crc64_ecma')) out = numVar(crcGeneric(rangeBuf(), { width: 64, poly: 0x42f0e1eba9ea3693n, init: 0, refIn: 0, refOut: 0, xorOut: 0 }), 8);
      else if (lower.startsWith('crc64')) out = numVar(crcGeneric(rangeBuf(), { width: 64, poly: 0x1bn, init: 0xffffffffffffffffn, refIn: 1, refOut: 1, xorOut: 0xffffffffffffffffn }), 8);
      else if (lower.startsWith('crc')) out = numVar(crcGeneric(rangeBuf(), custom), custom.width === 16 ? 2 : custom.width === 64 ? 8 : 4);
      else if (lower.startsWith('md5_xor')) { const h = crypto.createHash('md5').update(rangeBuf()).digest(); let x = 0; for (let i = 0; i < 16; i += 4) x ^= h.readUInt32LE(i); out = numVar(x >>> 0, 4); }
      else if (lower.startsWith('md5')) out = { bytes: crypto.createHash('md5').update(rangeBuf()).digest(), num: false };
      else if (lower.startsWith('sha1_xor64')) { const h = Buffer.concat([crypto.createHash('sha1').update(rangeBuf()).digest(), Buffer.alloc(4)]); let x = 0n; for (let i = 0; i < 24; i += 8) x ^= h.readBigUInt64LE(i); out = numVar(x, 8); }
      else if ((m = lower.match(/^(sha1|sha224|sha256|sha384|sha512)/))) out = { bytes: crypto.createHash(m[1]).update(rangeBuf()).digest(), num: false };
      else if (lower.startsWith('adler32')) { let a = 1, b = 0; for (const c of rangeBuf()) { a = (a + c) % 65521; b = (b + a) % 65521; } out = numVar(((b << 16) | a) >>> 0, 4); }
      else if (lower.startsWith('murmur3_32')) { const s = v.indexOf(':'); out = numVar(murmur3(rangeBuf(), s >= 0 ? num(v.slice(s + 1)) : 0), 4); }
      else if (lower.startsWith('jhash')) { const s = v.indexOf(':'); out = numVar(jhash(rangeBuf(), s >= 0 ? num(v.slice(s + 1)) : 0), 4); }
      else if ((m = v.match(/^hmac_sha1\((.*)\)\s*$/i))) { const key = bytesOf(m[1]); if (!key) return fail(n, 'BAD_KEY'); out = { bytes: crypto.createHmac('sha1', key).update(rangeBuf()).digest(), num: false }; }
      else if ((m = v.match(/^(qwadd|dwadd_le|dwadd|wadd_le|wadd|add)\((.*)\)\s*$/i))) {
        const kind = m[1].toLowerCase(); const b = startEnd(m[2]);
        let sum = BigInt(oldVal);
        if (kind === 'add') for (const c of b) sum += BigInt(c);
        else if (kind.startsWith('wadd')) for (let i = 0; i + 1 < b.length; i += 2) sum += BigInt(kind === 'wadd_le' ? b.readUInt16LE(i) : b.readUInt16BE(i));
        else if (kind.startsWith('dwadd')) for (let i = 0; i + 3 < b.length; i += 4) sum += BigInt(kind === 'dwadd_le' ? b.readUInt32LE(i) : b.readUInt32BE(i));
        else for (let i = 0; i + 7 < b.length; i += 8) sum += b.readBigUInt64BE(i);
        let s32 = Number(sum & 0xffffffffn);
        if ((kind === 'add' || kind === 'wadd') && carry > 0) {
          while (s32 > 0xffff) s32 = ((s32 & 0xffff) + Math.floor((s32 & 0xffff0000) / 2 ** (8 * carry))) >>> 0;
          const bb = numVar(s32, 4).bytes; out = { bytes: bb.subarray(carry), num: 4 - carry === 2 };
        } else out = numVar(s32, 4);
      } else if ((m = v.match(/^xor\(([^,]+),([^,]+),([^)]+)\)/i))) {
        const s = num(m[1]); const e = num(m[2]); const step = Math.max(1, num(m[3]));
        let x = 0; for (let i = s; i <= e && i < size(); i += step) x ^= data[i];
        out = { bytes: Buffer.from([x]), num: false };
      } else if ((m = v.match(/^read\(([^,]+),([^)]+)\)/i))) {
        const a = num(m[1]); const len = num(m[2]);
        if (!inb(a, len)) return fail(n, 'OUT_OF_RANGE');
        out = { bytes: Buffer.from(data.subarray(a, a + len)), num: [2, 4, 8].includes(len) };
      } else if ((m = v.match(/^(right|left)\(\s*([^,]+),\s*([^)]+)\)/i))) {
        const src = num(m[2]) >>> 0; const len = num(m[3]);
        const b4 = numVar(src, 4).bytes;
        out = { bytes: m[1].toLowerCase() === 'left' ? b4.subarray(0, len) : b4.subarray(4 - len), num: [2, 4].includes(len) };
      } else if (/^0x[0-9a-f]{1,8}$/i.test(v)) out = numVar(parseInt(v.slice(2), 16), 4);
      else {
        const b = bytesOf(v);
        if (!b) return fail(n, 'UNSUPPORTED', line);
        out = { bytes: b, num: [2, 4, 8].includes(b.length) };
      }
      vars.set(name, out);
      continue;
    }
    if ((m = line.match(/^write\s+(.+?):(.*)$/i))) {
      const off = where(m[1]);
      if (off == null) return fail(n, 'UNSUPPORTED', line);
      let val = m[2].trim();
      let b;
      if (/^xor:/i.test(val)) { b = bytesOf(val.slice(4)); if (!b || !inb(off, b.length)) return fail(n, 'OUT_OF_RANGE'); b = Buffer.from(b.map((x, i) => x ^ data[off + i])); }
      else if ((m = val.match(/^repeat\(([^,]+),(.*)\)\s*$/i))) { const one = bytesOf(m[2]); const cnt = num(m[1]); if (!one || cnt < 0) return fail(n, 'BAD_CODE'); b = Buffer.concat(Array(cnt).fill(one)); }
      else b = bytesOf(val);
      if (!b) return fail(n, 'BAD_CODE', line);
      if (inb(off, b.length)) b.copy(data, off);
      continue;
    }
    if ((m = line.match(/^insert\s+(.+?):(.*)$/i))) {
      let off = where(m[1]);
      const b = bytesOf(m[2]);
      if (off == null || !b) return fail(n, 'BAD_CODE', line);
      off = Math.max(0, Math.min(off, size()));
      data = Buffer.concat([data.subarray(0, off), b, data.subarray(off)]);
      continue;
    }
    if ((m = line.match(/^delete\s+(.+?):(.*)$/i))) {
      let off = where(m[1]);
      if (off == null) return fail(n, 'BAD_CODE', line);
      const spec = m[2].trim();
      let len;
      if (/^until/i.test(spec)) { const pat = bytesOf(spec.slice(5)); if (!pat) return fail(n, 'BAD_CODE', line); const p = data.indexOf(pat, Math.max(0, off)); len = p < 0 ? 0 : p - off; }
      else { len = num(spec); if (len + off > size()) len = size() - off; }
      off = Math.max(0, Math.min(off, size()));
      len = Math.max(0, Math.min(len, size() - off));
      data = Buffer.concat([data.subarray(0, off), data.subarray(off + len)]);
      continue;
    }
    if ((m = line.match(/^search\s+(next\s+)?(.*)$/i))) {
      let spec = m[2].trim();
      let count = 1;
      const cm = spec.match(/^(.*?):(\d+)$/);
      if (cm && !/"[^"]*$/.test(cm[1])) { spec = cm[1]; count = Number(cm[2]) || 1; }
      const pat = bytesOf(spec);
      if (!pat || !pat.length) return fail(n, 'BAD_CODE', line);
      let k = 0; let found = -1;
      for (let p = data.indexOf(pat, m[1] ? pointer : 0); p >= 0; p = data.indexOf(pat, p + 1)) if (++k === count) { found = p; break; }
      if (found < 0) return fail(n, 'NOT_FOUND');
      pointer = found;
      continue;
    }
    if ((m = line.match(/^copy\s+([^:]+):([^:]+):(.+)$/i))) {
      const from = num(m[1]); const to = num(m[2]); const len = num(m[3]);
      if (len >= 0 && inb(from, len) && inb(to, len)) data.copy(data, to, from, from + len);
      continue;
    }
    if ((m = line.match(/^endian_swap\((\d+)\)$/i))) {
      const w = Number(m[1]);
      if (![2, 4, 8].includes(w)) return fail(n, 'BAD_CODE', line);
      const r = data.subarray(rs, re);
      const usable = r.length - (r.length % w);
      if (w === 2) r.subarray(0, usable).swap16(); else if (w === 4) r.subarray(0, usable).swap32(); else r.subarray(0, usable).swap64();
      continue;
    }
    if (/^msgbox\s/i.test(line)) continue;
    return fail(n, 'UNSUPPORTED', line);
  }
  return { ok: true, data };
}

module.exports = { run, check, crc32, murmur3, crcGeneric };
