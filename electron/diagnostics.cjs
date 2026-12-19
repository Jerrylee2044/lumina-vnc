const net = require('net');
const bridge = require('./vencrypt-bridge.cjs');

const SECURITY_NAMES = {
  0: '无效类型',
  1: '无认证（None）',
  2: 'VNC 密码认证',
  5: 'RA2',
  6: 'RA2ne',
  16: 'Tight 认证',
  18: 'TLS',
  19: 'VeNCrypt',
  20: 'SASL',
  21: 'Apple Remote Desktop',
  22: 'UltraVNC',
  23: 'TLSVnc',
  24: 'TLSPlain',
  30: 'Apple Remote Desktop',
  35: 'MS Logon II',
  129: 'RealVNC',
};

function friendlyProbeError(err, host, port) {
  const code = (err && err.code) || '';
  switch (code) {
    case 'ECONNREFUSED':
      return `目标主机拒绝连接（${host}:${port}），请确认 VNC 服务已启动。`;
    case 'ETIMEDOUT':
    case 'TIMEOUT':
      return `连接超时，请检查地址与网络。`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `无法解析主机名 “${host}”。`;
    case 'EHOSTUNREACH':
      return `无法到达主机 ${host}。`;
    case 'ECONNRESET':
      return '连接被远程主机重置。';
    default:
      return (err && err.message) || '连接失败';
  }
}

async function probeX509({ host, port, timeoutMs = 8000, caCertPath }) {
  const targetHost = String(host || '').trim();
  const targetPort = Number.parseInt(port, 10);
  if (!targetHost || !Number.isFinite(targetPort) || targetPort < 1 || targetPort > 65535) {
    return { ok: false, message: '主机地址或端口无效' };
  }
  if (!caCertPath) {
    return { ok: false, message: 'X509Plain 模式需要指定 CA 证书文件（PEM）' };
  }
  const startedAt = Date.now();
  const socket = net.createConnection({ host: targetHost, port: targetPort });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Object.assign(new Error('连接超时'), { code: 'ETIMEDOUT' })), Math.min(10000, Math.max(1500, timeoutMs)));
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.setNoDelay(true);
        resolve();
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  } catch (err) {
    socket.destroy();
    return { ok: false, code: err.code || 'NETWORK', message: friendlyProbeError(err, targetHost, targetPort) };
  }
  const tcpMs = Date.now() - startedAt;
  const reader = new bridge.StreamReader(socket);
  let upstream = null;
  try {
    upstream = await bridge.prepareUpstream(socket, reader, {
      caCertPath,
      serverName: targetHost,
      timeoutMs: Math.min(20000, Math.max(3000, timeoutMs)),
    });
    const result = {
      ok: true,
      rfb: true,
      version: upstream.version,
      tcpMs,
      elapsedMs: Date.now() - startedAt,
      securityTypes: [{ id: 19, name: 'VeNCrypt · X509Plain' }],
      authRequired: true,
      tls: upstream.tlsInfo,
      message: 'TLS 证书校验通过，X509Plain 可用',
    };
    upstream.tlsSocket.destroy();
    return result;
  } catch (err) {
    try {
      upstream?.tlsSocket?.destroy();
    } catch {}
    socket.destroy();
    return {
      ok: false,
      rfb: true,
      tcpMs,
      elapsedMs: Date.now() - startedAt,
      message: err && (err.friendly || err.message) ? err.friendly || err.message : 'X509Plain 探测失败',
    };
  }
}

function probe(options = {}) {
  if (options.securityMode === 'x509plain') return probeX509(options);
  const { host, port, timeoutMs = 6000 } = options;
  return new Promise((resolve) => {
    const targetHost = String(host || '').trim();
    const targetPort = Number.parseInt(port, 10);
    if (!targetHost || !Number.isFinite(targetPort) || targetPort < 1 || targetPort > 65535) {
      resolve({ ok: false, message: '主机地址或端口无效' });
      return;
    }

    const startedAt = Date.now();
    let connectedAt = null;
    let settled = false;
    let buffer = Buffer.alloc(0);
    let stage = 'banner';
    let version = null;
    const socket = net.createConnection({ host: targetHost, port: targetPort });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners('data');
      try {
        socket.destroy();
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        code: 'TIMEOUT',
        message: connectedAt ? 'VNC 服务未在限定时间内返回握手信息' : friendlyProbeError({ code: 'TIMEOUT' }, targetHost, targetPort),
      });
    }, Math.min(20000, Math.max(1500, timeoutMs)));

    socket.once('connect', () => {
      connectedAt = Date.now();
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        if (stage === 'banner') {
          const nl = buffer.indexOf(0x0a);
          if (nl < 0) return;
          const banner = buffer.subarray(0, nl + 1).toString('ascii');
          buffer = buffer.subarray(nl + 1);
          const match = /^RFB\s+(\d{3})\.(\d{3})\n$/.exec(banner);
          if (!match) {
            finish({
              ok: true,
              rfb: false,
              tcpMs: connectedAt - startedAt,
              elapsedMs: Date.now() - startedAt,
              banner: banner.trim(),
              message: '端口可以连接，但对方不是 RFB/VNC 服务。',
            });
            return;
          }
          const serverMajor = Number(match[1]);
          const serverMinor = Number(match[2]);
          version = { major: serverMajor, minor: serverMinor, text: `${serverMajor}.${String(serverMinor).padStart(3, '0')}` };
          const minor = serverMajor === 3 ? Math.min(8, serverMinor) : 8;
          socket.write(`RFB 003.00${minor}\n`);
          stage = minor >= 7 ? 'security-list' : 'security-33';
          buffer = Buffer.alloc(0);
          return;
        }

        if (stage === 'security-list') {
          if (buffer.length < 1) return;
          const count = buffer[0];
          if (count === 0) {
            if (buffer.length < 5) return;
            const len = buffer.readUInt32BE(1);
            if (buffer.length < 5 + len) return;
            const reason = buffer.subarray(5, 5 + len).toString('utf8');
            finish({
              ok: true,
              rfb: true,
              version,
              tcpMs: connectedAt - startedAt,
              elapsedMs: Date.now() - startedAt,
              securityTypes: [],
              message: `服务拒绝了连接：${reason || '未知原因'}`,
            });
            return;
          }
          if (buffer.length < 1 + count) return;
          const types = [];
          for (let i = 0; i < count; i += 1) {
            const id = buffer[1 + i];
            types.push({ id, name: SECURITY_NAMES[id] || `类型 ${id}` });
          }
          finish({
            ok: true,
            rfb: true,
            version,
            tcpMs: connectedAt - startedAt,
            elapsedMs: Date.now() - startedAt,
            securityTypes: types,
            authRequired: !types.some((t) => t.id === 1),
          });
          return;
        }

        if (stage === 'security-33') {
          if (buffer.length < 4) return;
          if (buffer.length < 8) return;
          const id = buffer.readUInt32BE(0);
          if (id === 0) {
            const len = buffer.readUInt32BE(4);
            if (buffer.length < 8 + len) return;
            const reason = buffer.subarray(8, 8 + len).toString('utf8');
            finish({
              ok: true,
              rfb: true,
              version,
              tcpMs: connectedAt - startedAt,
              elapsedMs: Date.now() - startedAt,
              securityTypes: [],
              message: `服务拒绝了连接：${reason || '未知原因'}`,
            });
            return;
          }
          finish({
            ok: true,
            rfb: true,
            version,
            tcpMs: connectedAt - startedAt,
            elapsedMs: Date.now() - startedAt,
            securityTypes: [{ id, name: SECURITY_NAMES[id] || `类型 ${id}` }],
            authRequired: id !== 1,
          });
        }
      } catch (err) {
        finish({ ok: false, message: `解析握手数据失败：${err.message}` });
      }
    });

    socket.once('error', (err) => {
      finish({ ok: false, code: err.code || 'NETWORK', message: friendlyProbeError(err, targetHost, targetPort) });
    });

    socket.once('close', () => {
      if (settled) return;
      if (stage === 'banner') {
        finish({
          ok: connectedAt !== null,
          rfb: false,
          tcpMs: connectedAt ? connectedAt - startedAt : undefined,
          message: connectedAt ? '服务在发送 VNC 握手信息前关闭了连接。' : '连接已关闭。',
        });
      } else {
        finish({
          ok: true,
          rfb: true,
          version,
          tcpMs: connectedAt ? connectedAt - startedAt : undefined,
          elapsedMs: Date.now() - startedAt,
          securityTypes: [],
          message: '服务在完成安全协商前关闭了连接。',
        });
      }
    });
  });
}

module.exports = { probe, SECURITY_NAMES };
