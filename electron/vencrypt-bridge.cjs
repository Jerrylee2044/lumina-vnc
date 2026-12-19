const fs = require('fs');
const tls = require('tls');
const crypto = require('crypto');
const { Transform } = require('stream');

class BridgeError extends Error {
  constructor(message, code = 'PROTOCOL') {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.friendly = message;
  }
}

class StreamReader {
  constructor(stream) {
    this.stream = stream;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.error = null;
    this.waiter = null;
    this._onData = (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
      this._wake();
    };
    this._onClose = () => {
      this.closed = true;
      this._wake();
    };
    this._onError = (err) => {
      this.error = err;
      this._wake();
    };
    stream.on('data', this._onData);
    stream.once('close', this._onClose);
    stream.once('error', this._onError);
  }

  _wake() {
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) waiter();
  }

  _waitMore(deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return Promise.reject(new Error('timeout'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(new Error('timeout'));
        }
      }, remaining);
      this.waiter = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async read(n, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (this.buf.length < n) {
      if (this.error) throw this.error;
      if (this.closed) throw new BridgeError('远程主机关闭了连接', 'CLOSED');
      try {
        await this._waitMore(deadline);
      } catch {
        throw new BridgeError('等待远程主机响应超时', 'TIMEOUT');
      }
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async readLine(timeoutMs = 12000, maxLen = 256) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const nl = this.buf.indexOf(0x0a);
      if (nl >= 0) {
        const line = this.buf.subarray(0, nl + 1);
        this.buf = this.buf.subarray(nl + 1);
        return line.toString('ascii');
      }
      if (this.buf.length > maxLen) throw new BridgeError('远程主机返回了无效的握手数据', 'PROTOCOL');
      if (this.error) throw this.error;
      if (this.closed) throw new BridgeError('远程主机关闭了连接', 'CLOSED');
      try {
        await this._waitMore(deadline);
      } catch {
        throw new BridgeError('等待远程主机响应超时', 'TIMEOUT');
      }
    }
  }

  detach() {
    this.stream.off('data', this._onData);
    this.stream.off('close', this._onClose);
    this.stream.off('error', this._onError);
    const rest = this.buf;
    this.buf = Buffer.alloc(0);
    return rest;
  }
}

function friendlyTlsError(err) {
  const code = err && err.code;
  switch (code) {
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'CERT_UNTRUSTED':
      return 'TLS 证书校验失败：服务器证书不在指定的 CA 信任链中，请检查 CA 证书文件。';
    case 'CERT_HAS_EXPIRED':
      return 'TLS 证书校验失败：服务器证书已过期。';
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
      return 'TLS 握手失败：服务器返回了非 TLS 数据（安全子类型可能不匹配）。';
    default:
      return `TLS 握手失败：${(err && err.message) || '未知错误'}`;
  }
}

function parseSubtypeNames(subtypes) {
  const names = {
    256: 'Plain',
    257: 'TLSNone',
    258: 'TLSVnc',
    259: 'TLSPlain',
    260: 'X509None',
    261: 'X509Vnc',
    262: 'X509Plain',
    263: 'X509Plain',
  };
  return subtypes.map((id) => `${names[id] || '未知'}(${id})`).join('、');
}

function pickX509PlainSubtype(subtypes) {
  // TigerVNC 将 X509Plain 编号为 262（部分实现使用 263）。
  if (subtypes.includes(262)) return 262;
  if (subtypes.includes(263)) return 263;
  return null;
}

function loadTrustedCertificates(caCertPath) {
  let data;
  try {
    data = fs.readFileSync(caCertPath);
  } catch {
    throw new BridgeError(`无法读取 CA 证书文件：${caCertPath}`, 'TLS');
  }
  if (!data || !data.length) throw new BridgeError('CA 证书文件为空', 'TLS');
  const pem = data.toString('utf8');
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
  const certs = [];
  for (const block of blocks) {
    try {
      certs.push(new crypto.X509Certificate(block));
    } catch {}
  }
  if (!certs.length) {
    throw new BridgeError('CA 证书文件中没有有效的 PEM 证书', 'TLS');
  }
  return certs;
}

function isCertValidNow(cert, now) {
  const from = Date.parse(cert.validFrom);
  const to = Date.parse(cert.validTo);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return true;
  return now >= from && now <= to;
}

function sameCertificate(a, b) {
  if (!a || !b) return false;
  if (a.fingerprint256 && b.fingerprint256) return a.fingerprint256 === b.fingerprint256;
  try {
    return Buffer.compare(a.raw, b.raw) === 0;
  } catch {
    return false;
  }
}

function signedBy(child, issuer) {
  try {
    return child.verify(issuer.publicKey);
  } catch {
    return false;
  }
}

/**
 * Electron's Node/OpenSSL rejects a pin-only self-signed leaf (CA:FALSE) even
 * when it is supplied via `ca`, while TigerVNC's -X509CA accepts it. Verify
 * the peer chain manually so both patterns work:
 *  - exact trust anchor (self-signed leaf or pinned cert in the CA file),
 *  - leaf signed directly by a CA in the CA file,
 *  - leaf -> intermediate(s) from the server -> CA in the CA file.
 */
function verifyPeerCertificates(socket, caCertPath) {
  const trusted = loadTrustedCertificates(caCertPath);
  const peer = socket.getPeerCertificate(true);
  if (!peer || !peer.raw) {
    throw new BridgeError('TLS 证书校验失败：服务器未提供证书。', 'TLS');
  }
  const chain = [];
  const seen = new Set();
  let cursor = peer;
  for (let i = 0; i < 12 && cursor && cursor.raw; i += 1) {
    const fp = cursor.fingerprint256 || '';
    if (fp && seen.has(fp)) break;
    if (fp) seen.add(fp);
    let cert;
    try {
      cert = new crypto.X509Certificate(cursor.raw);
    } catch {
      throw new BridgeError('TLS 证书校验失败：无法解析服务器证书。', 'TLS');
    }
    chain.push(cert);
    const next = cursor.issuerCertificate;
    if (!next || next === cursor || (fp && next.fingerprint256 === fp)) break;
    cursor = next;
  }
  if (!chain.length) throw new BridgeError('TLS 证书校验失败：服务器未提供证书。', 'TLS');

  const now = Date.now();
  let current = chain[0];
  for (let depth = 0; depth < chain.length + 2; depth += 1) {
    if (!isCertValidNow(current, now)) {
      throw new BridgeError(
        `TLS 证书校验失败：证书不在有效期内（${current.validFrom} ~ ${current.validTo}）。`,
        'TLS'
      );
    }
    if (trusted.some((t) => sameCertificate(t, current))) {
      return { subject: chain[0].subject, issuer: chain[0].issuer };
    }
    const signer = trusted.find((t) => signedBy(current, t));
    if (signer) {
      if (!isCertValidNow(signer, now)) {
        throw new BridgeError('TLS 证书校验失败：CA 证书已过期或尚未生效。', 'TLS');
      }
      return { subject: chain[0].subject, issuer: chain[0].issuer };
    }
    const next = chain.find(
      (candidate) => !sameCertificate(candidate, current) && signedBy(current, candidate)
    );
    if (!next) break;
    current = next;
  }
  throw new BridgeError('TLS 证书校验失败：服务器证书不在指定的 CA 信任链中，请检查 CA 证书文件。', 'TLS');
}

function upgradeToTls(rawSocket, rawReader, caCertPath, timeoutMs, serverName) {
  // Load and validate the CA bundle before starting the handshake so bad
  // paths fail immediately with a clear message.
  loadTrustedCertificates(caCertPath);

  const leftover = rawReader.detach();
  rawSocket.pause();
  if (leftover.length && typeof rawSocket.unshift === 'function') rawSocket.unshift(leftover);

  return new Promise((resolve, reject) => {
    let settled = false;
    const tlsSocket = tls.connect({
      socket: rawSocket,
      servername: serverName || undefined,
      // Verification is performed by verifyPeerCertificates() below.
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      minVersion: 'TLSv1.2',
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        tlsSocket.destroy();
      } catch {}
      reject(new BridgeError('TLS 握手超时', 'TLS'));
    }, timeoutMs);

    tlsSocket.once('secureConnect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        verifyPeerCertificates(tlsSocket, caCertPath);
        resolve(tlsSocket);
      } catch (err) {
        try {
          tlsSocket.destroy();
        } catch {}
        reject(err instanceof BridgeError ? err : new BridgeError('TLS 证书校验失败。', 'TLS'));
      }
    });
    tlsSocket.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      console.error('[vencrypt-bridge] TLS handshake error:', err.code || '', err.message);
      reject(new BridgeError(friendlyTlsError(err), 'TLS'));
    });
  });
}

function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

/**
 * Performs the upstream side of a VeNCrypt X509Plain connection up to (but not
 * including) authentication. Returns the TLS socket and a reader for it.
 */
async function prepareUpstream(rawSocket, rawReader, { caCertPath, timeoutMs = 12000, serverName = '' }) {
  const banner = await rawReader.readLine(timeoutMs);
  const match = /^RFB\s+(\d{3})\.(\d{3})\n$/.exec(banner);
  if (!match) throw new BridgeError('远程主机不是有效的 RFB/VNC 服务', 'PROTOCOL');
  const serverMajor = Number(match[1]);
  const serverMinor = Number(match[2]);
  if (serverMajor !== 3 || serverMinor < 7) {
    // Legacy servers (and TigerVNC's temporary blacklist response) answer with RFB 3.3 + a failure reason.
    if (serverMajor === 3 && serverMinor < 7) {
      rawSocket.write(`RFB 003.00${Math.min(8, serverMinor)}\n`);
      try {
        const typeBuf = await rawReader.read(4, 1500);
        if (typeBuf.readUInt32BE(0) === 0) {
          const lenBuf = await rawReader.read(4, 1500);
          const len = Math.min(8192, lenBuf.readUInt32BE(0));
          const text = len > 0 ? (await rawReader.read(len, 1500)).toString('utf8').trim() : '';
          if (text) throw new BridgeError(`远程主机拒绝连接：${text}`, 'PROTOCOL');
        }
      } catch (err) {
        if (err instanceof BridgeError) throw err;
      }
    }
    throw new BridgeError(`服务器 RFB 版本为 ${serverMajor}.${String(serverMinor).padStart(3, '0')}，不支持 VeNCrypt/X509Plain`, 'PROTOCOL');
  }
  const minor = Math.min(serverMinor, 8);
  rawSocket.write(`RFB 003.00${minor}\n`);

  const countByte = await rawReader.read(1, timeoutMs);
  const count = countByte[0];
  if (count === 0) {
    let reason = '';
    try {
      const lenBuf = await rawReader.read(4, 1500);
      const len = Math.min(8192, lenBuf.readUInt32BE(0));
      if (len > 0) reason = (await rawReader.read(len, 1500)).toString('utf8');
    } catch {}
    throw new BridgeError(`远程主机拒绝了连接${reason ? `：${reason}` : ''}`, 'PROTOCOL');
  }
  const types = [...(await rawReader.read(count, timeoutMs))];
  if (!types.includes(19)) {
    throw new BridgeError(
      `服务器未提供 VeNCrypt（可用安全类型：${types.join(', ')}）。请将安全模式改为“自动”或检查服务器配置。`,
      'PROTOCOL'
    );
  }
  rawSocket.write(Buffer.from([19]));

  const version = await rawReader.read(2, timeoutMs);
  if (version[0] !== 0 || version[1] !== 2) {
    throw new BridgeError(`服务器 VeNCrypt 版本为 ${version[0]}.${version[1]}，当前仅支持 0.2`, 'PROTOCOL');
  }
  rawSocket.write(Buffer.from([0, 2]));
  const ack = await rawReader.read(1, timeoutMs);
  if (ack[0] !== 0) throw new BridgeError('服务器拒绝了 VeNCrypt 版本协商', 'PROTOCOL');

  const nBuf = await rawReader.read(1, timeoutMs);
  const n = nBuf[0];
  if (n < 1) throw new BridgeError('服务器未提供任何 VeNCrypt 安全子类型', 'PROTOCOL');
  const rawSubtypes = await rawReader.read(n * 4, timeoutMs);
  const subtypes = [];
  for (let i = 0; i < n; i += 1) subtypes.push(rawSubtypes.readUInt32BE(i * 4));
  const chosen = pickX509PlainSubtype(subtypes);
  if (!chosen) {
    throw new BridgeError(
      `服务器未提供 X509Plain 子类型（可用：${parseSubtypeNames(subtypes)}）`,
      'PROTOCOL'
    );
  }
  rawSocket.write(u32(chosen));

  // TigerVNC sends a single 0x01 acknowledgement byte after the X509Plain
  // subtype selection, before the TLS handshake begins. A 0x00 byte means the
  // server rejected the subtype.
  const ackByte = await rawReader.read(1, timeoutMs);
  if (ackByte[0] !== 1) {
    throw new BridgeError(`服务器拒绝了 X509Plain 子类型（返回码 ${ackByte[0]}）`, 'PROTOCOL');
  }

  const tlsSocket = await upgradeToTls(rawSocket, rawReader, caCertPath, timeoutMs, serverName);
  const tlsReader = new StreamReader(tlsSocket);
  return {
    tlsSocket,
    tlsReader,
    subtype: chosen,
    version: { major: 3, minor, text: `3.${String(minor).padStart(3, '0')}` },
    tlsInfo: {
      protocol: tlsSocket.getProtocol(),
      cipher: tlsSocket.getCipher()?.name,
      subject: tlsSocket.getPeerCertificate()?.subject?.CN || '',
    },
  };
}

/**
 * Runs the full client-side RFB/VeNCrypt handshake against noVNC, relays the
 * Plain credentials to the TLS upstream, then returns the authenticated
 * upstream socket for transparent piping.
 */
async function runAuthRelay({ clientStream, upstreamSocket, upstreamReader, timeoutMs = 15000 }) {
  const clientReader = new StreamReader(clientStream);
  clientStream.write('RFB 003.008\n');
  await clientReader.readLine(timeoutMs);

  clientStream.write(Buffer.from([1, 19]));
  const selected = await clientReader.read(1, timeoutMs);
  if (selected[0] !== 19) throw new BridgeError('内部代理：客户端未选择 VeNCrypt', 'PROTOCOL');

  clientStream.write(Buffer.from([0, 2]));
  const version = await clientReader.read(2, timeoutMs);
  if (version[0] !== 0 || version[1] !== 2) throw new BridgeError('内部代理：客户端 VeNCrypt 版本不匹配', 'PROTOCOL');

  // ACK + single "Plain" subtype (256)
  clientStream.write(Buffer.from([0, 1, 0, 0, 1, 0]));
  const subtypeBuf = await clientReader.read(4, timeoutMs);
  if (subtypeBuf.readUInt32BE(0) !== 256) throw new BridgeError('内部代理：客户端未选择 Plain 子类型', 'PROTOCOL');

  // Now noVNC either prompts for credentials or (if provided) sends the Plain payload.
  let credHeader;
  let credBody;
  try {
    credHeader = await clientReader.read(8, 120000);
    const userLen = credHeader.readUInt32BE(0);
    const passLen = credHeader.readUInt32BE(4);
    if (userLen > 8192 || passLen > 8192) throw new BridgeError('凭据长度异常', 'PROTOCOL');
    credBody = await clientReader.read(userLen + passLen, timeoutMs);
  } catch (err) {
    // Client went away while waiting for the user to type credentials.
    throw new BridgeError('等待用户输入凭据时连接已关闭', 'CLOSED');
  }

  upstreamSocket.write(Buffer.concat([credHeader, credBody]));
  const resultBuf = await upstreamReader.read(4, timeoutMs);
  const status = resultBuf.readUInt32BE(0);
  if (status !== 0) {
    let reason = '用户名或密码错误';
    try {
      const lenBuf = await upstreamReader.read(4, 900);
      const len = Math.min(4096, lenBuf.readUInt32BE(0));
      if (len > 0) {
        const text = (await upstreamReader.read(len, 900)).toString('utf8').trim();
        if (text) reason = text;
      }
    } catch {}
    const reasonBuf = Buffer.from(reason, 'utf8');
    const failPacket = Buffer.alloc(8);
    failPacket.writeUInt32BE(1, 0);
    failPacket.writeUInt32BE(reasonBuf.length, 4);
    try {
      clientStream.write(Buffer.concat([failPacket, reasonBuf]));
    } catch {}
    throw new BridgeError(reason, 'AUTH');
  }

  clientStream.write(Buffer.from([0, 0, 0, 0]));
  const clientInit = await clientReader.read(1, timeoutMs);
  // Pause the TLS socket before handing it over to pipe() so that ServerInit
  // bytes arriving during the handoff stay buffered instead of being lost.
  upstreamSocket.pause();
  upstreamSocket.write(clientInit);

  const upstreamRest = upstreamReader.detach();
  const clientRest = clientReader.detach();
  if (upstreamRest.length) clientStream.write(upstreamRest);
  if (clientRest.length) upstreamSocket.write(clientRest);
  return { clientReader, upstreamReader };
}

function attachPipes({ proxy, clientStream, upstreamSocket, stats }) {
  const upCounter = new Transform({
    transform(chunk, _enc, callback) {
      stats.totalRx += chunk.length;
      callback(null, chunk);
    },
  });
  const downCounter = new Transform({
    transform(chunk, _enc, callback) {
      stats.totalTx += chunk.length;
      callback(null, chunk);
    },
  });
  upstreamSocket.pipe(upCounter).pipe(clientStream);
  clientStream.pipe(downCounter).pipe(upstreamSocket);
  upstreamSocket.on('error', () => {});
  clientStream.on('error', () => {});
  return { upCounter, downCounter };
}

module.exports = {
  BridgeError,
  StreamReader,
  prepareUpstream,
  runAuthRelay,
  attachPipes,
  friendlyTlsError,
  parseSubtypeNames,
};
