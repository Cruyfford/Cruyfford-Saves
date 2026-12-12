'use strict';
// Client for the Cruyfford Saves community server (worker/). Runs in the main process.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class Community {
  constructor({ getSettings, saveSettings, protect, unprotect }) {
    this.getSettings = getSettings; this.saveSettings = saveSettings;
    this.protect = protect; this.unprotect = unprotect;
  }
  base() {
    const u = String(this.getSettings().communityUrl || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(u)) throw new Error('NO_SERVER');
    return u;
  }
  token() { try { return this.unprotect(this.getSettings().communityToken || ''); } catch { return ''; } }
  async call(p, { method = 'GET', json, form, raw } = {}) {
    const headers = {};
    const tk = this.token();
    if (tk) headers.authorization = `Bearer ${tk}`;
    let bodyData;
    if (json) { headers['content-type'] = 'application/json'; bodyData = JSON.stringify(json); }
    if (form) bodyData = form;
    let res;
    try { res = await fetch(this.base() + p, { method, headers, body: bodyData, signal: AbortSignal.timeout(raw ? 600000 : 30000) }); }
    catch (e) { if (e.message === 'NO_SERVER') throw e; throw new Error('OFFLINE'); }
    if (raw && res.ok) return res;
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || data.ok === false) {
      if (res.status === 401 && data.error === 'NO_SESSION') this.saveSettings({ communityToken: '', communityUser: null });
      throw new Error(data.error || `HTTP_${res.status}`);
    }
    return data;
  }
  async auth(kind, username, password) {
    const r = await this.call(`/api/auth/${kind === 'register' ? 'register' : 'login'}`, { method: 'POST', json: { username, password } });
    this.saveSettings({ communityToken: this.protect(r.token), communityUser: r.user });
    return { user: r.user };
  }
  async logout() { try { await this.call('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ } this.saveSettings({ communityToken: '', communityUser: null }); return {}; }
  async me() { if (!this.token()) return { user: null }; const r = await this.call('/api/me'); this.saveSettings({ communityUser: r.user }); return { user: r.user }; }
  list(q, page) { return this.call(`/api/saves?q=${encodeURIComponent(q || '')}&page=${Number(page) || 0}`); }
  mine() { return this.call('/api/mine'); }
  review() { return this.call('/api/review'); }
  decide(id, action, reason) { return this.call(`/api/review/${Number(id)}`, { method: 'POST', json: { action, reason } }); }
  remove(id) { return this.call(`/api/saves/${Number(id)}`, { method: 'DELETE' }); }
  chat(after) { return this.call(`/api/chat?after=${Number(after) || 0}`); }
  say(text) { return this.call('/api/chat', { method: 'POST', json: { text } }); }
  unsay(id) { return this.call(`/api/chat/${Number(id)}`, { method: 'DELETE' }); }
  mute(username, hours) { return this.call('/api/mute', { method: 'POST', json: { username, hours } }); }

  async share({ file, titleId, game, region, version, description }) {
    const st = fs.statSync(file);
    if (st.size > 50 * 1024 * 1024) throw new Error('TOO_BIG');
    const buf = fs.readFileSync(file);
    if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('NOT_ZIP');
    const form = new FormData();
    form.append('file', new Blob([buf], { type: 'application/zip' }), path.basename(file));
    for (const [k, v] of Object.entries({ titleId, game, region, version, description })) form.append(k, String(v || ''));
    return this.call('/api/saves', { method: 'POST', form });
  }

  // Download a shared save, check its hash, and unpack it under Downloads/Community.
  async download(id, name) {
    const res = await this.call(`/api/saves/${Number(id)}/download`, { raw: true });
    const buf = Buffer.from(await res.arrayBuffer());
    const want = res.headers.get('x-sha256');
    if (want && crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error('BAD_HASH');
    const AdmZip = require('adm-zip');
    const out = path.join(this.getSettings().downloadDir, 'Community', `${String(name || 'save').replace(/[^A-Za-z0-9_. -]/g, '_').slice(0, 60)}-${Number(id)}`);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(`${out}.zip`, buf);
    for (const e of new AdmZip(buf).getEntries()) {
      const target = path.resolve(out, e.entryName);
      if (!target.startsWith(path.resolve(out) + path.sep)) continue;
      if (e.isDirectory) fs.mkdirSync(target, { recursive: true });
      else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, e.getData()); }
    }
    return { folder: out, zip: `${out}.zip` };
  }
}

module.exports = { Community };
