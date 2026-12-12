'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Engine } = require('./engine.cjs');
const { Tools } = require('./tools.cjs');
const { Cheats } = require('./cheats.cjs');
const { Community } = require('./community.cjs');
const { downloadGarlic, importZip, findRoot, REPO_PAGE } = require('./setup.cjs');

// ---- settings (JSON in the user data folder) --------------------------------------------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaults = () => ({
  garlicRoot: '',
  python: '',
  oracleMode: 'remote',          // remote = garlicsaves.com volunteer workers, local = own jailbroken PS
  serverUrl: 'https://garlicsaves.com',
  workerKey: '',                 // empty = GarlicTransfer's own default key
  oracleHost: '192.168.1.50',
  oraclePort: 9022,
  downloadDir: path.join(app.getPath('documents'), 'Cruyfford Saves'),
  accountIds: {},                // hostId -> PSN account id typed by the user
  communityUrl: '',              // your Cloudflare Worker, e.g. https://cruyfford-saves-community.<you>.workers.dev
  communityToken: '',            // session token, encrypted with the OS key store
  communityUser: null,
});
let settings = null;
function getSettings() {
  if (!settings) {
    settings = defaults();
    try { Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))); } catch { /* first run */ }
    // A GarlicTransfer folder placed next to the app is picked up automatically.
    if (!settings.garlicRoot) {
      for (const c of [path.join(path.dirname(app.getPath('exe')), 'GarlicTransfer'), path.join(process.resourcesPath || '', 'GarlicTransfer')]) {
        if (fs.existsSync(path.join(c, 'poc', 'dt_backend.py'))) { settings.garlicRoot = c; break; }
      }
    }
  }
  return settings;
}
function saveSettings(patch) {
  const allowed = Object.keys(defaults());
  const s = getSettings();
  for (const [k, v] of Object.entries(patch || {})) if (allowed.includes(k)) s[k] = v;
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
  engine.titles = null;
  return s;
}

// ---- window -----------------------------------------------------------------------------
let win = null;
function send(type, detail = {}) {
  if (win && !win.isDestroyed()) win.webContents.send('engine:event', { type, ...detail });
}
const engine = new Engine({
  getSettings,
  workDir: path.join(app.getPath('userData'), 'work'),
  userData: app.getPath('userData'),
  send,
});
const tools = new Tools({ getSettings, engine, send });
const community = new Community({
  getSettings, saveSettings,
  protect: (t) => (t && safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(t).toString('base64') : t),
  unprotect: (t) => (String(t).startsWith('enc:') ? safeStorage.decryptString(Buffer.from(String(t).slice(4), 'base64')) : String(t || '')),
});
const cheats = new Cheats({ cacheDir: path.join(app.getPath('userData'), 'cheats'), getSettings, titleName: (id) => engine.titleName(id) });

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 1080, minHeight: 700,
    frame: false, backgroundColor: '#0b0a14', show: false,
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

app.whenReady().then(createWindow);
app.on('before-quit', () => { engine.cancel(); tools.cancel(); });
app.on('window-all-closed', () => app.quit());

// ---- IPC --------------------------------------------------------------------------------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, ...(await fn(...args) || {}) }; } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
};
ipcMain.handle('win:min', () => win && win.minimize());
ipcMain.handle('win:max', () => { if (!win) return; if (win.isMaximized()) win.unmaximize(); else win.maximize(); });
ipcMain.handle('win:close', () => win && win.close());
ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform }));

ipcMain.handle('settings:get', () => { const s = { ...getSettings() }; delete s.communityToken; return s; });
ipcMain.handle('settings:set', (_e, patch) => { const p = { ...(patch || {}) }; delete p.communityToken; delete p.communityUser; const s = { ...saveSettings(p) }; delete s.communityToken; return s; });
ipcMain.handle('settings:pickGarlic', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'GarlicTransfer', properties: ['openDirectory'] });
  if (r.canceled) return null;
  let root = r.filePaths[0];
  try { root = findRoot(root) || root; } catch { /* keep the picked folder */ }
  saveSettings({ garlicRoot: root });
  return root;
});
ipcMain.handle('settings:pickDownloads', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  saveSettings({ downloadDir: r.filePaths[0] });
  return r.filePaths[0];
});

ipcMain.handle('engine:check', wrap(async () => ({ ...engine.check(), py: await engine.checkPython() })));
ipcMain.handle('engine:discover', wrap(async () => ({ consoles: await engine.discover() })));
ipcMain.handle('engine:pair', wrap((ps5) => engine.pair(ps5)));
ipcMain.handle('engine:browse', wrap((ps5, accountId) => {
  if (ps5 && ps5.hostId && accountId !== undefined) saveSettings({ accountIds: { ...getSettings().accountIds, [ps5.hostId]: String(accountId || '') } });
  return engine.browse(ps5, accountId);
}));
ipcMain.handle('engine:grab', wrap((ids) => engine.grab(ids)));
ipcMain.handle('engine:finish', wrap(() => engine.finishSession()));
ipcMain.handle('engine:cancel', wrap(() => engine.cancel()));
ipcMain.handle('engine:library', wrap(async () => ({ saves: await engine.library() })));
ipcMain.handle('engine:restore', wrap((job) => engine.restore(job)));
ipcMain.handle('engine:stageEdited', wrap((job) => engine.stageEdited({ dir: String(job.dir), id: Number(job.id), folder: String(job.folder) })));
ipcMain.handle('shell:open', wrap((p) => {
  const base = path.resolve(getSettings().downloadDir);
  const target = path.resolve(String(p || base));
  if (!target.startsWith(base)) throw new Error('outside download folder');
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target).then(() => ({}));
}));
ipcMain.handle('shell:link', (_e, url) => { if (/^https:\/\//.test(String(url))) shell.openExternal(String(url)); });

// ---- Save Tools (garlicsaves.com) -------------------------------------------------------
const pickDir = async (title) => { const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; };
ipcMain.handle('tools:pickFolder', (_e, title) => pickDir(String(title || '')));
ipcMain.handle('tools:decryptGrabbed', wrap((save) => tools.decryptGrabbed(save)));
ipcMain.handle('tools:decryptFolder', wrap((folder, platform) => tools.decryptFolder(String(folder), platform === 'ps4' ? 'ps4' : 'ps5')));
ipcMain.handle('tools:seal', wrap((op, folder, account, platform) => tools.seal(op === 'resign' ? 'resign' : 'encrypt', String(folder), account, platform === 'ps4' ? 'ps4' : 'ps5')));
ipcMain.handle('tools:cancel', wrap(() => tools.cancel()));
ipcMain.handle('shell:show', wrap((p) => { shell.showItemInFolder(String(p)); }));

// ---- Hex editor: files are only read from a picked path and only written through a save dialog.
const MAX_HEX = 256 * 1024 * 1024;
let hexPath = null;
ipcMain.handle('hex:open', wrap(async (startDir) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: startDir || getSettings().downloadDir });
  if (r.canceled) return { canceled: true };
  const st = fs.statSync(r.filePaths[0]);
  if (st.size > MAX_HEX) throw new Error('TOO_BIG');
  hexPath = r.filePaths[0];
  return { name: path.basename(hexPath), path: hexPath, data: new Uint8Array(fs.readFileSync(hexPath)) };
}));
ipcMain.handle('hex:openSecond', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: hexPath ? path.dirname(hexPath) : getSettings().downloadDir });
  if (r.canceled) return { canceled: true };
  if (fs.statSync(r.filePaths[0]).size > MAX_HEX) throw new Error('TOO_BIG');
  return { name: path.basename(r.filePaths[0]), data: new Uint8Array(fs.readFileSync(r.filePaths[0])) };
}));
ipcMain.handle('hex:save', wrap(async (data, overwrite) => {
  if (!hexPath) throw new Error('NO_FILE');
  const bytes = Buffer.from(data);
  if (overwrite) {
    const bak = `${hexPath}.bak`;
    if (!fs.existsSync(bak)) fs.copyFileSync(hexPath, bak);
    fs.writeFileSync(hexPath, bytes);
    return { path: hexPath, backup: bak };
  }
  const r = await dialog.showSaveDialog(win, { defaultPath: `${hexPath}.edited` });
  if (r.canceled) return { canceled: true };
  fs.writeFileSync(r.filePath, bytes);
  return { path: r.filePath };
}));

// ---- PS4 cheats ---------------------------------------------------------------------------
ipcMain.handle('cheats:catalog', wrap(async (force) => ({ games: await cheats.catalog(Boolean(force)) })));
ipcMain.handle('cheats:patch', wrap((id) => cheats.patch(id)));
ipcMain.handle('cheats:inspect', wrap((folder) => cheats.inspect(String(folder))));
ipcMain.handle('cheats:apply', wrap((folder, titleId, picks) => cheats.applyToCopy(String(folder), String(titleId), Array.isArray(picks) ? picks : [])));

// ---- community ------------------------------------------------------------------------------
ipcMain.handle('cm:auth', wrap((kind, u, pw) => community.auth(kind, String(u || ''), String(pw || ''))));
ipcMain.handle('cm:logout', wrap(() => community.logout()));
ipcMain.handle('cm:me', wrap(() => community.me()));
ipcMain.handle('cm:list', wrap((q, page) => community.list(q, page)));
ipcMain.handle('cm:mine', wrap(() => community.mine()));
ipcMain.handle('cm:review', wrap(() => community.review()));
ipcMain.handle('cm:decide', wrap((id, action, reason) => community.decide(id, action, reason)));
ipcMain.handle('cm:remove', wrap((id) => community.remove(id)));
ipcMain.handle('cm:chat', wrap((after) => community.chat(after)));
ipcMain.handle('cm:say', wrap((text) => community.say(String(text || ''))));
ipcMain.handle('cm:unsay', wrap((id) => community.unsay(id)));
ipcMain.handle('cm:mute', wrap((u, h) => community.mute(String(u || ''), Number(h) || 0)));
ipcMain.handle('cm:download', wrap((id, name) => community.download(id, name)));
ipcMain.handle('cm:pickZip', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('cm:share', wrap((job) => community.share({ ...job, file: String(job.file) })));

// ---- one-click engine setup -------------------------------------------------------------------
ipcMain.handle('engine:autoSetup', wrap(async () => {
  const r = await downloadGarlic(app.getPath('userData'), (message) => send('log', { message: `[setup] ${message}` }));
  saveSettings({ garlicRoot: r.root });
  return { root: r.root, ...engine.check(), py: await engine.checkPython() };
}));
ipcMain.handle('engine:importZip', wrap(async () => {
  const pick = await dialog.showOpenDialog(win, { title: 'GarlicTransfer .zip', properties: ['openFile'], filters: [{ name: 'ZIP', extensions: ['zip'] }] });
  if (pick.canceled) return { canceled: true };
  const r = importZip(pick.filePaths[0], app.getPath('userData'));
  send('log', { message: `[setup] zip OK ${r.root}` });
  saveSettings({ garlicRoot: r.root });
  return { root: r.root, ...engine.check(), py: await engine.checkPython() };
}));
ipcMain.handle('engine:openRepo', () => shell.openExternal(REPO_PAGE));
