const path = require('path');
const fs = require('fs');
const net = require('net');
const tls = require('tls');
const { execFileSync } = require('child_process');

function makeCert(dir, base) {
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, base + '.key');
  const cert = path.join(dir, base + '.crt');
  execFileSync('openssl', ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', key], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-new', '-x509', '-key', key, '-out', cert, '-days', '30', '-subj', '/CN=consoleser',
    '-addext', 'subjectAltName=DNS:consoleser,DNS:localhost',
    '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=digitalSignature,keyEncipherment',
    '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
  return { key, cert };
}

class MockX509Server {
  constructor({ key, cert, username, password, requireSni }) {
    this.key = fs.readFileSync(key);
    this.cert = fs.readFileSync(cert);
    this.username = username;
    this.password = password;
    this.requireSni = requireSni;
    this.sockets = new Set();
    this.stats = { connections: 0, authAttempts: 0, authSuccesses: 0, authFailures: 0, sni: '', sniMismatch: 0, tlsErrors: 0, frames: 0 };
    this.frameCache = null;
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = net.createServer((socket) => this._handle(socket));
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve({ host: '127.0.0.1', port: this.server.address().port }));
    });
  }

  _handle(socket) {
    this.sockets.add(socket);
    this.stats.connections += 1;
    socket.setNoDelay(true);
    let buf = Buffer.alloc(0);
    let state = 'version';
    const send = (d) => { if (!socket.destroyed) socket.write(d); };
    send(Buffer.from('RFB 003.008\n'));

    const upgrade = () => {
      socket.off('data', onData);
      if (buf.length) { socket.destroy(); return; }
      socket.pause();
      const tlsSock = new tls.TLSSocket(socket, {
        isServer: true,
        secureContext: tls.createSecureContext({ key: this.key, cert: this.cert }),
      });
      this.sockets.add(tlsSock);
      tlsSock.on('error', () => { this.stats.tlsErrors += 1; });
      tlsSock.once('close', () => this.sockets.delete(tlsSock));
      tlsSock.once('secure', () => {
        const sni = tlsSock.servername || '';
        this.stats.sni = sni;
        if (this.requireSni && sni !== this.requireSni) {
          this.stats.sniMismatch += 1;
          tlsSock.destroy();
          return;
        }
        this._handleTls(tlsSock);
      });
      socket.resume();
    };

    const pump = () => {
      for (;;) {
        if (state === 'version') {
          const nl = buf.indexOf(0x0a);
          if (nl < 0) return;
          buf = buf.subarray(nl + 1);
          send(Buffer.from([1, 19]));
          state = 'security';
        } else if (state === 'security') {
          if (buf.length < 1) return;
          const chosen = buf[0];
          buf = buf.subarray(1);
          if (chosen !== 19) { socket.destroy(); return; }
          send(Buffer.from([0, 2]));
          state = 'vencrypt-version';
        } else if (state === 'vencrypt-version') {
          if (buf.length < 2) return;
          buf = buf.subarray(2);
          send(Buffer.from([0, 1, 0, 0, 1, 6]));
          state = 'subtype';
        } else if (state === 'subtype') {
          if (buf.length < 4) return;
          const sub = buf.readUInt32BE(0);
          buf = buf.subarray(4);
          if (sub !== 262) { socket.destroy(); return; }
          send(Buffer.from([1]));
          state = 'tls';
          upgrade();
          return;
        } else return;
      }
    };
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try { pump(); } catch { socket.destroy(); }
    };
    socket.on('data', onData);
    socket.on('error', () => {});
    socket.on('close', () => this.sockets.delete(socket));
  }

  _handleTls(stream) {
    const W = 800, H = 600;
    let buf = Buffer.alloc(0);
    let state = 'auth';
    let sentInit = false;
    let fmt = { bpp: 32, bigEndian: false, trueColor: true, rMax: 255, gMax: 255, bMax: 255, rShift: 0, gShift: 8, bShift: 16 };
    const send = (d) => { if (!stream.destroyed) stream.write(d); };

    const sendServerInit = () => {
      const name = Buffer.from('Mock X509Plain 桌面', 'utf8');
      const b = Buffer.alloc(24 + name.length);
      b.writeUInt16BE(W, 0); b.writeUInt16BE(H, 2);
      b.writeUInt8(32, 4); b.writeUInt8(24, 5); b.writeUInt8(0, 6); b.writeUInt8(1, 7);
      b.writeUInt16BE(255, 8); b.writeUInt16BE(255, 10); b.writeUInt16BE(255, 12);
      b.writeUInt8(0, 14); b.writeUInt8(8, 15); b.writeUInt8(16, 16);
      b.writeUInt32BE(name.length, 20);
      name.copy(b, 24);
      send(b);
    };

    const framePixels = () => {
      const buf = Buffer.alloc(W * H * 4);
      const rs = fmt.rShift, gs = fmt.gShift, bs = fmt.bShift;
      const write = fmt.bigEndian ? 'writeUInt32BE' : 'writeUInt32LE';
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const tx = x / W, ty = y / H;
          let r = Math.round(40 + 140 * tx + 50 * Math.sin(ty * 3.1));
          let g = Math.round(35 + 90 * ty + 80 * tx);
          let b = Math.round(90 + 130 * (1 - tx) + 40 * Math.cos(tx * 4));
          if (x > 80 && x < 720 && y > 100 && y < 520) {
            const inCard = y > 100 && y < 250; const inCard2 = y > 280 && y < 500 && x > 120 && x < 680;
            if (inCard || inCard2) { r = 22; g = 28; b = 52; }
          }
          if (y > 140 && y < 160 && x > 120 && x < 420) { r = 225; g = 230; b = 255; }
          if (y > 180 && y < 194 && x > 120 && x < 300) { r = 140; g = 150; b = 190; }
          if (y > 330 && y < 350 && x > 150 && x < 640) { r = 139; g = 123; b = 255; }
          if (y > 370 && y < 382 && x > 150 && x < 560) { r = 80; g = 200; b = 230; }
          if (y > 410 && y < 422 && x > 150 && x < 480) { r = 90; g = 98; b = 130; }
          const value = (((Math.round(r * fmt.rMax / 255) << rs) | (Math.round(g * fmt.gMax / 255) << gs) | (Math.round(b * fmt.bMax / 255) << bs)) >>> 0);
          buf[write](value, (y * W + x) * 4);
        }
      }
      return buf;
    };

    const sendFrame = () => {
      const pixels = framePixels();
      const header = Buffer.alloc(16);
      header.writeUInt8(0, 0); header.writeUInt16BE(1, 2);
      header.writeUInt16BE(0, 4); header.writeUInt16BE(0, 6); header.writeUInt16BE(W, 8); header.writeUInt16BE(H, 10);
      header.writeInt32BE(0, 12);
      send(Buffer.concat([header, pixels]));
      sentInit = true;
      this.stats.frames += 1;
    };

    const pump = () => {
      for (;;) {
        if (state === 'auth') {
          if (buf.length < 8) return;
          const uLen = buf.readUInt32BE(0), pLen = buf.readUInt32BE(4);
          if (buf.length < 8 + uLen + pLen) return;
          const user = buf.subarray(8, 8 + uLen).toString('utf8');
          const pass = buf.subarray(8 + uLen, 8 + uLen + pLen).toString('utf8');
          buf = buf.subarray(8 + uLen + pLen);
          this.stats.authAttempts += 1;
          if (user !== this.username || pass !== this.password) {
            this.stats.authFailures += 1;
            const reason = Buffer.from('Authentication failed', 'utf8');
            const pkt = Buffer.alloc(8);
            pkt.writeUInt32BE(1, 0); pkt.writeUInt32BE(reason.length, 4);
            send(Buffer.concat([pkt, reason]));
            state = 'dead';
            setTimeout(() => stream.destroy(), 80);
            return;
          }
          this.stats.authSuccesses += 1;
          send(Buffer.alloc(4));
          state = 'clientinit';
        } else if (state === 'clientinit') {
          if (buf.length < 1) return;
          buf = buf.subarray(1);
          sendServerInit();
          state = 'normal';
        } else if (state === 'normal') {
          if (buf.length < 1) return;
          const type = buf[0];
          if (type === 0) {
            if (buf.length < 20) return;
            fmt = {
              bpp: buf[4], bigEndian: buf[6] !== 0, trueColor: buf[7] !== 0,
              rMax: buf.readUInt16BE(8), gMax: buf.readUInt16BE(10), bMax: buf.readUInt16BE(12),
              rShift: buf[14], gShift: buf[15], bShift: buf[16],
            };
            buf = buf.subarray(20);
          } else if (type === 2) {
            if (buf.length < 4) return;
            const n = buf.readUInt16BE(2);
            if (buf.length < 4 + n * 4) return;
            buf = buf.subarray(4 + n * 4);
          } else if (type === 3) {
            if (buf.length < 10) return;
            const incremental = buf[1] !== 0;
            buf = buf.subarray(10);
            if (!sentInit || !incremental) sendFrame();
          } else if (type === 4) {
            if (buf.length < 8) return;
            buf = buf.subarray(8);
          } else if (type === 5) {
            if (buf.length < 6) return;
            buf = buf.subarray(6);
          } else if (type === 6) {
            if (buf.length < 8) return;
            const len = buf.readUInt32BE(4);
            if (buf.length < 8 + len) return;
            buf = buf.subarray(8 + len);
          } else {
            buf = Buffer.alloc(0);
            return;
          }
        } else return;
      }
    };
    stream.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try { pump(); } catch { stream.destroy(); }
    });
    stream.on('error', () => {});
  }

  close() {
    return new Promise((resolve) => {
      for (const s of this.sockets) { try { s.destroy(); } catch {} }
      this.sockets.clear();
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server = null;
    });
  }
}


module.exports = { makeCert, MockX509Server };
