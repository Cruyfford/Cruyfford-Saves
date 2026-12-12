'use strict';
// Save Editor: virtualised hex view, value inspector, value finder (find + narrow) and compare.
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.cs;
  const T = (k, ...a) => window.csT(k, ...a);
  const ROW = 16;
  const RH = 22; // row height in px
  const H = {
    name: '', data: null, cursor: 0, nibble: 0, undo: [], redo: [], dirty: false,
    edited: new Set(), hits: [], hitSet: new Set(), diffs: [], diffSet: new Set(), findMode: 'num',
  };
  const hex2 = (b) => b.toString(16).toUpperCase().padStart(2, '0');
  const off = (n) => '0x' + n.toString(16).toUpperCase().padStart(8, '0');

  // ---- open / save --------------------------------------------------------------------------
  function load(r) {
    H.name = r.name; H.data = r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data);
    H.cursor = 0; H.nibble = 0; H.undo = []; H.redo = []; H.dirty = false; H.edited.clear();
    H.diffs = []; H.diffSet.clear(); $('hx-diffs').replaceChildren(); $('hx-cmp-out').textContent = '';
    H.hitSet = new Set(H.hits.map((h) => h.off)); // keep earlier hits so "narrow" works on a new copy
    $('hx-empty').hidden = true; $('hx-work').hidden = false;
    $('hx-name').textContent = H.name;
    meta();
    $('hx-spacer').style.height = `${Math.ceil(H.data.length / ROW) * RH}px`;
    $('hx-view').scrollTop = 0;
    draw(); inspect();
    $('hx-narrow').disabled = !H.hits.length;
  }
  function meta() { $('hx-meta').textContent = `${H.data.length.toLocaleString('en')} bytes${H.dirty ? ' · ' + T('hex.dirty') : ''}`; }
  async function open(dir) {
    const r = await api.hex.open(dir);
    if (!r.ok) { window.csToast(window.csErr(r)); return; }
    if (r.canceled) return;
    load(r);
  }
  async function save(overwrite) {
    if (!H.data) return;
    if (overwrite && !confirm(T('hex.overwriteAsk'))) return;
    const r = await api.hex.save(H.data, overwrite);
    if (!r.ok) { window.csToast(window.csErr(r)); return; }
    if (r.canceled) return;
    H.dirty = false; meta();
    window.csToast(T('hex.saved', r.path));
  }
  $('hx-open').onclick = () => open();
  $('hx-open2').onclick = () => { if (!H.dirty || confirm(T('hex.dirty') + ' — ' + T('hex.openOther') + '?')) open(); };
  $('hx-save').onclick = () => save(true);
  $('hx-save-as').onclick = () => save(false);

  // ---- drawing (only the visible rows) -----------------------------------------------------
  const view = $('hx-view');
  function draw() {
    if (!H.data) return;
    const first = Math.floor(view.scrollTop / RH);
    const count = Math.ceil(view.clientHeight / RH) + 2;
    const rows = $('hx-rows');
    rows.style.transform = `translateY(${first * RH}px)`;
    const frag = document.createDocumentFragment();
    for (let r = first; r < first + count; r++) {
      const start = r * ROW;
      if (start >= H.data.length) break;
      const line = document.createElement('div');
      line.className = 'hx-row';
      const a = document.createElement('span'); a.className = 'hx-off'; a.textContent = off(start);
      const hx = document.createElement('span'); hx.className = 'hx-hex';
      const tx = document.createElement('span'); tx.className = 'hx-txt';
      for (let i = 0; i < ROW; i++) {
        const o = start + i;
        const b = document.createElement('span');
        const c = document.createElement('span');
        if (o < H.data.length) {
          const v = H.data[o];
          b.textContent = hex2(v);
          c.textContent = v >= 32 && v < 127 ? String.fromCharCode(v) : '.';
          b.dataset.o = o; c.dataset.o = o;
          let cls = '';
          if (H.hitSet.has(o)) cls += ' hit';
          if (H.diffSet.has(o)) cls += ' diff';
          if (H.edited.has(o)) cls += ' ed';
          if (o === H.cursor) cls += ' cur';
          b.className = 'b' + cls; c.className = 'c' + cls;
        } else { b.textContent = '  '; b.className = 'b'; }
        hx.appendChild(b); tx.appendChild(c);
      }
      line.append(a, hx, tx);
      frag.appendChild(line);
    }
    rows.replaceChildren(frag);
    $('hx-cursor').textContent = `${off(H.cursor)} (${H.cursor})`;
  }
  view.addEventListener('scroll', () => requestAnimationFrame(draw));
  addEventListener('resize', () => requestAnimationFrame(draw));
  view.addEventListener('mousedown', (e) => {
    const o = e.target.dataset && e.target.dataset.o;
    if (o == null) return;
    H.cursor = Number(o); H.nibble = 0; draw(); inspect(); view.focus();
  });
  function goTo(o, scroll = true) {
    H.cursor = Math.max(0, Math.min(H.data.length - 1, o)); H.nibble = 0;
    if (scroll) {
      const y = Math.floor(H.cursor / ROW) * RH;
      if (y < view.scrollTop || y > view.scrollTop + view.clientHeight - RH * 2) view.scrollTop = Math.max(0, y - view.clientHeight / 3);
    }
    draw(); inspect();
  }
  $('hx-go').onclick = () => {
    const s = $('hx-goto').value.trim();
    const n = /^0x/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
    if (Number.isFinite(n) && H.data) goTo(n);
  };

  // ---- editing --------------------------------------------------------------------------
  function write(o, bytes, group = true) {
    if (o + bytes.length > H.data.length) return false;
    const old = Array.from(H.data.subarray(o, o + bytes.length));
    H.data.set(bytes, o);
    for (let i = 0; i < bytes.length; i++) H.edited.add(o + i);
    if (group) { H.undo.push({ o, old, now: Array.from(bytes) }); H.redo = []; }
    H.dirty = true; meta();
    return true;
  }
  function undo(from, to, key) {
    const step = from.pop();
    if (!step) return;
    H.data.set(step[key], step.o);
    to.push(step);
    H.dirty = true; meta(); goTo(step.o);
  }
  $('hx-undo').onclick = () => undo(H.undo, H.redo, 'old');
  $('hx-redo').onclick = () => undo(H.redo, H.undo, 'now');
  view.addEventListener('keydown', (e) => {
    if (!H.data) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); undo(H.undo, H.redo, 'old'); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') { e.preventDefault(); undo(H.redo, H.undo, 'now'); return; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 's') { e.preventDefault(); save(true); return; }
    const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -ROW, ArrowDown: ROW, PageUp: -ROW * 16, PageDown: ROW * 16 };
    if (k in moves) { e.preventDefault(); goTo(H.cursor + moves[k]); return; }
    if (k === 'Home') { e.preventDefault(); goTo(e.ctrlKey ? 0 : H.cursor - (H.cursor % ROW)); return; }
    if (k === 'End') { e.preventDefault(); goTo(e.ctrlKey ? H.data.length - 1 : H.cursor - (H.cursor % ROW) + ROW - 1); return; }
    if (/^[0-9a-f]$/i.test(k) && !e.ctrlKey) {
      e.preventDefault();
      const v = parseInt(k, 16);
      const cur = H.data[H.cursor];
      const next = H.nibble === 0 ? (v << 4) | (cur & 0x0f) : (cur & 0xf0) | v;
      write(H.cursor, [next]);
      if (H.nibble === 0) { H.nibble = 1; draw(); inspect(); } else { goTo(H.cursor + 1); }
    }
  });

  // ---- inspector ------------------------------------------------------------------------
  function inspect() {
    const tb = $('hx-insp');
    tb.replaceChildren();
    if (!H.data) return;
    const dv = new DataView(H.data.buffer, H.data.byteOffset, H.data.byteLength);
    const o = H.cursor;
    const left = H.data.length - o;
    const rows = [['u8', left >= 1 && dv.getUint8(o)], ['i8', left >= 1 && dv.getInt8(o)], ['u16', left >= 2 && dv.getUint16(o, true)], ['i16', left >= 2 && dv.getInt16(o, true)],
      ['u32', left >= 4 && dv.getUint32(o, true)], ['i32', left >= 4 && dv.getInt32(o, true)], ['u64', left >= 8 && dv.getBigUint64(o, true).toString()],
      ['float', left >= 4 && +dv.getFloat32(o, true).toPrecision(7)], ['double', left >= 8 && +dv.getFloat64(o, true).toPrecision(10)], ['u32 BE', left >= 4 && dv.getUint32(o, false)]];
    for (const [k, v] of rows) {
      const tr = document.createElement('tr');
      const a = document.createElement('th'); a.textContent = k;
      const b = document.createElement('td'); b.textContent = v === false ? '—' : String(v);
      tr.append(a, b); tb.appendChild(tr);
    }
  }
  function encode(type, value) {
    const b = new ArrayBuffer(8); const dv = new DataView(b);
    const n = Number(value);
    switch (type) {
      case 'u8': if (!Number.isInteger(n) || n < 0 || n > 255) return null; dv.setUint8(0, n); return new Uint8Array(b, 0, 1);
      case 'u16': if (!Number.isInteger(n) || n < 0 || n > 65535) return null; dv.setUint16(0, n, true); return new Uint8Array(b, 0, 2);
      case 'u32': if (!Number.isInteger(n) || n < 0 || n > 4294967295) return null; dv.setUint32(0, n, true); return new Uint8Array(b, 0, 4);
      case 'i32': if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647) return null; dv.setInt32(0, n, true); return new Uint8Array(b, 0, 4);
      case 'f32': if (!Number.isFinite(n)) return null; dv.setFloat32(0, n, true); return new Uint8Array(b, 0, 4);
      default: return null;
    }
  }
  $('hx-set').onclick = () => {
    if (!H.data) return;
    const bytes = encode($('hx-settype').value, $('hx-setval').value.trim());
    if (!bytes || !write(H.cursor, Array.from(bytes))) return;
    draw(); inspect();
  };

  // ---- value finder -----------------------------------------------------------------------
  for (const b of $('seg-find').children) b.onclick = () => { H.findMode = b.dataset.v; for (const x of $('seg-find').children) x.classList.toggle('on', x === b); };
  $('seg-find').children[0].classList.add('on');
  function numberPatterns(v) {
    const out = [];
    const n = Number(v);
    if (!Number.isFinite(n)) return out;
    if (Number.isInteger(n)) {
      if (n >= 0 && n <= 65535 && n > 255) out.push(['u16', encode('u16', n)]);
      if (n >= 0 && n <= 4294967295) out.push(['u32', encode('u32', n)]);
      else if (n < 0 && n >= -2147483648) out.push(['i32', encode('i32', n)]);
    }
    out.push(['float', encode('f32', n)]);
    return out;
  }
  function findAll(pat, mask) {
    const d = H.data; const res = [];
    outer: for (let i = 0; i + pat.length <= d.length; i++) {
      for (let j = 0; j < pat.length; j++) if ((!mask || mask[j]) && d[i + j] !== pat[j]) continue outer;
      res.push(i);
      if (res.length > 5000) break;
    }
    return res;
  }
  function showHits() {
    H.hitSet = new Set(H.hits.map((h) => h.off));
    $('hx-found').textContent = H.hits.length ? T('hex.found', H.hits.length) : T('hex.none');
    $('hx-narrow').disabled = !H.hits.length;
    const box = $('hx-results');
    box.replaceChildren();
    for (const h of H.hits.slice(0, 200)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'hx-hitbtn';
      b.textContent = `${off(h.off)}  ${h.type}`;
      b.onclick = () => goTo(h.off);
      box.appendChild(b);
    }
    draw();
  }
  $('hx-find').onclick = () => {
    if (!H.data) return;
    const q = $('hx-q').value;
    H.hits = [];
    if (H.findMode === 'num') {
      for (const [type, pat] of numberPatterns(q.trim())) for (const o of findAll(Array.from(pat))) H.hits.push({ off: o, type });
    } else if (H.findMode === 'text') {
      if (!q) return;
      const ascii = Array.from(new TextEncoder().encode(q));
      for (const o of findAll(ascii)) H.hits.push({ off: o, type: 'text' });
      const u16 = []; for (const ch of q) { const c = ch.charCodeAt(0); u16.push(c & 255, c >> 8); }
      for (const o of findAll(u16)) H.hits.push({ off: o, type: 'utf16' });
    } else {
      const parts = q.trim().split(/\s+/).filter(Boolean);
      if (!parts.length || !parts.every((p) => /^([0-9a-f]{2}|\?\?)$/i.test(p))) { $('hx-found').textContent = T('hex.none'); return; }
      const pat = parts.map((p) => (p === '??' ? 0 : parseInt(p, 16)));
      const mask = parts.map((p) => p !== '??');
      for (const o of findAll(pat, mask)) H.hits.push({ off: o, type: 'hex' });
    }
    H.hits.sort((a, b) => a.off - b.off);
    showHits();
    if (H.hits.length) goTo(H.hits[0].off);
  };
  // Keep only the places that now hold the new value (after changing it in the game).
  $('hx-narrow').onclick = () => {
    if (!H.data || !H.hits.length) return;
    const n = $('hx-q').value.trim();
    const pats = Object.fromEntries(numberPatterns(n).map(([t, p]) => [t, Array.from(p)]));
    H.hits = H.hits.filter((h) => { const p = pats[h.type]; return p && p.every((v, i) => H.data[h.off + i] === v); });
    showHits();
    if (H.hits.length) goTo(H.hits[0].off);
  };

  // ---- compare ----------------------------------------------------------------------------
  $('hx-cmp').onclick = async () => {
    if (!H.data) return;
    const r = await api.hex.openSecond();
    if (!r.ok) { window.csToast(window.csErr(r)); return; }
    if (r.canceled) return;
    const other = r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data);
    const n = Math.min(other.length, H.data.length);
    const regions = [];
    for (let i = 0; i < n; i++) {
      if (H.data[i] === other[i]) continue;
      const last = regions[regions.length - 1];
      if (last && i - last.end <= 4) last.end = i; else regions.push({ start: i, end: i });
    }
    H.diffSet = new Set();
    for (const g of regions) for (let i = g.start; i <= g.end; i++) H.diffSet.add(i);
    $('hx-cmp-out').textContent = regions.length ? T('hex.diffs', regions.length) : T('hex.same');
    const box = $('hx-diffs');
    box.replaceChildren();
    for (const g of regions.slice(0, 300)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'hx-hitbtn';
      const a = Array.from(H.data.subarray(g.start, Math.min(g.end + 1, g.start + 8))).map(hex2).join(' ');
      const c = Array.from(other.subarray(g.start, Math.min(g.end + 1, g.start + 8))).map(hex2).join(' ');
      b.textContent = `${off(g.start)}  ${a} → ${c}`;
      b.onclick = () => goTo(g.start);
      box.appendChild(b);
    }
    draw();
  };

  window.CSHex = { open, load };
}());
