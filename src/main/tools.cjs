'use strict';
// Save Tools: decrypt / encrypt / resign through garlicsaves.com, plus file access for the hex editor.
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { runJob } = require('./garlic.cjs');

const SKIP = /(^|[\\/])(manifest\.json|metadata\.db|generated-.*|dt-source\.log)$|\.part$/i;

function listFiles(root) {
  const out = [];
  (function walk(dir, rel) {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) walk(abs, r);
      else if (d.isFile() && !SKIP.test(r)) out.push({ name: r, path: abs });
    }
  })(root, '');
  return out;
}
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const safe = (s) => String(s || 'save').replace(/[^A-Za-z0-9_. -]/g, '_').slice(0, 60);

// 16-hex account id from a hex or decimal value.
function accountHex(v) {
  const s = String(v || '').trim();
  if (/^[0-9a-f]{16}$/i.test(s)) return s.toLowerCase();
  if (/^\d{1,20}$/.test(s)) { const n = BigInt(s); if (n < 2n ** 64n) return n.toString(16).padStart(16, '0'); }
  throw new Error('BAD_ACCOUNT');
}

class Tools {
  constructor({ getSettings, engine, send }) { this.getSettings = getSettings; this.engine = engine; this.send = send; this.ctl = null; }
  key() { const s = this.getSettings(); return String(s.workerKey || '').trim() || this.engine.defaultWorkerKey(); }
  busy() { if (this.ctl) throw new Error('BUSY'); }
  cancel() { if (this.ctl) this.ctl.abort(); }

  async job(operation, files, fields, outName) {
    this.busy();
    this.ctl = new AbortController();
    try {
      const s = this.getSettings();
      const r = await runJob({ serverUrl: s.serverUrl, workerKey: this.key(), operation, files, fields, signal: this.ctl.signal, onProgress: (p) => this.send('tool', p) });
      const kind = operation === 'decrypt' ? 'Decrypted' : 'Sealed';
      const out = path.join(s.downloadDir, kind, `${safe(outName)}-${stamp()}`);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(`${out}.zip`, r.zip);
      new AdmZip(r.zip).getEntries().forEach((e) => {
        const target = path.resolve(out, e.entryName);
        if (!target.startsWith(path.resolve(out) + path.sep)) return; // no path escapes
        if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
        else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, e.getData()); }
      });
      return { folder: out, zip: `${out}.zip`, files: listFiles(out).length, jobId: r.jobId };
    } finally { this.ctl = null; }
  }

  // Decrypt a grabbed save (console folder + entry id) or any picked folder.
  decryptGrabbed({ dir, id, title, name }) {
    const entryDir = path.join(dir, String(Number(id)));
    const files = listFiles(entryDir);
    if (!files.length) throw new Error('NO_FILES');
    const platform = /^CUSA/i.test(title) ? 'ps4' : 'ps5';
    return this.job('decrypt', files, { include_sce_sys: 'true', platform }, `${title}-${name || id}`);
  }
  decryptFolder(folder, platform) {
    const files = listFiles(folder);
    if (!files.length) throw new Error('NO_FILES');
    return this.job('decrypt', files, { include_sce_sys: 'true', platform }, path.basename(folder));
  }
  seal(operation, folder, account, platform) {
    const files = listFiles(folder);
    if (!files.length) throw new Error('NO_FILES');
    if (operation === 'encrypt' && !files.some((f) => /(^|\/)sce_sys\/param\.sfo$/i.test(f.name))) throw new Error('NO_PARAM_SFO');
    return this.job(operation, files, { account_id: accountHex(account), platform }, path.basename(folder));
  }
}

module.exports = { Tools, accountHex, listFiles };
