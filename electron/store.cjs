const { app, safeStorage, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const DEFAULT_SETTINGS = {
  theme: 'dark',
  accent: 'aurora',
  defaultViewMode: 'fit',
  defaultZoom: 100,
  defaultQuality: 6,
  defaultCompression: 2,
  defaultShared: true,
  defaultViewOnly: false,
  clipboardSync: true,
  bellSound: true,
  notifications: true,
  autoReconnect: true,
  autoReconnectAttempts: 3,
  confirmCloseTabs: true,
  showRecent: true,
  showDemoCard: true,
};

const DEFAULT_SSH = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  keyPath: '',
  authMode: 'key',
};

const DEFAULT_MONITOR = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  keyPath: '',
  authMode: 'key',
};

const DEFAULT_RDP = {
  domain: '',
  security: 'any',
  ignoreCert: true,
};

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('[store] failed to read', file, err.message);
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function cleanText(value, max = 200) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function cleanConnection(input, existing) {
  const now = Date.now();
  const host = cleanText(input.host, 255);
  const port = clampInt(input.port, 1, 65535, 5900);
  const name = cleanText(input.name, 120) || host;
  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.map((t) => cleanText(t, 32)).filter(Boolean))].slice(0, 12)
    : [];
  const sshIn = input.ssh && typeof input.ssh === 'object' ? input.ssh : DEFAULT_SSH;
  const sshAuthMode = sshIn.authMode === 'password' ? 'password' : 'key';
  const ssh = {
    enabled: Boolean(sshIn.enabled),
    host: cleanText(sshIn.host, 255),
    port: clampInt(sshIn.port, 1, 65535, 22),
    user: cleanText(sshIn.user, 120),
    keyPath: cleanText(sshIn.keyPath, 1024),
    authMode: sshAuthMode,
  };
  const monitorIn = input.monitor && typeof input.monitor === 'object' ? input.monitor : DEFAULT_MONITOR;
  const monitorAuthMode = monitorIn.authMode === 'password' ? 'password' : 'key';
  const monitor = {
    enabled: Boolean(monitorIn.enabled),
    host: cleanText(monitorIn.host, 255),
    port: clampInt(monitorIn.port, 1, 65535, 22),
    user: cleanText(monitorIn.user, 120),
    keyPath: cleanText(monitorIn.keyPath, 1024),
    authMode: monitorAuthMode,
  };
  const scaleMode = ['fit', 'actual', 'remote', 'custom'].includes(input.scaleMode)
    ? input.scaleMode
    : 'fit';
  const securityMode = input.securityMode === 'x509plain' ? 'x509plain' : 'auto';
  const protocol = input.protocol === 'rdp' ? 'rdp' : 'vnc';
  const rdpIn = input.rdp && typeof input.rdp === 'object' ? input.rdp : DEFAULT_RDP;
  const rdp = {
    domain: cleanText(rdpIn.domain, 120),
    security: ['any', 'nla', 'nla-ext', 'tls', 'rdp'].includes(rdpIn.security) ? rdpIn.security : 'any',
    ignoreCert: rdpIn.ignoreCert === undefined ? true : Boolean(rdpIn.ignoreCert),
  };

  return {
    id: existing ? existing.id : (typeof input.id === 'string' && input.id.trim() ? input.id.trim() : randomUUID()),
    name,
    host,
    port,
    username: cleanText(input.username, 120),
    group: cleanText(input.group, 60) || '未分组',
    tags,
    favorite: Boolean(input.favorite),
    notes: cleanText(input.notes, 2000),
    color: cleanText(input.color, 20) || '',
    viewOnly: Boolean(input.viewOnly),
    shared: input.shared === undefined ? true : Boolean(input.shared),
    scaleMode,
    zoom: clampInt(input.zoom, 25, 400, 100),
    qualityLevel: clampInt(input.qualityLevel, 0, 9, 6),
    compressionLevel: clampInt(input.compressionLevel, 0, 9, 2),
    protocol,
    ssh,
    monitor,
    rdp,
    securityMode,
    caCertPath: cleanText(input.caCertPath, 1024),
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
    lastConnectedAt: existing ? existing.lastConnectedAt || null : null,
  };
}

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.files = {
      connections: path.join(dir, 'connections.json'),
      settings: path.join(dir, 'settings.json'),
      history: path.join(dir, 'history.json'),
    };
    this.settings = { ...DEFAULT_SETTINGS, ...readJson(this.files.settings, {}) };
    const loadedConnections = readJson(this.files.connections, []);
    this.connections = Array.isArray(loadedConnections)
      ? loadedConnections.filter((c) => c && typeof c === 'object' && c.id && c.host)
      : [];
    const loadedHistory = readJson(this.files.history, []);
    this.history = Array.isArray(loadedHistory) ? loadedHistory.slice(0, 250) : [];
  }

  secretBackend() {
    if (!safeStorage.isEncryptionAvailable()) return { backend: 'unavailable', secure: false };
    let backend = 'safe';
    try {
      if (typeof safeStorage.getSelectedStorageBackend === 'function') {
        backend = safeStorage.getSelectedStorageBackend();
      }
    } catch {
      backend = 'safe';
    }
    const secure = backend !== 'basic_text' && backend !== 'unavailable';
    return { backend, secure };
  }

  encryptSecret(plain) {
    if (safeStorage.isEncryptionAvailable()) {
      return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
    }
    return `b64:${Buffer.from(plain, 'utf8').toString('base64')}`;
  }

  decryptSecret(stored) {
    if (!stored || typeof stored !== 'string') return '';
    try {
      if (stored.startsWith('safe:')) {
        if (!safeStorage.isEncryptionAvailable()) return '';
        return safeStorage.decryptString(Buffer.from(stored.slice(5), 'base64'));
      }
      if (stored.startsWith('b64:')) {
        return Buffer.from(stored.slice(4), 'base64').toString('utf8');
      }
    } catch (err) {
      console.error('[store] failed to decrypt secret:', err.message);
    }
    return '';
  }

  sanitizeConnection(conn) {
    const { passwordEnc, monitorPasswordEnc, ...rest } = conn;
    const sshIn = conn.ssh && typeof conn.ssh === 'object' ? conn.ssh : {};
    const { passwordEnc: sshPasswordEnc, ...sshRest } = sshIn;
    const ssh = {
      enabled: Boolean(sshRest.enabled),
      host: sshRest.host || '',
      port: sshRest.port || 22,
      user: sshRest.user || '',
      keyPath: sshRest.keyPath || '',
      authMode: sshRest.authMode === 'password' ? 'password' : 'key',
      hasPassword: Boolean(sshPasswordEnc),
    };
    const monitorIn = conn.monitor && typeof conn.monitor === 'object' ? conn.monitor : {};
    const { passwordEnc: monitorPassword, hasPassword: _monitorHasPassword, ...monitorRest } = monitorIn;
    const monitor = {
      enabled: Boolean(monitorRest.enabled),
      host: monitorRest.host || '',
      port: monitorRest.port || 22,
      user: monitorRest.user || '',
      keyPath: monitorRest.keyPath || '',
      authMode: monitorRest.authMode === 'password' ? 'password' : 'key',
      hasPassword: Boolean(monitorPassword),
    };
    const rdpIn = conn.rdp && typeof conn.rdp === 'object' ? conn.rdp : {};
    const rdp = {
      domain: rdpIn.domain || '',
      security: ['any', 'nla', 'nla-ext', 'tls', 'rdp'].includes(rdpIn.security) ? rdpIn.security : 'any',
      ignoreCert: rdpIn.ignoreCert === undefined ? true : Boolean(rdpIn.ignoreCert),
    };
    return {
      ...rest,
      protocol: conn.protocol === 'rdp' ? 'rdp' : 'vnc',
      rdp,
      ssh,
      monitor,
      hasPassword: Boolean(passwordEnc),
    };
  }

  listConnections() {
    return this.connections
      .slice()
      .sort((a, b) => (b.lastConnectedAt || b.updatedAt || 0) - (a.lastConnectedAt || a.updatedAt || 0))
      .map((c) => this.sanitizeConnection(c));
  }

  saveConnection(input) {
    if (!input || typeof input !== 'object') throw new Error('无效的连接数据');
    const existing = input.id ? this.connections.find((c) => c.id === input.id) : null;
    const clean = cleanConnection(input, existing);
    if (!clean.host) throw new Error('主机地址不能为空');
    if (clean.ssh.enabled && !clean.ssh.host) throw new Error('启用 SSH 隧道时必须填写网关主机');
    if (clean.ssh.enabled && !clean.ssh.user) throw new Error('启用 SSH 隧道时必须填写 SSH 用户名');

    if (typeof input.password === 'string' && input.password.length > 0) {
      clean.passwordEnc = this.encryptSecret(input.password);
    } else if (input.clearPassword) {
      delete clean.passwordEnc;
    } else if (existing && existing.passwordEnc && !input.clearPassword) {
      clean.passwordEnc = existing.passwordEnc;
    }

    const sshIn = input.ssh && typeof input.ssh === 'object' ? input.ssh : {};
    if (clean.ssh.enabled && clean.ssh.authMode === 'password') {
      if (typeof sshIn.password === 'string' && sshIn.password.length > 0) {
        clean.ssh.passwordEnc = this.encryptSecret(sshIn.password);
      } else if (sshIn.clearPassword) {
        delete clean.ssh.passwordEnc;
      } else if (existing && existing.ssh && existing.ssh.passwordEnc && existing.ssh.authMode === 'password') {
        clean.ssh.passwordEnc = existing.ssh.passwordEnc;
      }
      if (!clean.ssh.passwordEnc) {
        throw new Error('密码认证的 SSH 隧道必须填写 SSH 密码');
      }
    }

    const monitorIn = input.monitor && typeof input.monitor === 'object' ? input.monitor : {};
    if (typeof monitorIn.password === 'string' && monitorIn.password.length > 0) {
      clean.monitorPasswordEnc = this.encryptSecret(monitorIn.password);
    } else if (monitorIn.clearPassword) {
      delete clean.monitorPasswordEnc;
    } else if (existing && existing.monitorPasswordEnc) {
      clean.monitorPasswordEnc = existing.monitorPasswordEnc;
    }

    const index = this.connections.findIndex((c) => c.id === clean.id);
    if (index >= 0) this.connections[index] = clean;
    else this.connections.unshift(clean);
    writeJson(this.files.connections, this.connections);
    return this.sanitizeConnection(clean);
  }

  removeConnection(id) {
    const before = this.connections.length;
    this.connections = this.connections.filter((c) => c.id !== id);
    if (this.connections.length !== before) writeJson(this.files.connections, this.connections);
    return { removed: before - this.connections.length };
  }

  revealPassword(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn || !conn.passwordEnc) return { password: '', hasPassword: false };
    return { password: this.decryptSecret(conn.passwordEnc), hasPassword: true };
  }

  getSshPassword(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn || !conn.ssh || !conn.ssh.passwordEnc) return { password: '', hasPassword: false };
    return { password: this.decryptSecret(conn.ssh.passwordEnc), hasPassword: true };
  }

  getRdpConfig(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn) return null;
    const rdp = conn.rdp && typeof conn.rdp === 'object' ? conn.rdp : DEFAULT_RDP;
    return {
      connectionId: id,
      host: cleanText(conn.host, 255),
      port: clampInt(conn.port, 1, 65535, 3389),
      username: cleanText(conn.username, 120),
      password: conn.passwordEnc ? this.decryptSecret(conn.passwordEnc) : '',
      domain: cleanText(rdp.domain, 120),
      security: ['any', 'nla', 'nla-ext', 'tls', 'rdp'].includes(rdp.security) ? rdp.security : 'any',
      ignoreCert: rdp.ignoreCert === undefined ? true : Boolean(rdp.ignoreCert),
    };
  }

  getSshAccessConfig(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn) return null;
    const ssh = conn.ssh && typeof conn.ssh === 'object' ? conn.ssh : {};
    const mon = conn.monitor && typeof conn.monitor === 'object' ? conn.monitor : {};
    const monHost = cleanText(mon.host, 255);
    const monUser = cleanText(mon.user, 120);
    const standalone = Boolean(mon.enabled) && (Boolean(monHost) || !ssh.enabled);
    if (standalone) {
      if (!monHost || !monUser) return null;
      const authMode = mon.authMode === 'password' ? 'password' : 'key';
      return {
        connectionId: id,
        source: 'monitor',
        host: monHost,
        port: clampInt(mon.port, 1, 65535, 22),
        user: monUser,
        authMode,
        keyPath: mon.keyPath || '',
        password: authMode === 'password' ? this.decryptSecret(conn.monitorPasswordEnc) : '',
      };
    }
    if (ssh.enabled && ssh.host && ssh.user) {
      const authMode = ssh.authMode === 'password' ? 'password' : 'key';
      return {
        connectionId: id,
        source: 'ssh',
        host: ssh.host,
        port: clampInt(ssh.port, 1, 65535, 22),
        user: ssh.user,
        authMode,
        keyPath: ssh.keyPath || '',
        password: authMode === 'password' ? this.decryptSecret(ssh.passwordEnc) : '',
      };
    }
    return null;
  }

  getMonitorConfig(id) {
    return this.getSshAccessConfig(id);
  }

  setPassword(id, password) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn) throw new Error('连接不存在');
    if (typeof password === 'string' && password.length > 0) {
      conn.passwordEnc = this.encryptSecret(password);
    } else {
      delete conn.passwordEnc;
    }
    conn.updatedAt = Date.now();
    writeJson(this.files.connections, this.connections);
    return this.sanitizeConnection(conn);
  }

  touchConnection(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn) return null;
    conn.lastConnectedAt = Date.now();
    writeJson(this.files.connections, this.connections);
    return this.sanitizeConnection(conn);
  }

  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this.settings };
  }

  saveSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.getSettings();
    const next = { ...this.settings };
    const enumChecks = {
      theme: ['dark', 'light', 'system'],
      accent: ['aurora', 'ocean', 'sunset', 'emerald', 'gold'],
      defaultViewMode: ['fit', 'actual', 'remote'],
    };
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      if (enumChecks[key] && !enumChecks[key].includes(value)) continue;
      if (typeof DEFAULT_SETTINGS[key] === 'boolean') next[key] = Boolean(value);
      else if (typeof DEFAULT_SETTINGS[key] === 'number') {
        next[key] = clampInt(value, 0, key === 'defaultZoom' ? 400 : 20, DEFAULT_SETTINGS[key]);
      } else next[key] = value;
    }
    this.settings = next;
    writeJson(this.files.settings, this.settings);
    return this.getSettings();
  }

  listHistory() {
    return this.history.slice(0, 100);
  }

  addHistory(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const record = {
      id: randomUUID(),
      connectionId: entry.connectionId || null,
      name: cleanText(entry.name, 120) || cleanText(entry.host, 255) || '远程桌面',
      host: cleanText(entry.host, 255),
      port: clampInt(entry.port, 1, 65535, 5900),
      startedAt: Number(entry.startedAt) || Date.now(),
      endedAt: Number(entry.endedAt) || Date.now(),
      durationMs: Math.max(0, Number(entry.durationMs) || 0),
      status: ['connected', 'error', 'disconnected'].includes(entry.status) ? entry.status : 'disconnected',
      error: cleanText(entry.error, 400),
    };
    this.history.unshift(record);
    this.history = this.history.slice(0, 250);
    writeJson(this.files.history, this.history);
    return record;
  }

  clearHistory() {
    this.history = [];
    writeJson(this.files.history, this.history);
    return { cleared: true };
  }

  async exportData(win) {
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(win, {
      title: '导出 Lumina VNC 配置',
      defaultPath: path.join(app.getPath('documents'), `lumina-vnc-backup-${stamp}.json`),
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    const payload = {
      app: 'Lumina VNC',
      version: 1,
      exportedAt: new Date().toISOString(),
      note: '出于安全考虑，导出的文件不包含已保存的密码。',
      connections: this.connections.map((c) => this.sanitizeConnection(c)),
      settings: this.getSettings(),
    };
    fs.writeFileSync(result.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { saved: true, path: result.filePath, count: payload.connections.length };
  }

  async importData(win) {
    const result = await dialog.showOpenDialog(win, {
      title: '导入连接配置',
      properties: ['openFile'],
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths.length) return { imported: 0, canceled: true };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
    } catch {
      throw new Error('文件不是有效的 JSON 配置');
    }
    const rawConnections = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.connections) ? parsed.connections : null;
    if (!rawConnections) throw new Error('文件中没有找到连接列表');

    let imported = 0;
    let skipped = 0;
    for (const raw of rawConnections) {
      if (!raw || typeof raw !== 'object' || !cleanText(raw.host, 255)) {
        skipped += 1;
        continue;
      }
      const candidate = {
        ...raw,
        id: undefined,
        password: undefined,
        clearPassword: true,
      };
      const clean = cleanConnection(candidate, null);
      const duplicate = this.connections.some(
        (c) => c.host === clean.host && c.port === clean.port && c.name === clean.name
      );
      if (duplicate) {
        skipped += 1;
        continue;
      }
      clean.id = randomUUID();
      this.connections.unshift(clean);
      imported += 1;
    }
    if (imported > 0) writeJson(this.files.connections, this.connections);

    let settingsImported = false;
    if (parsed && parsed.settings && typeof parsed.settings === 'object') {
      this.saveSettings(parsed.settings);
      settingsImported = true;
    }
    return { imported, skipped, settingsImported, path: result.filePaths[0], connections: this.listConnections() };
  }
}

module.exports = { Store, DEFAULT_SETTINGS };
