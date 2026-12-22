import type { ViewMode } from '../types';

export interface AgentRdpStatus {
  connected: boolean;
  width: number;
  height: number;
}

export interface AgentRdpOptions {
  wsUrl: string;
  target: HTMLElement;
  getState: () => { viewOnly: boolean; scaleMode: ViewMode; zoom: number };
  onStatus: (status: AgentRdpStatus) => void;
  onClipboard: (text: string) => void;
  onZoom: (percent: number) => void;
  onDisconnected: (message: string) => void;
  onConnected: () => void;
}

const CODE_TO_KEY: Record<string, string> = {
  ControlLeft: 'Control',
  ControlRight: 'Control',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  MetaLeft: 'Meta',
  MetaRight: 'Meta',
  Tab: 'Tab',
  Escape: 'Escape',
  Delete: 'Delete',
  PrintScreen: 'PrintScreen',
  Backspace: 'Backspace',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Space: ' ',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  CapsLock: 'CapsLock',
  ContextMenu: 'ContextMenu',
};

function keyFromCode(code: string): string {
  if (CODE_TO_KEY[code]) return CODE_TO_KEY[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Numpad${code.slice(6)}`;
  if (/^F\d{1,2}$/.test(code)) return code;
  return code;
}

function mouseButton(event: MouseEvent): string {
  if (event.button === 1) return 'middle';
  if (event.button === 2) return 'right';
  return 'left';
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export class AgentRdpController {
  private ws: WebSocket | null = null;
  private host: HTMLDivElement;
  private inner: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private options: AgentRdpOptions;
  private closed = false;
  private closeNotified = false;
  private viewportWidth = 0;
  private viewportHeight = 0;
  private heldKeys = new Set<string>();
  private mouseDown = new Set<string>();
  private pendingFrame: any = null;
  private decoding = false;
  private moveFrame: number | null = null;
  private nextMove: { x: number; y: number } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanups: Array<() => void> = [];
  private lastClipboard = '';

  constructor(options: AgentRdpOptions) {
    this.options = options;
    const target = options.target;
    target.innerHTML = '';
    this.host = document.createElement('div');
    this.host.className = 'rdp-host';
    this.inner = document.createElement('div');
    this.inner.className = 'rdp-scroll-inner';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'rdp-agent-canvas';
    this.canvas.tabIndex = 0;
    this.canvas.style.outline = 'none';
    this.ctx = this.canvas.getContext('2d');
    this.inner.appendChild(this.canvas);
    this.host.appendChild(this.inner);
    target.appendChild(this.host);
    this.bindInput();
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.closed) this.refreshZoom();
    });
    this.resizeObserver.observe(this.host);
    const onWindowResize = () => this.refreshZoom();
    window.addEventListener('resize', onWindowResize);
    this.cleanups.push(() => window.removeEventListener('resize', onWindowResize));

    this.ws = new WebSocket(options.wsUrl);
    this.ws.onopen = () => {
      if (this.closed) return;
      this.options.onConnected();
    };
    this.ws.onmessage = (event) => {
      if (this.closed) return;
      let message: any;
      try {
        message = JSON.parse(String(event.data || ''));
      } catch {
        return;
      }
      this.handleMessage(message);
    };
    this.ws.onerror = () => {
      if (!this.closed) this.notifyClosed('RDP 连接发生网络错误');
    };
    this.ws.onclose = () => {
      if (!this.closed) this.notifyClosed('RDP 会话已断开');
    };
  }

  private send(message: Record<string, any>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(message));
    } catch {}
  }

  private notifyClosed(message: string) {
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.options.onDisconnected(message);
  }

  private handleMessage(message: any) {
    switch (message.type) {
      case 'status': {
        const width = Number(message.viewportWidth) || this.viewportWidth || 1280;
        const height = Number(message.viewportHeight) || this.viewportHeight || 800;
        this.setViewport(width, height);
        this.options.onStatus({ connected: Boolean(message.connected), width, height });
        if (message.connected === false) this.notifyClosed('RDP 会话已断开');
        break;
      }
      case 'frame': {
        this.pendingFrame = message;
        this.pumpFrames();
        break;
      }
      case 'clipboard_changed': {
        this.send({ type: 'clipboard_get', formats: ['text'] });
        break;
      }
      case 'clipboard_data': {
        const text = message.content && typeof message.content.text === 'string' ? message.content.text : '';
        if (text) {
          this.lastClipboard = text;
          this.options.onClipboard(text);
        }
        break;
      }
      default:
        break;
    }
  }

  private setViewport(width: number, height: number) {
    const nextW = Math.max(1, Math.round(width));
    const nextH = Math.max(1, Math.round(height));
    if (nextW === this.viewportWidth && nextH === this.viewportHeight && this.canvas.width === nextW && this.canvas.height === nextH) {
      return;
    }
    this.viewportWidth = nextW;
    this.viewportHeight = nextH;
    this.canvas.width = nextW;
    this.canvas.height = nextH;
    this.refreshZoom();
  }

  private async pumpFrames() {
    if (this.decoding || !this.pendingFrame || this.closed) return;
    const message = this.pendingFrame;
    this.pendingFrame = null;
    this.decoding = true;
    try {
      const metadata = message.metadata || {};
      const width = Number(metadata.deviceWidth) || this.viewportWidth || this.canvas.width;
      const height = Number(metadata.deviceHeight) || this.viewportHeight || this.canvas.height;
      if (width && height && (width !== this.viewportWidth || height !== this.viewportHeight)) {
        this.setViewport(width, height);
      }
      const data = String(message.data || '');
      if (data) {
        const bytes = base64ToBytes(data);
        const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/jpeg' });
        const bitmap = await createImageBitmap(blob);
        if (!this.closed && this.ctx) {
          this.ctx.drawImage(bitmap, 0, 0, this.canvas.width, this.canvas.height);
        }
        try {
          bitmap.close();
        } catch {}
      }
    } catch {}
    this.decoding = false;
    if (this.pendingFrame && !this.closed) this.pumpFrames();
  }

  private coordinates(event: MouseEvent | WheelEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height || !this.viewportWidth || !this.viewportHeight) return null;
    const x = Math.round(((event.clientX - rect.left) / rect.width) * this.viewportWidth);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * this.viewportHeight);
    return {
      x: Math.max(0, Math.min(this.viewportWidth - 1, x)),
      y: Math.max(0, Math.min(this.viewportHeight - 1, y)),
    };
  }

  private bindInput() {
    const canvas = this.canvas;
    const onMouseDown = (event: MouseEvent) => {
      canvas.focus();
      if (this.options.getState().viewOnly) return;
      const pos = this.coordinates(event);
      if (!pos) return;
      const button = mouseButton(event);
      this.mouseDown.add(button);
      this.send({ type: 'input_mouse', eventType: 'mousePressed', x: pos.x, y: pos.y, button });
      event.preventDefault();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (!this.mouseDown.size) return;
      const button = mouseButton(event);
      const pos = this.coordinates(event) || { x: 0, y: 0 };
      this.mouseDown.delete(button);
      this.send({ type: 'input_mouse', eventType: 'mouseReleased', x: pos.x, y: pos.y, button });
    };
    const onMouseMove = (event: MouseEvent) => {
      if (this.options.getState().viewOnly) return;
      const pos = this.coordinates(event);
      if (!pos) return;
      this.nextMove = pos;
      if (this.moveFrame !== null) return;
      this.moveFrame = window.requestAnimationFrame(() => {
        this.moveFrame = null;
        if (!this.nextMove || this.closed) return;
        const point = this.nextMove;
        this.nextMove = null;
        this.send({ type: 'input_mouse', eventType: 'mouseMoved', x: point.x, y: point.y });
      });
    };
    const onWheel = (event: WheelEvent) => {
      if (this.options.getState().viewOnly) return;
      const pos = this.coordinates(event);
      if (!pos) return;
      event.preventDefault();
      const deltaY = Math.max(-320, Math.min(320, Math.round(-event.deltaY)));
      const deltaX = Math.max(-320, Math.min(320, Math.round(-event.deltaX)));
      if (deltaY || deltaX) {
        this.send({ type: 'input_mouse', eventType: 'mouseWheel', x: pos.x, y: pos.y, deltaX, deltaY });
      }
    };
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    const onKeyDown = (event: KeyboardEvent) => {
      if (this.options.getState().viewOnly) return;
      if (event.defaultPrevented) return;
      const printable = event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey;
      if (printable) {
        this.send({ type: 'input_keyboard', eventType: 'char', text: event.key });
        event.preventDefault();
        return;
      }
      if (this.heldKeys.has(event.code)) {
        event.preventDefault();
        return;
      }
      this.heldKeys.add(event.code);
      this.send({
        type: 'input_keyboard',
        eventType: 'keyDown',
        key: CODE_TO_KEY[event.code] || event.key,
        code: event.code,
      });
      if (
        event.code === 'Tab' ||
        event.code === 'Backspace' ||
        event.code === 'Delete' ||
        event.code === 'Escape' ||
        event.code.startsWith('Arrow') ||
        event.code === 'Space' ||
        event.code === 'Enter'
      ) {
        event.preventDefault();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!this.heldKeys.has(event.code)) return;
      this.heldKeys.delete(event.code);
      this.send({
        type: 'input_keyboard',
        eventType: 'keyUp',
        key: CODE_TO_KEY[event.code] || event.key,
        code: event.code,
      });
    };
    const onBlur = () => this.releaseInput();
    const onWindowMouseUp = (event: MouseEvent) => {
      if (this.mouseDown.size) onMouseUp(event);
    };

    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onWindowMouseUp);
    canvas.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('keydown', onKeyDown);
    canvas.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('blur', onBlur);
    window.addEventListener('blur', onBlur);
    this.cleanups.push(() => {
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onWindowMouseUp);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('blur', onBlur);
      window.removeEventListener('blur', onBlur);
    });
  }

  releaseInput() {
    for (const code of [...this.heldKeys]) {
      this.heldKeys.delete(code);
      this.send({
        type: 'input_keyboard',
        eventType: 'keyUp',
        key: CODE_TO_KEY[code] || keyFromCode(code),
        code,
      });
    }
    for (const button of [...this.mouseDown]) {
      this.mouseDown.delete(button);
      this.send({ type: 'input_mouse', eventType: 'mouseReleased', x: 0, y: 0, button });
    }
  }

  focus() {
    try {
      this.canvas.focus({ preventScroll: true });
    } catch {}
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  applyScale(mode: ViewMode, zoom: number): number | null {
    if (this.closed || !this.viewportWidth || !this.viewportHeight) return null;
    const outer = this.host.parentElement;
    const availW = outer && outer.clientWidth > 0 ? outer.clientWidth : this.host.clientWidth;
    const availH = outer && outer.clientHeight > 0 ? outer.clientHeight : this.host.clientHeight;
    let scale = 1;
    if (mode === 'fit' || mode === 'remote') {
      if (!availW || !availH) return null;
      scale = Math.min(Math.max(1, availW - 0.5) / this.viewportWidth, Math.max(1, availH - 0.5) / this.viewportHeight);
      scale = Math.min(4, Math.max(0.1, scale));
    } else if (mode === 'custom') {
      scale = Math.min(4, Math.max(0.25, zoom / 100));
    }
    this.canvas.style.width = `${Math.max(1, this.viewportWidth * scale)}px`;
    this.canvas.style.height = `${Math.max(1, this.viewportHeight * scale)}px`;
    return Math.round(scale * 100);
  }

  refreshZoom() {
    const state = this.options.getState();
    const pct = this.applyScale(state.scaleMode, state.zoom);
    if (pct !== null) this.options.onZoom(pct);
  }

  private clampRemote(value: number, max: number): number {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(Math.max(0, max - 1), Math.round(n)));
  }

  agentPointerMove(x: number, y: number) {
    if (this.closed) return;
    const px = this.clampRemote(x, this.viewportWidth || this.canvas.width || 1);
    const py = this.clampRemote(y, this.viewportHeight || this.canvas.height || 1);
    this.send({ type: 'input_mouse', eventType: 'mouseMoved', x: px, y: py });
  }

  agentClick(x: number, y: number, button = 'left', clickCount = 1) {
    if (this.closed) return;
    const px = this.clampRemote(x, this.viewportWidth || this.canvas.width || 1);
    const py = this.clampRemote(y, this.viewportHeight || this.canvas.height || 1);
    const btn = button === 'right' ? 'right' : button === 'middle' ? 'middle' : 'left';
    this.send({ type: 'input_mouse', eventType: 'mouseMoved', x: px, y: py });
    const times = clickCount === 2 ? 2 : 1;
    for (let i = 0; i < times; i += 1) {
      this.send({ type: 'input_mouse', eventType: 'mousePressed', x: px, y: py, button: btn });
      this.send({ type: 'input_mouse', eventType: 'mouseReleased', x: px, y: py, button: btn });
    }
  }

  agentWheel(x: number, y: number, deltaX: number, deltaY: number) {
    if (this.closed) return;
    const px = this.clampRemote(x, this.viewportWidth || this.canvas.width || 1);
    const py = this.clampRemote(y, this.viewportHeight || this.canvas.height || 1);
    this.send({
      type: 'input_mouse',
      eventType: 'mouseMoved',
      x: px,
      y: py,
    });
    this.send({
      type: 'input_mouse',
      eventType: 'mouseWheel',
      x: px,
      y: py,
      deltaX: Math.max(-320, Math.min(320, Math.round(deltaX || 0))),
      deltaY: Math.max(-320, Math.min(320, Math.round(deltaY || 0))),
    });
  }

  agentType(text: string) {
    if (this.closed) return;
    for (const ch of Array.from(String(text || ''))) {
      if (ch === '\n' || ch === '\r') {
        this.sendChord(['Enter']);
      } else if (ch === '\t') {
        this.sendChord(['Tab']);
      } else if (ch === '\b') {
        this.sendChord(['Backspace']);
      } else {
        this.send({ type: 'input_keyboard', eventType: 'char', text: ch });
      }
    }
  }

  agentChord(codes: string[]) {
    if (this.closed) return;
    const list = (Array.isArray(codes) ? codes : []).filter(Boolean);
    if (list.length) this.sendChord(list);
  }

  agentClipboardGet(): string {
    return this.lastClipboard;
  }

  sendClipboard(text: string) {
    this.lastClipboard = String(text || '');
    this.send({ type: 'clipboard_set', text });
  }

  requestClipboard() {
    this.send({ type: 'clipboard_get', formats: ['text'] });
  }

  sendChord(codes: string[]) {
    for (const code of codes) {
      this.send({
        type: 'input_keyboard',
        eventType: 'keyDown',
        key: CODE_TO_KEY[code] || keyFromCode(code),
        code,
      });
    }
    for (let i = codes.length - 1; i >= 0; i -= 1) {
      const code = codes[i];
      this.send({
        type: 'input_keyboard',
        eventType: 'keyUp',
        key: CODE_TO_KEY[code] || keyFromCode(code),
        code,
      });
    }
  }

  sendCtrlAltDel() {
    this.sendChord(['ControlLeft', 'AltLeft', 'Delete']);
  }

  screenshotDataUrl(): string | null {
    if (this.closed || !this.canvas.width || !this.canvas.height) return null;
    try {
      return this.canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    this.releaseInput();
    if (this.moveFrame !== null) {
      window.cancelAnimationFrame(this.moveFrame);
      this.moveFrame = null;
    }
    try {
      this.resizeObserver?.disconnect();
    } catch {}
    this.resizeObserver = null;
    for (const cleanup of this.cleanups.splice(0)) {
      try {
        cleanup();
      } catch {}
    }
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    if (this.host.parentElement) {
      try {
        this.host.parentElement.innerHTML = '';
      } catch {}
    }
  }
}

export function createAgentRdpController(options: AgentRdpOptions): AgentRdpController {
  return new AgentRdpController(options);
}
