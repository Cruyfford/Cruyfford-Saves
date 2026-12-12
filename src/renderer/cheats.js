'use strict';
// PS4 cheats view.
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.cs;
  const T = (k, ...a) => window.csT(k, ...a);
  let loaded = false;
  const C = { games: [], save: null, patch: null, picks: new Map() }; // picks: i -> { values, file }
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  async function loadCatalog(force) {
    $('ch-count').textContent = T('ch.loading');
    const r = await api.cheats.catalog(force);
    C.games = r.ok ? r.games : [];
    $('ch-count').textContent = r.ok ? T('ch.count', C.games.length) : window.csErr(r);
    renderGames();
  }
  function renderGames() {
    const q = $('ch-q').value.trim().toLowerCase();
    const box = $('ch-list');
    box.replaceChildren();
    const list = C.games.filter((g) => !q || g.id.toLowerCase().includes(q) || (g.name || '').toLowerCase().includes(q)).slice(0, 400);
    for (const g of list) {
      const b = el('button', 'ch-game' + (C.patch && C.patch.id === g.id ? ' on' : ''));
      b.type = 'button';
      b.append(el('b', '', g.name || g.id), el('small', 'gid', g.id));
      b.onclick = () => loadPatch(g.id);
      box.appendChild(b);
    }
  }
  $('ch-q').oninput = renderGames;
  $('ch-refresh').onclick = () => loadCatalog(true);

  async function loadPatch(id) {
    $('ch-empty').hidden = true; $('ch-game').hidden = false;
    $('ch-name').textContent = T('ch.loading'); $('ch-id').textContent = id;
    $('ch-cheats').replaceChildren(); $('ch-results').hidden = true; $('ch-after').hidden = true;
    const r = await api.cheats.patch(id);
    if (!r.ok) { $('ch-name').textContent = window.csErr(r); return; }
    C.patch = r; C.picks.clear();
    for (const c of r.cheats) if (c.required && c.supported) C.picks.set(c.i, { values: {}, file: '' });
    $('ch-name').textContent = r.name || r.id;
    renderGames(); renderCheats();
  }

  function renderCheats() {
    const p = C.patch;
    const box = $('ch-cheats');
    box.replaceChildren();
    const info = [];
    if (C.save && C.save.titleId && p.id !== C.save.titleId) info.push(T('ch.otherGame', C.save.titleId, p.id));
    if (p.cheats.some((c) => c.required && !c.supported)) info.push(T('ch.checksum'));
    else if (p.cheats.some((c) => c.required)) info.push(T('ch.requiredHint'));
    for (const i of p.info || []) info.push(i);
    $('ch-info').hidden = !info.length;
    $('ch-info').textContent = info.join('\n');
    if (p.none || !p.cheats.length) { box.appendChild(el('div', 'empty', T('ch.none'))); updateApply(); return; }
    const only = $('ch-only').checked;
    const saveFiles = C.save ? C.save.files : [];
    let lastGroup = null;
    for (const c of p.cheats) {
      if (only && !c.supported) continue;
      if (c.group && c.group !== lastGroup) box.appendChild(el('h4', 'ch-group', c.group));
      lastGroup = c.group;
      const row = el('div', 'ch-row' + (c.supported ? '' : ' off'));
      const cb = el('input'); cb.type = 'checkbox'; cb.disabled = !c.supported; cb.checked = C.picks.has(c.i);
      const label = el('label', 'ch-label');
      label.append(cb, el('span', '', c.name));
      row.appendChild(label);
      if (!c.supported) row.appendChild(el('span', 'tag', T(c.kind === 'python' ? 'ch.python' : 'ch.script')));
      else if (c.required) row.appendChild(el('span', 'tag ok', T('ch.required')));
      else if (c.kind === 'bsd') row.appendChild(el('span', 'tag', T('ch.bsd')));
      const extra = el('div', 'ch-extra');
      const pick = () => C.picks.get(c.i) || { values: {}, file: '' };
      for (const v of c.vars) {
        const opts = (p.vars || {})[v];
        if (opts && opts.length) {
          const sel = el('select', 'input small');
          for (const o of opts) { const op = el('option', '', o.label); op.value = o.v; sel.appendChild(op); }
          const sync = () => { if (C.picks.has(c.i)) pick().values[v] = sel.value; };
          sel.onchange = sync;
          extra.appendChild(sel);
          cb.addEventListener('change', sync);
        } else {
          const inp = el('input', 'input small'); inp.dir = 'ltr'; inp.placeholder = `${v} (hex)`;
          inp.oninput = () => { if (C.picks.has(c.i)) pick().values[v] = inp.value.trim(); };
          extra.appendChild(inp);
          cb.addEventListener('change', () => { if (C.picks.has(c.i)) pick().values[v] = inp.value.trim(); });
        }
      }
      const matching = saveFiles.filter((f) => window.csFileMatch(c.file, f));
      if (C.save && matching.length > 1) {
        const sel = el('select', 'input small');
        sel.appendChild(Object.assign(el('option', '', `${T('ch.file')}: ${T('ch.choose')}`), { value: '' }));
        for (const f of matching) { const op = el('option', '', f); op.value = f; sel.appendChild(op); }
        sel.onchange = () => { if (C.picks.has(c.i)) pick().file = sel.value; };
        cb.addEventListener('change', () => { if (C.picks.has(c.i)) pick().file = sel.value; });
        extra.appendChild(sel);
      }
      cb.addEventListener('change', () => {
        if (cb.checked) C.picks.set(c.i, { values: {}, file: '' }); else C.picks.delete(c.i);
        updateApply();
      }, { capture: true });
      if (extra.children.length) row.appendChild(extra);
      const code = el('pre', 'ch-code', c.code); code.dir = 'ltr';
      row.appendChild(code);
      label.ondblclick = () => row.classList.toggle('show-code');
      box.appendChild(row);
    }
    updateApply();
  }
  $('ch-only').onchange = () => C.patch && renderCheats();

  function updateApply() {
    const n = C.picks.size;
    $('ch-apply').textContent = n ? T('ch.apply', n) : T('ch.applyNone');
    $('ch-apply').disabled = !n || !C.save;
    $('ch-need').textContent = n && !C.save ? T('ch.needSave') : '';
  }

  async function useFolder(folder) {
    window.csShow('cheats');
    if (!loaded) { loaded = true; loadCatalog(false); }
    const r = await api.cheats.inspect(folder);
    if (!r.ok) { $('ch-save-info').textContent = window.csErr(r); return; }
    C.save = r;
    $('ch-save-info').textContent = r.titleId ? T('ch.saveInfo', r.titleId, r.title || folder, r.files.length) : T('ch.noTitle');
    if (r.titleId) await loadPatch(r.titleId); else if (C.patch) renderCheats();
    updateApply();
  }
  $('ch-pick').onclick = async () => { const f = await api.tools.pickFolder(T('ch.pick')); if (f) useFolder(f); };

  let lastOut = null;
  $('ch-apply').onclick = async () => {
    if (!C.save || !C.patch) return;
    const picks = [...C.picks].map(([i, v]) => ({ i, values: v.values, file: v.file }));
    $('ch-apply').disabled = true;
    const r = await api.cheats.apply(C.save.folder, C.patch.id, picks);
    $('ch-apply').disabled = false;
    const box = $('ch-results');
    box.hidden = false; box.replaceChildren();
    if (!r.ok) { box.appendChild(el('p', 'status', window.csErr(r))); return; }
    for (const x of r.results) {
      const row = el('div', 'ch-res ' + x.status);
      row.append(el('span', '', x.name), el('b', '', T('ch.r.' + x.status)));
      box.appendChild(row);
    }
    lastOut = r.folder;
    box.appendChild(el('p', 'note', r.folder ? T('ch.done', r.folder) : T('ch.nothing')));
    $('ch-after').hidden = !r.folder;
  };
  $('ch-open').onclick = () => lastOut && api.open(lastOut);
  $('ch-seal').onclick = () => lastOut && window.CSTools.prepareSeal(lastOut);

  // File pattern match (same rule as the main process).
  window.csFileMatch = (pattern, name) => {
    const pat = String(pattern || '*');
    if (pat === '*') return true;
    const re = new RegExp('^' + pat.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    return re.test(name) || re.test(String(name).split('/').pop());
  };

  for (const n of document.querySelectorAll('.nav[data-view="cheats"]')) n.addEventListener('click', () => { if (!loaded) { loaded = true; loadCatalog(false); } });
  window.CSCheats = { useFolder };
}());
