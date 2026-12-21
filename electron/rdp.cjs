const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { app } = require('electron');
const { WebSocketServer, WebSocket } = require('ws');

function guacdRootDir() {
  if (app && app.isPackaged && process.resourcesPath) {
    return path.join(process.resourcesPath, 'guacd');
  }
  return path.join(__dirname, '..', 'vendor', 'guacd');
}

function encodeInstruction(op, ...args) {
  return [op, ...args]
    .map((value) => {
      const text = String(value == null ? '' : value);
      return `${[...text].length}.${text}`;
    })
    .join(',') + ';';
}

function tryParseInstruction(buffer) {
  let offset = 0;
  const parts = [];
  while (true) {
    const dot = buffer.indexOf('.', offset);
    if (dot < 0) return null;
    const lenText = buffer.slice(offset, dot);
    if (!/^\d+$/.test(lenText)) return null;
    const len = Number.parseInt(lenText, 10);
    const valueStart = dot + 1;
    const valueEnd = valueStart + len;
    if (valueEnd > buffer.length) return null;
    parts.push(buffer.slice(valueStart, valueEnd));
    const terminator = buffer[valueEnd];
    if (terminator === ',') {
      offset = valueEnd + 1;
      continue;
    }
    if (terminator === ';') {
      const end = valueEnd + 1;
      return {
        opcode: parts[0],
        args: parts.slice(1),
        raw: buffer.slice(0, end),
        end,
      };
    }
    return null;
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function waitForPort(port, timeoutMs, isAlive) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      if (isAlive && !isAlive()) {
        reject(new Error('guacd 进程启动失败'));
        return;
      }
      const socket = net.connect(port, '127.0.0.1');
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (Date.now() >= deadline) reject(new Error('guacd 启动超时'));
        else setTimeout(attempt, 120);
      };
      socket.once('connect', () => {
        if (settled) return;
        settled = true;
        socket.end();
        resolve();
      });
      socket.once('error', fail);
      socket.setTimeout(500, fail);
    };
    attempt();
  });
}

class GuacdProcess {
  constructor() {
    this.child = null;
    this.port = null;
    this.starting = null;
    this.logs = [];
  }

  _log(line) {
    const text = String(line || '').trim();
    if (!text) return;
    this.logs.push(text);
    if (this.logs.length > 80) this.logs.shift();
  }

  async ensureStarted() {
    if (this.child && !this.child.killed && this.port) return this.port;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      const root = guacdRootDir();
      const binary = path.join(root, 'bin', 'guacd');
      const libDir = path.join(root, 'lib');
      if (!fs.existsSync(binary)) {
        if (process.platform === 'win32') {
          throw new Error('当前 Windows 版暂未内置 RDP 引擎，请使用 VNC 或 SSH 连接；RDP 功能请在 Linux 版中使用。');
        }
        throw new Error(`RDP 引擎缺失：找不到 ${binary}，请确认已随应用打包 guacd 资源`);
      }
      const port = await findFreePort();
      const env = { ...process.env };
      env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${libDir}:${env.LD_LIBRARY_PATH}` : libDir;
      this.logs = [];
      const child = spawn(binary, ['-f', '-b', '127.0.0.1', '-l', String(port), '-L', 'info'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;
      this.port = port;
      child.stdout.on('data', (chunk) => this._log(chunk.toString('utf8')));
      child.stderr.on('data', (chunk) => this._log(chunk.toString('utf8')));
      child.once('error', (err) => {
        this._log(`spawn error: ${err.message}`);
        if (this.child === child) {
          this.child = null;
          this.port = null;
        }
      });
      child.once('exit', (code, signal) => {
        if (this.child === child) {
          this.child = null;
          this.port = null;
        }
        this._log(`guacd exited (${code ?? signal ?? 'unknown'})`);
      });
      try {
        await waitForPort(port, 8000, () => this.child === child && !child.killed && child.exitCode === null);
      } catch (err) {
        try {
          child.kill();
        } catch {}
        if (this.child === child) {
          this.child = null;
          this.port = null;
        }
        const detail = this.logs.slice(-4).join(' | ');
        throw new Error(`RDP 引擎启动失败：${err.message}${detail ? `（${detail}）` : ''}`);
      }
      return port;
    })();

    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.port = null;
    if (child) {
      try {
        child.kill();
      } catch {}
    }
  }
}

class RdpManager {
  constructor(emit) {
    this.emit = emit;
    this.sessions = new Map();
    this.guacd = new GuacdProcess();
  }

  _buildConnectValues(argNames, options) {
    const timezone = (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } catch {
        return 'UTC';
      }
    })();
    const map = {
      hostname: String(options.host || '').trim(),
      port: String(options.port || 3389),
      domain: String(options.domain || ''),
      username: String(options.username || ''),
      password: String(options.password || ''),
      width: String(options.width || 1280),
      height: String(options.height || 800),
      dpi: '96',
      'color-depth': '32',
      'disable-audio': 'true',
      'enable-printing': 'false',
      'enable-drive': 'false',
      'ignore-cert': options.ignoreCert === false ? 'false' : 'true',
      security: options.security || 'any',
      'enable-wallpaper': 'true',
      'enable-theming': 'true',
      'enable-font-smoothing': 'true',
      'enable-full-window-drag': 'true',
      'enable-desktop-composition': 'true',
      'enable-menu-animations': 'true',
      'resize-method': 'display-update',
      timezone,
      'client-name': 'Lumina VNC',
      'disable-copy': 'false',
      'disable-paste': 'false',
      'read-only': 'false',
    };
    return argNames.map((name) => (name in map ? map[name] : ''));
  }

  async open(options = {}) {
    const host = String(options.host || '').trim();
    const port = Number.parseInt(options.port, 10) || 3389;
    if (!host) throw new Error('RDP 主机地址不能为空');
    const username = String(options.username || '').trim();
    if (!username) throw new Error('RDP 连接需要填写 Windows 用户名');
    const password = String(options.password || '');
    const guacdPort = await this.guacd.ensureStarted();

    const id = crypto.randomUUID();
    const token = crypto.randomBytes(18).toString('hex');
    const wss = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      perMessageDeflate: false,
      maxPayload: 64 * 1024 * 1024,
      handleProtocols: (protocols) => (protocols && protocols.has && protocols.has('guacamole') ? 'guacamole' : false),
    });
    try {
      await new Promise((resolve, reject) => {
        wss.once('listening', resolve);
        wss.once('error', reject);
      });
    } catch (err) {
      try {
        wss.close();
      } catch {}
      throw new Error(`RDP 本地代理启动失败：${err.message}`);
    }

    const wsPort = wss.address().port;
    const session = {
      id,
      connectionId: options.connectionId || null,
      wss,
      ws: null,
      tcp: null,
      token,
      closed: false,
      finalize: null,
    };
    const finalize = (reason = 'closed') => {
      if (session.closed) return;
      session.closed = true;
      this.sessions.delete(id);
      if (reason !== 'local-close' && reason !== 'app-quit') {
        const tail = this.guacd.logs.slice(-3).join(' | ');
        console.warn(`[rdp] session closed (${reason})${tail ? `: ${tail}` : ''}`);
      }
      try {
        session.tcp?.destroy();
      } catch {}
      try {
        session.ws?.close();
      } catch {}
      try {
        wss.close();
      } catch {}
      this.emit('rdp:closed', { rdpId: id, reason });
    };
    session.finalize = finalize;
    this.sessions.set(id, session);

    wss.on('connection', (ws, req) => {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      } catch {}
      if (pathname !== `/ws/${token}`) {
        ws.close(1008, 'invalid token');
        return;
      }
      if (session.ws && session.ws.readyState === WebSocket.OPEN) {
        try {
          session.ws.close(4001, 'replaced');
        } catch {}
      }
      session.ws = ws;
      ws.on('error', () => {});

      let handshakeDone = false;
      let sentConnect = false;
      let handshakeBuffer = '';
      let handshakeError = '';
      let decoder = new StringDecoder('utf8');
      const queuedMessages = [];
      const tcp = net.createConnection({ host: '127.0.0.1', port: guacdPort });
      session.tcp = tcp;
      tcp.setNoDelay(true);
      let handshakeTimer = setTimeout(() => {
        if (handshakeDone || session.closed) return;
        handshakeError = 'RDP 连接超时，请检查网络连接';
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeInstruction('error', handshakeError, '519'));
          }
        } catch {}
        try {
          tcp.destroy();
        } catch {}
        try {
          ws.close(1011, 'rdp timeout');
        } catch {}
        finalize('handshake-timeout');
      }, 20000);

      const sendWs = (text) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(text);
      };
      const errorReason = () => {
        const tail = this.guacd.logs.slice(-3).join(' | ');
        return handshakeError || tail || 'RDP 连接已关闭';
      };
      const flushQueued = () => {
        while (queuedMessages.length) {
          const msg = queuedMessages.shift();
          if (!tcp.destroyed) tcp.write(msg);
        }
      };

      const sendConnect = (args) => {
        const version = args[0] || 'VERSION_1_3_0';
        const argNames = args.slice(1);
        const values = this._buildConnectValues(argNames, {
          host,
          port,
          username,
          password,
          domain: options.domain || '',
          security: options.security || 'any',
          ignoreCert: options.ignoreCert,
          width: options.width || 1280,
          height: options.height || 800,
        });
        const batches = [
          encodeInstruction('size', String(options.width || 1280), String(options.height || 800), '96'),
          encodeInstruction('audio', 'audio/L16;rate=44100,channels=2'),
          encodeInstruction('video', 'video/mp4'),
          encodeInstruction('image', 'image/png', 'image/jpeg', 'image/webp'),
          encodeInstruction('timezone', (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })()),
          encodeInstruction('connect', version, ...values),
        ];
        for (const batch of batches) tcp.write(batch);
      };

      const switchToBridge = (extra = '') => {
        handshakeDone = true;
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        if (extra) sendWs(extra);
        tcp.removeListener('data', onHandshakeData);
        tcp.on('data', (chunk) => {
          if (ws.readyState === WebSocket.OPEN) {
            const text = decoder.write(chunk);
            if (text) ws.send(text);
          }
        });
        flushQueued();
      };

      const onHandshakeData = (chunk) => {
        if (handshakeDone) return;
        handshakeBuffer += decoder.write(chunk);
        while (true) {
          const parsed = tryParseInstruction(handshakeBuffer);
          if (!parsed) break;
          handshakeBuffer = handshakeBuffer.slice(parsed.end);
          if (parsed.opcode === 'args' && !sentConnect) {
            sentConnect = true;
            sendConnect(parsed.args);
            continue;
          }
          if (parsed.opcode === 'ready') {
            const forward = parsed.raw + handshakeBuffer;
            handshakeBuffer = '';
            switchToBridge(forward);
            return;
          }
          if (parsed.opcode === 'error') {
            handshakeError = parsed.args[0] || 'RDP 连接失败';
            const forward = parsed.raw + handshakeBuffer;
            handshakeBuffer = '';
            switchToBridge(forward);
            return;
          }
        }
      };

      tcp.on('connect', () => {
        tcp.write(encodeInstruction('select', 'rdp'));
      });
      tcp.on('data', onHandshakeData);
      tcp.on('error', (err) => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(encodeInstruction('error', `RDP 连接失败：${err.message || '无法连接 RDP 服务'}`, '519'));
          } catch {}
        }
        finalize('tcp-error');
      });
      tcp.on('close', () => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
        if (!session.closed) {
          try {
            ws.close(1011, 'rdp closed');
          } catch {}
          finalize('closed');
        }
      });

      ws.on('message', (data) => {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        if (!handshakeDone) {
          queuedMessages.push(text);
          return;
        }
        if (!tcp.destroyed) tcp.write(text);
      });
      ws.on('close', () => {
        if (!session.closed) finalize('ws-closed');
      });
      ws.on('error', () => {
        if (!session.closed) finalize('ws-error');
      });
    });

    return {
      rdpId: id,
      wsUrl: `ws://127.0.0.1:${wsPort}/ws/${token}`,
      target: { host, port },
    };
  }

  close(rdpId) {
    const session = this.sessions.get(String(rdpId || ''));
    if (!session) return { closed: false };
    session.finalize('local-close');
    return { closed: true };
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      try {
        session.finalize('app-quit');
      } catch {}
    }
    this.guacd.stop();
  }
}

module.exports = { RdpManager, encodeInstruction, tryParseInstruction };
