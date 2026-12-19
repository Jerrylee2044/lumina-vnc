const net = require('net');
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const DEFAULT_NAME = 'Lumina 演示桌面';

function loadDemoImage() {
  const file = path.join(__dirname, 'assets', 'demo-desktop.png');
  const png = PNG.sync.read(fs.readFileSync(file));
  return { width: png.width, height: png.height, data: png.data };
}

/* --- classic arrow cursor (20×20) ---------------------------------- */

function buildCursorBitmap() {
  const w = 20;
  const h = 20;
  const polygon = [
    [1, 1],
    [1, 16],
    [5, 12.2],
    [8.4, 18.4],
    [11.2, 17],
    [7.9, 11],
    [13.6, 11],
  ];
  const inside = (x, y) => {
    let hit = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const [xi, yi] = polygon[i];
      const [xj, yj] = polygon[j];
      const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) hit = !hit;
    }
    return hit;
  };
  const fill = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (inside(x + 0.5, y + 0.5)) fill[y * w + x] = 1;
    }
  }
  const mask = new Uint8Array(w * h);
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = y * w + x;
      if (fill[idx]) {
        mask[idx] = 1;
        rgba[idx * 4] = 12;
        rgba[idx * 4 + 1] = 14;
        rgba[idx * 4 + 2] = 20;
        rgba[idx * 4 + 3] = 255;
      } else {
        let border = false;
        for (let dy = -1; dy <= 1 && !border; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h && fill[ny * w + nx]) {
              border = true;
              break;
            }
          }
        }
        if (border) {
          mask[idx] = 1;
          rgba[idx * 4] = 255;
          rgba[idx * 4 + 1] = 255;
          rgba[idx * 4 + 2] = 255;
          rgba[idx * 4 + 3] = 255;
        }
      }
    }
  }
  const maskBytes = Buffer.alloc(Math.ceil(w / 8) * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) maskBytes[y * Math.ceil(w / 8) + Math.floor(x / 8)] |= 0x80 >> (x % 8);
    }
  }
  // noVNC decodes cursor pixels as BGRX bytes.
  const pixelBytes = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    pixelBytes[i * 4] = rgba[i * 4 + 2];
    pixelBytes[i * 4 + 1] = rgba[i * 4 + 1];
    pixelBytes[i * 4 + 2] = rgba[i * 4];
    pixelBytes[i * 4 + 3] = 0;
  }
  return { w, h, hotx: 1, hoty: 1, pixelBytes, maskBytes };
}

const DEFAULT_PIXEL_FORMAT = {
  bpp: 32,
  depth: 24,
  bigEndian: false,
  trueColor: true,
  redMax: 255,
  greenMax: 255,
  blueMax: 255,
  redShift: 0,
  greenShift: 8,
  blueShift: 16,
};

function packPixels(image, fmt) {
  const { width, height, data } = image;
  if (fmt.bpp !== 32 || !fmt.trueColor) {
    throw new Error('demo server only supports 32bpp true-color clients');
  }
  const out = Buffer.alloc(width * height * 4);
  const rScale = fmt.redMax / 255;
  const gScale = fmt.greenMax / 255;
  const bScale = fmt.blueMax / 255;
  const write = fmt.bigEndian ? 'writeUInt32BE' : 'writeUInt32LE';
  for (let i = 0; i < width * height; i += 1) {
    const r = Math.round(data[i * 4] * rScale);
    const g = Math.round(data[i * 4 + 1] * gScale);
    const b = Math.round(data[i * 4 + 2] * bScale);
    const value =
      (((r << fmt.redShift) | (g << fmt.greenShift) | (b << fmt.blueShift)) >>> 0);
    out[write](value, i * 4);
  }
  return out;
}

function buildCursorRect(bitmap) {
  const { w, h, hotx, hoty, pixelBytes, maskBytes } = bitmap;
  const header = Buffer.alloc(12 + 4);
  header.writeUInt16BE(hotx, 0);
  header.writeUInt16BE(hoty, 2);
  header.writeUInt16BE(w, 4);
  header.writeUInt16BE(h, 6);
  header.writeInt32BE(-239, 8);
  return Buffer.concat([header, pixelBytes, maskBytes]);
}

class DemoVncServer {
  constructor(options = {}) {
    this.host = options.host || '127.0.0.1';
    this.port = options.port === undefined ? 0 : options.port;
    this.name = options.name || DEFAULT_NAME;
    this.auth = options.auth === 'vnc' ? 'vnc' : 'none';
    this.failFirstAuth = Boolean(options.failFirstAuth);
    this.failNextAuth = this.failFirstAuth;
    this.image = options.image || loadDemoImage();
    this.cursor = buildCursorBitmap();
    this.sockets = new Set();
    this.server = null;
    this.packedCache = new Map();
    this.stats = {
      totalConnections: 0,
      keyEvents: 0,
      pointerEvents: 0,
      authAttempts: 0,
      authSuccesses: 0,
      authFailures: 0,
      clipboard: '',
      lastKey: null,
      lastPointer: null,
    };
  }

  getPacked(fmt) {
    const key = [fmt.bpp, fmt.bigEndian, fmt.trueColor, fmt.redMax, fmt.greenMax, fmt.blueMax, fmt.redShift, fmt.greenShift, fmt.blueShift].join(':');
    if (!this.packedCache.has(key)) {
      this.packedCache.set(key, packPixels(this.image, fmt));
    }
    return this.packedCache.get(key);
  }

  handleConnection(socket) {
    this.sockets.add(socket);
    this.stats.totalConnections += 1;
    socket.setNoDelay(true);

    const state = {
      phase: 'version',
      buffer: Buffer.alloc(0),
      fmt: { ...DEFAULT_PIXEL_FORMAT },
      encodings: [],
      cursorSupported: false,
      sentInitial: false,
      pendingIncremental: null,
      name: this.name,
      challenge: null,
    };

    const send = (buf) => {
      if (!socket.destroyed) socket.write(buf);
    };

    const sendFramebufferUpdate = () => {
      const { width, height } = this.image;
      const packed = this.getPacked(state.fmt);
      const hasCursor = state.cursorSupported;
      const rects = hasCursor ? 2 : 1;
      const header = Buffer.alloc(4);
      header.writeUInt8(0, 0);
      header.writeUInt16BE(rects, 2);
      const fbRect = Buffer.alloc(12);
      fbRect.writeUInt16BE(0, 0);
      fbRect.writeUInt16BE(0, 2);
      fbRect.writeUInt16BE(width, 4);
      fbRect.writeUInt16BE(height, 6);
      fbRect.writeInt32BE(0, 8);
      const parts = [header, fbRect, packed];
      if (hasCursor) parts.push(buildCursorRect(this.cursor));
      send(Buffer.concat(parts));
      state.sentInitial = true;
      state.pendingIncremental = null;
    };

    const sendServerInit = () => {
      const { width, height } = this.image;
      const buf = Buffer.alloc(24 + 16 + Buffer.byteLength(state.name));
      buf.writeUInt16BE(width, 0);
      buf.writeUInt16BE(height, 2);
      buf.writeUInt8(32, 4);
      buf.writeUInt8(24, 5);
      buf.writeUInt8(0, 6);
      buf.writeUInt8(1, 7);
      buf.writeUInt16BE(255, 8);
      buf.writeUInt16BE(255, 10);
      buf.writeUInt16BE(255, 12);
      buf.writeUInt8(0, 14);
      buf.writeUInt8(8, 15);
      buf.writeUInt8(16, 16);
      buf.writeUInt8(0, 17);
      buf.writeUInt8(0, 18);
      buf.writeUInt8(0, 19);
      const nameBuf = Buffer.from(state.name, 'utf8');
      buf.writeUInt32BE(nameBuf.length, 20);
      nameBuf.copy(buf, 24);
      send(buf);
      state.phase = 'normal';
    };

    const parseNormal = () => {
      while (state.buffer.length >= 1) {
        const type = state.buffer[0];
        if (type === 0) {
          if (state.buffer.length < 20) return;
          const f = state.buffer;
          state.fmt = {
            bpp: f[4],
            depth: f[5],
            bigEndian: f[6] !== 0,
            trueColor: f[7] !== 0,
            redMax: f.readUInt16BE(8),
            greenMax: f.readUInt16BE(10),
            blueMax: f.readUInt16BE(12),
            redShift: f[14],
            greenShift: f[15],
            blueShift: f[16],
          };
          state.buffer = f.subarray(20);
        } else if (type === 2) {
          if (state.buffer.length < 4) return;
          const count = state.buffer.readUInt16BE(2);
          const total = 4 + count * 4;
          if (state.buffer.length < total) return;
          const encs = [];
          for (let i = 0; i < count; i += 1) encs.push(state.buffer.readInt32BE(4 + i * 4));
          state.encodings = encs;
          state.cursorSupported = encs.includes(-239);
          state.buffer = state.buffer.subarray(total);
        } else if (type === 3) {
          if (state.buffer.length < 10) return;
          const incremental = state.buffer[1] !== 0;
          state.buffer = state.buffer.subarray(10);
          if (!incremental) {
            sendFramebufferUpdate();
          } else if (!state.sentInitial) {
            sendFramebufferUpdate();
          } else {
            state.pendingIncremental = true;
          }
        } else if (type === 4) {
          if (state.buffer.length < 8) return;
          const down = state.buffer[1] !== 0;
          const keysym = state.buffer.readUInt32BE(4);
          state.buffer = state.buffer.subarray(8);
          this.stats.keyEvents += 1;
          this.stats.lastKey = { down, keysym };
        } else if (type === 5) {
          if (state.buffer.length < 6) return;
          const buttons = state.buffer[1];
          const x = state.buffer.readUInt16BE(2);
          const y = state.buffer.readUInt16BE(4);
          state.buffer = state.buffer.subarray(6);
          this.stats.pointerEvents += 1;
          this.stats.lastPointer = { buttons, x, y };
        } else if (type === 6) {
          if (state.buffer.length < 8) return;
          const len = state.buffer.readUInt32BE(4);
          const total = 8 + len;
          if (state.buffer.length < total) return;
          this.stats.clipboard = state.buffer.subarray(8, total).toString('utf8');
          state.buffer = state.buffer.subarray(total);
        } else if (type === 150) {
          if (state.buffer.length < 10) return;
          state.buffer = state.buffer.subarray(10);
        } else if (type === 248) {
          // ClientFence: 1 type + 3 pad + 4 flags + 1 length + payload
          if (state.buffer.length < 9) return;
          const len = state.buffer[8];
          const total = 9 + len;
          if (state.buffer.length < total) return;
          state.buffer = state.buffer.subarray(total);
        } else {
          // Unsupported client message; stop parsing to avoid desync.
          state.buffer = Buffer.alloc(0);
          return;
        }
      }
    };

    const onData = (chunk) => {
      state.buffer = Buffer.concat([state.buffer, chunk]);
      try {
        while (true) {
          if (state.phase === 'version') {
            const nl = state.buffer.indexOf(0x0a);
            if (nl < 0) return;
            state.buffer = state.buffer.subarray(nl + 1);
            send(this.auth === 'vnc' ? Buffer.from([1, 2]) : Buffer.from([1, 1]));
            state.phase = 'security';
          } else if (state.phase === 'security') {
            if (state.buffer.length < 1) return;
            const chosen = state.buffer[0];
            state.buffer = state.buffer.subarray(1);
            const expected = this.auth === 'vnc' ? 2 : 1;
            if (chosen !== expected) {
              socket.destroy();
              return;
            }
            if (this.auth === 'vnc') {
              state.challenge = Buffer.from('4c756d696e61564e434368616c6c656e', 'hex');
              send(state.challenge);
              state.phase = 'vnc-auth';
            } else {
              send(Buffer.from([0, 0, 0, 0]));
              state.phase = 'clientinit';
            }
          } else if (state.phase === 'vnc-auth') {
            if (state.buffer.length < 16) return;
            const response = state.buffer.subarray(0, 16);
            state.buffer = state.buffer.subarray(16);
            this.stats.authAttempts += 1;
            this.stats.lastAuthResponse = response.toString('hex');
            if (this.failNextAuth) {
              this.failNextAuth = false;
              this.stats.authFailures += 1;
              const reason = Buffer.from('Authentication failed', 'utf8');
              const pkt = Buffer.alloc(8);
              pkt.writeUInt32BE(1, 0);
              pkt.writeUInt32BE(reason.length, 4);
              send(Buffer.concat([pkt, reason]));
              // Let the client read the failure before closing.
              setTimeout(() => socket.destroy(), 60);
              return;
            }
            this.stats.authSuccesses += 1;
            send(Buffer.from([0, 0, 0, 0]));
            state.phase = 'clientinit';
          } else if (state.phase === 'clientinit') {
            if (state.buffer.length < 1) return;
            state.buffer = state.buffer.subarray(1);
            sendServerInit();
          } else if (state.phase === 'normal') {
            const before = state.buffer.length;
            parseNormal();
            if (state.buffer.length === before) return;
          }
        }
      } catch (err) {
        console.error('[demo-vnc] protocol error:', err.message);
        socket.destroy();
      }
    };

    socket.on('data', onData);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => this.sockets.delete(socket));

    send(Buffer.from('RFB 003.008\n', 'ascii'));
  }

  start() {
    return new Promise((resolve, reject) => {
      this.server = net.createServer((socket) => this.handleConnection(socket));
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.port = this.server.address().port;
        resolve({ host: this.host, port: this.port, name: this.name, width: this.image.width, height: this.image.height });
      });
    });
  }

  close() {
    return new Promise((resolve) => {
      for (const socket of this.sockets) {
        try {
          socket.destroy();
        } catch {}
      }
      this.sockets.clear();
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      this.server = null;
    });
  }
}

module.exports = { DemoVncServer };

if (require.main === module) {
  const port = Number.parseInt(process.argv[2], 10) || 5901;
  const server = new DemoVncServer({ port });
  server
    .start()
    .then((info) => {
      console.log(`Lumina demo VNC server listening on ${info.host}:${info.port} (${info.width}x${info.height})`);
    })
    .catch((err) => {
      console.error('Failed to start demo VNC server:', err.message);
      process.exit(1);
    });
  process.on('SIGINT', async () => {
    await server.close();
    process.exit(0);
  });
}
