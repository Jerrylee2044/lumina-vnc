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
  agentBaseUrl: '',
  agentModel: '',
  agentMaxSteps: 30,
  agentTimeoutSec: 900,
  agentStepTimeoutSec: 180,
  agentModelTimeoutSec: 180,
  agentSafetyMode: 'always',
  agentEnableOcr: true,
  agentEnableUia: true,
  agentVision: true,
  agentPlanMode: false,
  agentAutoCompact: true,
  agentFastDecider: false,
  agentMcpEnabled: false,
  agentPermissionRules: '',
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

const DEFAULT_JUMP = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  authMode: 'password',
  keyPath: '',
};

const DEFAULT_TERMINAL = {
  authMode: 'password',
  keyPath: '',
  fontSize: 14,
  scrollback: 5000,
  term: 'xterm-256color',
  jump: DEFAULT_JUMP,
};

function cleanTerminal(input) {
  const termIn = input && typeof input === 'object' ? input : {};
  const jumpIn = termIn.jump && typeof termIn.jump === 'object' ? termIn.jump : {};
  return {
    authMode: termIn.authMode === 'key' ? 'key' : 'password',
    keyPath: cleanText(termIn.keyPath, 1024),
    fontSize: clampInt(termIn.fontSize, 8, 32, 14),
    scrollback: clampInt(termIn.scrollback, 100, 50000, 5000),
    term: cleanText(termIn.term, 40) || 'xterm-256color',
    jump: {
      enabled: Boolean(jumpIn.enabled),
      host: cleanText(jumpIn.host, 255),
      port: clampInt(jumpIn.port, 1, 65535, 22),
      user: cleanText(jumpIn.user, 120),
      authMode: jumpIn.authMode === 'key' ? 'key' : 'password',
      keyPath: cleanText(jumpIn.keyPath, 1024),
    },
  };
}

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

function normalizeAgentSafetyMode(value, fallback = 'always') {
  if (['always', 'necessary', 'full'].includes(value)) return value;
  if (value === 'confirm' || value === 'readonly') return 'always';
  if (value === 'auto') return 'full';
  return fallback;
}

function normalizeConnectionAgentSafetyMode(value) {
  if (value === 'inherit') return 'inherit';
  if (['always', 'necessary', 'full', 'confirm', 'readonly', 'auto'].includes(value)) return normalizeAgentSafetyMode(value, 'inherit');
  return 'inherit';
}

function cleanConnection(input, existing) {
  const now = Date.now();
  const host = cleanText(input.host, 255);
  const protocol = input.protocol === 'rdp' ? 'rdp' : input.protocol === 'ssh' ? 'ssh' : 'vnc';
  const defaultPort = protocol === 'rdp' ? 3389 : protocol === 'ssh' ? 22 : 5900;
  const port = clampInt(input.port, 1, 65535, defaultPort);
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
  const rdpIn = input.rdp && typeof input.rdp === 'object' ? input.rdp : DEFAULT_RDP;
  const rdp = {
    domain: cleanText(rdpIn.domain, 120),
    security: ['any', 'nla', 'nla-ext', 'tls', 'rdp'].includes(rdpIn.security) ? rdpIn.security : 'any',
    ignoreCert: rdpIn.ignoreCert === undefined ? true : Boolean(rdpIn.ignoreCert),
  };
  const terminal = cleanTerminal(input.terminal);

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
    terminal,
    securityMode,
    caCertPath: cleanText(input.caCertPath, 1024),
    agentSafetyMode: normalizeConnectionAgentSafetyMode(input.agentSafetyMode),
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
      knownHosts: path.join(dir, 'known_hosts.json'),
    };
    const loadedSettings = readJson(this.files.settings, {});
    this.settings = { ...DEFAULT_SETTINGS, ...loadedSettings };
    this.settings.agentSafetyMode = normalizeAgentSafetyMode(this.settings.agentSafetyMode, DEFAULT_SETTINGS.agentSafetyMode);
    // Migrate the earlier conservative defaults for existing installs.
    let migratedSettings = false;
    if (Number(this.settings.agentMaxSteps) === 12) {
      this.settings.agentMaxSteps = 30;
      migratedSettings = true;
    }
    if (Number(this.settings.agentTimeoutSec) === 300) {
      this.settings.agentTimeoutSec = 900;
      migratedSettings = true;
    }
    if (Number(this.settings.agentStepTimeoutSec) === 60) {
      this.settings.agentStepTimeoutSec = 180;
      migratedSettings = true;
    }
    if (Number(this.settings.agentModelTimeoutSec) === 90) {
      this.settings.agentModelTimeoutSec = 180;
      migratedSettings = true;
    }
    if (migratedSettings) writeJson(this.files.settings, this.settings);
    const loadedConnections = readJson(this.files.connections, []);
    this.connections = Array.isArray(loadedConnections)
      ? loadedConnections
          .filter((c) => c && typeof c === 'object' && c.id && c.host)
          .map((c) => ({ ...c, agentSafetyMode: normalizeConnectionAgentSafetyMode(c.agentSafetyMode) }))
      : [];
    const loadedHistory = readJson(this.files.history, []);
    this.history = Array.isArray(loadedHistory) ? loadedHistory.slice(0, 250) : [];
    const loadedKnownHosts = readJson(this.files.knownHosts, {});
    this.knownHosts = loadedKnownHosts && typeof loadedKnownHosts === 'object' && !Array.isArray(loadedKnownHosts)
      ? loadedKnownHosts
      : {};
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
    const termIn = conn.terminal && typeof conn.terminal === 'object' ? conn.terminal : {};
    const jumpIn = termIn.jump && typeof termIn.jump === 'object' ? termIn.jump : {};
    const terminal = {
      authMode: termIn.authMode === 'key' ? 'key' : 'password',
      keyPath: termIn.keyPath || '',
      hasKeyPassphrase: Boolean(termIn.keyPassphraseEnc),
      fontSize: termIn.fontSize || 14,
      scrollback: termIn.scrollback || 5000,
      term: termIn.term || 'xterm-256color',
      jump: {
        enabled: Boolean(jumpIn.enabled),
        host: jumpIn.host || '',
        port: jumpIn.port || 22,
        user: jumpIn.user || '',
        authMode: jumpIn.authMode === 'key' ? 'key' : 'password',
        keyPath: jumpIn.keyPath || '',
        hasPassword: Boolean(termIn.jumpPasswordEnc),
        hasKeyPassphrase: Boolean(termIn.jumpKeyPassphraseEnc),
      },
    };
    const protocol = conn.protocol === 'rdp' ? 'rdp' : conn.protocol === 'ssh' ? 'ssh' : 'vnc';
    return {
      ...rest,
      protocol,
      rdp,
      ssh,
      monitor,
      terminal,
      agentSafetyMode: normalizeConnectionAgentSafetyMode(conn.agentSafetyMode),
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
    if (clean.protocol === 'ssh') {
      if (!clean.username) throw new Error('SSH 连接需要填写用户名');
      if (clean.terminal.jump.enabled) {
        if (!clean.terminal.jump.host) throw new Error('启用跳板机时必须填写跳板机主机');
        if (!clean.terminal.jump.user) throw new Error('启用跳板机时必须填写跳板机用户名');
      }
    }
    if (clean.ssh.enabled && !clean.ssh.host) throw new Error('启用 SSH 隧道时必须填写网关主机');
    if (clean.ssh.enabled && !clean.ssh.user) throw new Error('启用 SSH 隧道时必须填写 SSH 用户名');

    if (typeof input.password === 'string' && input.password.length > 0) {
      clean.passwordEnc = this.encryptSecret(input.password);
    } else if (input.clearPassword) {
      delete clean.passwordEnc;
    } else if (existing && existing.passwordEnc && !input.clearPassword) {
      clean.passwordEnc = existing.passwordEnc;
    }

    const termIn = input.terminal && typeof input.terminal === 'object' ? input.terminal : {};
    const jumpIn = termIn.jump && typeof termIn.jump === 'object' ? termIn.jump : {};
    if (termIn.authMode === 'key' && typeof termIn.keyPassphrase === 'string' && termIn.keyPassphrase.length > 0) {
      clean.terminal.keyPassphraseEnc = this.encryptSecret(termIn.keyPassphrase);
    } else if (termIn.clearKeyPassphrase) {
      delete clean.terminal.keyPassphraseEnc;
    } else if (existing && existing.terminal && existing.terminal.keyPassphraseEnc) {
      clean.terminal.keyPassphraseEnc = existing.terminal.keyPassphraseEnc;
    }
    if (jumpIn.authMode === 'password' && typeof jumpIn.password === 'string' && jumpIn.password.length > 0) {
      clean.terminal.jumpPasswordEnc = this.encryptSecret(jumpIn.password);
    } else if (jumpIn.clearPassword) {
      delete clean.terminal.jumpPasswordEnc;
    } else if (existing && existing.terminal && existing.terminal.jumpPasswordEnc) {
      clean.terminal.jumpPasswordEnc = existing.terminal.jumpPasswordEnc;
    }
    if (jumpIn.authMode === 'key' && typeof jumpIn.keyPassphrase === 'string' && jumpIn.keyPassphrase.length > 0) {
      clean.terminal.jumpKeyPassphraseEnc = this.encryptSecret(jumpIn.keyPassphrase);
    } else if (jumpIn.clearKeyPassphrase) {
      delete clean.terminal.jumpKeyPassphraseEnc;
    } else if (existing && existing.terminal && existing.terminal.jumpKeyPassphraseEnc) {
      clean.terminal.jumpKeyPassphraseEnc = existing.terminal.jumpKeyPassphraseEnc;
    }
    if (clean.protocol === 'ssh') {
      if (clean.terminal.authMode === 'password') {
        const hasNew = typeof input.password === 'string' && input.password.length > 0;
        const hasExisting = Boolean(existing && existing.passwordEnc);
        if (!hasNew && (!hasExisting || input.clearPassword)) {
          throw new Error('SSH 密码认证必须填写登录密码');
        }
      }
      if (clean.terminal.jump.enabled && clean.terminal.jump.authMode === 'password') {
        const hasNew = typeof jumpIn.password === 'string' && jumpIn.password.length > 0;
        const hasExisting = Boolean(existing && existing.terminal && existing.terminal.jumpPasswordEnc);
        if (!hasNew && (!hasExisting || jumpIn.clearPassword)) {
          throw new Error('密码认证的跳板机必须填写跳板机密码');
        }
      }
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
    if (conn.protocol === 'ssh') {
      const term = conn.terminal && typeof conn.terminal === 'object' ? conn.terminal : {};
      const jump = term.jump && typeof term.jump === 'object' ? term.jump : {};
      const authMode = term.authMode === 'key' ? 'key' : 'password';
      return {
        connectionId: id,
        source: 'terminal',
        host: cleanText(conn.host, 255),
        port: clampInt(conn.port, 1, 65535, 22),
        user: cleanText(conn.username, 120),
        authMode,
        keyPath: term.keyPath || '',
        passphrase: authMode === 'key' && term.keyPassphraseEnc ? this.decryptSecret(term.keyPassphraseEnc) : '',
        password: authMode === 'password' && conn.passwordEnc ? this.decryptSecret(conn.passwordEnc) : '',
        jump: jump.enabled && jump.host && jump.user
          ? {
              enabled: true,
              host: cleanText(jump.host, 255),
              port: clampInt(jump.port, 1, 65535, 22),
              user: cleanText(jump.user, 120),
              authMode: jump.authMode === 'key' ? 'key' : 'password',
              keyPath: jump.keyPath || '',
              passphrase: jump.authMode === 'key' && term.jumpKeyPassphraseEnc ? this.decryptSecret(term.jumpKeyPassphraseEnc) : '',
              password: jump.authMode === 'password' && term.jumpPasswordEnc ? this.decryptSecret(term.jumpPasswordEnc) : '',
            }
          : null,
      };
    }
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

  getTerminalConfig(id) {
    const conn = this.connections.find((c) => c.id === id);
    if (!conn) return null;
    if (conn.protocol !== 'ssh') return null;
    const term = conn.terminal && typeof conn.terminal === 'object' ? conn.terminal : {};
    const jump = term.jump && typeof term.jump === 'object' ? term.jump : {};
    const authMode = term.authMode === 'key' ? 'key' : 'password';
    const jumpMode = jump.authMode === 'key' ? 'key' : 'password';
    return {
      connectionId: id,
      host: cleanText(conn.host, 255),
      port: clampInt(conn.port, 1, 65535, 22),
      username: cleanText(conn.username, 120),
      password: authMode === 'password' && conn.passwordEnc ? this.decryptSecret(conn.passwordEnc) : '',
      authMode,
      keyPath: term.keyPath || '',
      keyPassphrase: authMode === 'key' && term.keyPassphraseEnc ? this.decryptSecret(term.keyPassphraseEnc) : '',
      term: term.term || 'xterm-256color',
      fontSize: term.fontSize || 14,
      scrollback: term.scrollback || 5000,
      jump: jump.enabled && jump.host && jump.user
        ? {
            host: cleanText(jump.host, 255),
            port: clampInt(jump.port, 1, 65535, 22),
            user: cleanText(jump.user, 120),
            authMode: jumpMode,
            keyPath: jump.keyPath || '',
            password: jumpMode === 'password' && term.jumpPasswordEnc ? this.decryptSecret(term.jumpPasswordEnc) : '',
            passphrase: jumpMode === 'key' && term.jumpKeyPassphraseEnc ? this.decryptSecret(term.jumpKeyPassphraseEnc) : '',
          }
        : null,
    };
  }

  getKnownHost(host, port) {
    const key = `${String(host || '').trim()}:${Number(port) || 22}`;
    return this.knownHosts[key] || null;
  }

  setKnownHost(host, port, info) {
    const key = `${String(host || '').trim()}:${Number(port) || 22}`;
    const record = {
      host: String(host || '').trim(),
      port: Number(port) || 22,
      fingerprint: String(info.fingerprint || ''),
      algorithm: String(info.algorithm || ''),
      updatedAt: Date.now(),
    };
    this.knownHosts[key] = record;
    writeJson(this.files.knownHosts, this.knownHosts);
    return record;
  }

  clearKnownHost(host, port) {
    const key = `${String(host || '').trim()}:${Number(port) || 22}`;
    if (this.knownHosts[key]) {
      delete this.knownHosts[key];
      writeJson(this.files.knownHosts, this.knownHosts);
      return true;
    }
    return false;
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
    const { agentApiKeyEnc, ...rest } = { ...DEFAULT_SETTINGS, ...this.settings };
    return { ...rest, agentSafetyMode: normalizeAgentSafetyMode(rest.agentSafetyMode, DEFAULT_SETTINGS.agentSafetyMode), hasAgentApiKey: Boolean(agentApiKeyEnc) };
  }

  getAgentConfig() {
    const raw = { ...DEFAULT_SETTINGS, ...this.settings };
    return {
      baseUrl: raw.agentBaseUrl,
      model: raw.agentModel,
      apiKey: this.settings.agentApiKeyEnc ? this.decryptSecret(this.settings.agentApiKeyEnc) : '',
      hasApiKey: Boolean(this.settings.agentApiKeyEnc),
      maxSteps: raw.agentMaxSteps,
      timeoutSec: raw.agentTimeoutSec,
      stepTimeoutSec: raw.agentStepTimeoutSec,
      modelTimeoutSec: raw.agentModelTimeoutSec,
      safetyMode: normalizeAgentSafetyMode(raw.agentSafetyMode, DEFAULT_SETTINGS.agentSafetyMode),
      enableOcr: raw.agentEnableOcr,
      vision: raw.agentVision,
      planMode: Boolean(raw.agentPlanMode),
      autoCompact: raw.agentAutoCompact !== false,
      fastDecider: Boolean(raw.agentFastDecider),
      mcpEnabled: Boolean(raw.agentMcpEnabled),
      permissionRules: typeof raw.agentPermissionRules === 'string' ? raw.agentPermissionRules : '',
    };
  }

  saveSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.getSettings();
    const next = { ...this.settings };
    const enumChecks = {
      theme: ['dark', 'light', 'system'],
      accent: ['aurora', 'ocean', 'sunset', 'emerald', 'gold'],
      defaultViewMode: ['fit', 'actual', 'remote'],
      agentSafetyMode: ['always', 'necessary', 'full'],
    };
    const limits = {
      defaultZoom: [25, 400],
      defaultQuality: [0, 9],
      defaultCompression: [0, 9],
      autoReconnectAttempts: [1, 10],
      agentMaxSteps: [1, 2000],
      agentTimeoutSec: [10, 1800],
      agentStepTimeoutSec: [3, 300],
      agentModelTimeoutSec: [5, 300],
    };
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'agentApiKey') {
        if (typeof value === 'string' && value.trim().length > 0) next.agentApiKeyEnc = this.encryptSecret(value.trim());
        continue;
      }
      if (key === 'clearAgentApiKey') {
        if (value) delete next.agentApiKeyEnc;
        continue;
      }
      if (key === 'hasAgentApiKey' || key === 'agentApiKeyEnc') continue;
      if (!(key in DEFAULT_SETTINGS)) continue;
      if (enumChecks[key] && !enumChecks[key].includes(value)) continue;
      if (typeof DEFAULT_SETTINGS[key] === 'boolean') next[key] = Boolean(value);
      else if (typeof DEFAULT_SETTINGS[key] === 'number') {
        const [min, max] = limits[key] || [0, 20];
        next[key] = clampInt(value, min, max, DEFAULT_SETTINGS[key]);
      } else if (key === 'agentBaseUrl' || key === 'agentModel') {
        next[key] = cleanText(value, key === 'agentBaseUrl' ? 1024 : 200);
      } else if (key === 'agentPermissionRules') {
        next[key] = String(value == null ? '' : value)
          .replace(/\r\n/g, '\n')
          .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
          .slice(0, 8000);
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
      title: '导出 Lumina 配置',
      defaultPath: path.join(app.getPath('documents'), `lumina-vnc-backup-${stamp}.json`),
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    const payload = {
      app: 'Lumina',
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
