// Breathbeat - Electron main process.
//
// - Creates the game window and wires the SmartSpectra IPC bridge.
// - Grants camera-only permission to our own local page; nothing else.
// - Reads the Presage API key from the environment at runtime and hands it
//   to the renderer over IPC. The key is never written to disk or bundled.
// - Saves nothing by default. Optional flags (for development):
//     --simulate      synthetic signal, no camera (UI testing)
//     --selftest      with --simulate: walk every screen, save screenshots
//     --save-checks   save Accent check numbers (JSON) in the profile folder
//     --log           write a text log (status lines only) in the profile folder
//     --live-check    with --save-checks: 40 s unattended camera + SDK check, numbers only

'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

const KEY_VARS = ['PRESAGE_API_KEY', 'SMARTSPECTRA_API_KEY'];
const PRIVACY_URL = 'https://presagetech.com/legal/privacy-policy';
const args = process.argv.slice(1);
const has = (f) => args.includes(f);
const SIM = has('--simulate');
const SELFTEST = SIM && has('--selftest');

// Optional: keep Electron's profile somewhere specific (e.g. inside a project folder).
if (process.env.BREATHBEAT_PROFILE_DIR) app.setPath('userData', path.resolve(process.env.BREATHBEAT_PROFILE_DIR));
const dataDir = (sub) => { const d = path.join(app.getPath('userData'), sub); fs.mkdirSync(d, { recursive: true }); return d; };
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const redact = (s) => String(s).replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]');

function readApiKey() {
    for (const name of KEY_VARS) {
        const v = process.env[name];
        if (v && v.trim()) return v.trim();
    }
    return '';
}

function createGameWindow() {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1100,
        minHeight: 720,
        backgroundColor: '#000000',
        title: 'Breathbeat',
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'dist', 'preload.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            // Keep timers at full speed if the window is covered, so the
            // song clock and the watchdog never stall.
            backgroundThrottling: false,
        },
    });
    bindSmartSpectraIpc(win);

    if (has('--log') || SELFTEST) {
        const file = path.join(dataDir('logs'), `game-${stamp()}.log`);
        const log = (line) => fs.appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`);
        log(`session start${SIM ? ' (simulated signal)' : ''}`);
        win.webContents.on('console-message', (e) => log(`${e.level}: ${redact(e.message)}`));
        win.webContents.on('render-process-gone', (_e, d) => log(`renderer gone: ${d.reason} (exit ${d.exitCode})`));
        win.on('closed', () => log('window closed'));
    }

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.loadFile(path.join(__dirname, 'game.html'), {
        query: { simulate: SIM ? '1' : '0', selftest: SELFTEST ? '1' : '0', saveChecks: has('--save-checks') ? '1' : '0', liveCheck: has('--live-check') && has('--save-checks') ? '1' : '0' },
    });
    if (process.env.BREATHBEAT_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });

    ipcMain.handle('breathbeat:screenshot', async (_e, name) => {
        if (!SIM) return null; // only ever in simulated mode: no camera image can be captured
        let img = null;
        for (let i = 0; i < 4 && !img; i++) {
            try { img = await win.webContents.capturePage(); } catch (e) { console.warn(`capture failed: ${e.message}`); await new Promise((r) => setTimeout(r, 700)); }
        }
        if (!img) return null;
        const file = path.join(dataDir('shots'), `${String(name).replace(/[^a-z0-9_-]/gi, '')}.png`);
        fs.writeFileSync(file, img.toPNG());
        return file;
    });
}

ipcMain.handle('breathbeat:get-api-key', () => (SIM ? '' : readApiKey()));
ipcMain.handle('breathbeat:has-api-key', () => readApiKey().length > 0);
ipcMain.handle('breathbeat:quit', () => app.quit());
ipcMain.handle('breathbeat:open-privacy', () => shell.openExternal(PRIVACY_URL));
ipcMain.handle('breathbeat:save-check', (_e, name, data) => {
    if (!has('--save-checks')) return null;
    const file = path.join(dataDir('checks'), `${String(name).replace(/[^a-z0-9_-]/gi, '').slice(0, 40)}-${stamp()}.json`);
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    return file;
});
ipcMain.handle('breathbeat:save-selftest', (_e, data) => {
    if (!SELFTEST) return null;
    const file = path.join(dataDir('shots'), 'selftest.json');
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    return file;
});

app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
        const types = (details && details.mediaTypes) || [];
        const cameraOnly = types.length === 1 && types[0] === 'video';
        callback(permission === 'media' && cameraOnly && url.startsWith('file://'));
    });
    createGameWindow();
});

app.on('window-all-closed', () => app.quit());
