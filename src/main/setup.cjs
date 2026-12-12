'use strict';
// One-click engine setup: downloads earthonion's GarlicTransfer into the app's data folder
// on the user's own PC (it is not bundled with the app) and points the settings at it.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const SOURCES = [
  'https://git.etawen.dev/earthonion/GarlicTransfer/archive/main.zip',
  'https://git.etawen.dev/earthonion/GarlicTransfer/archive/master.zip',
];

function findRoot(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'poc', 'dt_backend.py'))) return dir;
  if (depth > 2) return null;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.isDirectory()) { const r = findRoot(path.join(dir, d.name), depth + 1); if (r) return r; }
  }
  return null;
}

async function downloadGarlic(userData, onLog = () => {}) {
  let lastErr = null;
  for (const url of SOURCES) {
    try {
      onLog(`GET ${url}`);
      const res = await fetch(url, { signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'Cruyfford-Saves' } });
      if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) { lastErr = new Error('NOT_ZIP'); continue; }
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const out = path.join(userData, 'engine', `GarlicTransfer-${stamp}`);
      fs.mkdirSync(out, { recursive: true });
      for (const e of new AdmZip(buf).getEntries()) {
        const target = path.resolve(out, e.entryName);
        if (!target.startsWith(path.resolve(out) + path.sep)) continue; // no path escapes
        if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
        else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, e.getData()); }
      }
      const root = findRoot(out);
      if (!root) { lastErr = new Error('GARLIC_INVALID'); continue; }
      onLog(`OK ${root}`);
      return { root, source: url };
    } catch (e) { lastErr = e; }
  }
  throw new Error(`DOWNLOAD_FAILED: ${lastErr ? lastErr.message : ''}`);
}

module.exports = { downloadGarlic, SOURCES };
