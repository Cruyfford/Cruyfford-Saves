'use strict';
// One-click engine setup: downloads earthonion's GarlicTransfer into the app's data folder
// on the user's own PC (it is not bundled with the app) and points the settings at it.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');

const REPO_PAGE = 'https://git.etawen.dev/earthonion/GarlicTransfer';
const SOURCES = [
  'https://git.etawen.dev/earthonion/GarlicTransfer/archive/main.zip',
  'https://git.etawen.dev/api/v1/repos/earthonion/GarlicTransfer/archive/main.zip',
  'https://git.etawen.dev/earthonion/GarlicTransfer/archive/master.zip',
  'https://git.etawen.dev/api/v1/repos/earthonion/GarlicTransfer/archive/master.zip',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stampDir(userData) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return path.join(userData, 'engine', `GarlicTransfer-${stamp}`);
}

// Extract a GarlicTransfer zip (downloaded or picked by the user) and return its engine root.
function installZip(buf, userData) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error('NOT_ZIP');
  const out = stampDir(userData);
  fs.mkdirSync(out, { recursive: true });
  for (const e of new AdmZip(buf).getEntries()) {
    const target = path.resolve(out, e.entryName);
    if (!target.startsWith(path.resolve(out) + path.sep)) continue; // no path escapes
    if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
    else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, e.getData()); }
  }
  const root = findRoot(out);
  if (!root) { fs.rmSync(out, { recursive: true, force: true }); throw new Error('GARLIC_INVALID'); }
  return root;
}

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
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        onLog(`GET ${url} (${attempt}/3)`);
        const res = await fetch(url, { signal: AbortSignal.timeout(180000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Cruyfford-Saves', Accept: 'application/zip,*/*' } });
        if (res.status === 429 || res.status === 503) {
          const ra = Number(res.headers.get('retry-after'));
          const wait = Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 8000 * attempt, 30000);
          lastErr = new Error(`HTTP ${res.status}`);
          onLog(`HTTP ${res.status}, retry in ${Math.round(wait / 1000)}s`);
          await sleep(wait); continue;
        }
        if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); break; }
        const root = installZip(Buffer.from(await res.arrayBuffer()), userData);
        onLog(`OK ${root}`);
        return { root, source: url };
      } catch (e) { lastErr = e; onLog(`ERR ${e.message}`); break; }
    }
  }
  throw new Error(`DOWNLOAD_FAILED: ${lastErr ? lastErr.message : ''}`);
}

function importZip(file, userData) {
  return { root: installZip(fs.readFileSync(file), userData), source: file };
}

module.exports = { downloadGarlic, importZip, findRoot, SOURCES, REPO_PAGE };
