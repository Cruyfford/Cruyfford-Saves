'use strict';
// PS4 cheats: the community cheat lists of the Apollo Save Tool project (bucanero/apollo-patches,
// GPL-3.0) are downloaded from GitHub when needed and cached; nothing is bundled.
// Cheats are applied to a COPY of a decrypted save folder.
const fs = require('node:fs');
const path = require('node:path');
const sw = require('./sw.cjs');
const bsd = require('./bsd.cjs');
const { listFiles } = require('./tools.cjs');

const REPO = 'bucanero/apollo-patches';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/PS4/`;
const TREE = `https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`;
const DAY = 24 * 3600 * 1000;

async function get(url, asJson) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Cruyfford-Saves' }, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return asJson ? res.json() : res.text();
}

// ---- PARAM.SFO (title id, save title) ------------------------------------------------------
function readSfo(file) {
  const b = fs.readFileSync(file);
  if (b.length < 20 || b.readUInt32BE(0) !== 0x00505346) throw new Error('BAD_SFO');
  const keyTable = b.readUInt32LE(8);
  const dataTable = b.readUInt32LE(12);
  const count = b.readUInt32LE(16);
  const out = {};
  for (let i = 0; i < count && 20 + i * 16 + 16 <= b.length; i++) {
    const e = 20 + i * 16;
    const kOff = keyTable + b.readUInt16LE(e);
    const fmt = b.readUInt16LE(e + 2);
    const used = b.readUInt32LE(e + 4);
    const dOff = dataTable + b.readUInt32LE(e + 12);
    const key = b.toString('latin1', kOff, b.indexOf(0, kOff));
    if (fmt === 0x0404) out[key] = b.readUInt32LE(dOff);
    else out[key] = b.toString('utf8', dOff, dOff + used).replace(/\0+$/, '');
  }
  return out;
}

class Cheats {
  constructor({ cacheDir, getSettings, titleName }) { this.cacheDir = cacheDir; this.getSettings = getSettings; this.titleName = titleName; }
  cachePath(name) { fs.mkdirSync(this.cacheDir, { recursive: true }); return path.join(this.cacheDir, name); }

  // List of title ids that have a cheat list (cached for a day).
  async catalog(force) {
    const file = this.cachePath('catalog.json');
    try {
      const st = fs.statSync(file);
      if (!force && Date.now() - st.mtimeMs < DAY) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* no cache */ }
    try {
      const tree = await get(TREE, true);
      const ids = (tree && tree.tree || []).map((n) => n.path).filter((p) => /^PS4\/[A-Z]{4}\d{5}\.savepatch$/.test(p)).map((p) => p.slice(4, 13));
      const list = ids.map((id) => ({ id, name: this.titleName(id) || '' }));
      fs.writeFileSync(file, JSON.stringify(list));
      return list;
    } catch (e) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw e; }
    }
  }

  async patch(titleId) {
    const id = String(titleId || '').toUpperCase();
    if (!/^[A-Z]{4}\d{5}$/.test(id)) throw new Error('BAD_TITLE');
    const file = this.cachePath(`${id}.savepatch`);
    let text = null;
    try { if (Date.now() - fs.statSync(file).mtimeMs < DAY) text = fs.readFileSync(file, 'latin1'); } catch { /* not cached */ }
    if (text == null) {
      try { text = await get(RAW + id + '.savepatch', false); } catch (e) { try { text = fs.readFileSync(file, 'latin1'); } catch { throw e; } }
      if (text == null) return { id, name: this.titleName(id), cheats: [], none: true };
      fs.writeFileSync(file, text, 'latin1');
    }
    const p = sw.parsePatch(text);
    return { id, name: this.titleName(id) || (p.header[1] || '').replace(/^PS4\s+/i, ''), header: p.header, info: p.info, vars: p.vars, cheats: p.cheats.map((c, i) => ({ i, name: c.name, group: c.group, file: c.file, vars: c.vars, supported: c.supported, kind: c.kind, required: c.required, unsupported: c.unsupported, be: Boolean(c.flags.be), code: c.code })) };
  }

  // Look at a decrypted save folder: title id + files.
  inspect(folder) {
    const files = listFiles(folder).filter((f) => !/^sce_sys\//i.test(f.name));
    let sfo = {};
    for (const cand of [path.join(folder, 'sce_sys', 'param.sfo'), path.join(folder, 'sce_sys', 'PARAM.SFO')]) {
      if (fs.existsSync(cand)) { try { sfo = readSfo(cand); } catch { /* unreadable */ } break; }
    }
    const titleId = String(sfo.TITLE_ID || '').slice(0, 9) || (path.basename(folder).match(/[A-Z]{4}\d{5}/) || [''])[0];
    return { folder, titleId, title: sfo.MAINTITLE || sfo.TITLE || '', files: files.map((f) => f.name) };
  }

  // Apply picked cheats to a copy. picks: [{ i, file, values }]
  async applyToCopy(folder, titleId, picks) {
    const p = await this.patch(titleId);
    const src = listFiles(folder);
    const results = [];
    const edits = new Map(); // relative name -> Buffer
    const vars = new Map(); // script variables live across the picked codes, as in Apollo
    const ordered = [...picks].sort((a, b) => a.i - b.i);
    for (const pick of ordered) {
      const c = p.cheats[pick.i];
      if (!c) continue;
      if (!c.supported) { results.push({ name: c.name, status: 'unsupported', detail: c.unsupported }); continue; }
      const target = src.find((f) => f.name === pick.file) || src.find((f) => !/^sce_sys\//i.test(f.name) && sw.fileMatches(c.file, f.name));
      if (!target) { results.push({ name: c.name, status: 'nofile' }); continue; }
      let code;
      try { code = sw.fillVars(c.code, pick.values || {}, c.kind); } catch { results.push({ name: c.name, status: 'novalue' }); continue; }
      const buf = edits.get(target.name) || fs.readFileSync(target.path);
      const r = c.kind === 'bsd' ? bsd.run(buf, code, vars, { bigEndian: c.be }) : sw.apply(buf, code, { bigEndian: c.be });
      if (!r.ok) { results.push({ name: c.name, status: r.error === 'NOT_FOUND' ? 'notfound' : r.error === 'UNSUPPORTED' ? 'unsupported' : 'failed', detail: r.detail, line: r.line }); continue; }
      const changed = !r.data.equals(buf);
      if (changed) edits.set(target.name, r.data);
      results.push({ name: c.name, status: changed ? 'applied' : (r.missed ? 'notfound' : 'already'), file: target.name });
    }
    if (!edits.size) return { results, folder: null };
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const out = path.join(this.getSettings().downloadDir, 'Edited', `${titleId}-${stamp}`);
    for (const f of src) {
      const dest = path.join(out, ...f.name.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (edits.has(f.name)) fs.writeFileSync(dest, edits.get(f.name)); else fs.copyFileSync(f.path, dest);
    }
    return { results, folder: out };
  }
}

module.exports = { Cheats, readSfo };
