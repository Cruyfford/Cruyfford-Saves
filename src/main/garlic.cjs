'use strict';
// Client for garlicsaves.com's job API (decrypt / encrypt / resign of PS4/PS5 saves).
// No crypto runs on this PC: files are uploaded in 10 MiB pieces, the volunteer worker
// does the job, and the result zip is downloaded.
//   POST /api/upload/init                {filename,total_size,chunk_size} -> {upload_id}
//   POST /api/upload/<id>/chunk/<n>      raw bytes                        -> {ok}
//   POST /api/upload/<id>/complete                                        -> {ok}
//   POST /api/v1/jobs                    form: operation, upload_ids, ... -> {job_id}
//   GET  /api/v1/jobs/<id>               {status, error, logs}
//   GET  /api/v1/jobs/<id>/result        result zip

const fs = require('node:fs');

const CHUNK = 10 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class GarlicError extends Error { constructor(code, message) { super(message); this.code = code; } }

function looksLikeBotCheck(text) { return /challenge-platform|cf-chl|Just a moment|Attention Required/i.test(String(text || '')); }

async function call(url, opts, timeoutMs = 60000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.length < 200000 ? buf.toString('utf8') : '';
    if (looksLikeBotCheck(text)) throw new GarlicError('BOT_CHECK', 'garlicsaves.com answered with a browser check');
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, buf, json };
  } catch (e) {
    if (opts.signal && opts.signal.aborted) throw new GarlicError('CANCELLED', 'cancelled');
    throw e;
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}

// files: [{ name: 'sce_sys/param.sfo' or 'sdimg_X', path: absolute path }]
// fields: extra form fields (account_id, platform, include_sce_sys)
async function runJob({ serverUrl, workerKey, operation, files, fields = {}, onProgress = () => {}, signal }) {
  if (!['decrypt', 'encrypt', 'resign'].includes(operation)) throw new Error('bad operation');
  if (!workerKey) throw new GarlicError('NO_KEY', 'no worker key');
  if (!files || !files.length) throw new GarlicError('NO_FILES', 'no files');
  const base = String(serverUrl || 'https://garlicsaves.com').replace(/\/+$/, '');
  const key = { 'X-Worker-Key': workerKey };
  const total = files.reduce((n, f) => n + fs.statSync(f.path).size, 0);
  let sent = 0;

  // 1) upload every file in pieces
  const uploadIds = [];
  for (const f of files) {
    const size = fs.statSync(f.path).size;
    const init = await call(`${base}/api/upload/init`, { method: 'POST', headers: { ...key, 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: f.name.replace(/\\/g, '/'), total_size: size, chunk_size: CHUNK }), signal });
    if (init.status === 401) throw new GarlicError('BAD_KEY', 'the worker key was not accepted');
    if (init.status !== 200 || !init.json || !init.json.upload_id) throw new GarlicError('UPLOAD', `upload start failed (HTTP ${init.status})`);
    const id = String(init.json.upload_id);
    const fd = fs.openSync(f.path, 'r');
    try {
      const pieces = Math.max(1, Math.ceil(size / CHUNK));
      for (let n = 0; n < pieces; n++) {
        const len = Math.min(CHUNK, size - n * CHUNK);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, n * CHUNK);
        let ok = false;
        for (let attempt = 1; attempt <= 5 && !ok; attempt++) {
          try {
            const r = await call(`${base}/api/upload/${encodeURIComponent(id)}/chunk/${n}`, { method: 'POST', headers: { ...key, 'Content-Type': 'application/octet-stream' }, body: buf, signal }, 180000);
            if (r.status === 200 && r.json && r.json.ok) ok = true;
            else if (r.status < 500 && r.status !== 429) throw new GarlicError('UPLOAD', `piece ${n + 1}/${pieces} refused (HTTP ${r.status})`);
          } catch (e) { if (e.code === 'UPLOAD' || e.code === 'CANCELLED' || e.code === 'BOT_CHECK' || attempt === 5) throw e; }
          if (!ok) await sleep(1000 * 2 ** (attempt - 1));
        }
        sent += len;
        onProgress({ phase: 'upload', done: sent, total, file: f.name });
      }
    } finally { fs.closeSync(fd); }
    const fin = await call(`${base}/api/upload/${encodeURIComponent(id)}/complete`, { method: 'POST', headers: key, signal });
    if (fin.status !== 200 || !fin.json || !fin.json.ok) throw new GarlicError('UPLOAD', `could not finish ${f.name} (HTTP ${fin.status})`);
    uploadIds.push(id);
  }

  // 2) submit the job (never re-sent once it may have arrived)
  const form = new FormData();
  form.append('operation', operation);
  form.append('upload_ids', JSON.stringify(uploadIds));
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') form.append(k, String(v));
  let sub = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await call(`${base}/api/v1/jobs`, { method: 'POST', headers: key, body: form, signal });
    if ((r.status === 200 || r.status === 201) && r.json && r.json.job_id) { sub = r.json; break; }
    if (r.status === 429 && attempt < 4) { onProgress({ phase: 'queued' }); await sleep(15000); continue; }
    throw new GarlicError('REJECTED', (r.json && (r.json.error || r.json.message)) || `job refused (HTTP ${r.status})`);
  }
  const jobId = sub.job_id;

  // 3) wait for the worker
  const deadline = Date.now() + 20 * 60 * 1000;
  let seenLogs = 0;
  for (;;) {
    if (Date.now() > deadline) throw new GarlicError('TIMEOUT', 'the worker took too long');
    await sleep(2500);
    let r;
    try { r = await call(`${base}/api/v1/jobs/${encodeURIComponent(jobId)}`, { headers: key, signal }); } catch (e) { if (e.code) throw e; continue; }
    if (!r.json) continue;
    const logs = r.json.logs || [];
    for (const l of logs.slice(seenLogs)) onProgress({ phase: 'log', message: String(l.msg || l.message || '') });
    seenLogs = logs.length;
    const st = String(r.json.status || '').toLowerCase();
    if (st === 'done') break;
    if (st === 'failed') throw new GarlicError('FAILED', r.json.error || 'the worker job failed');
    onProgress({ phase: st === 'queued' || st === 'pending' ? 'queued' : 'working' });
  }

  // 4) download the result zip
  onProgress({ phase: 'download' });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await call(`${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`, { headers: key, signal }, 600000);
    if (r.status === 200 && r.buf.length > 22 && r.buf.readUInt32LE(0) === 0x04034b50) return { jobId, zip: r.buf };
    if (attempt === 3) throw new GarlicError('RESULT', `result download failed (HTTP ${r.status})`);
    await sleep(1500 * attempt);
  }
  return null;
}

module.exports = { runJob, GarlicError };
