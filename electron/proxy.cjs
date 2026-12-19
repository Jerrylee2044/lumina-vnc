const net = require('net');
const crypto = require('crypto');
const { WebSocketServer, WebSocket, createWebSocketStream } = require('ws');
const bridge = require('./vencrypt-bridge.cjs');

const HIGH_WATER = 2 * 1024 * 1024;
const LOW_WATER = 512 * 1024;

function friendlyNetError(err, host, port) {
  const code = (err && err.code) || '';
  switch (code) {
    case 'ECONNREFUSED':
      return `无法连接到 ${host}:${port}：目标主机拒绝连接，请确认 VNC 服务已启动且端口正确。`;
    case 'ETIMEDOUT':
    case 'TIMEOUT':
      return `连接 ${host}:${port} 超时，请检查网络、防火墙或主机地址。`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `无法解析主机名 “${host}”，请检查地址是否正确。`;
    case 'EHOSTUNREACH':
      return `无法到达主机 ${host}，请检查网络连接。`;
    case 'ENETUNREACH':
      return '当前网络不可达，请检查网络连接。';
    case 'ECONNRESET':
      return '连接被远程主机重置。';
    case 'EPIPE':
      return '与远程主机的连接已中断。';
    default:
      return `连接 ${host}:${port} 失败：${(err && err.message) || '未知错误'}`;
  }
}

function connectTcp(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(Object.assign(new Error('连接超时'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);

    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30000);
      resolve(socket);
    });
    socket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

class ProxyManager {
  constructor(emit) {
    this.emit = emit;
    this.proxies = new Map();
  }

  _startStats(proxy) {
    if (proxy.timer) return;
    proxy.timer = setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(1, now - proxy.stats.prevAt);
      const rxRate = Math.max(0, Math.round(((proxy.stats.totalRx - proxy.stats.prevRx) * 1000) / elapsed));
      const txRate = Math.max(0, Math.round(((proxy.stats.totalTx - proxy.stats.prevTx) * 1000) / elapsed));
      proxy.stats.prevAt = now;
      proxy.stats.prevRx = proxy.stats.totalRx;
      proxy.stats.prevTx = proxy.stats.totalTx;
      if (proxy.finalized) return;
      this.emit('proxy:stats', {
        proxyId: proxy.id,
        rxRate,
        txRate,
        totalRx: proxy.stats.totalRx,
        totalTx: proxy.stats.totalTx,
        elapsedMs: now - proxy.stats.startedAt,
      });
    }, 1000);
  }

  async open({ host, port, timeoutMs = 10000, label, security }) {
    const targetHost = String(host || '').trim();
    const targetPort = Number.parseInt(port, 10);
    if (!targetHost) throw Object.assign(new Error('主机地址不能为空'), { friendly: '主机地址不能为空' });
    if (!Number.isFinite(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw Object.assign(new Error('端口无效'), { friendly: '端口必须在 1–65535 之间' });
    }
    const timeout = Math.min(60000, Math.max(1000, Number(timeoutMs) || 10000));
    const sec = security && security.mode === 'x509plain'
      ? {
          mode: 'x509plain',
          caCertPath: String(security.caCertPath || '').trim(),
          serverName: String(security.serverName || '').trim(),
        }
      : { mode: 'auto' };

    let tcp;
    try {
      tcp = await connectTcp(targetHost, targetPort, timeout);
    } catch (err) {
      const error = new Error(friendlyNetError(err, targetHost, targetPort));
      error.friendly = error.message;
      error.code = err.code || 'NETWORK';
      throw error;
    }

    const id = crypto.randomUUID();
    const token = crypto.randomBytes(18).toString('hex');
    const wss = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      perMessageDeflate: false,
      maxPayload: 64 * 1024 * 1024,
    });

    try {
      await new Promise((resolve, reject) => {
        wss.once('listening', resolve);
        wss.once('error', reject);
      });
    } catch (err) {
      tcp.destroy();
      wss.close();
      throw Object.assign(new Error(`本地代理启动失败：${err.message}`), { friendly: `本地代理启动失败：${err.message}` });
    }

    const wsPort = wss.address().port;
    const proxy = {
      id,
      token,
      host: targetHost,
      port: targetPort,
      label: label || `${targetHost}:${targetPort}`,
      tcp,
      wss,
      ws: null,
      security: sec,
      tlsInfo: null,
      stats: {
        startedAt: Date.now(),
        totalRx: 0,
        totalTx: 0,
        prevRx: 0,
        prevTx: 0,
        prevAt: Date.now(),
      },
      timer: null,
      stateTimer: null,
      finalized: false,
      bridgeSocket: null,
      finalize: null,
    };

    const finalize = (reason, extra = {}) => {
      if (proxy.finalized) return;
      proxy.finalized = true;
      if (extra.keepBridgeOpen) {
        // handled by caller
      }
      if (proxy.timer) clearInterval(proxy.timer);
      if (proxy.stateTimer) clearTimeout(proxy.stateTimer);
      this.proxies.delete(id);
      try {
        tcp.destroy();
      } catch {}
      if (proxy.bridgeSocket) {
        try {
          proxy.bridgeSocket.destroy();
        } catch {}
      }
      // Notify the renderer before closing the WebSocket so fatal conditions
      // (TLS/auth failures) can suppress noVNC's automatic reconnect race.
      this.emit('proxy:closed', {
        proxyId: id,
        reason,
        message: extra.message || '',
        stats: {
          totalRx: proxy.stats.totalRx,
          totalTx: proxy.stats.totalTx,
          elapsedMs: Date.now() - proxy.stats.startedAt,
        },
      });
      if (proxy.ws) {
        try {
          proxy.ws.terminate();
        } catch {}
      }
      try {
        wss.close();
      } catch {}
    };
    proxy.finalize = finalize;
    this.proxies.set(id, proxy);

    // Clean up if the renderer never connects to the local websocket.
    proxy.stateTimer = setTimeout(() => {
      if (!proxy.ws) finalize('timeout', { message: 'noVNC 未能在限定时间内接入本地代理' });
    }, 20000);

    wss.on('connection', (ws, req) => {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      } catch {}
      if (pathname !== `/ws/${token}`) {
        ws.close(1008, 'invalid token');
        return;
      }
      if (proxy.ws && proxy.ws.readyState === WebSocket.OPEN) {
        try {
          proxy.ws.close(4001, 'replaced');
        } catch {}
      }
      if (proxy.stateTimer) {
        clearTimeout(proxy.stateTimer);
        proxy.stateTimer = null;
      }
      proxy.ws = ws;
      ws.on('error', () => {});

      if (proxy.security.mode === 'x509plain') {
        this._runX509Bridge(proxy, ws, tcp, finalize, timeout).catch((err) => {
          if (!proxy.finalized) finalize('security-error', { message: err.friendly || err.message || '安全连接失败' });
        });
        return;
      }

      const closeBoth = (reason, message) => {
        if (proxy.finalized) return;
        finalize(reason, { message });
      };

      const onTcpData = (chunk) => {
        proxy.stats.totalRx += chunk.length;
        if (ws.readyState !== WebSocket.OPEN) return;
        ws.send(chunk, (err) => {
          if (err) return;
          if (ws.readyState === WebSocket.OPEN && tcp.isPaused() && ws.bufferedAmount < LOW_WATER) {
            tcp.resume();
          }
        });
        if (ws.bufferedAmount > HIGH_WATER && !tcp.isPaused()) {
          tcp.pause();
        }
      };

      tcp.on('data', onTcpData);
      tcp.once('error', (err) => {
        closeBoth('tcp-error', friendlyNetError(err, targetHost, targetPort));
      });
      tcp.once('close', () => {
        if (proxy.finalized) return;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close(1011, 'remote closed');
          } catch {}
        }
        closeBoth('remote-closed', '远程主机关闭了连接');
      });

      ws.on('message', (data) => {
        if (!Buffer.isBuffer(data)) data = Buffer.from(data);
        proxy.stats.totalTx += data.length;
        if (!tcp.destroyed) {
          const ok = tcp.write(data);
          if (!ok && typeof ws.pause === 'function') {
            ws.pause();
            tcp.once('drain', () => {
              if (typeof ws.resume === 'function' && ws.readyState === WebSocket.OPEN) ws.resume();
            });
          }
        }
      });

      ws.on('error', () => {
        closeBoth('ws-error', '本地 WebSocket 代理发生错误');
      });
      ws.on('close', () => {
        if (proxy.ws === ws) proxy.ws = null;
        if (!proxy.finalized) closeBoth('ws-closed', '');
      });

      this._startStats(proxy);
    });

    wss.on('error', (err) => {
      if (!proxy.finalized && !proxy.ws) {
        finalize('ws-server-error', { message: `本地代理错误：${err.message}` });
      }
    });

    return {
      proxyId: id,
      wsUrl: `ws://127.0.0.1:${wsPort}/ws/${token}`,
      target: { host: targetHost, port: targetPort },
      securityMode: sec.mode,
    };
  }

  async _runX509Bridge(proxy, ws, tcp, finalize, timeoutMs) {
    if (!proxy.security.caCertPath) {
      finalize('security-error', { message: 'X509Plain 模式需要指定 CA 证书文件（PEM）。' });
      return;
    }

    const clientStream = createWebSocketStream(ws, { binary: true });
    const rawReader = new bridge.StreamReader(tcp);
    let tlsSocket = null;
    let finished = false;

    clientStream.on('error', () => {});
    ws.on('error', () => {});
    ws.on('close', () => {
      if (!proxy.finalized) finalize('ws-closed', {});
    });

    try {
      const upstream = await bridge.prepareUpstream(tcp, rawReader, {
        caCertPath: proxy.security.caCertPath,
        serverName: proxy.security.serverName || proxy.host,
        timeoutMs: Math.min(20000, Math.max(6000, timeoutMs)),
      });
      tlsSocket = upstream.tlsSocket;
      proxy.bridgeSocket = tlsSocket;
      proxy.tlsInfo = upstream.tlsInfo;
      this.emit('proxy:tls', { proxyId: proxy.id, ...upstream.tlsInfo });
      if (proxy.finalized) {
        tlsSocket.destroy();
        return;
      }

      await bridge.runAuthRelay({
        clientStream,
        upstreamSocket: tlsSocket,
        upstreamReader: upstream.tlsReader,
        timeoutMs: 15000,
      });
      if (proxy.finalized) {
        tlsSocket.destroy();
        return;
      }

      bridge.attachPipes({
        proxy,
        clientStream,
        upstreamSocket: tlsSocket,
        stats: proxy.stats,
      });
      this._startStats(proxy);
      finished = true;

      tlsSocket.once('close', () => {
        if (!proxy.finalized) finalize('remote-closed', { message: '远程主机关闭了连接' });
      });
      tlsSocket.on('error', () => {
        if (!proxy.finalized) finalize('tcp-error', { message: '与远程主机的 TLS 连接已中断' });
      });
      clientStream.once('close', () => {
        if (!proxy.finalized) finalize('ws-closed', {});
      });
    } catch (err) {
      const message = (err && (err.friendly || err.message)) || '安全连接失败';
      if (!finished && err && err.code === 'AUTH') {
        // Give noVNC a moment to read the SecurityResult failure + reason.
        try {
          clientStream.end();
        } catch {}
        setTimeout(() => {
          if (!proxy.finalized) finalize('auth-failed', { message });
        }, 220);
        return;
      }
      try {
        tlsSocket?.destroy();
      } catch {}
      try {
        clientStream.destroy();
      } catch {}
      if (!proxy.finalized) {
        finalize(err && err.code === 'CLOSED' ? 'ws-closed' : 'security-error', { message });
      }
    }
  }

  close(proxyId) {
    const proxy = this.proxies.get(proxyId);
    if (!proxy) return { closed: false };
    proxy.finalize('local-close', {});
    return { closed: true };
  }

  closeAll() {
    for (const proxy of [...this.proxies.values()]) {
      try {
        proxy.finalize('app-quit', {});
      } catch {}
    }
  }
}

module.exports = { ProxyManager, friendlyNetError };
