'use strict';
// Community view: account, shared saves, sharing, chat, my submissions, review (admins).
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.cs.cm;
  const T = (k, ...a) => window.csT(k, ...a);
  const E = (r) => window.csErr(r);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const btn = (text, cls, fn) => { const b = el('button', 'btn small ' + (cls || ''), text); b.type = 'button'; b.onclick = fn; return b; };
  const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const date = (t) => new Date(t * 1000).toLocaleDateString(document.documentElement.lang === 'ar' ? 'ar' : 'en');
  const C = { user: null, tab: 'saves', page: 0, chatLast: 0, chatTimer: null, file: null };

  function serverSet() { return Boolean((window.csSettings() || {}).communityUrl); }
  function renderAccount() {
    const on = Boolean(C.user);
    $('cm-out').hidden = on; $('cm-in').hidden = !on;
    if (on) {
      $('cm-name').textContent = C.user.username;
      $('cm-role').textContent = T(C.user.role === 'admin' ? 'cm.admin' : 'cm.member');
      $('cm-av').textContent = C.user.username.slice(0, 1).toUpperCase();
    }
    document.querySelector('#cm-tabs [data-tab="review"]').hidden = !(on && C.user.role === 'admin');
  }
  async function refreshMe() {
    const r = await api.me();
    C.user = r.ok ? r.user : null;
    renderAccount();
  }
  async function auth(kind) {
    $('cm-auth-msg').textContent = '';
    const r = await api.auth(kind, $('cm-user').value.trim(), $('cm-pass').value);
    if (!r.ok) { $('cm-auth-msg').textContent = E(r); return; }
    $('cm-pass').value = '';
    C.user = r.user; renderAccount(); show(C.tab);
  }
  $('cm-login').onclick = () => auth('login');
  $('cm-register').onclick = () => auth('register');
  $('cm-pass').onkeydown = (e) => { if (e.key === 'Enter') auth('login'); };
  $('cm-logout').onclick = async () => { await api.logout(); C.user = null; renderAccount(); };

  // ---- tabs -----------------------------------------------------------------------------
  function show(tab) {
    C.tab = tab;
    for (const b of document.querySelectorAll('#cm-tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
    for (const p of document.querySelectorAll('.cm-pane')) p.hidden = p.dataset.pane !== tab;
    clearInterval(C.chatTimer);
    if (tab === 'saves') loadSaves(true);
    if (tab === 'chat') { loadChat(true); C.chatTimer = setInterval(() => { if (!document.querySelector('.view[data-view="community"]').hidden) loadChat(false); }, 4000); }
    if (tab === 'mine') loadList('mine');
    if (tab === 'review') loadList('review');
  }
  for (const b of document.querySelectorAll('#cm-tabs [data-tab]')) b.onclick = () => show(b.dataset.tab);

  // ---- shared saves -----------------------------------------------------------------------
  async function loadSaves(reset) {
    if (reset) { C.page = 0; $('cm-saves').replaceChildren(); }
    const r = await api.list($('cm-q').value.trim(), C.page);
    const box = $('cm-saves');
    if (!r.ok) { box.replaceChildren(el('div', 'empty', E(r))); return; }
    if (reset && !r.saves.length) box.appendChild(el('div', 'empty', T('cm.empty')));
    for (const s of r.saves) box.appendChild(saveCard(s));
    $('cm-more').hidden = r.saves.length < 30;
  }
  function saveCard(s) {
    const card = el('div', 'save-card');
    card.append(el('div', 'art', '🎮'), el('b', '', s.game));
    const meta = el('small', '', `${s.titleId} · ${s.region || '—'}${s.version ? ' · v' + s.version : ''} · ${size(s.size)}`);
    card.append(meta);
    if (s.description) card.append(el('p', 'note cm-desc', s.description));
    card.append(el('small', 'cm-by', `${T('cm.by', s.author)} · ${date(s.createdAt)} · ${T('cm.downloads', s.downloads)}`));
    const row = el('div', 'row');
    const status = el('p', 'note');
    row.append(btn(T('cm.download'), 'primary', async () => {
      const r = await api.download(s.id, s.game);
      if (!r.ok) { status.textContent = E(r); return; }
      status.textContent = T('cm.downloaded', r.folder);
      row.replaceChildren(
        btn(T('cm.useCheats'), '', () => window.CSCheats.useFolder(r.folder)),
        btn(T('cm.useEdit'), '', () => { window.csShow('editor'); window.CSHex.open(r.folder); }),
        btn(T('cm.useSeal'), 'primary', () => window.CSTools.prepareSeal(r.folder)),
      );
    }));
    if (C.user && C.user.role === 'admin') row.append(btn('🗑', 'danger', async () => { if (confirm(T('cm.confirm'))) { const r = await api.remove(s.id); if (r.ok) card.remove(); } }));
    card.append(row, status);
    return card;
  }
  $('cm-refresh').onclick = () => loadSaves(true);
  $('cm-q').onkeydown = (e) => { if (e.key === 'Enter') loadSaves(true); };
  $('cm-more').onclick = () => { C.page++; loadSaves(false); };

  // ---- share -----------------------------------------------------------------------------
  $('cm-pick').onclick = async () => {
    const f = await api.pickZip();
    if (!f) return;
    C.file = f; $('cm-file').textContent = f;
    const m = f.match(/(PPSA|CUSA)\d{5}/i);
    if (m && !$('cm-tid').value) $('cm-tid').value = m[0].toUpperCase();
  };
  $('cm-share').onclick = async () => {
    if (!C.user) { $('cm-share-msg').textContent = T('cm.needLogin'); return; }
    if (!C.file) { $('cm-share-msg').textContent = T('err.NO_FILE'); return; }
    $('cm-share').disabled = true;
    const r = await api.share({ file: C.file, titleId: $('cm-tid').value.trim(), game: $('cm-game').value.trim(), region: $('cm-region').value.trim(), version: $('cm-ver').value.trim(), description: $('cm-desc').value.trim() });
    $('cm-share').disabled = false;
    $('cm-share-msg').textContent = r.ok ? T(r.status === 'approved' ? 'cm.published' : 'cm.shared_ok') : E(r);
    if (r.ok) { C.file = null; $('cm-file').textContent = ''; $('cm-desc').value = ''; }
  };

  // ---- chat ------------------------------------------------------------------------------
  async function loadChat(reset) {
    const box = $('cm-chat');
    if (reset) { C.chatLast = 0; box.replaceChildren(); }
    const r = await api.chat(C.chatLast);
    if (!r.ok) { if (reset) box.replaceChildren(el('div', 'empty', E(r))); return; }
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (reset && !r.messages.length) box.appendChild(el('div', 'empty', T('cm.chatEmpty')));
    for (const m of r.messages) {
      const empty = box.querySelector('.empty'); if (empty) empty.remove();
      const row = el('div', 'cm-msg' + (C.user && m.author === C.user.username ? ' me' : ''));
      const head = el('div', 'cm-msg-head');
      head.append(el('b', m.admin ? 'adm' : '', m.author), el('small', '', new Date(m.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
      const text = el('div', 'cm-msg-text', m.text); text.dir = 'auto';
      row.append(head, text);
      if (C.user && (C.user.role === 'admin' || m.author === C.user.username)) {
        const tools = el('div', 'cm-msg-tools');
        tools.append(btn(T('cm.delete'), '', async () => { const x = await api.unsay(m.id); if (x.ok) row.remove(); }));
        if (C.user.role === 'admin' && m.author !== C.user.username) tools.append(btn(T('cm.mute'), '', () => api.mute(m.author, 24)));
        row.append(tools);
      }
      box.appendChild(row);
      C.chatLast = Math.max(C.chatLast, m.id);
    }
    if (reset || atBottom) box.scrollTop = box.scrollHeight;
  }
  async function send() {
    const text = $('cm-msg').value.trim();
    if (!text) return;
    if (!C.user) { window.csToast(T('cm.needLogin')); return; }
    const r = await api.say(text);
    if (!r.ok) { window.csToast(E(r)); return; }
    $('cm-msg').value = '';
    loadChat(false);
  }
  $('cm-send').onclick = send;
  $('cm-msg').onkeydown = (e) => { if (e.key === 'Enter') send(); };

  // ---- my submissions / review -------------------------------------------------------------
  async function loadList(kind) {
    const box = $(kind === 'mine' ? 'cm-mine' : 'cm-review');
    box.replaceChildren();
    if (!C.user) { box.appendChild(el('div', 'empty', T('cm.needLogin'))); return; }
    const r = kind === 'mine' ? await api.mine() : await api.review();
    if (!r.ok) { box.appendChild(el('div', 'empty', E(r))); return; }
    if (!r.saves.length) { box.appendChild(el('div', 'empty', T(kind === 'mine' ? 'cm.mineEmpty' : 'cm.reviewEmpty'))); return; }
    for (const s of r.saves) {
      const row = el('div', 'cm-item');
      const info = el('div', '');
      info.append(el('b', '', `${s.game} (${s.titleId})`), el('small', '', `${kind === 'review' ? T('cm.by', s.author) + ' · ' : ''}${size(s.size)} · ${date(s.createdAt)}`));
      if (s.description) info.append(el('p', 'note', s.description));
      if (s.reason) info.append(el('p', 'note', T('cm.reason', s.reason)));
      const tag = el('span', 'tag' + (s.status === 'approved' ? ' ok' : ''), T('cm.st.' + s.status));
      const acts = el('div', 'row');
      if (kind === 'mine' && s.status === 'pending') acts.append(btn(T('cm.withdraw'), 'danger', async () => { if (confirm(T('cm.confirm'))) { const x = await api.remove(s.id); if (x.ok) row.remove(); } }));
      if (kind === 'review') {
        const reason = el('input', 'input small'); reason.placeholder = T('cm.reasonPh');
        acts.append(btn(T('cm.download'), '', async () => { const x = await api.download(s.id, s.game); window.csToast(x.ok ? T('cm.downloaded', x.folder) : E(x)); }),
          btn(T('cm.approve'), 'primary', async () => { const x = await api.decide(s.id, 'approve'); if (x.ok) row.remove(); else window.csToast(E(x)); }),
          reason,
          btn(T('cm.decline'), 'danger', async () => { const x = await api.decide(s.id, 'decline', reason.value.trim()); if (x.ok) row.remove(); else window.csToast(E(x)); }));
      }
      row.append(info, tag, acts);
      box.appendChild(row);
    }
  }

  async function enter() {
    const has = serverSet();
    $('cm-noserver').hidden = has;
    for (const id of ['cm-account', 'cm-tabs']) $(id).hidden = !has;
    for (const p of document.querySelectorAll('.cm-pane')) if (!has) p.hidden = true;
    if (!has) return;
    await refreshMe();
    show(C.tab);
  }
  for (const n of document.querySelectorAll('.nav[data-view="community"]')) n.addEventListener('click', enter);
}());
