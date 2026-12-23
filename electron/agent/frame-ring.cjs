const DEFAULT_THRESHOLD = 1.5;
const DEFAULT_HEARTBEAT_MS = 2000;

function decodeThumb(input) {
  if (!input) return null;
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') {
    try {
      const buf = Buffer.from(input, 'base64');
      return buf.length ? buf : null;
    } catch {
      return null;
    }
  }
  if (Array.isArray(input)) return Uint8Array.from(input);
  return null;
}

function diffScore(a, b) {
  const left = decodeThumb(a);
  const right = decodeThumb(b);
  if (!left || !right) return null;
  const n = Math.min(left.length, right.length);
  if (!n) return null;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += Math.abs(left[i] - right[i]);
  return sum / n;
}

class FrameRing {
  constructor({ size = 8, threshold = DEFAULT_THRESHOLD, heartbeatMs = DEFAULT_HEARTBEAT_MS } = {}) {
    this.size = Math.max(2, Math.min(32, Number(size) || 8));
    this.threshold = Number.isFinite(Number(threshold)) ? Number(threshold) : DEFAULT_THRESHOLD;
    this.heartbeatMs = Number.isFinite(Number(heartbeatMs)) ? Number(heartbeatMs) : DEFAULT_HEARTBEAT_MS;
    this.frames = [];
    this.seq = 0;
    this.lastThumb = null;
    this.lastKeptAt = 0;
  }

  push(frame, now = Date.now()) {
    const thumb = decodeThumb(frame && frame.thumb);
    const score = thumb && this.lastThumb ? diffScore(this.lastThumb, thumb) : null;
    const changed = score == null ? true : score >= this.threshold;
    const heartbeat = !this.lastKeptAt || now - this.lastKeptAt >= this.heartbeatMs;
    this.seq += 1;
    const entry = {
      ...(frame || {}),
      seq: this.seq,
      capturedAt: Number(frame && frame.capturedAt) || now,
      pushedAt: now,
      thumb,
      diffScore: score,
      changed,
    };
    if (changed || heartbeat) {
      if (thumb) this.lastThumb = thumb;
      this.lastKeptAt = now;
    }
    this.frames.push(entry);
    while (this.frames.length > this.size) this.frames.shift();
    return entry;
  }

  latest(n = 1) {
    if (n <= 0) return [];
    return this.frames.slice(-n);
  }

  newest() {
    return this.frames.length ? this.frames[this.frames.length - 1] : null;
  }

  changedAfter(t) {
    const thresholdTime = Number(t) || 0;
    for (let i = this.frames.length - 1; i >= 0; i -= 1) {
      const f = this.frames[i];
      if (f.changed && f.capturedAt > thresholdTime) return f;
    }
    return null;
  }

  clear() {
    this.frames = [];
    this.seq = 0;
    this.lastThumb = null;
    this.lastKeptAt = 0;
  }
}

module.exports = { FrameRing, diffScore, decodeThumb, DEFAULT_THRESHOLD, DEFAULT_HEARTBEAT_MS };
