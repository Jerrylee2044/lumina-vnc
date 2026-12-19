const net = require('net');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function tcpProbe(host, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function extractSshError(stderr) {
  const lines = String(stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const useful = lines.filter((l) => !l.startsWith('Warning: Permanently added') && !l.startsWith('debug'));
  const picked = useful.slice(-3).join('；');
  return picked || 'SSH 连接失败';
}

class SshTunnelManager {
  constructor(emit) {
    this.emit = emit;
    this.tunnels = new Map();
  }

  async open(gateway, targetHost, targetPort) {
    if (!gateway || !gateway.host) throw Object.assign(new Error('SSH 网关地址不能为空'), { friendly: 'SSH 网关地址不能为空' });
    if (!gateway.user) throw Object.assign(new Error('SSH 用户名不能为空'), { friendly: 'SSH 用户名不能为空' });
    if (!targetHost) throw Object.assign(new Error('目标主机不能为空'), { friendly: '目标主机不能为空' });
    const gatewayPort = Number.parseInt(gateway.port, 10) || 22;
    const destPort = Number.parseInt(targetPort, 10) || 5900;

    if (gateway.keyPath) {
      if (!fs.existsSync(gateway.keyPath)) {
        throw Object.assign(new Error(`SSH 私钥文件不存在：${gateway.keyPath}`), {
          friendly: `SSH 私钥文件不存在：${gateway.keyPath}`,
        });
      }
    }

    const localPort = await getFreePort();
    const args = [
      '-N',
      '-T',
      '-L',
      `127.0.0.1:${localPort}:${targetHost}:${destPort}`,
      '-p',
      String(gatewayPort),
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ConnectTimeout=12',
      '-o',
      'BatchMode=yes',
    ];
    if (gateway.keyPath) {
      args.push('-i', gateway.keyPath, '-o', 'IdentitiesOnly=yes');
    }
    args.push(`${gateway.user}@${gateway.host}`);

    const id = crypto.randomUUID();
    let stderr = '';
    let proc;
    try {
      proc = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], env: process.env });
    } catch (err) {
      throw Object.assign(new Error(`无法启动 ssh：${err.message}`), { friendly: `无法启动 ssh：${err.message}` });
    }

    const tunnel = {
      id,
      proc,
      localPort,
      gateway: { host: gateway.host, port: gatewayPort, user: gateway.user },
      target: { host: targetHost, port: destPort },
      exitInfo: null,
    };
    this.tunnels.set(id, tunnel);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 8000) stderr = stderr.slice(-6000);
    });

    let spawnError = null;
    proc.once('error', (err) => {
      spawnError = err;
      tunnel.exitInfo = { error: err.code || err.message };
      if (err.code === 'ENOENT') {
        stderr += '\n未找到 ssh 命令，请先安装 OpenSSH 客户端。';
      }
      this.tunnels.delete(id);
    });

    proc.once('exit', (code, signal) => {
      tunnel.exitInfo = tunnel.exitInfo || { code, signal };
      if (this.tunnels.get(id) === tunnel) {
        this.tunnels.delete(id);
        this.emit('ssh:closed', { tunnelId: id, code, signal, message: extractSshError(stderr) });
      }
    });

    const ready = await new Promise((resolve) => {
      const startedAt = Date.now();
      const deadline = startedAt + 15000;
      const tick = async () => {
        if (spawnError) return resolve({ ok: false, message: extractSshError(stderr) });
        if (proc.exitCode !== null || tunnel.exitInfo) {
          return resolve({ ok: false, message: extractSshError(stderr) });
        }
        if (await tcpProbe('127.0.0.1', localPort, 500)) {
          return resolve({ ok: true });
        }
        if (Date.now() > deadline) {
          return resolve({ ok: false, message: 'SSH 隧道建立超时，请检查网关地址、端口与密钥。' });
        }
        setTimeout(tick, 220);
      };
      tick();
    });

    if (!ready.ok) {
      try {
        proc.kill('SIGTERM');
      } catch {}
      this.tunnels.delete(id);
      const message = `SSH 隧道建立失败：${ready.message}`;
      throw Object.assign(new Error(message), { friendly: message });
    }

    // If the SSH process later dies while in use, let listeners know.
    proc.once('exit', () => {
      // emit already handled above
    });

    return { tunnelId: id, localPort, host: '127.0.0.1', port: localPort };
  }

  close(tunnelId) {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) return { closed: false };
    this.tunnels.delete(tunnelId);
    try {
      tunnel.proc.kill('SIGTERM');
    } catch {}
    return { closed: true };
  }

  closeAll() {
    for (const tunnel of this.tunnels.values()) {
      try {
        tunnel.proc.kill('SIGTERM');
      } catch {}
    }
    this.tunnels.clear();
  }
}

module.exports = { SshTunnelManager };
