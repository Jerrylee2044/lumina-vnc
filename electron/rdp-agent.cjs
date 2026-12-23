const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');

function agentRootDir() {
  if (process.env.LUMINA_AGENT_RDP_DIR) return path.resolve(process.env.LUMINA_AGENT_RDP_DIR);
  if (app && app.isPackaged && process.resourcesPath) {
    return path.join(process.resourcesPath, 'agent-rdp');
  }
  return path.join(__dirname, '..', 'vendor', 'agent-rdp', 'win32-x64');
}

function agentBinaryPath() {
  if (process.env.LUMINA_AGENT_RDP_BIN) return path.resolve(process.env.LUMINA_AGENT_RDP_BIN);
  const exeName = process.platform === 'win32' ? 'agent-rdp.exe' : 'agent-rdp';
  return path.join(agentRootDir(), 'bin', exeName);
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
        reject(new Error('RDP 渲染服务未启动'));
        return;
      }
      const socket = net.connect(port, '127.0.0.1');
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (Date.now() >= deadline) reject(new Error('RDP 渲染服务启动超时'));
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

function friendlyAgentError(code, message) {
  const text = String(message || '');
  const lower = `${code || ''} ${text}`.toLowerCase();
  if (/authentication|logon|credential|password|access denied|invalid user|auth_failed/.test(lower)) {
    return 'RDP 认证失败：请检查 Windows 用户名、密码与域名设置。';
  }
  if (/dns|resolve|host not found/.test(lower)) {
    return '无法解析 RDP 主机名，请检查主机地址与网络。';
  }
  if (/refused|unreachable|connection_failed|tcp|timeout|timed out/.test(lower)) {
    return '无法连接 RDP 服务：请检查主机地址、端口（默认 3389）以及 Windows 是否已启用远程桌面。';
  }
  if (/tls|certificate|cert/.test(lower)) {
    return `RDP TLS 连接失败：${text || '证书校验失败'}`;
  }
  return `RDP 连接失败：${text || '未知错误'}`;
}

function runAgentCommand(binary, args, { timeoutMs = 12000, stdin } = {}) {
  return new Promise((resolve) => {
    if (!fs.existsSync(binary)) {
      resolve({ ok: false, stdout: '', stderr: '', code: -1, error: new Error(`RDP 引擎缺失：找不到 ${binary}`) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let exitGraceTimer = null;
    const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const releaseStreams = () => {
      try {
        child.stdin?.end?.();
      } catch {}
      try {
        child.stdout?.destroy();
      } catch {}
      try {
        child.stderr?.destroy();
      } catch {}
      try {
        child.unref?.();
      } catch {}
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (exitGraceTimer) clearTimeout(exitGraceTimer);
      resolve(result);
      releaseStreams();
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({ ok: false, stdout, stderr, code: null, timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (err) => {
      finish({ ok: false, stdout, stderr, code: -1, error: err });
    });
    // On Windows the CLI starts a detached daemon that may inherit the stdout/stderr
    // pipe handles, so 'close' can stay pending for the lifetime of the RDP session.
    // 'exit' fires as soon as the CLI itself ends; give buffered output a brief drain.
    child.once('exit', (code) => {
      if (settled) return;
      exitGraceTimer = setTimeout(() => {
        finish({ ok: code === 0, stdout, stderr, code });
      }, 150);
    });
    child.once('close', (code) => {
      finish({ ok: code === 0, stdout, stderr, code });
    });
    try {
      if (stdin != null) child.stdin.write(String(stdin));
      child.stdin.end();
    } catch {}
  });
}

function parseJsonLines(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {}
  }
  return null;
}

class AgentRdpManager {
  constructor(emit) {
    this.emit = emit;
    this.sessions = new Map();
  }

  async open(options = {}) {
    const binary = agentBinaryPath();
    if (!fs.existsSync(binary)) {
      throw new Error(
        process.platform === 'win32'
          ? `Windows RDP 引擎缺失：找不到 ${binary}，请重新安装 Lumina VNC。`
          : `RDP 引擎缺失：找不到 ${binary}`
      );
    }
    const host = String(options.host || '').trim();
    const port = Number.parseInt(options.port, 10) || 3389;
    const username = String(options.username || '').trim();
    const password = String(options.password || '');
    if (!host) throw new Error('RDP 主机地址不能为空');
    if (!username) throw new Error('RDP 连接需要填写 Windows 用户名');

    const width = Math.min(3840, Math.max(800, Number.parseInt(options.width, 10) || 1280));
    const height = Math.min(2160, Math.max(600, Number.parseInt(options.height, 10) || 800));
    const id = crypto.randomUUID();
    const sessionName = `lumina-${id.slice(0, 18)}`;

    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const wsPort = await findFreePort();
      const args = [
        '--session',
        sessionName,
        '--stream-port',
        String(wsPort),
        '--json',
        'connect',
        '--host',
        host,
        '--port',
        String(port),
        '-u',
        username,
        '--password-stdin',
        '--width',
        String(width),
        '--height',
        String(height),
      ];
      if (options.domain) args.push('-d', String(options.domain));
      if (options.enableAutomation) args.push('--enable-win-automation');
      const result = await runAgentCommand(binary, args, { timeoutMs: 32000, stdin: password });
      const parsed = parseJsonLines(result.stdout);
      if (result.error) throw new Error(`RDP 引擎启动失败：${result.error.message || '无法执行 agent-rdp'}`);
      if (!result.ok || !parsed || parsed.success === false) {
        const errInfo = parsed && parsed.error ? parsed.error : {};
        const message = friendlyAgentError(errInfo.code, errInfo.message || result.stderr || (result.timedOut ? '连接超时' : ''));
        lastError = new Error(message);
        if (/引擎缺失|启动失败/.test(message)) throw lastError;
        continue;
      }
      try {
        await waitForPort(wsPort, 6000, () => true);
      } catch (err) {
        lastError = new Error('RDP 渲染服务启动超时，请重试');
        continue;
      }
      const session = {
        id,
        sessionName,
        binary,
        wsPort,
        wsUrl: `ws://127.0.0.1:${wsPort}`,
        connectionId: options.connectionId || null,
        target: { host, port },
        viewport: {
          width: Number(parsed.data && parsed.data.width) || width,
          height: Number(parsed.data && parsed.data.height) || height,
        },
        closed: false,
      };
      this.sessions.set(id, session);
      return {
        engine: 'agent',
        rdpId: id,
        wsUrl: session.wsUrl,
        target: session.target,
        viewport: session.viewport,
      };
    }
    throw lastError || new Error('RDP 连接失败');
  }

  close(rdpId) {
    const id = String(rdpId || '');
    const session = this.sessions.get(id);
    if (!session) return { closed: false };
    session.closed = true;
    this.sessions.delete(id);
    this._disconnectSession(session);
    this.emit('rdp:closed', { rdpId: id, reason: 'local-close' });
    return { closed: true };
  }

  _disconnectSession(session) {
    const binary = session.binary;
    if (!binary || !fs.existsSync(binary)) return;
    runAgentCommand(binary, ['--session', session.sessionName, '--json', 'disconnect'], { timeoutMs: 6000 }).catch(() => {});
  }

  getSessionByConnection(connectionId) {
    const id = String(connectionId || '');
    if (!id) return null;
    let found = null;
    for (const session of this.sessions.values()) {
      if (!session.closed && session.connectionId === id) found = session;
    }
    if (!found) return null;
    return { id: found.id, sessionName: found.sessionName, connectionId: found.connectionId, closed: found.closed };
  }

  async runSessionCommand(rdpId, args = []) {
    const session = this.sessions.get(String(rdpId || ''));
    if (!session) return { success: false, error: 'RDP 会话不存在或已关闭' };
    const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
    if (!list.length) return { success: false, error: '缺少 agent-rdp 命令参数' };
    const binary = session.binary;
    if (!binary || !fs.existsSync(binary)) return { success: false, error: 'RDP 引擎缺失' };
    const result = await runAgentCommand(binary, ['--session', session.sessionName, '--json', ...list], { timeoutMs: 15000 });
    const parsed = parseJsonLines(result.stdout);
    if (parsed && parsed.success === false) {
      return { success: false, error: (parsed.error && parsed.error.message) || result.stderr || 'RDP 命令执行失败', code: parsed.error && parsed.error.code };
    }
    if (!result.ok && !parsed) {
      return { success: false, error: result.timedOut ? 'RDP 命令执行超时' : result.stderr || 'RDP 命令执行失败' };
    }
    return { success: true, data: parsed ? parsed.data : result.stdout.trim() };
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      try {
        session.closed = true;
        this._disconnectSession(session);
      } catch {}
    }
    this.sessions.clear();
  }
}

module.exports = { AgentRdpManager, agentBinaryPath, agentRootDir };
