const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { Client } = require('ssh2');
const { friendlySshError } = require('./ssh-forward.cjs');

const AGENT_MARKER_OSC = '777';
const AGENT_TERMINAL_MAX_WRAPPER_BYTES = 3800;

function shellSingleQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function encodePrintfPayload(command) {
  let out = '';
  for (const ch of String(command)) {
    const code = ch.codePointAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += '\\0' + code.toString(8).padStart(3, '0');
    else out += ch;
  }
  return out;
}

function buildAgentExecWrapper(command, token) {
  const rawCommand = String(command || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const startMarker = `__LUMINA_AGENT_START_${token}__`;
  const endMarker = `__LUMINA_AGENT_END_${token}__`;
  const startSeq = `\x1b]${AGENT_MARKER_OSC};${startMarker}\x07`;
  const endSeqPrefix = `\x1b]${AGENT_MARKER_OSC};${endMarker}:`;
  const payload = shellSingleQuote(encodePrintfPayload(rawCommand));
  const wrapped =
    `printf '\\033]${AGENT_MARKER_OSC};${startMarker}\\007'; LC_ALL=C sh -c "$(printf '%b' ${payload})"; __lumina_rc=$?; printf '\\033]${AGENT_MARKER_OSC};${endMarker}:%d\\007' "$__lumina_rc"`;
  return { rawCommand, wrapped, startSeq, endSeqPrefix, startMarker, endMarker, token };
}

class ConsoleDisplayFilter {
  constructor() {
    this.pending = null;
    this.hold = '';
    this.oscHold = '';
  }

  expectCommand({ echo, clean, startSeq }) {
    this.pending = { echo, clean, startSeq, phase: 'echo' };
  }

  _formatClean(clean) {
    return String(clean).replace(/\r?\n/g, '\r\n') + '\r\n';
  }

  _stripMarkers(raw) {
    const head = `\x1b]${AGENT_MARKER_OSC};`;
    const markerRe = /^\x1b\]777;__LUMINA_AGENT_(?:START|END)_[0-9a-f]+__(?::\d+)?\x07$/;
    let text = this.oscHold + raw;
    this.oscHold = '';
    let out = '';
    let cursor = 0;
    while (cursor < text.length) {
      const esc = text.indexOf('\x1b', cursor);
      if (esc < 0) {
        out += text.slice(cursor);
        break;
      }
      out += text.slice(cursor, esc);
      const tail = text.slice(esc);
      if (tail.length < head.length) {
        if (head.startsWith(tail)) {
          this.oscHold = tail;
          break;
        }
        out += tail;
        break;
      }
      if (!tail.startsWith(head)) {
        out += '\x1b';
        cursor = esc + 1;
        continue;
      }
      const bel = tail.indexOf('\x07');
      if (bel < 0) {
        this.oscHold = tail;
        break;
      }
      const seq = tail.slice(0, bel + 1);
      if (!markerRe.test(seq)) out += seq;
      cursor = esc + seq.length;
    }
    return out;
  }

  _consumePending() {
    const rest = this.hold;
    this.hold = '';
    return rest ? this._stripMarkers(rest) : '';
  }

  push(rawText) {
    if (!this.pending) return this._stripMarkers(rawText);
    this.hold += rawText;
    let out = '';
    for (;;) {
      const p = this.pending;
      if (!p) break;
      if (p.phase === 'echo') {
        const idx = this.hold.indexOf(p.echo);
        if (idx >= 0) {
          out += this._stripMarkers(this.hold.slice(0, idx));
          this.hold = this.hold.slice(idx + p.echo.length);
          p.phase = 'newline';
          continue;
        }
        const startIdx = this.hold.indexOf(p.startSeq);
        if (startIdx >= 0) {
          out += this._stripMarkers(this.hold.slice(0, startIdx));
          out += this._formatClean(p.clean);
          this.hold = this.hold.slice(startIdx);
          this.pending = null;
          continue;
        }
        let keep = 0;
        const maxKeep = Math.min(this.hold.length, Math.max(p.echo.length, p.startSeq.length));
        for (let k = maxKeep; k > 0; k -= 1) {
          const suffix = this.hold.slice(this.hold.length - k);
          if (p.echo.startsWith(suffix) || p.startSeq.startsWith(suffix)) {
            keep = k;
            break;
          }
        }
        const emit = this.hold.slice(0, this.hold.length - keep);
        this.hold = this.hold.slice(this.hold.length - keep);
        out += this._stripMarkers(emit);
        return out;
      }
      // phase === 'newline'
      if (this.hold.startsWith('\r\n')) {
        this.hold = this.hold.slice(2);
      } else if (this.hold.startsWith('\n')) {
        this.hold = this.hold.slice(1);
      } else if (this.hold === '' || this.hold === '\r') {
        return out;
      }
      out += this._formatClean(p.clean);
      this.pending = null;
    }
    return out + this._consumePending();
  }

  flush() {
    let out = '';
    if (this.pending && this.hold) {
      out += this._stripMarkers(this.hold);
      this.hold = '';
    }
    if (this.pending) {
      out += this._formatClean(this.pending.clean);
      this.pending = null;
    }
    if (this.oscHold) {
      out += this.oscHold;
      this.oscHold = '';
    }
    return out;
  }
}

function expandHome(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function parseKeyAlgorithm(keyBuffer) {
  try {
    const buf = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer || '');
    if (buf.length < 4) return '';
    const len = buf.readUInt32BE(0);
    if (len <= 0 || 4 + len > buf.length) return '';
    return buf.slice(4, 4 + len).toString('ascii');
  } catch {
    return '';
  }
}

function fingerprintOf(keyBuffer) {
  const buf = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer || '');
  const digest = crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/g, '');
  return `SHA256:${digest}`;
}

function loadPrivateKey(keyPath, passphrase) {
  const resolved = expandHome(keyPath);
  if (!resolved) return '';
  try {
    return fs.readFileSync(resolved, 'utf8');
  } catch {
    throw new Error(`SSH 私钥文件不存在或无法读取：${resolved}`);
  }
}

function buildAuthOptions(config) {
  const authMode = config.authMode === 'key' ? 'key' : 'password';
  const opts = {};
  if (authMode === 'password') {
    const password = String(config.password || '');
    if (!password) throw new Error('SSH 密码认证缺少密码，请在连接编辑器中重新填写');
    opts.password = password;
  } else {
    const privateKey = loadPrivateKey(config.keyPath, config.passphrase);
    if (privateKey) {
      opts.privateKey = privateKey;
      if (config.passphrase) opts.passphrase = String(config.passphrase);
    } else if (process.env.SSH_AUTH_SOCK) {
      opts.agent = process.env.SSH_AUTH_SOCK;
    } else {
      throw new Error('SSH 密钥认证需要填写私钥路径或启用 ssh-agent');
    }
  }
  return opts;
}

function connectOne({ host, port, username, config, store, knownHostRole, sock }) {
  return new Promise((resolve, reject) => {
    const sshHost = String(host || '').trim();
    const sshPort = Number.parseInt(port, 10) || 22;
    const sshUser = String(username || '').trim();
    if (!sshHost) return reject(new Error('SSH 主机地址不能为空'));
    if (!sshUser) return reject(new Error('SSH 用户名不能为空'));

    let auth;
    try {
      auth = buildAuthOptions(config);
    } catch (err) {
      return reject(err);
    }

    const client = new Client();
    let settled = false;
    let hostKeyIssue = null;
    let banner = '';
    let negotiated = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        try {
          client.end();
        } catch {}
        reject(err);
      } else {
        resolve(value);
      }
    };
    const timer = setTimeout(() => {
      finish(Object.assign(new Error(`SSH 连接 ${sshHost}:${sshPort} 超时`), { code: 'ETIMEDOUT' }));
    }, 19000);

    const verifyHostKey = (keyBuffer) => {
      const fingerprint = fingerprintOf(keyBuffer);
      const algorithm = parseKeyAlgorithm(keyBuffer);
      const known = store ? store.getKnownHost(sshHost, sshPort) : null;
      if (known && known.fingerprint === fingerprint) return true;
      hostKeyIssue = {
        code: known ? 'HOST_KEY_CHANGED' : 'HOST_KEY_UNKNOWN',
        hostKey: {
          host: sshHost,
          port: sshPort,
          fingerprint,
          algorithm,
          role: knownHostRole,
        },
      };
      return false;
    };

    const connectOptions = {
      host: sshHost,
      port: sshPort,
      username: sshUser,
      readyTimeout: 15000,
      keepaliveInterval: 10000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: verifyHostKey,
      ...auth,
    };
    if (sock) connectOptions.sock = sock;

    client.on('handshake', (value) => {
      negotiated = value || null;
    });
    client.on('banner', (message) => {
      banner = String(message || '');
    });
    client.once('keyboard-interactive', (_name, _instructions, _lang, prompts, finishPrompt) => {
      const answer = config.authMode === 'password' ? String(config.password || '') : String(config.passphrase || '');
      finishPrompt(prompts.map(() => answer));
    });
    client.once('ready', () => {
      finish(null, { client, banner, negotiated });
    });
    client.once('error', (err) => {
      if (hostKeyIssue) {
        const message =
          hostKeyIssue.code === 'HOST_KEY_CHANGED'
            ? `警告：SSH 主机密钥已变更（${sshHost}:${sshPort}），可能存在中间人攻击，请确认指纹后重试。`
            : `首次连接 ${sshHost}:${sshPort}，需要确认 SSH 主机指纹。`;
        const error = new Error(message);
        error.code = hostKeyIssue.code;
        error.hostKey = hostKeyIssue.hostKey;
        finish(error);
        return;
      }
      const friendly = friendlySshError(err, sshHost, sshPort);
      const error = new Error(friendly);
      error.friendly = friendly;
      error.code = err && err.code;
      finish(error);
    });
    client.once('close', () => {
      if (!settled) {
        finish(Object.assign(new Error('SSH 连接在就绪前被关闭'), { code: 'ECONNRESET' }));
      }
    });

    try {
      client.connect(connectOptions);
    } catch (err) {
      finish(err);
    }
  });
}

function pickNegotiated(negotiated) {
  if (!negotiated || typeof negotiated !== 'object') return {};
  const cs = negotiated.cs || {};
  const sc = negotiated.sc || {};
  return {
    kex: negotiated.kex || '',
    cipher: cs.cipher || sc.cipher || '',
    mac: cs.mac || sc.mac || '',
    serverHostKey: negotiated.serverHostKey || negotiated.srvHostKey || '',
  };
}

class SshTerminalManager {
  constructor(emit, store) {
    this.emit = emit;
    this.store = store;
    this.sessions = new Map();
  }

  async open(config, options = {}) {
    const host = String(config.host || '').trim();
    const port = Number.parseInt(config.port, 10) || 22;
    const username = String(config.username || '').trim();
    if (!host) throw new Error('SSH 主机地址不能为空');
    if (!username) throw new Error('SSH 用户名不能为空');
    const cols = Math.min(500, Math.max(2, Number.parseInt(options.cols, 10) || 120));
    const rows = Math.min(200, Math.max(2, Number.parseInt(options.rows, 10) || 32));

    let jumpClient = null;
    let jumpStream = null;
    let target = null;
    try {
      if (config.jump && config.jump.host) {
        const jump = config.jump;
        const jumpResult = await connectOne({
          host: jump.host,
          port: jump.port,
          username: jump.user,
          config: {
            authMode: jump.authMode,
            password: jump.password,
            keyPath: jump.keyPath,
            passphrase: jump.passphrase,
          },
          store: this.store,
          knownHostRole: 'jump',
        });
        jumpClient = jumpResult.client;
        jumpStream = await new Promise((resolve, reject) => {
          jumpClient.forwardOut('127.0.0.1', 0, host, port, (err, stream) => {
            if (err) reject(new Error(`跳板机转发失败：${err.message || '目标主机不可达'}`));
            else resolve(stream);
          });
        });
      }

      target = await connectOne({
        host,
        port,
        username,
        config,
        store: this.store,
        knownHostRole: 'target',
        sock: jumpStream || undefined,
      });
    } catch (err) {
      try {
        jumpStream?.close();
      } catch {}
      try {
        jumpClient?.end();
      } catch {}
      if (err && (err.code === 'HOST_KEY_UNKNOWN' || err.code === 'HOST_KEY_CHANGED')) {
        return {
          ok: false,
          code: err.code,
          message: err.message,
          hostKey: err.hostKey,
        };
      }
      throw err;
    }

    const client = target.client;
    let stream;
    try {
      stream = await new Promise((resolve, reject) => {
        client.shell(
          {
            term: config.term || 'xterm-256color',
            cols,
            rows,
            width: 0,
            height: 0,
          },
          (err, chan) => {
            if (err) reject(new Error(`无法启动 SSH Shell：${err.message || '服务器可能禁止交互式 Shell'}`));
            else resolve(chan);
          }
        );
      });
    } catch (err) {
      try {
        client.end();
      } catch {}
      try {
        jumpClient?.end();
      } catch {}
      throw err;
    }

    const id = crypto.randomUUID();
    const decoder = new StringDecoder('utf8');
    const negotiated = pickNegotiated(target.negotiated);
    const session = {
      id,
      connectionId: config.connectionId || null,
      client,
      jumpClient,
      jumpStream,
      stream,
      decoder,
      closed: false,
      exitCode: null,
      cols,
      rows,
      recentOutput: '',
      dataListeners: new Set(),
      execCancelers: new Set(),
      agentChain: Promise.resolve(),
      displayFilter: new ConsoleDisplayFilter(),
      info: {
        host,
        port,
        user: username,
        banner: target.banner || '',
        kex: negotiated.kex,
        cipher: negotiated.cipher,
        mac: negotiated.mac,
        serverHostKey: negotiated.serverHostKey,
        jumpHost: config.jump && config.jump.host ? `${config.jump.user}@${config.jump.host}:${config.jump.port}` : '',
        cols,
        rows,
      },
      finalize: null,
    };

    const finalize = (reason, message = '') => {
      if (session.closed) return;
      session.closed = true;
      this.sessions.delete(id);
      try {
        stream.end();
      } catch {}
      try {
        stream.close();
      } catch {}
      try {
        client.end();
      } catch {}
      try {
        jumpStream?.close();
      } catch {}
      try {
        jumpClient?.end();
      } catch {}
      for (const cancel of [...session.execCancelers]) {
        try {
          cancel('SSH 终端已关闭');
        } catch {}
      }
      session.execCancelers.clear();
      this.emit('sshterm:closed', {
        termId: id,
        reason,
        message: String(message || ''),
        exitCode: session.exitCode,
      });
    };
    session.finalize = finalize;

    stream.on('data', (chunk) => {
      if (session.closed) return;
      const text = decoder.write(chunk);
      if (text) {
        const visible = session.displayFilter ? session.displayFilter.push(text) : text;
        if (visible) {
          session.recentOutput = (session.recentOutput + visible).slice(-16000);
          this.emit('sshterm:data', { termId: id, data: visible });
        }
        for (const listener of [...session.dataListeners]) {
          try {
            listener(text);
          } catch {}
        }
      }
    });
    stream.on('exit', (code) => {
      session.exitCode = typeof code === 'number' ? code : session.exitCode;
    });
    stream.on('close', () => {
      const message =
        session.exitCode !== null && session.exitCode !== undefined
          ? `SSH Shell 已退出（退出码 ${session.exitCode}）`
          : 'SSH Shell 已关闭';
      finalize('shell-closed', message);
    });
    stream.on('error', (err) => {
      finalize('shell-error', err && err.message ? `SSH Shell 错误：${err.message}` : 'SSH Shell 错误');
    });
    client.on('error', (err) => {
      if (session.closed) return;
      const friendly = friendlySshError(err, host, port);
      finalize('client-error', friendly);
    });
    client.on('close', () => {
      if (!session.closed) finalize('connection-closed', 'SSH 连接已断开');
    });
    client.on('end', () => {
      if (!session.closed) finalize('connection-end', 'SSH 连接已结束');
    });

    this.sessions.set(id, session);
    if (config.connectionId && this.store) {
      try {
        this.store.touchConnection(config.connectionId);
      } catch {}
    }
    return { ok: true, termId: id, info: session.info };
  }

  write(termId, data, broadcast = false) {
    const text = String(data == null ? '' : data);
    if (!text) return { ok: true };
    const targets = broadcast ? [...this.sessions.values()] : [this.sessions.get(String(termId || ''))];
    let written = false;
    for (const session of targets) {
      if (!session || session.closed) continue;
      try {
        if (session.stream && session.stream.writable !== false) {
          session.stream.write(text);
          written = true;
        }
      } catch {}
    }
    return { ok: written || broadcast };
  }

  resize(termId, cols, rows) {
    const session = this.sessions.get(String(termId || ''));
    if (!session) return { ok: false };
    const nextCols = Math.min(500, Math.max(2, Number.parseInt(cols, 10) || session.cols));
    const nextRows = Math.min(200, Math.max(2, Number.parseInt(rows, 10) || session.rows));
    session.cols = nextCols;
    session.rows = nextRows;
    session.info.cols = nextCols;
    session.info.rows = nextRows;
    try {
      session.stream.setWindow(nextRows, nextCols, 0, 0);
    } catch {}
    return { ok: true };
  }

  close(termId) {
    const session = this.sessions.get(String(termId || ''));
    if (!session) return { closed: false };
    session.finalize('local-close', '本地关闭');
    return { closed: true };
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      try {
        session.finalize('app-quit', '应用退出');
      } catch {}
    }
  }

  findTermIdByConnection(connectionId) {
    const id = String(connectionId || '');
    if (!id) return null;
    let found = null;
    for (const session of this.sessions.values()) {
      if (!session.closed && session.connectionId === id) found = session.id;
    }
    return found;
  }

  hasSession(termId) {
    const session = this.sessions.get(String(termId || ''));
    return Boolean(session && !session.closed);
  }

  _execInSession(session, command, { timeoutMs = 20000, signal } = {}) {
    return new Promise((resolve) => {
      if (session.closed) {
        resolve({ success: false, error: 'SSH 终端已关闭' });
        return;
      }
      if (!session.stream || session.stream.writable === false) {
        resolve({ success: false, error: 'SSH 终端当前不可写入' });
        return;
      }
      if (signal && signal.aborted) {
        resolve({ success: false, error: '任务已取消', executedIn: 'terminal' });
        return;
      }
      const started = Date.now();
      const token = crypto.randomBytes(4).toString('hex');
      const { rawCommand, wrapped, startSeq, endSeqPrefix } = buildAgentExecWrapper(command, token);
      let buffer = '';
      let settled = false;
      let timer = null;
      let onAbort = null;
      const flushDisplay = () => {
        const filter = session.displayFilter;
        if (!filter) return;
        const visible = filter.flush();
        if (visible) {
          session.recentOutput = (session.recentOutput + visible).slice(-16000);
          this.emit('sshterm:data', { termId: session.id, data: visible });
        }
      };
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        session.dataListeners.delete(onData);
        session.execCancelers.delete(cancel);
      };
      const finish = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        flushDisplay();
        resolve({ ...result, executedIn: 'terminal', durationMs: Date.now() - started });
      };
      const interrupt = () => {
        try {
          if (session.stream && session.stream.writable !== false) session.stream.write('\x03');
        } catch {}
      };
      const cancel = (message) => {
        interrupt();
        finish({ success: false, exitCode: null, stdout: '', stderr: '', error: message || 'SSH 终端已关闭' });
      };
      const onData = (text) => {
        if (settled) return;
        buffer += text;
        if (buffer.length > 2 * 1024 * 1024) {
          cancel('控制台输出过大，已中止本次命令');
          return;
        }
        const startIdx = buffer.indexOf(startSeq);
        if (startIdx < 0) return;
        const contentStart = startIdx + startSeq.length;
        const endIdx = buffer.indexOf(endSeqPrefix, contentStart);
        if (endIdx < 0) return;
        const belIdx = buffer.indexOf('\x07', endIdx + endSeqPrefix.length);
        if (belIdx < 0) return;
        const codeText = buffer.slice(endIdx + endSeqPrefix.length, belIdx);
        const exitCode = /^\d+$/.test(codeText) ? Number(codeText) : null;
        let stdout = buffer.slice(contentStart, endIdx);
        stdout = stdout.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/, '');
        finish({
          success: exitCode === 0,
          exitCode,
          stdout,
          stderr: '',
          error: exitCode === 0 ? '' : exitCode == null ? '命令已结束但未捕获到退出码' : `命令退出码 ${exitCode}`,
        });
      };
      timer = setTimeout(() => {
        interrupt();
        finish({ success: false, exitCode: null, stdout: '', stderr: '', timedOut: true, error: `控制台命令执行超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）` });
      }, Math.max(100, Number(timeoutMs) || 20000));
      if (signal) {
        onAbort = () => {
          interrupt();
          finish({ success: false, exitCode: null, stdout: '', stderr: '', error: '任务已取消' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      session.dataListeners.add(onData);
      session.execCancelers.add(cancel);
      if (session.displayFilter) {
        session.displayFilter.expectCommand({ echo: wrapped, clean: rawCommand, startSeq });
      }
      try {
        session.stream.write(`${wrapped}\n`);
      } catch (err) {
        finish({ success: false, exitCode: null, stdout: '', stderr: '', error: err && err.message ? err.message : '无法写入 SSH 终端' });
      }
    });
  }

  execInTerminal(termId, command, options = {}) {
    const session = this.sessions.get(String(termId || ''));
    if (!session || session.closed) {
      return Promise.resolve({ success: false, error: 'SSH 终端会话未就绪', terminalUnavailable: true, executedIn: 'terminal' });
    }
    if (session.agentChain && typeof session.agentChain.then === 'function') {
      const run = () => this._execInSession(session, command, options);
      const next = session.agentChain.then(run, run);
      session.agentChain = next.then(
        () => {},
        () => {}
      );
      return next;
    }
    return this._execInSession(session, command, options);
  }

  getClientForConnection(connectionId) {
    const id = String(connectionId || '');
    if (!id) return null;
    for (const session of this.sessions.values()) {
      if (!session.closed && session.connectionId === id && session.client) return session.client;
    }
    return null;
  }

  getRecentOutputByConnection(connectionId) {
    const id = String(connectionId || '');
    if (!id) return '';
    let output = '';
    for (const session of this.sessions.values()) {
      if (!session.closed && session.connectionId === id) output += session.recentOutput || '';
    }
    return output.slice(-16000);
  }

  trustHostKey(hostKey) {
    if (!hostKey || !hostKey.host) throw new Error('无效的主机指纹信息');
    return this.store.setKnownHost(hostKey.host, hostKey.port || 22, hostKey);
  }

  clearHostKey(host, port) {
    return this.store.clearKnownHost(host, port || 22);
  }
}

module.exports = { SshTerminalManager, buildAgentExecWrapper, AGENT_TERMINAL_MAX_WRAPPER_BYTES, ConsoleDisplayFilter, fingerprintOf, parseKeyAlgorithm };
