import { cssToRemote, remoteToCss, type Point, type RectLike, type Size } from './agentCoords';

export interface ScreenshotAnnotation {
  ref: string;
  label?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  source?: string;
}

export interface CaptureFrameOptions {
  annotations?: ScreenshotAnnotation[];
  grid?: boolean;
  thumb?: boolean;
}

export interface CapturedFrame {
  image: string;
  remoteWidth: number;
  remoteHeight: number;
  imageWidth: number;
  imageHeight: number;
  format: 'jpeg';
  thumb?: string;
  annotationCount?: number;
  grid?: boolean;
}

export const THUMB_WIDTH = 96;
export const THUMB_HEIGHT = 60;
export const CHANGE_THRESHOLD = 1.5;
export const CHANGE_PIXEL_DELTA = 10;
export const CHANGE_PIXEL_RATIO = 0.002;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function frameThumbnail(source: HTMLCanvasElement): string | null {
  if (!source || !source.width || !source.height) return null;
  const out = document.createElement('canvas');
  out.width = THUMB_WIDTH;
  out.height = THUMB_HEIGHT;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
  const data = ctx.getImageData(0, 0, THUMB_WIDTH, THUMB_HEIGHT).data;
  const gray = new Uint8Array(THUMB_WIDTH * THUMB_HEIGHT);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 1) {
    gray[j] = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
  }
  return bytesToBase64(gray);
}

export function thumbnailDiffStats(a: string | null, b: string | null): { mean: number; ratio: number } | null {
  if (!a || !b) return null;
  const left = base64ToBytes(a);
  const right = base64ToBytes(b);
  if (!left || !right) return null;
  const n = Math.min(left.length, right.length);
  if (!n) return null;
  let sum = 0;
  let changedPixels = 0;
  for (let i = 0; i < n; i += 1) {
    const delta = Math.abs(left[i] - right[i]);
    sum += delta;
    if (delta >= CHANGE_PIXEL_DELTA) changedPixels += 1;
  }
  return { mean: sum / n, ratio: changedPixels / n };
}

export function thumbnailDiffScore(a: string | null, b: string | null): number | null {
  const stats = thumbnailDiffStats(a, b);
  return stats ? stats.mean : null;
}

export function thumbnailChanged(a: string | null, b: string | null): { changed: boolean | null; mean: number | null; ratio: number | null } {
  const stats = thumbnailDiffStats(a, b);
  if (!stats) return { changed: null, mean: null, ratio: null };
  return {
    changed: stats.mean >= CHANGE_THRESHOLD || stats.ratio >= CHANGE_PIXEL_RATIO,
    mean: stats.mean,
    ratio: stats.ratio,
  };
}

export interface DecodedKey {
  keysym: number;
  code: string;
  agentCode: string;
}

const NAMED_KEYS: Record<string, { keysym: number; code: string }> = {
  ctrl: { keysym: 0xffe3, code: 'ControlLeft' },
  control: { keysym: 0xffe3, code: 'ControlLeft' },
  alt: { keysym: 0xffe9, code: 'AltLeft' },
  option: { keysym: 0xffe9, code: 'AltLeft' },
  shift: { keysym: 0xffe1, code: 'ShiftLeft' },
  meta: { keysym: 0xffeb, code: 'MetaLeft' },
  super: { keysym: 0xffeb, code: 'MetaLeft' },
  win: { keysym: 0xffeb, code: 'MetaLeft' },
  command: { keysym: 0xffeb, code: 'MetaLeft' },
  tab: { keysym: 0xff09, code: 'Tab' },
  escape: { keysym: 0xff1b, code: 'Escape' },
  esc: { keysym: 0xff1b, code: 'Escape' },
  delete: { keysym: 0xffff, code: 'Delete' },
  del: { keysym: 0xffff, code: 'Delete' },
  backspace: { keysym: 0xff08, code: 'Backspace' },
  enter: { keysym: 0xff0d, code: 'Enter' },
  return: { keysym: 0xff0d, code: 'Enter' },
  space: { keysym: 0x0020, code: 'Space' },
  home: { keysym: 0xff50, code: 'Home' },
  end: { keysym: 0xff57, code: 'End' },
  pageup: { keysym: 0xff55, code: 'PageUp' },
  pagedown: { keysym: 0xff56, code: 'PageDown' },
  prior: { keysym: 0xff55, code: 'PageUp' },
  pgup: { keysym: 0xff55, code: 'PageUp' },
  next: { keysym: 0xff56, code: 'PageDown' },
  pgdn: { keysym: 0xff56, code: 'PageDown' },
  insert: { keysym: 0xff63, code: 'Insert' },
  capslock: { keysym: 0xffe5, code: 'CapsLock' },
  printscreen: { keysym: 0xff61, code: 'PrintScreen' },
  print: { keysym: 0xff61, code: 'PrintScreen' },
  arrowup: { keysym: 0xff52, code: 'ArrowUp' },
  up: { keysym: 0xff52, code: 'ArrowUp' },
  arrowdown: { keysym: 0xff54, code: 'ArrowDown' },
  down: { keysym: 0xff54, code: 'ArrowDown' },
  arrowleft: { keysym: 0xff51, code: 'ArrowLeft' },
  left: { keysym: 0xff51, code: 'ArrowLeft' },
  arrowright: { keysym: 0xff53, code: 'ArrowRight' },
  right: { keysym: 0xff53, code: 'ArrowRight' },
  f1: { keysym: 0xffbe, code: 'F1' },
  f2: { keysym: 0xffbf, code: 'F2' },
  f3: { keysym: 0xffc0, code: 'F3' },
  f4: { keysym: 0xffc1, code: 'F4' },
  f5: { keysym: 0xffc2, code: 'F5' },
  f6: { keysym: 0xffc3, code: 'F6' },
  f7: { keysym: 0xffc4, code: 'F7' },
  f8: { keysym: 0xffc5, code: 'F8' },
  f9: { keysym: 0xffc6, code: 'F9' },
  f10: { keysym: 0xffc7, code: 'F10' },
  f11: { keysym: 0xffc8, code: 'F11' },
  f12: { keysym: 0xffc9, code: 'F12' },
};

export function decodeKey(raw: string): DecodedKey | null {
  const name = String(raw || '').trim();
  if (!name) return null;
  const lower = name.toLowerCase().replace(/[\s_-]+/g, '');
  if (NAMED_KEYS[lower]) {
    const def = NAMED_KEYS[lower];
    return { keysym: def.keysym, code: def.code, agentCode: def.code };
  }
  if (name.length === 1) {
    const ch = name;
    if (/[a-zA-Z]/.test(ch)) {
      const upper = ch.toUpperCase();
      const code = `Key${upper}`;
      return { keysym: ch.toLowerCase().charCodeAt(0), code, agentCode: code };
    }
    if (/[0-9]/.test(ch)) {
      return { keysym: ch.charCodeAt(0), code: `Digit${ch}`, agentCode: `Digit${ch}` };
    }
    return { keysym: ch.codePointAt(0) || 0, code: '', agentCode: '' };
  }
  return null;
}

export function captureCanvasFrame(
  canvas: HTMLCanvasElement,
  maxWidth = 1280,
  quality = 0.68,
  options: CaptureFrameOptions = {}
): CapturedFrame | null {
  const remoteWidth = canvas.width;
  const remoteHeight = canvas.height;
  if (!remoteWidth || !remoteHeight) return null;
  const scale = Math.min(1, maxWidth / remoteWidth);
  const imageWidth = Math.max(1, Math.round(remoteWidth * scale));
  const imageHeight = Math.max(1, Math.round(remoteHeight * scale));
  const out = document.createElement('canvas');
  out.width = imageWidth;
  out.height = imageHeight;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, imageWidth, imageHeight);
  ctx.drawImage(canvas, 0, 0, remoteWidth, remoteHeight, 0, 0, imageWidth, imageHeight);
  const sx = imageWidth / remoteWidth;
  const sy = imageHeight / remoteHeight;

  if (options.grid) {
    ctx.save();
    ctx.font = '10px Inter, "Noto Sans CJK SC", sans-serif';
    ctx.lineWidth = 1;
    const step = 100;
    for (let rx = 0; rx <= remoteWidth; rx += step) {
      const x = Math.round(rx * sx) + 0.5;
      ctx.strokeStyle = rx % 200 === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.1)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, imageHeight);
      ctx.stroke();
      if (rx % 200 === 0 && rx > 0 && rx < remoteWidth) {
        ctx.fillStyle = 'rgba(10,14,24,0.65)';
        ctx.fillRect(x + 2, 2, 30, 13);
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.fillText(String(rx), x + 4, 12);
      }
    }
    for (let ry = 0; ry <= remoteHeight; ry += step) {
      const y = Math.round(ry * sy) + 0.5;
      ctx.strokeStyle = ry % 200 === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.1)';
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(imageWidth, y);
      ctx.stroke();
      if (ry % 200 === 0 && ry > 0 && ry < remoteHeight) {
        ctx.fillStyle = 'rgba(10,14,24,0.65)';
        ctx.fillRect(2, y + 2, 30, 13);
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.fillText(String(ry), 4, y + 12);
      }
    }
    ctx.restore();
  }

  let annotationCount = 0;
  if (Array.isArray(options.annotations) && options.annotations.length) {
    ctx.save();
    ctx.font = '11px Inter, "Noto Sans CJK SC", sans-serif';
    ctx.textBaseline = 'top';
    for (const item of options.annotations.slice(0, 90)) {
      if (!item) continue;
      const ax = Number(item.x);
      const ay = Number(item.y);
      const aw = Number(item.width);
      const ah = Number(item.height);
      if (!Number.isFinite(ax) || !Number.isFinite(ay) || !(aw > 0) || !(ah > 0)) continue;
      const x = Math.max(0, Math.round(ax * sx));
      const y = Math.max(0, Math.round(ay * sy));
      const w = Math.max(1, Math.min(imageWidth - x, Math.round(aw * sx)));
      const h = Math.max(1, Math.min(imageHeight - y, Math.round(ah * sy)));
      if (w < 2 || h < 2) continue;
      const color = item.source === 'ocr' ? '#f59e0b' : '#4f8cff';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      ctx.fillStyle = item.source === 'ocr' ? 'rgba(245,158,11,0.12)' : 'rgba(79,140,255,0.12)';
      ctx.fillRect(x, y, w, h);
      const label = `${item.ref}${item.label ? ` ${item.label}` : ''}`.slice(0, 26);
      const tw = Math.min(imageWidth - x, Math.max(30, ctx.measureText(label).width + 8));
      const ly = y + 2 + 15 > imageHeight ? Math.max(0, y - 17) : y + 2;
      ctx.fillStyle = item.source === 'ocr' ? 'rgba(180,83,9,0.92)' : 'rgba(37,99,235,0.92)';
      ctx.fillRect(x, ly, tw, 15);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(label, x + 4, ly + 2, Math.max(8, tw - 6));
      annotationCount += 1;
    }
    ctx.restore();
  }

  const image = out.toDataURL('image/jpeg', quality);
  const frame: CapturedFrame = { image, remoteWidth, remoteHeight, imageWidth, imageHeight, format: 'jpeg' };
  if (options.thumb !== false) {
    const thumb = frameThumbnail(out);
    if (thumb) frame.thumb = thumb;
  }
  if (annotationCount) frame.annotationCount = annotationCount;
  if (options.grid) frame.grid = true;
  return frame;
}

function viewportRect(el: HTMLElement): RectLike {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

export function remotePointToElementClient(
  el: HTMLElement,
  remotePoint: Point,
  remoteSize: Size
): Point | null {
  const rect = viewportRect(el);
  const css = remoteToCss(remotePoint, rect, remoteSize);
  if (!css) return null;
  // Round-trip through the CSS rect to keep scaling math validated for every input path.
  const normalized = cssToRemote(css, rect, remoteSize);
  if (!normalized) return null;
  const exact = remoteToCss(normalized, rect, remoteSize);
  return exact ? { x: exact.x, y: exact.y } : null;
}

function dispatchMouse(el: HTMLElement, type: string, client: Point, opts: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: client.x,
    clientY: client.y,
    ...opts,
  });
  el.dispatchEvent(event);
}

const BUTTON_MAP: Record<string, number> = { left: 0, middle: 1, right: 2 };

export function dispatchRemoteMouseMove(el: HTMLElement, remotePoint: Point, remoteSize: Size): boolean {
  const client = remotePointToElementClient(el, remotePoint, remoteSize);
  if (!client) return false;
  dispatchMouse(el, 'mousemove', client, { button: 0, buttons: 0 });
  return true;
}

export function dispatchRemoteClick(
  el: HTMLElement,
  remotePoint: Point,
  remoteSize: Size,
  button = 'left',
  clickCount = 1
): boolean {
  const client = remotePointToElementClient(el, remotePoint, remoteSize);
  if (!client) return false;
  const btn = BUTTON_MAP[button] ?? 0;
  dispatchMouse(el, 'mousemove', client, { button: 0, buttons: 0 });
  const times = clickCount === 2 ? 2 : 1;
  for (let i = 0; i < times; i += 1) {
    dispatchMouse(el, 'mousedown', client, { button: btn, buttons: 1 << btn, detail: i + 1 });
    const proxy = document.getElementById('noVNC_mouse_capture_elem');
    const captured = (document as any).captureElement;
    if (proxy && captured) {
      // noVNC installs a full-screen capture proxy on mousedown; releasing the
      // synthetic press through it also releases mouse capture cleanly.
      proxy.dispatchEvent(
        new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: client.x,
          clientY: client.y,
          button: btn,
          buttons: 0,
          detail: i + 1,
        })
      );
    } else {
      dispatchMouse(el, 'mouseup', client, { button: btn, buttons: 0, detail: i + 1 });
    }
  }
  return true;
}

export function dispatchRemoteWheel(
  el: HTMLElement,
  remotePoint: Point,
  remoteSize: Size,
  deltaX: number,
  deltaY: number
): boolean {
  const client = remotePointToElementClient(el, remotePoint, remoteSize);
  if (!client) return false;
  dispatchMouse(el, 'mousemove', client, { button: 0, buttons: 0 });
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: client.x,
    clientY: client.y,
    deltaX: -Number(deltaX || 0),
    deltaY: -Number(deltaY || 0),
    deltaMode: 0,
  });
  el.dispatchEvent(event);
  return true;
}

export function typeTextAsKeys(text: string): DecodedKey[] {
  const keys: DecodedKey[] = [];
  for (const ch of Array.from(String(text || ''))) {
    if (ch === '\n' || ch === '\r') {
      keys.push({ keysym: 0xff0d, code: 'Enter', agentCode: 'Enter' });
    } else if (ch === '\t') {
      keys.push({ keysym: 0xff09, code: 'Tab', agentCode: 'Tab' });
    } else if (ch === '\b') {
      keys.push({ keysym: 0xff08, code: 'Backspace', agentCode: 'Backspace' });
    } else {
      const cp = ch.codePointAt(0) || 0;
      if (cp >= 0x20) keys.push({ keysym: cp, code: '', agentCode: '' });
    }
  }
  return keys;
}

export function buildChord(rawKeys: string[]): DecodedKey[] {
  const out: DecodedKey[] = [];
  for (const key of Array.isArray(rawKeys) ? rawKeys : []) {
    const decoded = decodeKey(key);
    if (decoded) out.push(decoded);
  }
  return out;
}
