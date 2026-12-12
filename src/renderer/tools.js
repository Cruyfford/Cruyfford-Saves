'use strict';
// Save Tools view: decrypt / encrypt / resign jobs with live progress.
(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.cs;
  const T = (k, ...a) => window.csT(k, ...a);
  const segVal = { dplat: 'ps5', splat: 'ps5', op: 'encrypt' };
  let lastResult = null;
  let running = false;

  function seg(id, key) {
    const box = $(id);
    const sync = () => { for (const b of box.children) b.classList.toggle('on', b.dataset.v === segVal[key]); };
    for (const b of box.children) b.onclick = () => { segVal[key] = b.dataset.v; sync(); };
    sync();
  }
  seg('seg-dplat', 'dplat'); seg('seg-splat', 'splat'); seg('seg-op', 'op');

  const fmt = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');
  function startJob(title) {
    running = true;
    lastResult = null;
    $('job-card').hidden = false;
    $('job-title').textContent = title;
    $('job-status').textContent = T('job.upload', '');
    $('job-log').textContent = '';
    $('job-bar').style.width = '2%';
    $('job-done').hidden = true;
    $('job-cancel').hidden = false;
    for (const b of document.querySelectorAll('#t-decrypt-folder, #t-seal-folder')) b.disabled = true;
    window.csShow('tools');
    $('job-card').scrollIntoView({ behavior: 'smooth' });
  }
  function endJob(r) {
    running = false;
    $('job-cancel').hidden = true;
    for (const b of document.querySelectorAll('#t-decrypt-folder, #t-seal-folder')) b.disabled = false;
    if (r.ok) {
      lastResult = r;
      $('job-bar').style.width = '100%';
      $('job-status').textContent = T('job.done', r.files, r.folder);
      $('job-done').hidden = false;
    } else {
      $('job-bar').style.width = '0';
      $('job-status').textContent = T('job.failed', window.csErr(r));
    }
  }
  api.engine.onEvent((ev) => {
    if (ev.type !== 'tool' || !running) return;
    if (ev.phase === 'upload') {
      $('job-status').textContent = T('job.upload', `${fmt(ev.done)} / ${fmt(ev.total)}`);
      $('job-bar').style.width = `${Math.max(2, Math.round((ev.done / ev.total) * 60))}%`;
    } else if (ev.phase === 'queued') { $('job-status').textContent = T('job.queued'); $('job-bar').style.width = '65%'; }
    else if (ev.phase === 'working') { $('job-status').textContent = T('job.working'); $('job-bar').style.width = '78%'; }
    else if (ev.phase === 'download') { $('job-status').textContent = T('job.download'); $('job-bar').style.width = '92%'; }
    else if (ev.phase === 'log' && ev.message) { $('job-log').textContent += ev.message + '\n'; }
  });

  async function decryptGrabbed(save) {
    if (running) return;
    startJob(T('job.decrypt', save.name || save.title));
    endJob(await api.tools.decryptGrabbed({ dir: save.dir, id: save.id, title: save.title, name: save.name }));
  }
  $('t-decrypt-folder').onclick = async () => {
    const folder = await api.tools.pickFolder(T('tools.pickEncrypted'));
    if (!folder) return;
    startJob(T('job.decrypt', folder.split(/[\\/]/).pop()));
    endJob(await api.tools.decryptFolder(folder, segVal.dplat));
  };
  let pendingSeal = null;
  function prepareSeal(folder) {
    pendingSeal = folder;
    segVal.op = 'encrypt';
    for (const b of $('seg-op').children) b.classList.toggle('on', b.dataset.v === 'encrypt');
    window.csShow('tools');
    $('t-seal-hint').hidden = false;
    $('t-seal-hint').textContent = T('tools.pendingSeal', folder);
    $('t-account').focus();
  }
  $('t-seal-folder').onclick = async () => {
    const account = $('t-account').value.trim();
    if (!account) { $('t-account').focus(); return; }
    const folder = pendingSeal || await api.tools.pickFolder(T('tools.pickDecrypted'));
    pendingSeal = null; $('t-seal-hint').hidden = true;
    if (!folder) return;
    startJob(T(segVal.op === 'resign' ? 'job.resign' : 'job.encrypt', folder.split(/[\\/]/).pop()));
    endJob(await api.tools.seal(segVal.op, folder, account, segVal.splat));
  };
  $('job-cancel').onclick = () => api.tools.cancel();
  $('job-open').onclick = () => { if (lastResult) api.open(lastResult.folder); };
  $('job-cheats').onclick = () => { if (lastResult) window.CSCheats.useFolder(lastResult.folder); };
  $('job-edit').onclick = () => { if (lastResult) { window.csShow('editor'); window.CSHex.open(lastResult.folder); } };

  window.CSTools = { decryptGrabbed, prepareSeal };
}());
