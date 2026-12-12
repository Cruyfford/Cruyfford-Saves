'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Allowlisted calls only.
contextBridge.exposeInMainWorld('cs', {
  win: { min: () => ipcRenderer.invoke('win:min'), max: () => ipcRenderer.invoke('win:max'), close: () => ipcRenderer.invoke('win:close') },
  info: () => ipcRenderer.invoke('app:info'),
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
    pickGarlic: () => ipcRenderer.invoke('settings:pickGarlic'),
    pickDownloads: () => ipcRenderer.invoke('settings:pickDownloads'),
  },
  engine: {
    check: () => ipcRenderer.invoke('engine:check'),
    autoSetup: () => ipcRenderer.invoke('engine:autoSetup'),
    importZip: () => ipcRenderer.invoke('engine:importZip'),
    openRepo: () => ipcRenderer.invoke('engine:openRepo'),
    discover: () => ipcRenderer.invoke('engine:discover'),
    pair: (ps5) => ipcRenderer.invoke('engine:pair', ps5),
    browse: (ps5, accountId) => ipcRenderer.invoke('engine:browse', ps5, accountId),
    grab: (ids) => ipcRenderer.invoke('engine:grab', ids),
    finish: () => ipcRenderer.invoke('engine:finish'),
    cancel: () => ipcRenderer.invoke('engine:cancel'),
    library: () => ipcRenderer.invoke('engine:library'),
    restore: (job) => ipcRenderer.invoke('engine:restore', job),
    stageEdited: (job) => ipcRenderer.invoke('engine:stageEdited', job),
    onEvent: (cb) => {
      const h = (_e, ev) => cb(ev);
      ipcRenderer.on('engine:event', h);
      return () => ipcRenderer.removeListener('engine:event', h);
    },
  },
  tools: {
    pickFolder: (title) => ipcRenderer.invoke('tools:pickFolder', title),
    decryptGrabbed: (save) => ipcRenderer.invoke('tools:decryptGrabbed', save),
    decryptFolder: (folder, platform) => ipcRenderer.invoke('tools:decryptFolder', folder, platform),
    seal: (op, folder, account, platform) => ipcRenderer.invoke('tools:seal', op, folder, account, platform),
    cancel: () => ipcRenderer.invoke('tools:cancel'),
  },
  cheats: {
    catalog: (force) => ipcRenderer.invoke('cheats:catalog', force),
    patch: (id) => ipcRenderer.invoke('cheats:patch', id),
    inspect: (folder) => ipcRenderer.invoke('cheats:inspect', folder),
    apply: (folder, titleId, picks) => ipcRenderer.invoke('cheats:apply', folder, titleId, picks),
  },
  cm: {
    auth: (kind, u, pw) => ipcRenderer.invoke('cm:auth', kind, u, pw),
    logout: () => ipcRenderer.invoke('cm:logout'),
    me: () => ipcRenderer.invoke('cm:me'),
    list: (q, page) => ipcRenderer.invoke('cm:list', q, page),
    mine: () => ipcRenderer.invoke('cm:mine'),
    review: () => ipcRenderer.invoke('cm:review'),
    decide: (id, action, reason) => ipcRenderer.invoke('cm:decide', id, action, reason),
    remove: (id) => ipcRenderer.invoke('cm:remove', id),
    chat: (after) => ipcRenderer.invoke('cm:chat', after),
    say: (text) => ipcRenderer.invoke('cm:say', text),
    unsay: (id) => ipcRenderer.invoke('cm:unsay', id),
    mute: (u, h) => ipcRenderer.invoke('cm:mute', u, h),
    download: (id, name) => ipcRenderer.invoke('cm:download', id, name),
    pickZip: () => ipcRenderer.invoke('cm:pickZip'),
    share: (job) => ipcRenderer.invoke('cm:share', job),
  },
  hex: {
    open: (dir) => ipcRenderer.invoke('hex:open', dir),
    openSecond: () => ipcRenderer.invoke('hex:openSecond'),
    save: (data, overwrite) => ipcRenderer.invoke('hex:save', data, Boolean(overwrite)),
  },
  show: (p) => ipcRenderer.invoke('shell:show', p),
  open: (p) => ipcRenderer.invoke('shell:open', p),
  link: (url) => ipcRenderer.invoke('shell:link', url),
});
