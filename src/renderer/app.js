'use strict';
// Cruyfford Saves — interface logic. All text goes in with textContent.
const $ = (id) => document.getElementById(id);
const api = window.cs;
const store = {
  get(k, d) { try { const v = localStorage.getItem('cs.' + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cs.' + k, v); } catch { /* ignore */ } },
};

const S = {
  lang: store.get('lang', 'ar'), theme: store.get('theme', 'violet'), fx: store.get('fx', 'stars'),
  consoles: [], ps5: null, entries: [], users: [], sel: new Set(), session: false, mode: null,
  library: [], target: null, statusKey: ['console.ready'], settings: {},
};

// ---- text -------------------------------------------------------------------------------
function t(key, ...args) {
  const table = window.CS_TEXT[S.lang] || {};
  const s = table[key] != null ? table[key] : (window.CS_TEXT.en[key] != null ? window.CS_TEXT.en[key] : key);
  return s.replace(/\{(\d+)\}/g, (_, i) => (args[i] == null ? '' : String(args[i])));
}
// Engine message: one of our codes, or an English line from GarlicTransfer.
function engineText(msg) {
  const m = String(msg || '');
  if (/^[A-Z_]+$/.test(m)) return t('msg.' + m);
  const code = m.split(/[ :]/)[0];
  if (code === 'NO_MATCH') return `${t('err.NO_MATCH')}: ${m.slice(9)}`;
  if (/^[A-Z_]+$/.test(code) && window.CS_TEXT.en['err.' + code]) return t('err.' + code);
  if (S.lang === 'ar') for (const [re, fn] of window.CS_ENGINE_AR) { const x = m.match(re); if (x) return fn(x); }
  return m;
}
function applyText() {
  document.documentElement.lang = S.lang;
  document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-tp]')) el.placeholder = t(el.dataset.tp);
  $('lang-toggle').textContent = S.lang === 'ar' ? 'EN' : 'ع';
  for (const b of $('seg-lang').children) b.classList.toggle('on', b.dataset.v === S.lang);
  renderFx(); renderChecklist(); renderConsoles(); renderEntries(); renderLibrary(); renderStatus(); updateGrab(); renderEngineLabel();
}
function setLang(l) { S.lang = l === 'en' ? 'en' : 'ar'; store.set('lang', S.lang); applyText(); }

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3500);
}
function errText(r) { return engineText(r && r.error); }

// ---- navigation -------------------------------------------------------------------------
function show(view) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.dataset.view !== view;
  for (const n of document.querySelectorAll('.nav')) n.classList.toggle('current', n.dataset.view === view);
  if (view === 'library') loadLibrary();
}
for (const n of document.querySelectorAll('.nav')) n.addEventListener('click', () => show(n.dataset.view));
for (const b of document.querySelectorAll('[data-go]')) b.addEventListener('click', () => show(b.dataset.go));

// ---- title bar --------------------------------------------------------------------------
$('w-min').onclick = () => api.win.min();
$('w-max').onclick = () => api.win.max();
$('w-close').onclick = () => api.win.close();
$('lang-toggle').onclick = () => setLang(S.lang === 'ar' ? 'en' : 'ar');
for (const b of $('seg-lang').children) b.onclick = () => setLang(b.dataset.v);

// ---- themes + animated background --------------------------------------------------------
const THEMES = [['violet', '#7c5cff', '#22d3ee'], ['crimson', '#f43f5e', '#fb923c'], ['emerald', '#10b981', '#a3e635'], ['ocean', '#3b82f6', '#22d3ee'],
  ['gold', '#f59e0b', '#fde047'], ['sakura', '#ec4899', '#c084fc'], ['ps', '#2563eb', '#f8fafc'], ['mono', '#e5e7eb', '#6b7280']];
const THEME_NAMES = { ar: { violet: 'بنفسجي', crimson: 'قرمزي', emerald: 'زمردي', ocean: 'محيط', gold: 'ذهبي', sakura: 'ساكورا', ps: 'بلايستيشن', mono: 'أحادي' },
  en: { violet: 'Violet', crimson: 'Crimson', emerald: 'Emerald', ocean: 'Ocean', gold: 'Gold', sakura: 'Sakura', ps: 'PlayStation', mono: 'Mono' } };
function renderThemes() {
  const box = $('themes');
  box.replaceChildren();
  for (const [id, a, b] of THEMES) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'theme' + (S.theme === id ? ' on' : '');
    const sw = document.createElement('i');
    sw.style.background = `linear-gradient(135deg, ${a}, ${b})`;
    el.append(sw, document.createTextNode(THEME_NAMES[S.lang][id]));
    el.onclick = () => { S.theme = id; store.set('theme', id); document.documentElement.dataset.theme = id; renderThemes(); };
    box.appendChild(el);
  }
}
function renderFx() {
  renderThemes();
  const seg = $('seg-fx');
  seg.replaceChildren();
  for (const v of ['off', 'stars', 'snow', 'embers']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t('fx.' + v);
    b.className = S.fx === v ? 'on' : '';
    b.onclick = () => { S.fx = v; store.set('fx', v); renderFx(); };
    seg.appendChild(b);
  }
}
(function fxLoop() {
  const c = $('fx');
  const ctx = c.getContext('2d');
  let parts = [];
  let mode = '';
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function size() { c.width = innerWidth; c.height = innerHeight; }
  size(); addEventListener('resize', size);
  function seed() {
    mode = S.fx;
    const n = mode === 'off' ? 0 : mode === 'stars' ? 110 : 70;
    parts = Array.from({ length: n }, () => ({ x: Math.random() * c.width, y: Math.random() * c.height, r: Math.random() * (mode === 'snow' ? 2.4 : 1.6) + .4, v: Math.random() * .6 + .2, p: Math.random() * 6.28 }));
  }
  function frame() {
    if (mode !== S.fx) seed();
    ctx.clearRect(0, 0, c.width, c.height);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#fff';
    for (const q of parts) {
      q.p += .02;
      if (mode === 'stars') { ctx.globalAlpha = .25 + .35 * Math.sin(q.p) ** 2; ctx.fillStyle = '#fff'; }
      else if (mode === 'snow') { q.y += q.v; q.x += Math.sin(q.p) * .3; ctx.globalAlpha = .55; ctx.fillStyle = '#fff'; if (q.y > c.height) { q.y = -4; q.x = Math.random() * c.width; } }
      else { q.y -= q.v; q.x += Math.sin(q.p) * .4; ctx.globalAlpha = .5 * Math.max(0, q.y / c.height); ctx.fillStyle = accent; if (q.y < 0) { q.y = c.height + 4; q.x = Math.random() * c.width; } }
      ctx.beginPath(); ctx.arc(q.x, q.y, q.r, 0, 6.29); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (!reduce) requestAnimationFrame(frame);
  }
  frame();
}());

// ---- engine status / setup checklist ------------------------------------------------------
let engineState = null;
async function checkEngine() {
  const r = await api.engine.check();
  engineState = r;
  renderEngineLabel(); renderChecklist();
  return r;
}
function engineReady() { return engineState && engineState.ok && engineState.py && engineState.py.ok; }
function renderEngineLabel() {
  if (!engineState) return;
  $('engine-dot').className = 'dot ' + (engineReady() ? 'ok' : 'bad');
  $('engine-label').textContent = t(engineReady() ? 'engine.ready' : 'engine.missing');
  $('st-engine').textContent = engineReady() ? '✓' : '✕';
  $('st-engine-sub').textContent = t(engineReady() ? 'engine.ready' : 'engine.missing');
}
function renderChecklist() {
  const ol = $('checklist');
  ol.replaceChildren();
  const items = [['check.garlic', engineState && engineState.ok], ['check.python', engineState && engineState.py && engineState.py.ok], ['check.network', S.consoles.length > 0], ['check.firewall', S.consoles.length > 0]];
  for (const [k, done] of items) { const li = document.createElement('li'); li.textContent = t(k); if (done) li.className = 'done'; ol.appendChild(li); }
  $('home-auto').hidden = Boolean(engineState && engineState.ok);
}

// ---- console: find + link ---------------------------------------------------------------
function fmtFw(v) { const s = String(v || ''); return /^[0-9a-f]{8}$/i.test(s) ? `${parseInt(s.slice(0, 2), 16)}.${s.slice(2, 4)}` : s; }
function setStep(n) { for (const s of document.querySelectorAll('.step')) { const k = Number(s.dataset.s); s.classList.toggle('on', k === n); s.classList.toggle('done', k < n); } }
$('discover').onclick = async () => {
  const b = $('discover');
  b.disabled = true; b.textContent = t('console.scanning');
  const r = await api.engine.discover();
  b.disabled = false; b.textContent = t('console.scan');
  if (!r.ok) { status('raw', errText(r)); return; }
  S.consoles = r.consoles;
  $('st-consoles').textContent = String(S.consoles.length);
  $('st-consoles-sub').textContent = t(S.consoles.length ? 'home.found' : 'home.notScanned');
  if (S.consoles.length === 1) pick(S.consoles[0]);
  status(S.consoles.length ? 'console.found' : 'console.none', S.consoles.length);
  renderConsoles(); renderChecklist();
};
function renderConsoles() {
  const box = $('consoles');
  box.replaceChildren();
  for (const c of S.consoles) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'console' + (S.ps5 && S.ps5.host === c.host ? ' sel' : '');
    const ps = document.createElement('span'); ps.className = 'ps'; ps.textContent = '🎮';
    const txt = document.createElement('div');
    const name = document.createElement('b'); name.textContent = c.name || 'PS5';
    const meta = document.createElement('small'); meta.textContent = `${c.host} · FW ${fmtFw(c.firmware)}${c.paired ? ' · ' + t('console.paired') : ''}`;
    meta.dir = 'ltr';
    txt.append(name, meta);
    el.append(ps, txt);
    el.onclick = () => pick(c);
    box.appendChild(el);
  }
}
function pick(c) {
  S.ps5 = c;
  $('link-card').hidden = false;
  $('account').value = (S.settings.accountIds || {})[c.hostId] || '';
  const ps = $('pair-state');
  ps.textContent = t(c.paired ? 'console.pairOk' : 'console.notPaired');
  ps.className = 'pill' + (c.paired ? ' ok' : '');
  setStep(2); renderConsoles();
}
$('pair').onclick = async () => {
  if (!S.ps5) return;
  $('pair').disabled = true;
  $('pair-state').textContent = t('console.pairing');
  const r = await api.engine.pair(S.ps5);
  $('pair').disabled = false;
  if (r.ok) { S.ps5.paired = true; pick(S.ps5); toast(t('console.pairOk')); } else { $('pair-state').textContent = t('console.notPaired'); status('raw', errText(r)); }
};

// ---- console: browse + grab -------------------------------------------------------------
$('browse').onclick = async () => {
  if (!S.ps5) return;
  S.mode = 'browse';
  S.sel.clear();
  setBusy(true);
  status('msg.connecting');
  const r = await api.engine.browse(S.ps5, $('account').value.trim());
  if (!r.ok) { setBusy(false); S.mode = null; status('raw', errText(r)); return; }
  setStep(3);
};
$('cancel').onclick = async () => { await api.engine.cancel(); S.session = false; S.mode = null; setBusy(false); status('msg.STOPPED'); hidePower(); };
function setBusy(b) { $('browse').disabled = b; $('cancel').hidden = !b; $('discover').disabled = b; $('pair').disabled = b; updateGrab(); }

function fmtSize(n) { const v = Number(n || 0); return v >= 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB'; }
function userName(id) { const u = S.users.find((x) => String(x.id).toLowerCase() === String(id).toLowerCase()); return u ? u.name : String(id || ''); }
function renderEntries() {
  const body = $('saves');
  body.replaceChildren();
  const q = $('save-q').value.trim().toLowerCase();
  for (const e of S.entries) {
    const name = e.name || t('common.unknownGame');
    if (q && !(`${name} ${e.title}`.toLowerCase().includes(q))) continue;
    const tr = document.createElement('tr');
    const c0 = document.createElement('td');
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = S.sel.has(e.id);
    cb.onchange = () => { if (cb.checked) S.sel.add(e.id); else S.sel.delete(e.id); updateGrab(); };
    c0.appendChild(cb);
    const c1 = document.createElement('td');
    const nb = document.createElement('b'); nb.textContent = name;
    const gid = document.createElement('span'); gid.className = 'gid'; gid.textContent = `${e.title} · #${e.id}`;
    c1.append(nb, gid);
    const c2 = document.createElement('td'); c2.textContent = userName(e.owner);
    const c3 = document.createElement('td'); c3.textContent = fmtSize(e.size); c3.dir = 'ltr';
    const c4 = document.createElement('td');
    const tag = document.createElement('span'); tag.className = 'tag' + (e.downloaded ? ' ok' : ''); tag.textContent = t(e.downloaded ? 'state.grabbed' : 'state.onConsole');
    c4.appendChild(tag);
    tr.append(c0, c1, c2, c3, c4);
    body.appendChild(tr);
  }
  $('sel-all').checked = S.entries.length > 0 && S.sel.size === S.entries.length;
}
$('save-q').oninput = renderEntries;
$('sel-all').onchange = () => { S.sel.clear(); if ($('sel-all').checked) for (const e of S.entries) S.sel.add(e.id); renderEntries(); updateGrab(); };
function updateGrab() {
  const n = S.sel.size;
  const g = $('grab');
  g.textContent = n ? t('console.grab', n) : t('console.grabNone');
  g.disabled = !n || !S.session;
  $('finish').disabled = !S.session;
  $('sel-count').textContent = S.entries.length ? t('console.selCount', n, S.entries.length) : '';
}
$('grab').onclick = async () => {
  const ids = [...S.sel];
  S.session = false; updateGrab();
  status('msg.grabbing', ids.length);
  setStep(4);
  const r = await api.engine.grab(ids);
  if (!r.ok) status('raw', errText(r));
};
$('finish').onclick = async () => {
  if (!confirm(t('console.finishAsk'))) return;
  S.session = false; updateGrab();
  const r = await api.engine.finish();
  if (!r.ok) status('raw', errText(r));
};

// ---- status + log -----------------------------------------------------------------------
function status(key, ...args) { S.statusKey = [key, ...args]; renderStatus(); }
function renderStatus() {
  const [key, ...args] = S.statusKey;
  const text = key === 'raw' ? args[0] : key === 'engine' ? engineText(args[0]) : t(key, ...args);
  if (S.mode === 'restore') $('restore-status').textContent = text; else $('status').textContent = text;
}
function log(line) {
  const el = $('log');
  el.textContent += line + '\n';
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-40000);
  el.scrollTop = el.scrollHeight;
}
$('log-toggle').onclick = () => { const l = $('log'); l.hidden = !l.hidden; $('log-toggle').textContent = t(l.hidden ? 'common.showLog' : 'common.hideLog'); $('log-toggle').dataset.t = l.hidden ? 'common.showLog' : 'common.hideLog'; };
function showPower() { if (!$('power').open) $('power').showModal(); }
function hidePower() { if ($('power').open) $('power').close(); }

api.engine.onEvent((ev) => {
  if (ev.type === 'log') { log(ev.message); return; }
  if (ev.type === 'powerRequired') { showPower(); return; }
  if (ev.type === 'status') { if (ev.step >= 3) hidePower(); status('engine', ev.message); }
  if (ev.type === 'entries') {
    hidePower();
    S.entries = ev.entries || []; S.users = ev.users || S.users;
    $('saves-card').hidden = false;
    renderEntries(); updateGrab();
  }
  if (ev.type === 'ready') { hidePower(); S.session = true; if (ev.users) S.users = ev.users; status('engine', ev.message); setBusy(false); $('cancel').hidden = false; updateGrab(); }
  if (ev.type === 'downloaded') { status('engine', ev.message); refreshCounts(); }
  if (ev.type === 'done') {
    hidePower();
    if (ev.restore || S.mode === 'restore') { $('restore-cancel').hidden = true; $('restore-start').disabled = false; status('restore.done'); toast(t('restore.done')); }
    else { S.session = false; status('engine', ev.message); setStep(1); }
    S.mode = null; setBusy(false); refreshCounts();
  }
  if (ev.type === 'error') {
    hidePower();
    status('raw', t('msg.stopped', engineText(ev.message)));
    S.session = false; S.mode = null; setBusy(false);
    $('restore-cancel').hidden = true; $('restore-start').disabled = false;
  }
});

// ---- library + restore ------------------------------------------------------------------
async function loadLibrary() {
  const box = $('library');
  box.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty', textContent: t('lib.loading') }));
  const r = await api.engine.library();
  S.library = r.ok ? r.saves : [];
  renderLibrary(); renderRecent();
  $('st-saves').textContent = String(S.library.length);
}
async function refreshCounts() { const r = await api.engine.library(); if (r.ok) { S.library = r.saves; $('st-saves').textContent = String(S.library.length); renderRecent(); } }
function renderLibrary() {
  const box = $('library');
  if (!box) return;
  box.replaceChildren();
  const q = $('lib-q').value.trim().toLowerCase();
  const list = S.library.filter((s) => !q || `${s.name} ${s.title}`.toLowerCase().includes(q));
  if (!list.length) { box.appendChild(Object.assign(document.createElement('div'), { className: 'empty', textContent: t('lib.empty') })); return; }
  for (const s of list) {
    const card = document.createElement('div'); card.className = 'save-card';
    const art = document.createElement('div'); art.className = 'art'; art.textContent = '💾';
    const name = document.createElement('b'); name.textContent = s.name || t('common.unknownGame');
    const meta = document.createElement('small'); meta.textContent = `${s.title} · #${s.id} · ${fmtSize(s.size)} · ${s.console}`;
    const row = document.createElement('div'); row.className = 'row';
    const rb = document.createElement('button'); rb.type = 'button'; rb.className = 'btn primary small'; rb.textContent = t('lib.restore'); rb.onclick = () => openRestore(s);
    const db = document.createElement('button'); db.type = 'button'; db.className = 'btn small'; db.textContent = t('lib.decrypt'); db.onclick = () => window.CSTools.decryptGrabbed(s);
    const fb = document.createElement('button'); fb.type = 'button'; fb.className = 'btn small'; fb.textContent = t('lib.folder'); fb.onclick = () => api.open(s.dir);
    row.append(rb, db, fb);
    card.append(art, name, meta, row);
    box.appendChild(card);
  }
}
function renderRecent() {
  const box = $('recent');
  box.replaceChildren();
  const list = S.library.slice(-5).reverse();
  if (!list.length) { box.appendChild(Object.assign(document.createElement('div'), { className: 'empty', textContent: t('home.noRecent') })); return; }
  for (const s of list) {
    const it = document.createElement('div'); it.className = 'recent-item';
    const a = document.createElement('span'); a.textContent = s.name || s.title;
    const b = document.createElement('small'); b.textContent = s.title; b.dir = 'ltr';
    it.append(a, b); box.appendChild(it);
  }
}
$('lib-q').oninput = renderLibrary;
$('lib-refresh').onclick = loadLibrary;
$('lib-open').onclick = () => api.open();
let copyMode = 'orig';
let staged = null;
function setCopy(v) {
  copyMode = v;
  for (const b of $('seg-copy').children) b.classList.toggle('on', b.dataset.v === v);
  $('restore-edited').hidden = v !== 'edited';
}
for (const b of $('seg-copy').children) b.onclick = () => setCopy(b.dataset.v);
$('restore-pick').onclick = async () => {
  const s = S.target; if (!s) return;
  const folder = await api.tools.pickFolder(t('restore.pickSealed'));
  if (!folder) return;
  const r = await api.engine.stageEdited({ dir: s.dir, id: s.id, folder });
  if (!r.ok) { staged = null; $('restore-staged').textContent = errText(r); return; }
  staged = r.stage;
  const kept = r.kept.length ? t('restore.kept', r.kept.join(', ')) : '';
  const rez = r.resized.length ? t('restore.resized', r.resized.map((x) => `${x.file} ${fmtSize(x.from)} → ${fmtSize(x.to)}`).join(', ')) : '';
  $('restore-staged').textContent = t('restore.staged', r.replaced.join(', '), kept, rez);
};
function openRestore(s) {
  S.target = s;
  staged = null; $('restore-staged').textContent = ''; setCopy('orig');
  $('restore-card').hidden = false;
  $('restore-what').textContent = t('restore.what', s.name || t('common.unknownGame'), s.title, s.console);
  const sel = $('restore-user');
  sel.replaceChildren();
  for (const u of s.users || []) { const o = document.createElement('option'); o.value = u.id; o.dataset.name = u.name; o.textContent = `${u.name} (${u.id})`; if (String(u.id).toLowerCase() === String(s.owner).toLowerCase()) o.selected = true; sel.appendChild(o); }
  $('restore-status').textContent = '';
  $('restore-card').scrollIntoView({ behavior: 'smooth' });
}
$('restore-close').onclick = () => { $('restore-card').hidden = true; };
$('restore-start').onclick = async () => {
  const s = S.target; const o = $('restore-user').selectedOptions[0];
  if (!s || !o) return;
  S.mode = 'restore';
  $('restore-start').disabled = true; $('restore-cancel').hidden = false;
  if (copyMode === 'edited' && !staged) { $('restore-status').textContent = t('restore.needStage'); S.mode = null; $('restore-start').disabled = false; $('restore-cancel').hidden = true; return; }
  const r = await api.engine.restore({ dir: copyMode === 'edited' ? staged : s.dir, entryIds: [s.id], userId: o.value, userName: o.dataset.name });
  if (!r.ok) { status('raw', errText(r)); S.mode = null; $('restore-start').disabled = false; $('restore-cancel').hidden = true; }
};
$('restore-cancel').onclick = async () => { await api.engine.cancel(); status('msg.STOPPED'); S.mode = null; $('restore-start').disabled = false; $('restore-cancel').hidden = true; };

// ---- settings ---------------------------------------------------------------------------
function fillSettings() {
  const s = S.settings;
  $('s-garlic').value = s.garlicRoot || ''; $('s-python').value = s.python || '';
  $('s-server').value = s.serverUrl || ''; $('s-key').value = s.workerKey || '';
  $('s-cm').value = s.communityUrl || '';
  $('s-oip').value = s.oracleHost || ''; $('s-oport').value = s.oraclePort || 9022; $('s-dl').value = s.downloadDir || '';
  for (const b of $('seg-oracle').children) b.classList.toggle('on', b.dataset.v === (s.oracleMode || 'remote'));
}
for (const b of $('seg-oracle').children) b.onclick = () => { S.settings.oracleMode = b.dataset.v; fillSettings(); };
$('pick-garlic').onclick = async () => { const p = await api.settings.pickGarlic(); if (p) { S.settings.garlicRoot = p; fillSettings(); runCheck(); } };
$('pick-dl').onclick = async () => { const p = await api.settings.pickDownloads(); if (p) { S.settings.downloadDir = p; fillSettings(); } };
$('save-settings').onclick = async () => {
  S.settings = await api.settings.set({
    garlicRoot: $('s-garlic').value.trim(), python: $('s-python').value.trim(), oracleMode: S.settings.oracleMode || 'remote',
    serverUrl: $('s-server').value.trim(), communityUrl: $('s-cm').value.trim(), workerKey: $('s-key').value.trim(), oracleHost: $('s-oip').value.trim(), oraclePort: Number($('s-oport').value) || 9022,
  });
  $('settings-msg').textContent = t('set.saved');
  runCheck();
};
async function runCheck() {
  const r = await checkEngine();
  const out = $('engine-check');
  if (!r.ok && r.problems) out.textContent = t(r.problems.includes('noRoot') ? 'set.checkNoRoot' : 'set.checkBadRoot');
  else if (!r.ok) out.textContent = errText(r);
  else if (!r.py.ok) out.textContent = t('set.checkNoPy', r.py.detail || '');
  else out.textContent = t('set.checkOk', r.py.detail);
}
$('check-engine').onclick = runCheck;
async function autoSetup() {
  for (const b of [$('auto-setup'), $('home-auto')]) b.disabled = true;
  $('engine-check').textContent = t('set.autoBusy');
  toast(t('set.autoBusy'));
  const r = await api.engine.autoSetup();
  for (const b of [$('auto-setup'), $('home-auto')]) b.disabled = false;
  if (!r.ok) { $('engine-check').textContent = t('set.autoFail', r.error); toast(t('set.autoFail', r.error)); return; }
  S.settings = await api.settings.get();
  fillSettings();
  await runCheck();
  toast($('engine-check').textContent);
}
$('auto-setup').onclick = autoSetup;
$('open-repo').onclick = () => api.engine.openRepo();
$('import-zip').onclick = async () => {
  const r = await api.engine.importZip();
  if (r.canceled) return;
  if (!r.ok) { $('engine-check').textContent = errText(r.error); toast(errText(r.error)); return; }
  S.settings = await api.settings.get();
  fillSettings();
  await runCheck();
  toast(t('set.zipOk'));
};
$('home-auto').onclick = autoSetup;

window.csT = t;
window.csErr = errText;
window.csShow = show;
window.csToast = toast;
window.csSettings = () => S.settings;

// ---- start ------------------------------------------------------------------------------
(async function start() {
  document.documentElement.dataset.theme = S.theme;
  try { const info = await api.info(); $('version').textContent = info.version; } catch { /* ignore */ }
  S.settings = await api.settings.get();
  fillSettings();
  applyText();
  await checkEngine();
  refreshCounts();
  setStep(1);
}());
