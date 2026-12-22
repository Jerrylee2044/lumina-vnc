import { cssToRemote, remoteToCss, type Point, type RectLike, type Size } from './agentCoords';

export interface CapturedFrame {
  image: string;
  remoteWidth: number;
  remoteHeight: number;
  imageWidth: number;
  imageHeight: number;
  format: 'jpeg';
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
  const lower = name.toLowerCase().replace(/\s+/g, '');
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

export function captureCanvasFrame(canvas: HTMLCanvasElement, maxWidth = 1280, quality = 0.68): CapturedFrame | null {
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
  const image = out.toDataURL('image/jpeg', quality);
  return { image, remoteWidth, remoteHeight, imageWidth, imageHeight, format: 'jpeg' };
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
