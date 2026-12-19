const net = require('net');
const crypto = require('crypto');
const { Client } = require('ssh2');

function friendlySshError(err, host, port) {
  const message = String((err && err.message) || err || '');
  const code = err && err.code;
  if (/All configured authentication methods failed/i.test(message)) {
    return 'SSH 认证失败：用户名或密码错误，或服务器未允许密码登录。';
  }
  if (/Timed out while waiting for handshake/i.test(message) || code === 'ETIMEDOUT') {
    return `SSH 连接 ${host}:${port} 超时，请检查地址、端口或网络。`;
  }
  if (code === 'ECONNREFUSED' || /ECONNREFUSED/.test(message)) {
    return `SSH 连接被拒绝（${host}:${port}），请确认 SSH 服务已启动且端口正确。`;
  }
  if (code === 'ENOTFOUND' || /ENOTFOUND|getaddrinfo/i.test(message)) {
    return `无法解析 SSH 主机名 “${host}”。`;
  }
  if (/Handshake failed|no matching/i.test(message)) {
    return `SSH 握手失败：${message}`;
  }
  if (/Remote host denied|administratively prohibited/i.test(message)) {
    return 'SSH 服务器拒绝了端口转发请求（AllowTcpForwarding 可能被禁用）。';
  }
  return `SSH 连接失败：${message || '未知错误'}`;
}

class SshForwardManager {
  constructor(emit) {
    this.emit = emit;
    this.forwards = new Map();
  }

  async open({ host, port = 22, username, password, targetHost = '127.0.0.1', targetPort, timeoutMs = 15000 }) {
    const sshHost = String(host || '').trim();
    const sshPort = Number.parseInt(port, 10) || 22;
    const user = String(username || '').trim();
    const pass = String(password || '');
    const destHost = String(targetHost || '127.0.0.1').trim();
    const destPort = Number.parseInt(targetPort, 10);
    if (!sshHost) throw new Error('SSH 主机地址不能为空');
    if (!user) throw new Error('SSH 用户名不能为空');
    if (!pass) throw new Error('SSH 密码为空，请在连接编辑器中重新填写 SSH 密码');
    if (!Number.isFinite(destPort) || destPort < 1 || destPort > 65535) throw new Error('目标 VNC 端口无效');

    const readyTimeout = Math.min(60000, Math.max(3000, Number(timeoutMs) || 15000));
    const client = new Client();

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          try {
            client.end();
          } catch {}
          reject(err);
        } else {
          resolve();
        }
      };
      const timer = setTimeout(() => {
        finish(Object.assign(new Error('SSH 连接超时'), { code: 'ETIMEDOUT' }));
      }, readyTimeout + 4000);

      client.once('ready', () => finish(null));
      client.once('error', (err) => {
        const error = new Error(friendlySshError(err, sshHost, sshPort));
        error.friendly = error.message;
        error.code = err && err.code;
        finish(error);
      });
      client.once('close', () => {
        if (!settled) {
          finish(Object.assign(new Error('SSH 连接在就绪前被关闭'), { code: 'ECONNRESET' }));
        }
      });
      client.once('keyboard-interactive', (_name, _instructions, _lang, prompts, finishPrompt) => {
        // Only password auth is supported; answer prompts with the same password.
        finishPrompt(prompts.map(() => pass));
      });

      try {
        client.connect({
          host: sshHost,
          port: sshPort,
          username: user,
          password: pass,
          readyTimeout,
          keepaliveInterval: 15000,
          keepaliveCountMax: 3,
          tryKeyboard: true,
        });
      } catch (err) {
        finish(err);
      }
    });

    const id = crypto.randomUUID();
    const forward = {
      id,
      client,
      server: null,
      localPort: 0,
      sockets: new Set(),
      closed: false,
      label: `${user}@${sshHost}:${sshPort} → ${destHost}:${destPort}`,
      finalize: null,
    };

    const finalize = (reason, message) => {
      if (forward.closed) return;
      forward.closed = true;
      this.forwards.delete(id);
      for (const socket of forward.sockets) {
        try {
          socket.destroy();
        } catch {}
      }
      forward.sockets.clear();
      try {
        forward.server?.close();
      } catch {}
      try {
        client.end();
      } catch {}
      this.emit('ssh:closed', { tunnelId: id, code: null, message: message || '' });
    };
    forward.finalize = finalize;

    const server = net.createServer((socket) => {
      if (forward.closed) {
        socket.destroy();
        return;
      }
      socket.setNoDelay(true);
      forward.sockets.add(socket);
      socket.once('close', () => forward.sockets.delete(socket));
      socket.on('error', () => {});
      client.forwardOut('127.0.0.1', 0, destHost, destPort, (err, stream) => {
        if (err) {
          socket.destroy();
          return;
        }
        if (forward.closed) {
          try {
            stream.close();
          } catch {}
          socket.destroy();
          return;
        }
        stream.on('error', () => {
          try {
            socket.destroy();
          } catch {}
        });
        socket.on('close', () => {
          try {
            stream.close();
          } catch {}
        });
        stream.pipe(socket);
        socket.pipe(stream);
      });
    });
    forward.server = server;

    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
    } catch (err) {
      finalize('listen-failed', `本地转发端口创建失败：${err.message}`);
      throw new Error(`本地 SSH 转发端口创建失败：${err.message}`);
    }

    forward.localPort = server.address().port;
    this.forwards.set(id, forward);

    client.on('error', (err) => {
      if (!forward.closed) {
        console.error('[ssh-forward] client error:', err.message);
      }
    });
    client.on('close', () => {
      if (!forward.closed) finalize('ssh-closed', 'SSH 连接已断开');
    });
    client.on('end', () => {
      if (!forward.closed) finalize('ssh-closed', 'SSH 连接已断开');
    });

    return {
      forwardId: id,
      localPort: forward.localPort,
      host: '127.0.0.1',
      target: { host: destHost, port: destPort },
    };
  }

  close(forwardId) {
    const forward = this.forwards.get(forwardId);
    if (!forward) return { closed: false };
    forward.finalize('local-close', '');
    return { closed: true };
  }

  closeAll() {
    for (const forward of [...this.forwards.values()]) {
      try {
        forward.finalize('app-quit', '');
      } catch {}
    }
  }
}

module.exports = { SshForwardManager, friendlySshError };
