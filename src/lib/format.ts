import { DEFAULT_JUMP, DEFAULT_TERMINAL } from '../types';
import type { Connection, Settings, Session, ViewMode } from '../types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0 秒';
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

export function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatRelativeTime(timestamp: number | null | undefined): string {
  if (!timestamp) return '尚未连接';
  const diff = Date.now() - timestamp;
  if (diff < 45 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 48 * 60 * 60 * 1000) return '昨天';
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  const d = new Date(timestamp);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function formatDateTime(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 9) return '早上好';
  if (hour < 12) return '上午好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export function hostPort(host: string, port: number): string {
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]:${port}`;
  return `${host}:${port}`;
}

export function endpointLabel(
  host: string,
  port: number,
  ssh?: { enabled?: boolean; host?: string; user?: string; authMode?: string } | null
): string {
  if (ssh && ssh.enabled && ssh.authMode === 'password' && ssh.host) {
    return `${ssh.user ? `${ssh.user}@` : ''}${ssh.host} → 127.0.0.1:${port}`;
  }
  return hostPort(host, port);
}

export function parseQuickTarget(rawInput: string): { host: string; port: number; user: string; protocol: 'vnc' | 'rdp' | 'ssh' } {
  let raw = rawInput.trim();
  if (!raw) throw new Error('请输入要连接的主机地址');
  let protocol: 'vnc' | 'rdp' | 'ssh' = 'vnc';
  if (/^ssh:\/\//i.test(raw)) protocol = 'ssh';
  else if (/^rdp:\/\//i.test(raw)) protocol = 'rdp';
  raw = raw.replace(/^vnc:\/\//i, '').replace(/^rfb:\/\//i, '').replace(/^rdp:\/\//i, '').replace(/^ssh:\/\//i, '').replace(/\/+$/, '');
  if (!raw) throw new Error('请输入要连接的主机地址');

  let user = '';
  const at = raw.lastIndexOf('@');
  if (at >= 0) {
    user = raw.slice(0, at).trim();
    raw = raw.slice(at + 1).trim();
  }
  if (!raw) throw new Error('主机地址不能为空');

  let host = raw;
  let port = protocol === 'ssh' ? 22 : protocol === 'rdp' ? 3389 : 5900;

  const bracketMatch = /^\[([^\]]+)\](?::(:?)(\d+))?$/.exec(raw);
  if (bracketMatch) {
    host = bracketMatch[1];
    if (bracketMatch[3]) {
      const num = Number(bracketMatch[3]);
      port = bracketMatch[2] === ':' || protocol !== 'vnc' ? num : num >= 100 ? num : 5900 + num;
    }
  } else if (raw.includes('::')) {
    const idx = raw.lastIndexOf('::');
    host = raw.slice(0, idx);
    const right = raw.slice(idx + 2);
    if (!right) throw new Error('端口号不能为空');
    if (!/^\d+$/.test(right)) throw new Error('端口号必须是数字');
    port = Number(right);
  } else if (raw.includes(':')) {
    if (raw.indexOf(':') !== raw.lastIndexOf(':')) {
      throw new Error('IPv6 地址请使用 [地址]:端口 的格式');
    }
    const idx = raw.lastIndexOf(':');
    host = raw.slice(0, idx);
    const right = raw.slice(idx + 1);
    if (right !== '') {
      if (!/^\d+$/.test(right)) throw new Error('端口号必须是数字');
      const num = Number(right);
      port = protocol !== 'vnc' ? num : num >= 100 ? num : 5900 + num;
    }
  }

  host = host.trim().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('主机地址不能为空');
  if (!Number.isFinite(port) || port < 1 || port > 65535) throw new Error('端口号必须在 1–65535 之间');
  return { host, port, user, protocol };
}

export function isIPv6(host: string): boolean {
  return host.includes(':');
}

const GRADIENTS = ['aurora', 'ocean', 'sunset', 'forest', 'gold', 'rose'];

export function gradientFor(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return GRADIENTS[hash % GRADIENTS.length];
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function qualityPresetLabel(quality: number, compression: number): string {
  if (quality >= 8 && compression <= 2) return '高清';
  if (quality >= 5 && compression <= 4) return '均衡';
  if (quality <= 3 && compression >= 5) return '流畅';
  if (compression >= 7) return '省流量';
  if (quality >= 8) return '高画质';
  return '自定义';
}

export function scaleModeLabel(mode: ViewMode, zoom?: number): string {
  switch (mode) {
    case 'fit':
      return '适应窗口';
    case 'actual':
      return '原始比例';
    case 'remote':
      return '远程自适应';
    case 'custom':
      return `缩放 ${zoom ?? 100}%`;
    default:
      return '适应窗口';
  }
}

function protocolOf(value: string | undefined): 'vnc' | 'rdp' | 'ssh' {
  return value === 'rdp' ? 'rdp' : value === 'ssh' ? 'ssh' : 'vnc';
}

function terminalOf(input?: Partial<Session['terminal']> | null): Session['terminal'] {
  const jump = input?.jump || DEFAULT_JUMP;
  return {
    ...DEFAULT_TERMINAL,
    ...(input || {}),
    jump: { ...DEFAULT_JUMP, ...jump },
  };
}

export function makeSessionFromConnection(
  conn: Connection,
  settings: Settings,
  overrides: Partial<Session> = {}
): Session {
  const viewMode: ViewMode =
    conn.scaleMode === 'custom' && conn.zoom !== 100 ? 'custom' : conn.scaleMode;
  return {
    id: uid(),
    connectionId: conn.id,
    name: conn.name,
    host: conn.host,
    port: conn.port,
    username: conn.username || '',
    protocol: protocolOf(conn.protocol),
    ssh: { ...conn.ssh },
    rdp: {
      domain: conn.rdp?.domain || '',
      security: conn.rdp?.security || 'any',
      ignoreCert: conn.rdp?.ignoreCert !== false,
    },
    terminal: terminalOf(conn.terminal),
    securityMode: conn.securityMode === 'x509plain' ? 'x509plain' : 'auto',
    caCertPath: conn.caCertPath || '',
    agentSafetyMode: conn.agentSafetyMode || 'inherit',
    isDemo: false,
    hasPassword: conn.hasPassword,
    shared: conn.shared,
    viewOnly: conn.viewOnly,
    scaleMode: viewMode === 'custom' ? 'custom' : conn.scaleMode === 'fit' || conn.scaleMode === 'actual' || conn.scaleMode === 'remote' ? conn.scaleMode : settings.defaultViewMode,
    zoom: conn.zoom || 100,
    qualityLevel: conn.qualityLevel,
    compressionLevel: conn.compressionLevel,
    status: 'connecting',
    error: '',
    desktopName: '',
    width: 0,
    height: 0,
    rfbVersion: '',
    startedAt: null,
    ...overrides,
  };
}

export function makeQuickSession(host: string, port: number, user: string, settings: Settings, protocol: 'vnc' | 'ssh' = 'vnc'): Session {
  const name = host === '127.0.0.1' || host === 'localhost' ? `本地桌面 (${port})` : host;
  return {
    id: uid(),
    connectionId: null,
    name,
    host,
    port,
    username: user,
    protocol,
    ssh: { enabled: false, host: '', port: 22, user: '', keyPath: '' },
    rdp: { domain: '', security: 'any', ignoreCert: true },
    terminal: terminalOf(null),
    securityMode: 'auto',
    caCertPath: '',
    agentSafetyMode: 'inherit',
    isDemo: false,
    hasPassword: false,
    shared: settings.defaultShared,
    viewOnly: settings.defaultViewOnly,
    scaleMode: settings.defaultViewMode,
    zoom: settings.defaultZoom,
    qualityLevel: settings.defaultQuality,
    compressionLevel: settings.defaultCompression,
    status: 'connecting',
    error: '',
    desktopName: '',
    width: 0,
    height: 0,
    rfbVersion: '',
    startedAt: null,
  };
}

export function makeDemoSession(settings: Settings): Session {
  return {
    id: uid(),
    connectionId: null,
    name: 'Lumina 演示桌面',
    host: 'demo.lumina',
    port: 0,
    username: '',
    protocol: 'vnc',
    ssh: { enabled: false, host: '', port: 22, user: '', keyPath: '' },
    rdp: { domain: '', security: 'any', ignoreCert: true },
    terminal: terminalOf(null),
    securityMode: 'auto',
    caCertPath: '',
    agentSafetyMode: 'inherit',
    isDemo: true,
    hasPassword: false,
    shared: true,
    viewOnly: false,
    scaleMode: 'fit',
    zoom: 100,
    qualityLevel: 9,
    compressionLevel: 1,
    status: 'connecting',
    error: '',
    desktopName: 'Lumina 演示桌面',
    width: 0,
    height: 0,
    rfbVersion: '',
    startedAt: null,
  };
}

export function errorMessage(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err || '未知错误');
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  message = message.replace(/^Error:\s*/i, '');
  return message || '操作失败';
}

export function endReasonLabel(reason: string): string {
  const map: Record<string, string> = {
    disconnected: '会话已断开',
    'remote-closed': '远程主机关闭了连接',
    timeout: '连接超时',
    'auth-failed': '身份验证失败',
  };
  return map[reason] || '连接已断开';
}
