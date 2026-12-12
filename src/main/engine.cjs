'use strict';
// Driver for the GarlicTransfer engine (by earthonion).
//
// Cruyfford Saves does not ship or copy GarlicTransfer. The user points the app at their own
// GarlicTransfer folder (Settings), and this module runs its Python tools there as separate
// processes, talking newline-delimited JSON over stdin/stdout:
//   python -m poc.dt_discovery --broadcast <addr>        -> {"consoles":[...]}
//   python -m poc.dt_backend download -                  -> status/log/entries/ready/downloaded/done/error
//   python -m poc.dt_backend inventory <metadata.db>     -> {"type":"inventory",...}
//   python -m poc.dt_metadata ...                        -> builds the upload metadata
//   python -m poc.dt_source  (env DT_*)                  -> acts as the source console for a restore
//   python -m poc.dt_pair -                              -> one-time pairing (Windows, FW 14.22)
// Session keys come from GarlicTransfer's own remote-oracle relay (garlicsaves.com workers).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

class Engine {
  constructor({ getSettings, workDir, userData, send }) {
    this.getSettings = getSettings;
    this.workDir = workDir;
    this.userData = userData;
    this.send = send; // (type, detail)
    this.active = null;
    this.relay = null;
    this.titles = null;
  }

  // ---- environment -------------------------------------------------------------------
  root() { return String(this.getSettings().garlicRoot || '').trim(); }
  python() {
    const s = String(this.getSettings().python || '').trim();
    if (s) return s;
    // Python bundled with the Windows build (resources/python, see the build workflow).
    if (process.platform === 'win32' && process.resourcesPath) {
      const bundled = path.join(process.resourcesPath, 'python', 'python.exe');
      if (fs.existsSync(bundled)) return bundled;
    }
    return process.platform === 'win32' ? 'python' : 'python3';
  }
  check() {
    const root = this.root();
    const problems = [];
    if (!root) problems.push('noRoot');
    else if (!fs.existsSync(path.join(root, 'poc', 'dt_backend.py'))) problems.push('badRoot');
    return { ok: problems.length === 0, problems, root, python: this.python() };
  }
  async checkPython() {
    return new Promise((resolve) => {
      const child = spawn(this.python(), ['-c', 'import cryptography,sys;print(sys.version.split()[0])'], { windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('error', (e) => resolve({ ok: false, detail: e.message }));
      child.on('close', (code) => resolve({ ok: code === 0, detail: out.trim().split('\n').pop() }));
    });
  }
  requireRoot() {
    const c = this.check();
    if (!c.ok) throw new Error(c.problems.includes('noRoot') ? 'GARLIC_MISSING' : 'GARLIC_INVALID');
    return c.root;
  }
  env() {
    fs.mkdirSync(this.workDir, { recursive: true });
    return { ...process.env, PYTHONPATH: this.requireRoot(), PYTHONIOENCODING: 'utf-8' };
  }
  spawnPy(args, extraEnv = {}) {
    // "-m module" is started through runpy with the GarlicTransfer folder put on sys.path
    // directly, because the embeddable Python bundled on Windows ignores PYTHONPATH.
    let a = args;
    if (args[0] === '-m') {
      const boot = 'import os,sys,runpy;sys.path.insert(0,os.environ["CS_GARLIC_ROOT"]);runpy.run_module(sys.argv.pop(1),run_name="__main__",alter_sys=True)';
      a = ['-c', boot, args[1], ...args.slice(2)];
    }
    return spawn(this.python(), ['-u', ...a], { cwd: this.workDir, env: { ...this.env(), CS_GARLIC_ROOT: this.root(), ...extraEnv }, windowsHide: true });
  }
  runPy(args) {
    return new Promise((resolve, reject) => {
      const child = this.spawnPy(args);
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error((err || out).trim().split('\n').slice(-3).join(' ') || `exit ${code}`))));
    });
  }

  // ---- game titles (from GarlicTransfer's data folder) ---------------------------------
  titleName(id) {
    if (!this.titles) {
      this.titles = new Map();
      const root = this.root();
      for (const f of ['PS5_Titles.tsv', 'PS4_Titles.tsv']) {
        try {
          const text = fs.readFileSync(path.join(root, 'data', f), 'utf8');
          for (const line of text.split(/\r?\n/).slice(1)) {
            const [tid, , name] = line.split('\t', 3);
            if (tid && name) this.titles.set(tid.split('_', 1)[0].toUpperCase(), name);
          }
        } catch { /* titles are optional */ }
      }
    }
    return this.titles.get(String(id || '').toUpperCase()) || '';
  }
  named(entries) { return (entries || []).map((e) => ({ ...e, name: e.name || this.titleName(e.title) })); }

  // ---- key oracle ---------------------------------------------------------------------
  defaultWorkerKey() {
    // GarlicTransfer ships a public default key for its volunteer workers; read it from the
    // user's own copy rather than embedding it here.
    try {
      const text = fs.readFileSync(path.join(this.root(), 'electron', 'config.cjs'), 'utf8');
      const m = text.match(/workerKey:\s*'([0-9a-f]{32,})'/i);
      return m ? m[1] : '';
    } catch { return ''; }
  }
  async ensureOracle(opts) {
    const s = this.getSettings();
    if (s.oracleMode === 'local') {
      opts.oracleHost = s.oracleHost;
      opts.oraclePort = Number(s.oraclePort || 9022);
      const ok = await portOpen(opts.oracleHost, opts.oraclePort);
      if (!ok) throw new Error('ORACLE_LOCAL_DOWN');
      return;
    }
    const workerKey = String(s.workerKey || '').trim() || this.defaultWorkerKey();
    if (!workerKey) throw new Error('ORACLE_NO_KEY');
    const { startRemoteOracle } = require(path.join(this.requireRoot(), 'electron', 'remote_oracle.cjs'));
    this.stopOracle();
    this.relay = await startRemoteOracle({
      serverUrl: s.serverUrl || 'https://garlicsaves.com',
      workerKey,
      onLog: (message) => this.send('log', { message }),
    });
    opts.oracleHost = '127.0.0.1';
    opts.oraclePort = this.relay.port;
    this.send('log', { message: `[oracle] ${s.serverUrl || 'https://garlicsaves.com'}` });
  }
  stopOracle() {
    if (!this.relay) return;
    try { require(path.join(this.root(), 'electron', 'remote_oracle.cjs')).stopRemoteOracle(this.relay); } catch { /* ignore */ }
    this.relay = null;
  }

  // ---- discovery ----------------------------------------------------------------------
  async discover() {
    const out = await this.runPy(['-m', 'poc.dt_discovery', '--broadcast', broadcastAddress(), '--timeout', '2.5']);
    const consoles = JSON.parse(out.trim().split('\n').pop()).consoles || [];
    return consoles.map((c) => ({ ...c, paired: Boolean(this.pairingFile(c)) }));
  }

  // ---- pairing ------------------------------------------------------------------------
  pairingPath({ hostId, firmware }) {
    if (!/^[0-9a-f]{12}$/i.test(String(hostId || '')) || !/^[0-9a-f]{8}$/i.test(String(firmware || ''))) return null;
    return path.join(this.userData, 'pairings', `${hostId.toUpperCase()}-${firmware.toUpperCase()}`, 'pairing-prefix.bin');
  }
  pairingFile(c) {
    const p = this.pairingPath(c);
    try { return p && fs.statSync(p).size === 32 ? p : null; } catch { return null; }
  }
  async pair(ps5) {
    this.busy();
    if (process.platform !== 'win32') throw new Error('PAIR_WINDOWS_ONLY');
    const prefixPath = this.pairingPath(ps5);
    if (!prefixPath) throw new Error('PAIR_NEEDS_DISCOVERY');
    fs.mkdirSync(path.dirname(prefixPath), { recursive: true });
    const opts = {};
    const session = { kind: 'pair', process: null };
    this.active = session;
    try {
      await this.ensureOracle(opts);
      await new Promise((resolve, reject) => {
        const child = this.spawnPy(['-m', 'poc.dt_pair', '-']);
        session.process = child;
        child.stdin.end(JSON.stringify({ ps5Ip: ps5.host, hostId: ps5.hostId, systemVersion: ps5.firmware, oracleHost: opts.oracleHost, oraclePort: opts.oraclePort, prefixPath, duration: 300 }) + '\n');
        let ok = false;
        let failure = '';
        lines(child.stdout, (ev) => {
          if (ev.type === 'status') this.send('status', { message: ev.message });
          if (ev.type === 'paired') ok = true;
          if (ev.type === 'error') failure = ev.message;
        });
        child.on('error', reject);
        child.on('close', () => (ok && this.pairingFile(ps5) ? resolve() : reject(new Error(failure || 'PAIR_FAILED'))));
      });
    } finally {
      if (this.active === session) this.active = null;
      this.stopOracle();
    }
    return { ok: true };
  }

  // ---- browse + grab (console -> PC) --------------------------------------------------
  profileDir(ps5) {
    const base = this.getSettings().downloadDir;
    const id = String(ps5.hostId || ps5.host || 'console').replace(/[^A-Za-z0-9_.-]/g, '_');
    return path.join(base, id);
  }
  async browse(ps5, accountId) {
    this.busy();
    const output = this.profileDir(ps5);
    const opts = {
      clientHost: ps5.host, hostId: ps5.hostId || '', systemVersion: ps5.firmware || '',
      output, interface: '', hardware: 0, accountId: String(accountId || '').trim(),
      metadataOnly: false, waitForSelection: true, entryIds: [],
      sourcePort: 1004, dataPort: 1005, discoveryPort: 1006, preferIpv6: false,
    };
    const prefix = this.pairingFile(ps5);
    if (prefix) opts.approvalPrefixPath = prefix;
    const session = { kind: 'browse', process: null, waiting: false, ps5, output };
    this.active = session;
    try { await this.ensureOracle(opts); } catch (e) { this.active = null; throw e; }
    const child = this.spawnPy(['-m', 'poc.dt_backend', 'download', '-']);
    session.process = child;
    child.stdin.write(JSON.stringify(opts) + '\n');
    lines(child.stdout, (ev) => {
      if (ev.type === 'ready') session.waiting = true;
      if (ev.type === 'entries') ev.entries = this.named(ev.entries);
      if (ev.type === 'done') session.completed = true;
      this.send(ev.type, ev);
    }, (raw) => this.send('log', { message: raw }));
    child.stderr.on('data', (d) => this.send('log', { message: String(d).trim() }));
    child.on('error', (e) => this.end(session, e));
    child.on('close', (code) => this.end(session, session.completed || code === 0 ? null : new Error(`ENGINE_EXIT ${code}`)));
    return { ok: true, output };
  }
  grab(entryIds) {
    const s = this.active;
    if (!s || s.kind !== 'browse' || !s.waiting) throw new Error('NO_SESSION');
    const ids = (entryIds || []).map(Number).filter(Number.isFinite);
    if (!ids.length) throw new Error('NO_SELECTION');
    s.waiting = false;
    s.process.stdin.write(JSON.stringify({ entryIds: ids }) + '\n');
  }
  finishSession() {
    const s = this.active;
    if (!s || s.kind !== 'browse' || !s.waiting) throw new Error('NO_SESSION');
    s.waiting = false;
    s.process.stdin.write(JSON.stringify({ action: 'finish' }) + '\n');
  }

  // ---- library ------------------------------------------------------------------------
  async inventory(dir) {
    const db = path.join(dir, 'metadata.db');
    if (!fs.existsSync(db)) return { users: [], entries: [] };
    const out = await this.runPy(['-m', 'poc.dt_backend', 'inventory', db]);
    const ev = JSON.parse(out.trim().split('\n').pop());
    return { users: ev.users || [], entries: this.named(ev.entries) };
  }
  async library() {
    const base = this.getSettings().downloadDir;
    const result = [];
    let dirs = [];
    try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && !['Decrypted', 'Sealed', 'Edited'].includes(d.name)); } catch { return result; }
    for (const d of dirs) {
      const dir = path.join(base, d.name);
      try {
        const inv = await this.inventory(dir);
        for (const e of inv.entries) if (e.downloaded) result.push({ ...e, console: d.name, dir, users: inv.users });
      } catch (e) { this.send('log', { message: `[library] ${d.name}: ${e.message}` }); }
    }
    return result;
  }


  // ---- edited copy: stage re-sealed files for a restore --------------------------------
  // The grab keeps one folder per entry with manifest.json (GFP5 headers). A re-sealed
  // copy replaces files of the same name; a file whose size changed gets its header size
  // (u64 at offset 240) and the metadata.db entry size updated, so the PS5 is told the truth.
  async stageEdited({ dir, id, folder }) {
    const crypto = require('node:crypto');
    const entryDir = path.join(dir, String(Number(id)));
    const manPath = path.join(entryDir, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manPath, 'utf8'));
    const entry = manifest[String(Number(id))] || {};
    const files = entry.files || manifest.files || [];
    if (!files.length || !entry.final_header) throw new Error('BAD_GRAB');
    // Files in the picked folder (any depth) by name.
    const picked = new Map();
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (e.isFile()) picked.set(e.name.toLowerCase(), p);
      }
    })(folder);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const stage = path.join(dir, '_staged', `${Number(id)}-${stamp}`);
    const stageEntry = path.join(stage, String(Number(id)));
    fs.mkdirSync(stageEntry, { recursive: true });
    const report = { replaced: [], kept: [], resized: [] };
    const outFiles = [];
    for (const f of files) {
      const src = picked.get(String(f.file).toLowerCase());
      const dest = path.join(stageEntry, f.file);
      if (!src) { fs.copyFileSync(path.join(entryDir, f.file), dest); outFiles.push(f); report.kept.push(f.file); continue; }
      const buf = fs.readFileSync(src);
      if (!buf.length) throw new Error('EMPTY_FILE');
      fs.writeFileSync(dest, buf);
      const header = Buffer.from(f.header, 'hex');
      if (header.length !== 1304 || header.readUInt32LE(0) !== 0x35504647) throw new Error('BAD_GRAB');
      if (buf.length !== Number(f.size)) { header.writeBigUInt64LE(BigInt(buf.length), 240); report.resized.push({ file: f.file, from: Number(f.size), to: buf.length }); }
      outFiles.push({ ...f, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), header: header.toString('hex') });
      report.replaced.push(f.file);
    }
    if (!report.replaced.length) throw new Error('NO_MATCH:' + files.map((f) => f.file).join(', '));
    const newEntry = { files: outFiles, final_header: entry.final_header };
    fs.writeFileSync(path.join(stageEntry, 'manifest.json'), JSON.stringify({ entry_id: Number(id), files: outFiles, [String(Number(id))]: newEntry }, null, 2));
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ [String(Number(id))]: newEntry }, null, 2));
    fs.copyFileSync(path.join(dir, 'metadata.db'), path.join(stage, 'metadata.db'));
    const total = outFiles.reduce((n, f) => n + Number(f.size), 0);
    // Update the entry's size columns (7, 8, 9 of dir_entry_info_tbl) with Python's sqlite3.
    const py = [
      'import sqlite3,sys',
      'db=sqlite3.connect(sys.argv[1]);cols=[r[1] for r in db.execute("PRAGMA table_info(dir_entry_info_tbl)")]',
      'n=int(sys.argv[3]);sets=",".join(f"{c}=?" for c in cols[7:10])',
      'db.execute(f"UPDATE dir_entry_info_tbl SET {sets} WHERE {cols[0]}=?",(n,n,n,int(sys.argv[2])));db.commit();print(db.total_changes)',
    ].join('\n');
    const out = await this.runPy(['-c', py, path.join(stage, 'metadata.db'), String(Number(id)), String(total)]);
    if (String(out).trim() !== '1') throw new Error('META_UPDATE');
    return { stage, ...report, total };
  }

  // ---- restore (PC -> console) --------------------------------------------------------
  async restore({ dir, entryIds, userId, userName }) {
    this.busy();
    const ids = (entryIds || []).map(Number).filter(Number.isFinite);
    if (!ids.length || !userId) throw new Error('NO_SELECTION');
    const session = { kind: 'restore', process: null, completed: false };
    this.active = session;
    try {
      const metadata = path.join(dir, 'generated-metadata.db');
      const manifest = path.join(dir, 'generated-upload-manifest.json');
      const args = ['-m', 'poc.dt_metadata', '--output', metadata, '--user-id', String(userId), '--assets', dir,
        '--user-name', String(userName || 'user'), '--manifest-output', manifest, '--source', path.join(dir, 'metadata.db')];
      for (const id of ids) args.push('--entry-id', String(id));
      await this.runPy(args);
      const opts = {};
      await this.ensureOracle(opts);
      const child = this.spawnPy(['-m', 'poc.dt_source'], {
        DT_METADATA: metadata, DT_ASSETS: dir, DT_MANIFEST: manifest,
        DT_LOG: path.join(dir, 'dt-source.log'), DT_EXIT_ON_EOF: '1',
        DT_PORT: '1004', DT_DATA_PORT: '1005', DT_DISCOVERY_PORT: '1006',
        DT_ORACLE_HOST: String(opts.oracleHost), DT_ORACLE_PORT: String(opts.oraclePort),
      });
      session.process = child;
      this.send('status', { step: 1, message: 'RESTORE_WAITING' });
      lines(child.stdout, null, (line) => {
        this.send('log', { message: line });
        if (line.includes("type 'power'")) {
          // The PS5 asks the source console to confirm; answer for the PC after a second.
          this.send('status', { step: 3, message: 'RESTORE_CONFIRMING' });
          session.timer = setTimeout(() => { if (this.active === session && child.exitCode === null) child.stdin.write('power\n'); }, 1000);
        }
        if (/cmd=0xb3/i.test(line)) {
          session.completed = true;
          this.send('done', { message: 'RESTORE_DONE', restore: true });
          this.cancel();
        }
      });
      child.stderr.on('data', (d) => this.send('log', { message: String(d).trim() }));
      child.on('error', (e) => this.end(session, e));
      child.on('close', (code) => this.end(session, session.completed || code === 0 ? null : new Error(`ENGINE_EXIT ${code}`)));
      return { ok: true };
    } catch (e) {
      this.active = null;
      this.stopOracle();
      throw e;
    }
  }

  // ---- lifecycle ----------------------------------------------------------------------
  busy() { if (this.active) throw new Error('BUSY'); }
  end(session, error) {
    if (this.active !== session) return;
    if (session.timer) clearTimeout(session.timer);
    this.active = null;
    this.stopOracle();
    if (error) this.send('error', { message: error.message });
    else if (!session.completed) this.send('status', { message: 'STOPPED' });
  }
  cancel() {
    const s = this.active;
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    if (s.process && s.process.exitCode === null) {
      try { if (s.kind === 'restore' && s.process.stdin.writable) s.process.stdin.end(); } catch { /* ignore */ }
      s.process.kill();
    }
    this.active = null;
    this.stopOracle();
  }
}

// Read newline-delimited JSON; non-JSON lines go to onRaw.
function lines(stream, onEvent, onRaw) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      if (!onEvent) { if (onRaw) onRaw(line); continue; }
      let ev = null;
      try { ev = JSON.parse(line); } catch { /* not JSON */ }
      if (ev && typeof ev === 'object' && ev.type) onEvent(ev);
      else if (onRaw) onRaw(line);
    }
  });
}

function portOpen(host, port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host, port, timeout: 1500 });
    const done = (v) => { s.destroy(); resolve(v); };
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

// Broadcast address of the first private IPv4 network (falls back to 255.255.255.255).
function broadcastAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      return ip.map((b, i) => (b | (~mask[i] & 255))).join('.');
    }
  }
  return '255.255.255.255';
}

module.exports = { Engine, broadcastAddress };
