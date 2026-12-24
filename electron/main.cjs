const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Store } = require('./store.cjs');
const { ProxyManager } = require('./proxy.cjs');
const { SshTunnelManager } = require('./ssh.cjs');
const { SshForwardManager } = require('./ssh-forward.cjs');
const { RemoteMonitorManager } = require('./monitor.cjs');
const { SftpManager } = require('./sftp.cjs');
const { RdpManager } = require('./rdp.cjs');
const { AgentRdpManager } = require('./rdp-agent.cjs');
const { SshTerminalManager } = require('./ssh-terminal.cjs');
const { Provisioner } = require('./provision.cjs');
const { probe } = require('./diagnostics.cjs');
const { DemoVncServer } = require('./demo-server.cjs');
const { AgentManager } = require('./agent/manager.cjs');
const { LuminaMcpServer } = require('./agent/mcp-server.cjs');

app.setName('Lumina VNC');

// Keep transient stream/socket read errors from surfacing Electron's fatal
// main-process error dialog; log them so the session can recover or report.
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', (err && err.stack) || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

const userDataOverride = process.env.LUMINA_USER_DATA;
const userDataDir = userDataOverride
  ? path.resolve(userDataOverride)
  : path.join(app.getPath('appData'), 'lumina-vnc');
app.setPath('userData', userDataDir);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;
let store = null;
let proxyManager = null;
let sshManager = null;
let forwardManager = null;
let monitorManager = null;
let sftpManager = null;
let rdpManager = null;
let agentRdpManager = null;
let sshTerminalManager = null;
let agentManager = null;
let mcpServer = null;

function syncMcpServer() {
  try {
    const cfg = store && typeof store.getAgentConfig === 'function' ? store.getAgentConfig() : null;
    const want = Boolean(cfg && cfg.mcpEnabled) || process.env.LUMINA_MCP_ENABLED === '1';
    if (want && !mcpServer) {
      mcpServer = new LuminaMcpServer({
        agentManager,
        dataDir: userDataDir,
        port: Number(process.env.LUMINA_MCP_PORT) || 8766,
      });
      mcpServer
        .start()
        .then((info) => {
          if (mainWindow) sendToRenderer('agent:mcp', { enabled: true, url: info.url, infoPath: info.infoPath });
        })
        .catch((err) => {
          mcpServer = null;
          if (mainWindow) sendToRenderer('agent:mcp', { enabled: false, error: String((err && err.message) || err) });
        });
    } else if (!want && mcpServer) {
      mcpServer.stop();
      mcpServer = null;
      if (mainWindow) sendToRenderer('agent:mcp', { enabled: false });
    }
  } catch {}
}
let provisioner = null;
let demoServer = null;
let pendingQuickTarget = null;
const proxyTunnels = new Map();
const proxyForwards = new Map();
const recordingSessions = new Map();

const isDev = !app.isPackaged;
const devServerUrl = process.env.VITE_DEV_SERVER_URL || '';
const isE2E = process.env.LUMINA_E2E === '1';

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function register(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      console.error(`[ipc:${channel}]`, err);
      throw new Error((err && (err.friendly || err.message)) || '操作失败');
    }
  });
}

function getWindow(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

function ensureDemoServer() {
  if (demoServer) return demoServer;
  demoServer = new DemoVncServer({ host: '127.0.0.1', port: 0 });
  return demoServer;
}

function parseQuickTargetFromArgv(argv) {
  const args = argv.slice(1);
  for (const raw of args) {
    if (!raw || raw.startsWith('-')) continue;
    if (raw === '.' || raw.endsWith('.js') || raw.endsWith('.cjs') || raw.endsWith('.mjs')) continue;
    if (/^vnc:\/\//i.test(raw)) return raw;
    if (/^[A-Za-z0-9_.\-[\]:@]+$/.test(raw) && /[.:@]/.test(raw)) return raw;
  }
  return null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#06070d',
    title: 'Lumina — 远程连接与终端',
    icon: path.join(__dirname, 'assets', 'icon-256.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });

  Menu.setApplicationMenu(null);

  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.once('ready-to-show', () => {
    if (!isE2E || process.env.LUMINA_E2E_SHOW === '1') {
      mainWindow.show();
      if (pendingQuickTarget) {
        sendToRenderer('app:quick-target', pendingQuickTarget);
        pendingQuickTarget = null;
      }
    }
  });

  mainWindow.on('maximize', () => sendToRenderer('window:maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('window:maximized', false));
  mainWindow.on('enter-full-screen', () => sendToRenderer('window:fullscreen', true));
  mainWindow.on('leave-full-screen', () => sendToRenderer('window:fullscreen', false));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = devServerUrl && url.startsWith(devServerUrl);
    if (!allowed) event.preventDefault();
  });

  if (process.env.LUMINA_DEVTOOLS === '1') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

function registerIpc() {
  register('app:info', () => {
    const secret = store.secretBackend();
    return {
      name: 'Lumina',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      dataDir: userDataDir,
      secretBackend: secret.backend,
      secretSecure: secret.secure,
      isDev,
    };
  });

  register('app:open-external', (_event, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('仅支持打开 http/https 链接');
    return shell.openExternal(url);
  });

  register('window:minimize', (event) => {
    getWindow(event)?.minimize();
    return { ok: true };
  });
  register('window:toggle-maximize', (event) => {
    const win = getWindow(event);
    if (!win) return { maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { maximized: win.isMaximized() };
  });
  register('window:close', (event) => {
    getWindow(event)?.close();
    return { ok: true };
  });
  register('window:set-fullscreen', (event, value) => {
    const win = getWindow(event);
    if (!win) return { fullscreen: false };
    const next = typeof value === 'boolean' ? value : !win.isFullScreen();
    win.setFullScreen(next);
    return { fullscreen: next };
  });

  register('connections:list', () => store.listConnections());
  register('connections:save', (_event, connection) => store.saveConnection(connection));
  register('connections:remove', (_event, id) => store.removeConnection(id));
  register('connections:reveal-password', (_event, id) => store.revealPassword(id));
  register('connections:set-password', (_event, id, password) => store.setPassword(id, password));
  register('connections:touch', (_event, id) => store.touchConnection(id));

  register('settings:get', () => store.getSettings());
  register('settings:save', (_event, patch) => {
    const next = store.saveSettings(patch);
    syncMcpServer();
    return next;
  });

  register('history:list', () => store.listHistory());
  register('history:add', (_event, entry) => store.addHistory(entry));
  register('history:clear', () => store.clearHistory());

  register('data:export', (event) => store.exportData(getWindow(event)));
  register('data:import', (event) => store.importData(getWindow(event)));

  register('diagnostics:probe', (_event, options) => probe(options || {}));

  register('clipboard:read-text', () => clipboard.readText());
  register('clipboard:write-text', (_event, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return { ok: true };
  });

  register('files:save-png', async (event, { dataUrl, suggestedName } = {}) => {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
      throw new Error('无效的 PNG 数据');
    }
    const safeName = String(suggestedName || 'lumina-screenshot.png').replace(/[\\/:*?"<>|]/g, '_');
    const result = await dialog.showSaveDialog(getWindow(event), {
      title: '保存屏幕截图',
      defaultPath: path.join(app.getPath('pictures'), safeName),
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    const buffer = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
    fs.writeFileSync(result.filePath, buffer);
    return { saved: true, path: result.filePath };
  });

  register('files:save-text', async (event, { text, suggestedName, extension } = {}) => {
    const ext = String(extension || 'cast').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'txt';
    const safeName = String(suggestedName || `lumina-terminal.${ext}`).replace(/[\\/:*?"<>|]/g, '_');
    const result = await dialog.showSaveDialog(getWindow(event), {
      title: ext === 'cast' ? '保存终端录制' : '导出终端缓冲区',
      defaultPath: path.join(app.getPath('documents'), safeName),
      filters: [{ name: ext === 'cast' ? 'asciicast 终端录制' : '文本文件', extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    fs.writeFileSync(result.filePath, String(text == null ? '' : text), 'utf8');
    return { saved: true, path: result.filePath };
  });

  register('files:save-video', async (event, { bytes, suggestedName } = {}) => {
    if (!bytes || typeof bytes.byteLength !== 'number') throw new Error('无效的录制数据');
    const safeName = String(suggestedName || 'lumina-recording.webm').replace(/[\\/:*?"<>|]/g, '_');
    const result = await dialog.showSaveDialog(getWindow(event), {
      title: '保存会话录像',
      defaultPath: path.join(app.getPath('videos'), safeName),
      filters: [{ name: 'WebM 视频', extensions: ['webm'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    fs.writeFileSync(result.filePath, Buffer.from(bytes));
    return { saved: true, path: result.filePath };
  });

  register('recording:start', async () => {
    const dir = path.join(app.getPath('temp'), 'lumina-vnc-recordings');
    fs.mkdirSync(dir, { recursive: true });
    const token = crypto.randomUUID();
    const filePath = path.join(dir, `${token}.webm`);
    const stream = fs.createWriteStream(filePath);
    const rec = { filePath, stream, error: null, queue: Promise.resolve() };
    stream.on('error', (err) => {
      rec.error = err;
    });
    recordingSessions.set(token, rec);
    return { token };
  });

  register('recording:append', async (_event, token, bytes) => {
    const rec = recordingSessions.get(String(token || ''));
    if (!rec) throw new Error('录制会话不存在或已结束');
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
    rec.queue = rec.queue.then(
      () =>
        new Promise((resolve, reject) => {
          if (rec.error) return reject(rec.error);
          if (rec.stream.destroyed || rec.stream.writableEnded) return reject(new Error('录制临时文件已关闭'));
          if (rec.stream.write(buffer)) resolve();
          else rec.stream.once('drain', resolve);
        })
    );
    await rec.queue;
    return { ok: true };
  });

  register('recording:finish', async (event, { token, suggestedName } = {}) => {
    const rec = recordingSessions.get(String(token || ''));
    if (!rec) throw new Error('录制会话不存在或已结束');
    recordingSessions.delete(String(token));
    await rec.queue.catch(() => {});
    await new Promise((resolve) => {
      if (rec.stream.writableEnded || rec.stream.destroyed) return resolve();
      rec.stream.end(resolve);
    });
    if (rec.error) {
      try { fs.unlinkSync(rec.filePath); } catch {}
      throw new Error(`写入录制临时文件失败：${rec.error.message}`);
    }
    const safeName = String(suggestedName || 'lumina-recording.webm').replace(/[\\/:*?"<>|]/g, '_');
    const result = await dialog.showSaveDialog(getWindow(event), {
      title: '保存会话录像',
      defaultPath: path.join(app.getPath('videos'), safeName),
      filters: [{ name: 'WebM 视频', extensions: ['webm'] }],
    });
    if (result.canceled || !result.filePath) {
      try { fs.unlinkSync(rec.filePath); } catch {}
      return { saved: false };
    }
    try {
      await fs.promises.copyFile(rec.filePath, result.filePath);
    } finally {
      try { fs.unlinkSync(rec.filePath); } catch {}
    }
    return { saved: true, path: result.filePath };
  });

  register('recording:cancel', async (_event, token) => {
    const rec = recordingSessions.get(String(token || ''));
    if (!rec) return { canceled: false };
    recordingSessions.delete(String(token));
    await rec.queue.catch(() => {});
    try {
      rec.stream.destroy();
    } catch {}
    try {
      fs.unlinkSync(rec.filePath);
    } catch {}
    return { canceled: true };
  });

  register('vnc:open', async (_event, options = {}) => {
    let targetHost = String(options.host || '').trim();
    let targetPort = Number.parseInt(options.port, 10) || 5900;
    let tunnelId = null;
    let forwardId = null;
    const isDemo = Boolean(options.demo);

    if (isDemo) {
      const server = ensureDemoServer();
      const info = server.port ? { port: server.port } : await server.start();
      targetHost = '127.0.0.1';
      targetPort = info.port;
    } else if (options.ssh && options.ssh.enabled) {
      if (options.ssh.authMode === 'password') {
        const creds = options.connectionId ? store.getSshPassword(options.connectionId) : null;
        if (!creds || !creds.password) {
          throw new Error('未找到已保存的 SSH 密码，请在连接编辑器中重新填写 SSH 密码后再试。');
        }
        const fw = await forwardManager.open({
          host: options.ssh.host,
          port: options.ssh.port,
          username: options.ssh.user,
          password: creds.password,
          targetHost: targetHost || '127.0.0.1',
          targetPort,
          timeoutMs: Math.max(8000, options.timeoutMs || 15000),
        });
        forwardId = fw.forwardId;
        targetHost = '127.0.0.1';
        targetPort = fw.localPort;
      } else {
        const tunnel = await sshManager.open(options.ssh, targetHost, targetPort);
        tunnelId = tunnel.tunnelId;
        targetHost = '127.0.0.1';
        targetPort = tunnel.localPort;
      }
    }

    let proxy;
    try {
      proxy = await proxyManager.open({
        host: targetHost,
        port: targetPort,
        timeoutMs: options.timeoutMs || 10000,
        label: options.label || `${options.host || 'demo'}:${options.port || 0}`,
        security: {
          ...(options.security || { mode: 'auto' }),
          serverName: options.host || (options.security && options.security.serverName) || '',
        },
      });
    } catch (err) {
      if (tunnelId) sshManager.close(tunnelId);
      if (forwardId) forwardManager.close(forwardId);
      throw err;
    }

    if (tunnelId) proxyTunnels.set(proxy.proxyId, tunnelId);
    if (forwardId) proxyForwards.set(proxy.proxyId, forwardId);
    return {
      proxyId: proxy.proxyId,
      wsUrl: proxy.wsUrl,
      isDemo,
      target: proxy.target,
    };
  });

  register('vnc:close', (_event, proxyId) => {
    const result = proxyManager.close(proxyId);
    const tunnelId = proxyTunnels.get(proxyId);
    if (tunnelId) {
      proxyTunnels.delete(proxyId);
      sshManager.close(tunnelId);
    }
    const forwardId = proxyForwards.get(proxyId);
    if (forwardId) {
      proxyForwards.delete(proxyId);
      forwardManager.close(forwardId);
    }
    return result;
  });

  register('monitor:start', async (_event, connectionId) => {
    const config = store.getMonitorConfig(String(connectionId || ''));
    if (!config) throw new Error('未配置远程资源监控：请在连接编辑器中启用 SSH 监控或 SSH 隧道');
    return monitorManager.start(config);
  });
  register('monitor:stop', (_event, monitorId) => monitorManager.stop(monitorId));

  register('sshterm:open', async (_event, options = {}) => {
    const config = store.getTerminalConfig(String(options.connectionId || ''));
    if (!config) throw new Error('SSH 连接需要先保存连接并填写主机与用户名');
    return sshTerminalManager.open(config, { cols: options.cols, rows: options.rows });
  });
  register('sshterm:write', (_event, termId, data, broadcast) => sshTerminalManager.write(termId, data, broadcast));
  register('sshterm:resize', (_event, termId, cols, rows) => sshTerminalManager.resize(termId, cols, rows));
  register('sshterm:close', (_event, termId) => sshTerminalManager.close(termId));
  register('sshterm:trust-host-key', (_event, hostKey) => ({
    ok: Boolean(sshTerminalManager.trustHostKey(hostKey)),
  }));
  register('sshterm:clear-host-key', (_event, host, port) => ({
    cleared: sshTerminalManager.clearHostKey(host, port),
  }));

  register('rdp:open', async (_event, options = {}) => {
    const config = store.getRdpConfig(String(options.connectionId || ''));
    if (!config) throw new Error('RDP 连接需要先保存连接并填写主机地址');
    const useAgent =
      process.platform === 'win32' ||
      process.env.LUMINA_RDP_ENGINE === 'agent' ||
      Boolean(process.env.LUMINA_AGENT_RDP_BIN);
    if (useAgent) {
      return agentRdpManager.open({
        ...config,
        width: options.width,
        height: options.height,
        enableAutomation: Boolean(options.enableAutomation),
      });
    }
    return rdpManager.open({ ...config, width: options.width, height: options.height });
  });
  register('rdp:close', (_event, rdpId) => {
    const agentResult = agentRdpManager.close(rdpId);
    if (agentResult.closed) return agentResult;
    return rdpManager.close(rdpId);
  });

  register('sftp:open', async (_event, connectionId) => {
    const config = store.getSshAccessConfig(String(connectionId || ''));
    if (!config) {
      throw new Error('当前连接未配置 SSH 账号，无法开启 SFTP。请在连接编辑器中配置 SSH 隧道或远程资源监控。');
    }
    return sftpManager.open(config);
  });
  register('sftp:list', (_event, sftpId, target) => sftpManager.list(sftpId, target));
  register('sftp:close', (_event, sftpId) => sftpManager.close(sftpId));
  register('sftp:download', (event, sftpId, remotePath) => sftpManager.download(sftpId, remotePath, getWindow(event)));
  register('sftp:upload', (event, sftpId, remotePath, mode) => sftpManager.upload(sftpId, remotePath, mode, getWindow(event)));

  register('provision:run', (_event, options) => provisioner.run(options || {}));
  register('provision:cancel', (_event, jobId) => provisioner.cancel(jobId));

  register('agent:start', (_event, options) => agentManager.start(options || {}));
  register('agent:cancel', (_event, sessionId) => agentManager.cancel(sessionId));
  register('agent:status', (_event, sessionId) => agentManager.status(sessionId));
  register('agent:confirm-respond', (_event, confirmId, approved, actionHash, feedback) => agentManager.respondConfirm(confirmId, approved, actionHash, feedback));
  register('agent:ui-respond', (_event, requestId, result) => agentManager.respondUi(requestId, result));
  register('agent:rollback-info', (_event, taskId) => agentManager.getRollbackRecord(taskId));
  register('agent:rollback-latest', (_event, sessionId) => agentManager.latestRollbackForSession(sessionId));
  register('agent:rollback-apply', (_event, taskId) => agentManager.rollbackApply(taskId));
  register('agent:register-session', (_event, info) => agentManager.registerSession(info || {}));
  register('agent:unregister-session', (_event, sessionId) => agentManager.unregisterSession(sessionId));
  register('agent:mcp-info', () =>
    mcpServer
      ? { enabled: true, url: mcpServer.info().url, infoPath: mcpServer.info().infoPath }
      : { enabled: false, infoPath: null }
  );
  register('agent:audit', (_event, limit) => agentManager.auditLog(limit));
  register('agent:extract-plan', (_event, input, name) => {
    try {
      const { extractPlanDocument } = require('./agent/plan-doc.cjs');
      const buf = Buffer.isBuffer(input)
        ? input
        : Buffer.from(input instanceof Uint8Array ? input : input && input.data ? input.data : []);
      const res = extractPlanDocument(buf, String(name || ''));
      return { ok: true, text: res.text.slice(0, 200 * 1024), format: res.format };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
  register('rdp:agent-command', (_event, rdpId, args) => agentManager.rdpAgentCommand(rdpId, args));
}

function wireEvents() {
  proxyManager = new ProxyManager((channel, payload) => {
    if (channel === 'proxy:closed') {
      const tunnelId = proxyTunnels.get(payload.proxyId);
      if (tunnelId) {
        proxyTunnels.delete(payload.proxyId);
        sshManager.close(tunnelId);
      }
      const forwardId = proxyForwards.get(payload.proxyId);
      if (forwardId) {
        proxyForwards.delete(payload.proxyId);
        forwardManager.close(forwardId);
      }
      sendToRenderer('vnc:closed', payload);
    } else if (channel === 'proxy:tls') {
      sendToRenderer('vnc:tls', payload);
    } else if (channel === 'proxy:stats') {
      sendToRenderer('vnc:stats', payload);
    } else {
      sendToRenderer(channel, payload);
    }
  });
  sshManager = new SshTunnelManager((channel, payload) => {
    sendToRenderer(channel, payload);
  });
  forwardManager = new SshForwardManager((channel, payload) => {
    sendToRenderer(channel, payload);
  });
  monitorManager = new RemoteMonitorManager((channel, payload) => {
    sendToRenderer(channel, payload);
  });
  sftpManager = new SftpManager((channel, payload) => {
    sendToRenderer(channel, payload);
  });
  rdpManager = new RdpManager((channel, payload) => {
    sendToRenderer(channel === 'rdp:closed' ? 'rdp:closed' : channel, payload);
  });
  agentRdpManager = new AgentRdpManager((channel, payload) => {
    sendToRenderer(channel, payload);
  });
  sshTerminalManager = new SshTerminalManager((channel, payload) => {
    sendToRenderer(channel, payload);
  }, store);
  agentManager = new AgentManager({
    store,
    send: (channel, payload) => sendToRenderer(channel, payload),
    userDataDir,
    sshTerminalManager,
    sftpManager,
    agentRdpManager,
    app,
  });
  provisioner = new Provisioner({
    emit: (event) => sendToRenderer('provision:event', event),
    store,
    forwardManager,
  });
}

app.on('second-instance', (_event, argv) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const target = parseQuickTargetFromArgv(argv);
  if (target) {
    if (mainWindow && !mainWindow.webContents.isLoading()) sendToRenderer('app:quick-target', target);
    else pendingQuickTarget = target;
  }
});

app.whenReady().then(() => {
  store = new Store(userDataDir);
  wireEvents();
  registerIpc();

  try {
    pendingQuickTarget = parseQuickTargetFromArgv(process.argv);
  } catch {
    pendingQuickTarget = null;
  }

  createWindow();

  syncMcpServer();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  try {
    agentManager?.cancelAll();
  } catch {}
  try {
    mcpServer?.stop();
    mcpServer = null;
  } catch {}
  try {
    proxyManager?.closeAll();
  } catch {}
  try {
    sshManager?.closeAll();
  } catch {}
  try {
    forwardManager?.closeAll();
  } catch {}
  try {
    monitorManager?.closeAll();
  } catch {}
  try {
    sftpManager?.closeAll();
  } catch {}
  try {
    rdpManager?.closeAll();
  } catch {}
  try {
    agentRdpManager?.closeAll();
  } catch {}
  try {
    sshTerminalManager?.closeAll();
  } catch {}
  for (const rec of recordingSessions.values()) {
    try {
      rec.stream.destroy();
    } catch {}
    try {
      fs.unlinkSync(rec.filePath);
    } catch {}
  }
  recordingSessions.clear();
  try {
    demoServer?.close();
  } catch {}
});
