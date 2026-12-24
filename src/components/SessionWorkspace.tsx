import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import RFB from '@novnc/novnc';
import Guacamole from 'guacamole-common-js';
import { Terminal as TerminalIcon } from 'lucide-react';
import {
  Activity,
  Bot,
  Camera,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  Gauge,
  HardDrive,
  Info,
  Keyboard,
  Loader2,
  Lock,
  Maximize2,
  MemoryStick,
  Minimize2,
  Monitor,
  MonitorUp,
  MousePointer2,
  PanelRight,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  TriangleAlert,
  Video,
  Wifi,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Connection, HostKeyInfo, ProxyStats, RemoteMonitorStats, Session, Settings, SshTermInfo, ViewMode } from '../types';
import {
  endpointLabel,
  errorMessage,
  formatBytes,
  formatClock,
  formatRate,
  hostPort,
  qualityPresetLabel,
  scaleModeLabel,
} from '../lib/format';
import { SPECIAL_KEY_ACTIONS, VNC_KEYS, sendChord } from '../lib/vncKeys';
import { createAgentRdpController, type AgentRdpController } from '../lib/agentRdp';
import {
  buildChord,
  captureCanvasFrame,
  dispatchRemoteClick,
  dispatchRemoteMouseMove,
  dispatchRemoteWheel,
  thumbnailChanged,
  typeTextAsKeys,
} from '../lib/agentUi';
import { AgentPanel } from './AgentPanel';
import { Modal } from './Modal';
import { TerminalPane } from './TerminalPane';

interface AuthRequest {
  types: string[];
  error?: string;
  seq: number;
}

interface SessionWorkspaceProps {
  session: Session;
  active: boolean;
  fullscreen: boolean;
  settings: Settings;
  onUpdate: (patch: Partial<Session>) => void;
  onRequestClose: () => void;
  onToggleFullscreen: () => void;
  onHistoryUpdated: () => void;
  onConnectionUpdated: (conn: Connection) => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
  onSaveAsConnection?: (session: Session) => void;
  onConfigureMonitor?: (connectionId: string) => void;
  onOpenSettings?: () => void;
  reconnectSignal?: number;
}

interface TlsInfo {
  protocol: string;
  cipher: string;
  subject: string;
}

const QUALITY_PRESETS = [
  { label: '流畅', desc: '低带宽优先', q: 2, c: 8 },
  { label: '均衡', desc: '推荐设置', q: 6, c: 2 },
  { label: '高清', desc: '画质优先', q: 9, c: 1 },
];

type PanelSectionId = 'info' | 'resources' | 'keys' | 'clipboard' | 'tips';

const PANEL_SECTIONS_KEY = 'lumina.panel.collapsedSections.v2';

const DEFAULT_PANEL_SECTIONS: Record<PanelSectionId, boolean> = {
  info: false,
  resources: false,
  keys: true,
  clipboard: true,
  tips: true,
};

function loadCollapsedSections(): Record<PanelSectionId, boolean> {
  if (typeof window === 'undefined') return { ...DEFAULT_PANEL_SECTIONS };
  try {
    const raw = window.localStorage.getItem(PANEL_SECTIONS_KEY);
    if (!raw) return { ...DEFAULT_PANEL_SECTIONS };
    const parsed = JSON.parse(raw);
    return {
      info: typeof parsed?.info === 'boolean' ? parsed.info : DEFAULT_PANEL_SECTIONS.info,
      resources: typeof parsed?.resources === 'boolean' ? parsed.resources : DEFAULT_PANEL_SECTIONS.resources,
      keys: typeof parsed?.keys === 'boolean' ? parsed.keys : DEFAULT_PANEL_SECTIONS.keys,
      clipboard: typeof parsed?.clipboard === 'boolean' ? parsed.clipboard : DEFAULT_PANEL_SECTIONS.clipboard,
      tips: typeof parsed?.tips === 'boolean' ? parsed.tips : DEFAULT_PANEL_SECTIONS.tips,
    };
  } catch {
    return { ...DEFAULT_PANEL_SECTIONS };
  }
}

function PanelSubHead({
  icon,
  title,
  value,
}: {
  icon: ReactNode;
  title: string;
  value?: ReactNode;
}) {
  return (
    <div className="sp-sub-head">
      <span className="sp-sub-title">
        {icon}
        <span>{title}</span>
      </span>
      {value}
    </div>
  );
}

function PanelSectionHead({
  icon,
  title,
  collapsed,
  onToggle,
  action,
}: {
  icon: ReactNode;
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  action?: ReactNode;
}) {
  return (
    <h4 className="sp-section-head">
      <button type="button" className="sp-section-toggle" onClick={onToggle} aria-expanded={!collapsed}>
        {icon}
        <span>{title}</span>
      </button>
      {action}
      <button
        type="button"
        className="sp-collapse-btn"
        onClick={onToggle}
        aria-label={collapsed ? `展开${title}` : `收起${title}`}
        data-tooltip={collapsed ? '展开' : '收起'}
      >
        <ChevronDown size={14} />
      </button>
    </h4>
  );
}

function ElapsedClock({
  startedAt,
  enabled,
  intervalMs = 1000,
}: {
  startedAt: number;
  enabled: boolean;
  intervalMs?: number;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, startedAt, intervalMs]);
  if (!enabled || !startedAt) return <>00:00</>;
  return <>{formatClock(Math.max(0, now - startedAt))}</>;
}

function timestampSlug(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function readEffectiveZoom(client: any): number | null {
  const scale = client?._display?._scale;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) return null;
  return Math.round(scale * 100);
}

function formatRfbVersion(rfb: { _rfbVersion?: number } | null): string {
  const v = rfb?._rfbVersion;
  if (!v || !Number.isFinite(v)) return '';
  const minor = Math.round((v - 3) * 10);
  return `3.${minor}`;
}

function applyScaleTo(client: any, mode: ViewMode, zoom: number): 'unsupported' | null {
  if (!client || !client._display) return null;
  try {
    if (mode === 'remote') {
      if (!client._supportsSetDesktopSize) return 'unsupported';
      client.scaleViewport = false;
      client.clipViewport = false;
      client.resizeSession = true;
      return null;
    }
    if (mode === 'fit') {
      client.resizeSession = false;
      client.clipViewport = false;
      client.scaleViewport = true;
      return null;
    }
    client.resizeSession = false;
    client.scaleViewport = false;
    client.clipViewport = false;
    const factor = mode === 'custom' ? Math.min(4, Math.max(0.25, zoom / 100)) : 1;
    client._display._rescale(factor);
  } catch {
    // Ignore scaling errors from noVNC internals; a later resize will retry.
  }
  return null;
}

function friendlyRdpError(message: string): string {
  const text = String(message || '').trim();
  if (!text) return 'RDP 连接失败';
  if (/wrong security type|refused connection|unable to connect|connection refused|errc?connect/i.test(text)) {
    return '无法连接 RDP 服务：请检查主机地址、端口（默认 3389）以及 Windows 是否已启用远程桌面。';
  }
  if (/authentication|logon|logon failed|credentials|password|access denied|invalid user/i.test(text)) {
    return 'RDP 认证失败：请检查 Windows 用户名、密码与域名设置。';
  }
  if (/certificate|tls|ssl/i.test(text)) {
    return `RDP TLS 连接失败：${text}`;
  }
  return `RDP 连接失败：${text}`;
}

function reconnectLimit(protocol: string, configured: number, hadSession = false): number {
  const base = Math.max(1, Number(configured) || 1);
  return (protocol === 'rdp' || protocol === 'ssh') && hadSession ? Math.max(base, 120) : base;
}

function rdpViewportSize(host: HTMLElement | null): { width: number; height: number } {
  if (!host) return { width: 0, height: 0 };
  const outer = host.parentElement;
  const width = outer && outer.clientWidth > 0 ? outer.clientWidth : host.clientWidth;
  const height = outer && outer.clientHeight > 0 ? outer.clientHeight : host.clientHeight;
  return { width, height };
}

function applyRdpScale(display: any, host: HTMLElement | null, mode: ViewMode, zoom: number): number | null {
  if (!display || !host) return null;
  try {
    const width = Number(display.getWidth?.()) || 0;
    const height = Number(display.getHeight?.()) || 0;
    if (!width || !height) return null;
    let scale = 1;
    if (mode === 'fit' || mode === 'remote') {
      const viewport = rdpViewportSize(host);
      const availW = viewport.width > 0 ? Math.max(1, viewport.width - 0.5) : width;
      const availH = viewport.height > 0 ? Math.max(1, viewport.height - 0.5) : height;
      scale = Math.min(availW / width, availH / height);
      scale = Math.min(4, Math.max(0.1, scale));
    } else if (mode === 'custom') {
      scale = Math.min(4, Math.max(0.25, zoom / 100));
    }
    display.scale(scale);
    return Math.round(scale * 100);
  } catch {
    return null;
  }
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function SessionWorkspace({
  session,
  active,
  fullscreen,
  settings,
  onUpdate,
  onRequestClose,
  onToggleFullscreen,
  onHistoryUpdated,
  onConnectionUpdated,
  onNotify,
  onSaveAsConnection,
  onConfigureMonitor,
  onOpenSettings,
  reconnectSignal = 0,
}: SessionWorkspaceProps) {
  const latestRef = useLatest({
    session,
    settings,
    onUpdate,
    onRequestClose,
    onToggleFullscreen,
    onHistoryUpdated,
    onConnectionUpdated,
    onNotify,
    active,
    fullscreen,
  });
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;

  const targetRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<any>(null);
  const rdpClientRef = useRef<any>(null);
  const rdpDisplayRef = useRef<any>(null);
  const rdpTunnelRef = useRef<any>(null);
  const rdpHostRef = useRef<HTMLDivElement | null>(null);
  const rdpScaleRef = useRef<(() => void) | null>(null);
  const rdpAgentControllerRef = useRef<AgentRdpController | null>(null);
  const rdpIdRef = useRef<string | null>(null);
  const clipboardHistoryRef = useRef<string[]>([]);
  const agentThumbRef = useRef<string | null>(null);
  const sshTermIdRef = useRef<string | null>(null);
  const sshSizeRef = useRef({ cols: 120, rows: 32 });
  const proxyIdRef = useRef<string | null>(null);
  const attemptRef = useRef(0);
  const manualRef = useRef(false);
  const mountedRef = useRef(true);
  const authFailedRef = useRef(false);
  const securityHandledRef = useRef(false);
  const fatalRef = useRef(false);
  const proxyClosedRef = useRef<{ reason: string; message: string } | null>(null);
  const pendingCredsRef = useRef<{ username?: string; password?: string; target?: string } | null>(null);
  const pendingSaveRef = useRef<{ connectionId: string; password: string; username: string } | null>(null);
  const lastAuthTypesRef = useRef<string[]>([]);
  const reconnectCountRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const connectedOnceRef = useRef(false);
  const historyRecordedRef = useRef(false);
  const freshRef = useRef(false);
  const discardRecordingRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordTokenRef = useRef<string | null>(null);
  const recordAppendChainRef = useRef<Promise<void>>(Promise.resolve());
  const recordAppendErrorRef = useRef('');
  const recordBytesRef = useRef(0);
  const recordDrawTimerRef = useRef<number | null>(null);
  const recordCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recordStartedRef = useRef(0);
  const foregroundRef = useRef(true);

  const [connectNonce, setConnectNonce] = useState(0);
  const [authReq, setAuthReq] = useState<AuthRequest | null>(null);
  const [stats, setStats] = useState<ProxyStats | null>(null);
  const [monitorStats, setMonitorStats] = useState<RemoteMonitorStats | null>(null);
  const monitorIdRef = useRef<string | null>(null);
  const [rxHistory, setRxHistory] = useState<number[]>([]);
  const [tlsInfo, setTlsInfo] = useState<TlsInfo | null>(null);
  const [panelOpen, setPanelOpen] = useState(() => typeof window === 'undefined' || window.innerWidth > 1180);
  const [agentOpen, setAgentOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<PanelSectionId, boolean>>(loadCollapsedSections);
  const toggleSection = useCallback((id: PanelSectionId) => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(PANEL_SECTIONS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);
  const [qualityOpen, setQualityOpen] = useState(false);
  const qualityRef = useRef<HTMLDivElement>(null);
  const [effectiveZoom, setEffectiveZoom] = useState<number | null>(null);
  const [sshTermId, setSshTermId] = useState<string | null>(null);
  const [sshInfo, setSshInfo] = useState<SshTermInfo | null>(null);
  const [hostKeyPrompt, setHostKeyPrompt] = useState<{ hostKey: HostKeyInfo; message: string; changed: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const [documentVisible, setDocumentVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  const [clipboardHistory, setClipboardHistory] = useState<string[]>([]);
  clipboardHistoryRef.current = clipboardHistory;
  const [fsUiVisible, setFsUiVisible] = useState(true);
  const fsTimerRef = useRef<number | null>(null);
  const authSeqRef = useRef(0);

  /* ----------------------------- history ----------------------------- */

  const recordHistory = useCallback((status: 'connected' | 'error' | 'disconnected', error = '') => {
    if (historyRecordedRef.current) return;
    historyRecordedRef.current = true;
    const s = sessionRef.current;
    const startedAt = startedAtRef.current || Date.now();
    const endedAt = Date.now();
    window.lumina.history
      .add({
        connectionId: s.connectionId,
        name: s.name,
        host: s.isDemo ? 'demo.lumina' : s.host,
        port: s.port,
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        status,
        error,
      })
      .then(() => latestRef.current.onHistoryUpdated())
      .catch(() => {});
  }, [latestRef]);

  const notifyBackground = useCallback((title: string, body: string) => {
    if (!settingsRef.current.notifications) return;
    if (typeof document !== 'undefined' && document.hasFocus()) return;
    try {
      if (typeof Notification !== 'undefined') {
        new Notification(title, { body, silent: false });
      }
    } catch {
      // Notifications are best-effort.
    }
  }, []);

  const scheduleReconnect = useCallback(
    (reasonText: string) => {
      const s = settingsRef.current;
      const hadSession = connectedOnceRef.current;
      const isDropped = (sessionRef.current.protocol === 'rdp' || sessionRef.current.protocol === 'ssh') && hadSession;
      const max = reconnectLimit(sessionRef.current.protocol, s.autoReconnectAttempts, hadSession);
      if (!s.autoReconnect || reconnectCountRef.current >= max) {
        const wasConnected = connectedOnceRef.current;
        const message = reasonText || '连接已断开';
        latestRef.current.onUpdate({ status: 'error', error: message });
        recordHistory(wasConnected ? 'disconnected' : 'error', wasConnected ? '' : message);
        notifyBackground(`会话已断开：${sessionRef.current.name}`, message);
        return;
      }
      reconnectCountRef.current += 1;
      const n = reconnectCountRef.current;
      const delay = Math.min(isDropped ? 4000 : 8000, 800 * 2 ** (n - 1));
      const seconds = delay >= 1000 ? Math.round(delay / 1000) : (delay / 1000).toFixed(1);
      const message = `${reasonText || '连接已断开'} · 将在 ${seconds} 秒后进行第 ${n}/${max} 次重连`;
      latestRef.current.onUpdate({ status: 'reconnecting', error: message });
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!mountedRef.current) return;
        setConnectNonce((v) => v + 1);
      }, delay);
    },
    [latestRef, notifyBackground, recordHistory]
  );

  /* ----------------------------- proxy events ----------------------------- */

  useEffect(() => {
    const offStats = window.lumina.vnc.onStats((incoming) => {
      if (incoming.proxyId !== proxyIdRef.current || !foregroundRef.current) return;
      setStats(incoming);
      setRxHistory((prev) => [...prev.slice(-47), incoming.rxRate]);
    });
    const offTls = window.lumina.vnc.onTls((info) => {
      if (info.proxyId !== proxyIdRef.current) return;
      setTlsInfo({ protocol: info.protocol, cipher: info.cipher, subject: info.subject });
    });
    const offMonitor = window.lumina.monitor.onStats((incoming) => {
      if (incoming.monitorId !== monitorIdRef.current) return;
      setMonitorStats(incoming);
    });
    const offClosed = window.lumina.vnc.onClosed((event) => {
      if (event.proxyId !== proxyIdRef.current) return;
      proxyClosedRef.current = event;
      if (manualRef.current || !mountedRef.current) return;
      if (authFailedRef.current || securityHandledRef.current) return;
      if (event.reason === 'security-error') {
        securityHandledRef.current = true;
        fatalRef.current = true;
        const message = event.message || '安全连接失败';
        latestRef.current.onUpdate({ status: 'error', error: message });
        recordHistory(connectedOnceRef.current ? 'disconnected' : 'error', connectedOnceRef.current ? '' : message);
      } else if (event.reason === 'auth-failed') {
        authFailedRef.current = true;
        securityHandledRef.current = true;
        authSeqRef.current += 1;
        const s = sessionRef.current;
        const types = lastAuthTypesRef.current.length
          ? lastAuthTypesRef.current
          : s.securityMode === 'x509plain' || s.username
            ? ['username', 'password']
            : ['password'];
        setAuthReq({ types, error: event.message || '身份验证失败', seq: authSeqRef.current });
        latestRef.current.onUpdate({ status: 'auth-failed', error: event.message || '身份验证失败' });
        pendingCredsRef.current = null;
      }
    });
    return () => {
      offStats();
      offTls();
      offMonitor();
      offClosed();
    };
  }, [latestRef, recordHistory]);

  /* ----------------------------- connect lifecycle ----------------------------- */

  useEffect(() => {
    if (sessionRef.current.protocol !== 'vnc') return;
    const attempt = ++attemptRef.current;
    let cancelled = false;
    manualRef.current = false;
    securityHandledRef.current = false;
    authFailedRef.current = false;
    fatalRef.current = false;
    proxyClosedRef.current = null;

    const isFresh = freshRef.current;
    freshRef.current = false;
    if (isFresh) {
      startedAtRef.current = null;
      connectedOnceRef.current = false;
      historyRecordedRef.current = false;
      pendingSaveRef.current = null;
    }

    const retrying = reconnectCountRef.current > 0;
    const s = sessionRef.current;
    latestRef.current.onUpdate({
      status: retrying ? 'reconnecting' : 'connecting',
      error: retrying
        ? `正在重新连接（${reconnectCountRef.current}/${reconnectLimit(sessionRef.current.protocol, settingsRef.current.autoReconnectAttempts, connectedOnceRef.current)}）…`
        : '',
      ...(isFresh ? { width: 0, height: 0, rfbVersion: '', desktopName: '' } : {}),
    });
    setAuthReq(null);
    setTlsInfo(null);
    setStats(null);
    setRxHistory([]);
    setEffectiveZoom(null);

    let rfb: any = null;
    let proxyId: string | null = null;

    const handleConnected = () => {
      if (cancelled || attempt !== attemptRef.current) return;
      connectedOnceRef.current = true;
      reconnectCountRef.current = 0;
      if (!startedAtRef.current) startedAtRef.current = Date.now();
      historyRecordedRef.current = false;
      pendingCredsRef.current = null;
      lastAuthTypesRef.current = [];
      authFailedRef.current = false;
      securityHandledRef.current = false;
      const width = Number(rfb?._fbWidth) || 0;
      const height = Number(rfb?._fbHeight) || 0;
      const desktopName = rfb?._fbName || sessionRef.current.name;
      const rfbVersion = formatRfbVersion(rfb);
      latestRef.current.onUpdate({
        status: 'connected',
        error: '',
        width,
        height,
        desktopName,
        rfbVersion,
        startedAt: startedAtRef.current,
      });
      try {
        rfb.viewOnly = sessionRef.current.viewOnly;
        rfb.qualityLevel = sessionRef.current.qualityLevel;
        rfb.compressionLevel = sessionRef.current.compressionLevel;
        const result = applyScaleTo(rfb, sessionRef.current.scaleMode, sessionRef.current.zoom);
        if (result === 'unsupported' && sessionRef.current.scaleMode === 'remote') {
          latestRef.current.onUpdate({ scaleMode: 'fit' });
          applyScaleTo(rfb, 'fit', 100);
          latestRef.current.onNotify('远程主机不支持自适应分辨率，已切换为“适应窗口”', 'info');
        }
      } catch {}
      const pendingSave = pendingSaveRef.current;
      pendingSaveRef.current = null;
      if (pendingSave && pendingSave.password) {
        (async () => {
          try {
            let updated = await window.lumina.connections.setPassword(pendingSave.connectionId, pendingSave.password);
            if (!updated) return;
            if ((pendingSave.username || '') !== (updated.username || '')) {
              updated = await window.lumina.connections.save({
                ...(updated as any),
                username: pendingSave.username || '',
              });
            }
            latestRef.current.onUpdate({
              hasPassword: true,
              ...(pendingSave.username ? { username: pendingSave.username } : {}),
            });
            latestRef.current.onConnectionUpdated(updated);
          } catch (err) {
            latestRef.current.onNotify(`保存凭据失败：${errorMessage(err)}`, 'error');
          }
        })();
      }
      const cur = sessionRef.current;
      if (cur.connectionId) {
        window.lumina.connections
          .touch(cur.connectionId)
          .then((updated) => {
            if (updated) latestRef.current.onConnectionUpdated(updated);
          })
          .catch(() => {});
      }
      window.setTimeout(() => {
        if (cancelled || attempt !== attemptRef.current) return;
        if (!latestRef.current.active) return;
        if (authFailedRef.current) return;
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl.closest('.modal-backdrop')) return;
        try {
          rfbRef.current?.focus?.({ preventScroll: true });
        } catch {}
      }, 120);
      window.setTimeout(() => {
        if (cancelled || attempt !== attemptRef.current) return;
        const zoom = readEffectiveZoom(rfbRef.current);
        if (zoom !== null) setEffectiveZoom(zoom);
      }, 80);
    };

    const handleDisconnected = (event: any) => {
      const evaluate = () => {
        if (cancelled || manualRef.current || attempt !== attemptRef.current) return;
        if (!mountedRef.current) return;
        if (authFailedRef.current || securityHandledRef.current || fatalRef.current) return;
        const closed = proxyClosedRef.current;
        let message = '';
        if (closed && closed.message && closed.reason !== 'ws-closed' && closed.reason !== 'local-close') {
          message = closed.message;
        }
        if (!message) {
          const clean = Boolean(event?.detail?.clean);
          if (connectedOnceRef.current) message = clean ? '远程主机关闭了连接' : '与远程主机的连接已断开';
          else message = '无法完成 VNC 握手，或连接被远程主机拒绝';
        }
        scheduleReconnect(message);
      };
      // Give a fatal proxy error (TLS verification, auth rejected, ...) a brief
      // moment to arrive over IPC before scheduling an automatic reconnect.
      if (proxyClosedRef.current) evaluate();
      else window.setTimeout(evaluate, 160);
    };

    const handleCredentialsRequired = (event: any) => {
      if (cancelled || attempt !== attemptRef.current) return;
      const types: string[] = Array.isArray(event?.detail?.types) && event.detail.types.length ? event.detail.types : ['password'];
      lastAuthTypesRef.current = types;
      authSeqRef.current += 1;
      setAuthReq({ types, error: '', seq: authSeqRef.current });
      latestRef.current.onUpdate({ status: 'auth', error: '' });
    };

    const handleSecurityFailure = (event: any) => {
      if (cancelled || attempt !== attemptRef.current) return;
      const status = event?.detail?.status;
      const reason = String(event?.detail?.reason || '').trim();
      securityHandledRef.current = true;
      if (status === 1) {
        authFailedRef.current = true;
        pendingCredsRef.current = null;
        pendingSaveRef.current = null;
        authSeqRef.current += 1;
        const s = sessionRef.current;
        const types = lastAuthTypesRef.current.length
          ? lastAuthTypesRef.current
          : s.securityMode === 'x509plain' || s.username
            ? ['username', 'password']
            : ['password'];
        const message = reason ? `身份验证失败：${reason}` : '身份验证失败：用户名或密码错误';
        setAuthReq({ types, error: message, seq: authSeqRef.current });
        latestRef.current.onUpdate({ status: 'auth-failed', error: message });
      } else {
        fatalRef.current = true;
        const message = `安全协商失败：${reason || '服务器与客户端没有共同支持的安全类型'}`;
        latestRef.current.onUpdate({ status: 'error', error: message });
        recordHistory(connectedOnceRef.current ? 'disconnected' : 'error', connectedOnceRef.current ? '' : message);
      }
    };

    const handleDesktopName = (event: any) => {
      if (cancelled || attempt !== attemptRef.current) return;
      const name = event?.detail?.name;
      if (name) latestRef.current.onUpdate({ desktopName: name });
    };

    const handleClipboard = (event: any) => {
      if (cancelled || attempt !== attemptRef.current) return;
      const text = String(event?.detail?.text ?? '');
      if (!text) return;
      setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
      if (settingsRef.current.clipboardSync) {
        window.lumina.clipboard.writeText(text).catch(() => {});
        latestRef.current.onNotify('已同步远程剪贴板到本机', 'info');
      }
    };

    const handleBell = () => {
      if (cancelled || attempt !== attemptRef.current) return;
      if (!settingsRef.current.bellSound) return;
      try {
        const Ctor = window.AudioContext || (window as any).webkitAudioContext;
        if (Ctor) {
          const ctx = new Ctor();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = 880;
          gain.gain.setValueAtTime(0.0001, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
          osc.connect(gain).connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.36);
          osc.onended = () => ctx.close().catch(() => {});
        }
      } catch {}
      latestRef.current.onNotify('远程主机响铃', 'info');
    };

    const start = async () => {
      try {
        const opened = await window.lumina.vnc.open({
          demo: s.isDemo,
          host: s.host,
          port: s.port,
          ssh: s.ssh,
          connectionId: s.connectionId || undefined,
          security: { mode: s.securityMode, caCertPath: s.caCertPath },
          label: s.name,
        });
        if (cancelled || attempt !== attemptRef.current) {
          window.lumina.vnc.close(opened.proxyId).catch(() => {});
          return;
        }
        proxyId = opened.proxyId;
        proxyIdRef.current = opened.proxyId;

        let credentials: Record<string, string> | undefined = pendingCredsRef.current
          ? { ...pendingCredsRef.current }
          : undefined;
        if (!credentials && s.connectionId && s.hasPassword) {
          try {
            const stored = await window.lumina.connections.revealPassword(s.connectionId);
            if (cancelled || attempt !== attemptRef.current) return;
            if (stored.password) {
              credentials = { password: stored.password };
              if (s.username) credentials.username = s.username;
            }
          } catch {}
        }
        if (cancelled || attempt !== attemptRef.current) return;

        const target = targetRef.current;
        if (!target) return;
        target.innerHTML = '';
        const client = new RFB(target, opened.wsUrl, {
          credentials,
          shared: s.shared,
        });
        rfb = client;
        rfbRef.current = client;
        client.background = '#080a12';
        client.focusOnClick = true;
        client.viewOnly = sessionRef.current.viewOnly;
        client.qualityLevel = sessionRef.current.qualityLevel;
        client.compressionLevel = sessionRef.current.compressionLevel;
        applyScaleTo(client, sessionRef.current.scaleMode, sessionRef.current.zoom);

        client.addEventListener('connect', handleConnected);
        client.addEventListener('disconnect', handleDisconnected);
        client.addEventListener('credentialsrequired', handleCredentialsRequired);
        client.addEventListener('securityfailure', handleSecurityFailure);
        client.addEventListener('desktopname', handleDesktopName);
        client.addEventListener('clipboard', handleClipboard);
        client.addEventListener('bell', handleBell);
      } catch (err) {
        if (cancelled || attempt !== attemptRef.current) return;
        scheduleReconnect(errorMessage(err));
      }
    };

    start();

    return () => {
      cancelled = true;
      manualRef.current = true;
      if (rfb) {
        try {
          rfb.removeEventListener('connect', handleConnected);
          rfb.removeEventListener('disconnect', handleDisconnected);
          rfb.removeEventListener('credentialsrequired', handleCredentialsRequired);
          rfb.removeEventListener('securityfailure', handleSecurityFailure);
          rfb.removeEventListener('desktopname', handleDesktopName);
          rfb.removeEventListener('clipboard', handleClipboard);
          rfb.removeEventListener('bell', handleBell);
        } catch {}
        if (rfb._rfbConnectionState !== 'disconnected') {
          try {
            rfb.disconnect();
          } catch {}
        }
        try {
          rfb._screen?.remove();
        } catch {}
        if (rfbRef.current === rfb) rfbRef.current = null;
      }
      if (targetRef.current) targetRef.current.innerHTML = '';
      if (proxyId) {
        window.lumina.vnc.close(proxyId).catch(() => {});
        if (proxyIdRef.current === proxyId) proxyIdRef.current = null;
      }
    };
  }, [connectNonce, latestRef, recordHistory, scheduleReconnect]);

  /* ----------------------------- RDP connect lifecycle ----------------------------- */

  useEffect(() => {
    if (session.protocol !== 'rdp') return;
    const attempt = ++attemptRef.current;
    let cancelled = false;
    manualRef.current = false;
    securityHandledRef.current = false;
    authFailedRef.current = false;
    fatalRef.current = false;
    proxyClosedRef.current = null;

    const isFresh = freshRef.current;
    freshRef.current = false;
    if (isFresh) {
      startedAtRef.current = null;
      connectedOnceRef.current = false;
      historyRecordedRef.current = false;
      pendingSaveRef.current = null;
    }

    const s = sessionRef.current;
    const retrying = reconnectCountRef.current > 0;
    latestRef.current.onUpdate({
      status: retrying ? 'reconnecting' : 'connecting',
      error: retrying
        ? `正在重新连接（${reconnectCountRef.current}/${reconnectLimit(sessionRef.current.protocol, settingsRef.current.autoReconnectAttempts, connectedOnceRef.current)}）…`
        : '',
      ...(isFresh ? { width: 0, height: 0, rfbVersion: '', desktopName: s.name } : {}),
    });
    setAuthReq(null);
    setTlsInfo(null);
    setStats(null);
    setRxHistory([]);
    setEffectiveZoom(null);
    setMonitorStats(null);

    let rdpId: string | null = null;
    let client: any = null;
    let tunnel: any = null;
    let display: any = null;
    let host: HTMLDivElement | null = null;
    let displayEl: HTMLElement | null = null;
    let mouse: any = null;
    let keyboard: any = null;
    let resizeObserver: ResizeObserver | null = null;
    let lastError = '';
    let rdpConnected = false;
    let agentController: AgentRdpController | null = null;
    let resizeTimer: number | null = null;
    let resizeRetryTimer: number | null = null;
    let resizeTargetW = 0;
    let resizeTargetH = 0;
    let resizeTries = 0;
    let lastResizeAt = 0;

    const focusHandler = () => {
      try {
        displayEl?.focus({ preventScroll: true });
      } catch {}
    };

    const disconnectRdp = () => {
      rdpConnected = false;
      if (agentController) {
        try {
          agentController.destroy();
        } catch {}
        if (rdpAgentControllerRef.current === agentController) rdpAgentControllerRef.current = null;
        agentController = null;
      }
      if (resizeTimer) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      if (resizeRetryTimer) {
        window.clearTimeout(resizeRetryTimer);
        resizeRetryTimer = null;
      }
      try {
        if (mouse) mouse.onmousedown = mouse.onmouseup = mouse.onmousemove = null;
      } catch {}
      try {
        if (keyboard) {
          keyboard.onkeydown = null;
          keyboard.onkeyup = null;
        }
      } catch {}
      try {
        resizeObserver?.disconnect();
      } catch {}
      try {
        if (displayEl) displayEl.removeEventListener('mousedown', focusHandler);
      } catch {}
      if (client) {
        try {
          client.onstatechange = null;
          client.onerror = null;
          client.onclipboard = null;
          client.disconnect();
        } catch {}
      }
      if (tunnel) {
        try {
          tunnel.disconnect();
        } catch {}
      }
      if (rdpId) {
        window.lumina.rdp.close(rdpId).catch(() => {});
        if (rdpClientRef.current === client) rdpClientRef.current = null;
        rdpId = null;
      }
      rdpIdRef.current = null;
      if (rdpDisplayRef.current === display) rdpDisplayRef.current = null;
      if (rdpTunnelRef.current === tunnel) rdpTunnelRef.current = null;
      if (rdpHostRef.current === host) rdpHostRef.current = null;
      rdpScaleRef.current = null;
      if (targetRef.current) targetRef.current.innerHTML = '';
    };

    (async () => {
      try {
        const target = targetRef.current;
        if (!target) return;
        if (!s.connectionId) throw new Error('RDP 连接需要先保存为常用连接并填写主机、用户名与密码');
        const opened = await window.lumina.rdp.open({
          connectionId: s.connectionId,
          width: target.clientWidth || s.width || 1280,
          height: target.clientHeight || s.height || 800,
          enableAutomation: Boolean(settingsRef.current.agentEnableUia),
        });
        if (cancelled) {
          window.lumina.rdp.close(opened.rdpId).catch(() => {});
          return;
        }
        rdpId = opened.rdpId;
        rdpIdRef.current = opened.rdpId;
        if (opened.engine === 'agent') {
          let dropHandled = false;
          const controller = createAgentRdpController({
            wsUrl: opened.wsUrl,
            target,
            getState: () => ({
              viewOnly: sessionRef.current.viewOnly,
              scaleMode: sessionRef.current.scaleMode,
              zoom: sessionRef.current.zoom,
            }),
            onStatus: (status) => {
              if (cancelled) return;
              if (status.width && status.height) {
                const cur = sessionRef.current;
                if (cur.width !== status.width || cur.height !== status.height) {
                  latestRef.current.onUpdate({ width: status.width, height: status.height });
                }
              }
              if (!status.connected && !dropHandled && !manualRef.current) {
                dropHandled = true;
                rdpConnected = false;
                scheduleReconnect('RDP 会话已断开');
              }
            },
            onClipboard: (text) => {
              window.lumina.clipboard
                .writeText(text)
                .then(() => {
                  latestRef.current.onNotify('已同步远程剪贴板到本机', 'info');
                  setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
                })
                .catch(() => {});
            },
            onZoom: (pct) => {
              if (!cancelled) setEffectiveZoom(pct);
            },
            onDisconnected: (message) => {
              lastError = message;
              rdpConnected = false;
              if (dropHandled || cancelled || manualRef.current) return;
              dropHandled = true;
              scheduleReconnect(message);
            },
            onConnected: () => {
              if (cancelled) return;
              rdpConnected = true;
            },
          });
          agentController = controller;
          rdpAgentControllerRef.current = controller;
          rdpConnected = true;
          if (sessionRef.current.scaleMode === 'remote') {
            latestRef.current.onUpdate({ scaleMode: 'fit' });
          }
          rdpScaleRef.current = () => {
            if (cancelled || !agentController) return;
            const pct = agentController.applyScale(sessionRef.current.scaleMode, sessionRef.current.zoom);
            if (pct !== null) setEffectiveZoom(pct);
          };
          connectedOnceRef.current = true;
          reconnectCountRef.current = 0;
          if (!startedAtRef.current) startedAtRef.current = Date.now();
          historyRecordedRef.current = false;
          const viewport = opened.viewport || { width: s.width || 1280, height: s.height || 800 };
          latestRef.current.onUpdate({
            status: 'connected',
            error: '',
            width: viewport.width,
            height: viewport.height,
            desktopName: sessionRef.current.name,
            rfbVersion: '',
            rdpEngine: 'agent',
            startedAt: startedAtRef.current,
          });
          rdpScaleRef.current?.();
          controller.focus();
          const cur = sessionRef.current;
          if (cur.connectionId) {
            window.lumina.connections
              .touch(cur.connectionId)
              .then((updated) => {
                if (updated) latestRef.current.onConnectionUpdated(updated);
              })
              .catch(() => {});
          }
          return;
        }
        tunnel = new Guacamole.WebSocketTunnel(opened.wsUrl);
        client = new Guacamole.Client(tunnel);
        rdpTunnelRef.current = tunnel;
        rdpClientRef.current = client;
        display = client.getDisplay();
        rdpDisplayRef.current = display;
        displayEl = display.getElement();
        const displayElement = displayEl as HTMLElement;

        target.innerHTML = '';
        host = document.createElement('div');
        host.className = 'rdp-host';
        const inner = document.createElement('div');
        inner.className = 'rdp-scroll-inner';
        inner.appendChild(displayElement);
        host.appendChild(inner);
        target.appendChild(host);
        rdpHostRef.current = host;
        displayElement.tabIndex = 0;
        displayElement.style.outline = 'none';

        const attemptRemoteResize = (): boolean => {
          if (cancelled || !client || !host || !rdpConnected) return false;
          if (!latestRef.current.active) return false;
          const currentMode = sessionRef.current.scaleMode;
          if (currentMode !== 'fit' && currentMode !== 'remote') return false;
          const viewport = rdpViewportSize(host);
          const rawW = Math.floor(viewport.width);
          const rawH = Math.floor(viewport.height);
          if (rawW <= 0 || rawH <= 0 || host.getClientRects().length === 0) return false;
          const w = Math.max(640, rawW);
          const h = Math.max(480, rawH);
          const currentW = Number(display.getWidth?.()) || 0;
          const currentH = Number(display.getHeight?.()) || 0;
          if (Math.abs(w - currentW) < 2 && Math.abs(h - currentH) < 2) {
            resizeTries = 0;
            resizeTargetW = w;
            resizeTargetH = h;
            return false;
          }
          if (resizeTargetW !== w || resizeTargetH !== h) {
            resizeTargetW = w;
            resizeTargetH = h;
            resizeTries = 0;
          }
          const now = Date.now();
          if (resizeTries >= 3 || (resizeTries > 0 && now - lastResizeAt < 800)) return false;
          resizeTries += 1;
          lastResizeAt = now;
          try {
            client.sendSize(w, h);
          } catch {}
          if (resizeRetryTimer) window.clearTimeout(resizeRetryTimer);
          resizeRetryTimer = window.setTimeout(() => {
            resizeRetryTimer = null;
            if (cancelled || !rdpConnected) return;
            const curW = Number(display.getWidth?.()) || 0;
            const curH = Number(display.getHeight?.()) || 0;
            if (Math.abs(resizeTargetW - curW) >= 2 || Math.abs(resizeTargetH - curH) >= 2) {
              attemptRemoteResize();
            }
          }, 900);
          return true;
        };

        const scheduleRemoteResize = (delay = 180) => {
          if (resizeTimer) {
            window.clearTimeout(resizeTimer);
            resizeTimer = null;
          }
          const mode = sessionRef.current.scaleMode;
          if (mode !== 'fit' && mode !== 'remote') return;
          if (!client || !host || cancelled) return;
          resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            attemptRemoteResize();
          }, delay);
        };

        const applyScale = () => {
          const pct = applyRdpScale(display, host, sessionRef.current.scaleMode, sessionRef.current.zoom);
          if (pct !== null) setEffectiveZoom(pct);
          scheduleRemoteResize();
        };
        rdpScaleRef.current = applyScale;
        applyScale();

        resizeObserver = new ResizeObserver(() => applyScale());
        resizeObserver.observe(host);

        display.onresize = (w: number, h: number) => {
          if (cancelled) return;
          latestRef.current.onUpdate({ width: w, height: h });
          applyScale();
        };

        mouse = new Guacamole.Mouse(displayElement);
        const sendMouse = (state: any) => {
          if (sessionRef.current.viewOnly || sessionRef.current.status !== 'connected') return;
          try {
            client.sendMouseState(state, true);
          } catch {}
        };
        mouse.onmousedown = mouse.onmouseup = mouse.onmousemove = sendMouse;
        displayElement.addEventListener('mousedown', focusHandler);

        keyboard = new Guacamole.Keyboard(displayElement);
        keyboard.onkeydown = (keysym: number) => {
          if (sessionRef.current.viewOnly || sessionRef.current.status !== 'connected') return false;
          try {
            client.sendKeyEvent(true, keysym);
          } catch {}
          return false;
        };
        keyboard.onkeyup = (keysym: number) => {
          if (sessionRef.current.viewOnly || sessionRef.current.status !== 'connected') return false;
          try {
            client.sendKeyEvent(false, keysym);
          } catch {}
          return false;
        };

        client.onclipboard = (stream: any, mimetype: string) => {
          if (!/^text\//i.test(String(mimetype || ''))) return;
          try {
            const reader = new Guacamole.StringReader(stream);
            let text = '';
            reader.ontext = (chunk: string) => {
              text += chunk;
            };
            reader.onend = () => {
              if (!text) return;
              window.lumina.clipboard
                .writeText(text)
                .then(() => {
                  latestRef.current.onNotify('已同步远程剪贴板到本机', 'info');
                  setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
                })
                .catch(() => {});
            };
          } catch {}
        };

        client.onerror = (status: any) => {
          lastError = friendlyRdpError(status?.message || '');
        };

        tunnel.onerror = (status: any) => {
          lastError = friendlyRdpError(status?.message || lastError || 'RDP 连接已断开');
          if (cancelled) return;
          scheduleReconnect(lastError);
        };

        client.onstatechange = (state: number) => {
          if (cancelled || attempt !== attemptRef.current) return;
          if (state === Guacamole.Client.State.CONNECTED) {
            rdpConnected = true;
            connectedOnceRef.current = true;
            reconnectCountRef.current = 0;
            if (!startedAtRef.current) startedAtRef.current = Date.now();
            historyRecordedRef.current = false;
            latestRef.current.onUpdate({
              status: 'connected',
              error: '',
              width: display.getWidth() || 0,
              height: display.getHeight() || 0,
              desktopName: sessionRef.current.name,
              rfbVersion: '',
              startedAt: startedAtRef.current,
            });
            applyScale();
            try {
              displayElement.focus({ preventScroll: true });
            } catch {}
            const cur = sessionRef.current;
            if (cur.connectionId) {
              window.lumina.connections
                .touch(cur.connectionId)
                .then((updated) => {
                  if (updated) latestRef.current.onConnectionUpdated(updated);
                })
                .catch(() => {});
            }
          } else if (state === Guacamole.Client.State.DISCONNECTED) {
            rdpConnected = false;
            if (manualRef.current) return;
            scheduleReconnect(lastError || 'RDP 会话已断开');
          }
        };

        client.connect('');
      } catch (err) {
        if (!cancelled) scheduleReconnect(errorMessage(err));
      }
    })();

    return () => {
      cancelled = true;
      manualRef.current = true;
      const wasConnected = connectedOnceRef.current && !historyRecordedRef.current;
      disconnectRdp();
      if (wasConnected) recordHistory('disconnected', '');
    };
  }, [session.protocol, connectNonce, latestRef, recordHistory, scheduleReconnect]);

  /* ----------------------------- SSH terminal lifecycle ----------------------------- */

  useEffect(() => {
    if (session.protocol !== 'ssh') return;
    const attempt = ++attemptRef.current;
    let cancelled = false;
    manualRef.current = false;
    securityHandledRef.current = false;
    authFailedRef.current = false;
    fatalRef.current = false;
    proxyClosedRef.current = null;

    const isFresh = freshRef.current;
    freshRef.current = false;
    if (isFresh) {
      startedAtRef.current = null;
      connectedOnceRef.current = false;
      historyRecordedRef.current = false;
      pendingSaveRef.current = null;
    }

    const s = sessionRef.current;
    if (!s.connectionId) {
      latestRef.current.onUpdate({ status: 'error', error: 'SSH 快捷连接请先保存为常用连接并填写认证信息' });
      return;
    }
    const retrying = reconnectCountRef.current > 0;
    latestRef.current.onUpdate({
      status: retrying ? 'reconnecting' : 'connecting',
      error: retrying
        ? `正在重新连接（${reconnectCountRef.current}/${reconnectLimit(sessionRef.current.protocol, settingsRef.current.autoReconnectAttempts, connectedOnceRef.current)}）…`
        : '',
      ...(isFresh ? { width: 0, height: 0, rfbVersion: '', desktopName: s.name } : {}),
    });
    setAuthReq(null);
    setTlsInfo(null);
    setHostKeyPrompt(null);
    setSshInfo(null);
    setSshTermId(null);

    let termId: string | null = null;
    let offClosed: (() => void) | null = null;

    (async () => {
      try {
        const cols = Math.max(20, sshSizeRef.current.cols || 120);
        const rows = Math.max(5, sshSizeRef.current.rows || 32);
        const res = await window.lumina.sshTerm.open({ connectionId: s.connectionId!, cols, rows });
        if (cancelled) {
          if (res && res.ok && res.termId) window.lumina.sshTerm.close(res.termId).catch(() => {});
          return;
        }
        if (!res.ok) {
          if (res.hostKey) {
            setHostKeyPrompt({
              hostKey: res.hostKey,
              message: res.message || '',
              changed: res.code === 'HOST_KEY_CHANGED',
            });
            latestRef.current.onUpdate({ status: 'auth', error: res.message || '请确认 SSH 主机指纹' });
            return;
          }
          throw new Error(res.message || 'SSH 连接失败');
        }
        termId = res.termId || null;
        if (!termId) throw new Error('SSH 会话创建失败');
        sshTermIdRef.current = termId;
        setSshTermId(termId);
        setSshInfo(res.info || null);
        connectedOnceRef.current = true;
        reconnectCountRef.current = 0;
        if (!startedAtRef.current) startedAtRef.current = Date.now();
        historyRecordedRef.current = false;
        latestRef.current.onUpdate({
          status: 'connected',
          error: '',
          width: res.info?.cols || cols,
          height: res.info?.rows || rows,
          desktopName: sessionRef.current.name,
          rfbVersion: '',
          startedAt: startedAtRef.current,
        });
        offClosed = window.lumina.sshTerm.onClosed((ev) => {
          if (ev.termId !== termId || cancelled) return;
          if (manualRef.current) return;
          scheduleReconnect(ev.message || 'SSH 会话已断开');
        });
        const cur = sessionRef.current;
        if (cur.connectionId) {
          window.lumina.connections
            .touch(cur.connectionId)
            .then((updated) => {
              if (updated) latestRef.current.onConnectionUpdated(updated);
            })
            .catch(() => {});
        }
      } catch (err) {
        if (!cancelled && attempt === attemptRef.current) scheduleReconnect(errorMessage(err));
      }
    })();

    return () => {
      cancelled = true;
      manualRef.current = true;
      try {
        offClosed?.();
      } catch {}
      const wasConnected = connectedOnceRef.current && !historyRecordedRef.current;
      if (termId) window.lumina.sshTerm.close(termId).catch(() => {});
      if (sshTermIdRef.current === termId) sshTermIdRef.current = null;
      setSshTermId(null);
      if (wasConnected) recordHistory('disconnected', '');
    };
  }, [session.protocol, connectNonce, latestRef, recordHistory, scheduleReconnect]);

  const handleSshSize = useCallback(
    (cols: number, rows: number) => {
      sshSizeRef.current = { cols, rows };
      const cur = sessionRef.current;
      if (cur.width !== cols || cur.height !== rows) {
        latestRef.current.onUpdate({ width: cols, height: rows });
      }
    },
    [latestRef]
  );

  const confirmHostKey = useCallback(async () => {
    const prompt = hostKeyPrompt;
    if (!prompt) return;
    try {
      await window.lumina.sshTerm.trustHostKey(prompt.hostKey);
      setHostKeyPrompt(null);
      latestRef.current.onUpdate({ status: 'connecting', error: '' });
      setConnectNonce((v) => v + 1);
    } catch (err) {
      onNotify(`保存 SSH 主机指纹失败：${errorMessage(err)}`, 'error');
    }
  }, [hostKeyPrompt, latestRef, onNotify]);

  const rejectHostKey = useCallback(() => {
    setHostKeyPrompt(null);
    latestRef.current.onUpdate({ status: 'error', error: '未信任 SSH 主机指纹，已取消连接' });
  }, [latestRef]);

  /* ----------------------------- unmount cleanup ----------------------------- */

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      manualRef.current = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (recordDrawTimerRef.current) window.clearInterval(recordDrawTimerRef.current);
      if (fsTimerRef.current) window.clearTimeout(fsTimerRef.current);
      if (connectedOnceRef.current && !historyRecordedRef.current) {
        recordHistory('disconnected', '');
      }
      discardRecordingRef.current = true;
      try {
        recorderRef.current?.stop();
      } catch {}
    };
  }, [recordHistory]);

  /* ----------------------------- live property effects ----------------------------- */

  useEffect(() => {
    const client = rfbRef.current;
    if (!client) return;
    try {
      client.viewOnly = session.viewOnly;
    } catch {}
  }, [session.viewOnly]);

  useEffect(() => {
    const client = rfbRef.current;
    if (!client) return;
    try {
      client.qualityLevel = session.qualityLevel;
      client.compressionLevel = session.compressionLevel;
    } catch {}
  }, [session.qualityLevel, session.compressionLevel]);

  useEffect(() => {
    if (session.protocol === 'rdp') {
      const timer = window.setTimeout(() => rdpScaleRef.current?.(), 30);
      return () => window.clearTimeout(timer);
    }
    if (session.protocol === 'ssh') return;
    const client = rfbRef.current;
    if (!client) return;
    const result = applyScaleTo(client, session.scaleMode, session.zoom);
    if (result === 'unsupported' && session.scaleMode === 'remote') {
      onUpdate({ scaleMode: 'fit' });
      applyScaleTo(client, 'fit', 100);
      onNotify('远程主机不支持自适应分辨率，已切换为“适应窗口”', 'info');
    }
    const timer = window.setTimeout(() => {
      const zoom = readEffectiveZoom(rfbRef.current);
      if (zoom !== null) setEffectiveZoom(zoom);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [session.protocol, session.scaleMode, session.zoom, onUpdate, onNotify]);

  useEffect(() => {
    const onVisibility = () => setDocumentVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    if (session.protocol !== 'vnc') return;
    if (session.status !== 'connected' || !foregroundRef.current) return;
    const id = window.setInterval(() => {
      if (!foregroundRef.current) return;
      const z = readEffectiveZoom(rfbRef.current);
      if (z !== null) setEffectiveZoom((prev) => (prev === z ? prev : z));
    }, 800);
    return () => window.clearInterval(id);
  }, [session.protocol, session.status, active, documentVisible]);

  useEffect(() => {
    if (!qualityOpen) return;
    const onDown = (event: MouseEvent) => {
      if (qualityRef.current && !qualityRef.current.contains(event.target as Node)) setQualityOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [qualityOpen]);

  /* ----------------------------- activation & fullscreen ----------------------------- */

  const showFsUi = useCallback(() => {
    setFsUiVisible(true);
    if (fsTimerRef.current) window.clearTimeout(fsTimerRef.current);
    if (fullscreenRef.current) {
      fsTimerRef.current = window.setTimeout(() => setFsUiVisible(false), 2800);
    }
  }, []);

  useEffect(() => {
    if (!fullscreen) {
      setFsUiVisible(true);
      if (fsTimerRef.current) window.clearTimeout(fsTimerRef.current);
      return;
    }
    showFsUi();
    return () => {
      if (fsTimerRef.current) window.clearTimeout(fsTimerRef.current);
    };
  }, [fullscreen, showFsUi]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      if (sessionRef.current.protocol === 'ssh') return;
      if (sessionRef.current.protocol === 'rdp') {
        rdpScaleRef.current?.();
        if (rdpAgentControllerRef.current) {
          if (sessionRef.current.status === 'connected' && !authReq) rdpAgentControllerRef.current.focus();
          return;
        }
        const rdpEl = rdpDisplayRef.current?.getElement?.() as HTMLElement | undefined;
        if (rdpEl && sessionRef.current.status === 'connected' && !authReq) {
          const activeEl = document.activeElement as HTMLElement | null;
          if (!activeEl || !activeEl.closest?.('.rdp-host')) {
            try {
              rdpEl.focus?.({ preventScroll: true });
            } catch {}
          }
        }
        return;
      }
      const c = rfbRef.current;
      if (c) {
        applyScaleTo(c, sessionRef.current.scaleMode, sessionRef.current.zoom);
        const activeEl = document.activeElement as HTMLElement | null;
        const isRemoteFocused = activeEl && (activeEl === c._canvas || activeEl.closest?.('.vnc-stage'));
        if (!isRemoteFocused && sessionRef.current.status === 'connected' && !authReq) {
          try {
            c.focus?.({ preventScroll: true });
          } catch {}
        }
      }
    }, 80);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  /* ----------------------------- actions ----------------------------- */

  const setScaleMode = useCallback(
    (mode: ViewMode) => {
      latestRef.current.onUpdate({
        scaleMode: mode,
        ...(mode === 'actual' ? { zoom: 100 } : {}),
      });
    },
    [latestRef]
  );

  const zoomBy = useCallback(
    (delta: number) => {
      const s = sessionRef.current;
      const c = rfbRef.current;
      let base: number;
      if (s.scaleMode === 'fit') base = (s.protocol === 'rdp' ? effectiveZoom : readEffectiveZoom(c)) ?? 100;
      else if (s.scaleMode === 'custom') base = s.zoom;
      else base = 100;
      const next = Math.min(400, Math.max(25, Math.round((base + delta) / 5) * 5));
      latestRef.current.onUpdate({ scaleMode: 'custom', zoom: next });
    },
    [latestRef, effectiveZoom]
  );

  const sendClipboard = useCallback(async () => {
    const s = sessionRef.current;
    if (s.status !== 'connected') return;
    const rfb = rfbRef.current;
    const rdp = rdpClientRef.current;
    if (s.protocol === 'ssh') {
      const termId = sshTermIdRef.current;
      if (!termId) return;
      try {
        const text = await window.lumina.clipboard.readText();
        if (!text) {
          latestRef.current.onNotify('本机剪贴板为空', 'info');
          return;
        }
        await window.lumina.sshTerm.write(termId, text, false);
        setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
        latestRef.current.onNotify('已把本机剪贴板发送到 SSH 终端', 'success', 2800);
      } catch (err) {
        latestRef.current.onNotify(`发送剪贴板失败：${errorMessage(err)}`, 'error');
      }
      return;
    }
    if (s.protocol === 'rdp' && rdpAgentControllerRef.current) {
      try {
        const text = await window.lumina.clipboard.readText();
        if (!text) {
          latestRef.current.onNotify('本机剪贴板为空', 'info');
          return;
        }
        rdpAgentControllerRef.current.sendClipboard(text);
        setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
        latestRef.current.onNotify('已把本机剪贴板发送到远程，请在远程按 Ctrl+V 粘贴', 'success', 4200);
      } catch (err) {
        latestRef.current.onNotify(`发送剪贴板失败：${errorMessage(err)}`, 'error');
      }
      return;
    }
    if (s.protocol === 'rdp' ? !rdp : !rfb) return;
    try {
      const text = await window.lumina.clipboard.readText();
      if (!text) {
        latestRef.current.onNotify('本机剪贴板为空', 'info');
        return;
      }
      if (s.protocol === 'rdp') {
        const stream = rdp.createClipboardStream('text/plain');
        const writer = new Guacamole.StringWriter(stream);
        writer.sendText(text);
        writer.sendEnd();
      } else {
        rfb.clipboardPasteFrom(text);
      }
      setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
      latestRef.current.onNotify('已把本机剪贴板发送到远程，请在远程按 Ctrl+V 粘贴', 'success', 4200);
    } catch (err) {
      latestRef.current.onNotify(`发送剪贴板失败：${errorMessage(err)}`, 'error');
    }
  }, [latestRef]);

  const takeScreenshot = useCallback(async () => {
    if (sessionRef.current.protocol === 'ssh') return;
    const client = rfbRef.current;
    const rdpDisplay = rdpDisplayRef.current;
    const agent = rdpAgentControllerRef.current;
    if (sessionRef.current.protocol === 'rdp' ? !rdpDisplay && !agent : !client) return;
    try {
      let dataUrl = '';
      if (sessionRef.current.protocol === 'rdp' && agent) {
        dataUrl = agent.screenshotDataUrl() || '';
        if (!dataUrl) {
          latestRef.current.onNotify('当前没有可截取的画面', 'error');
          return;
        }
      } else {
        let canvas: HTMLCanvasElement | null = null;
        if (sessionRef.current.protocol === 'rdp') {
          const layer = rdpDisplay?.getDefaultLayer?.();
          canvas = layer?.toCanvas?.() || layer?.getCanvas?.() || null;
        } else {
          const backbuffer = client._display?._backbuffer;
          canvas = backbuffer || client._canvas;
        }
        if (!canvas || !canvas.width || !canvas.height) {
          latestRef.current.onNotify('当前没有可截取的画面', 'error');
          return;
        }
        dataUrl = canvas.toDataURL('image/png');
      }
      const safeName = sessionRef.current.name.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'session';
      const res = await window.lumina.files.savePng(dataUrl, `${safeName}-${timestampSlug()}.png`);
      if (res.saved) latestRef.current.onNotify(`截图已保存：${res.path}`, 'success', 4500);
    } catch (err) {
      latestRef.current.onNotify(`保存截图失败：${errorMessage(err)}`, 'error');
    }
  }, [latestRef]);

  const stopRecording = useCallback(
    (discard = false) => {
      if (discard) discardRecordingRef.current = true;
      const recorder = recorderRef.current;
      if (recordDrawTimerRef.current) {
        window.clearInterval(recordDrawTimerRef.current);
        recordDrawTimerRef.current = null;
      }
      setRecording(false);
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {}
      }
    },
    []
  );

  const startRecording = useCallback(async () => {
    const client = rfbRef.current;
    const rdpLayer = rdpDisplayRef.current?.getDefaultLayer?.();
    const agentCanvas = rdpAgentControllerRef.current?.getCanvas() || null;
    const source: HTMLCanvasElement | null =
      sessionRef.current.protocol === 'rdp' ? agentCanvas || rdpLayer?.getCanvas?.() || null : client?._canvas || null;
    if (!source || !source.width || !source.height || typeof HTMLCanvasElement.prototype.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      latestRef.current.onNotify('当前环境不支持画面录制', 'error');
      return;
    }
    let token = '';
    try {
      // Capture from a compositing canvas that is repainted continuously. VNC
      // frames are often static between updates, and captureStream() only emits
      // frames when the source canvas is actually painted.
      const recordCanvas = document.createElement('canvas');
      recordCanvas.width = source.width;
      recordCanvas.height = source.height;
      const ctx = recordCanvas.getContext('2d');
      if (!ctx) throw new Error('无法创建录制画布');
      const pump = () => {
        try {
          if (source.width && source.height) {
            if (recordCanvas.width !== source.width) recordCanvas.width = source.width;
            if (recordCanvas.height !== source.height) recordCanvas.height = source.height;
            ctx.drawImage(source, 0, 0);
          }
        } catch {}
      };
      pump();
      const drawTimer = window.setInterval(pump, 50);
      recordDrawTimerRef.current = drawTimer;
      recordCanvasRef.current = recordCanvas;

      const started = await window.lumina.files.startRecording();
      token = started.token;
      recordTokenRef.current = token;
      recordAppendChainRef.current = Promise.resolve();
      recordAppendErrorRef.current = '';
      recordBytesRef.current = 0;

      const RECORD_FPS = 20;
      const stream = recordCanvas.captureStream(RECORD_FPS);
      const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 4_000_000 } : undefined);
      discardRecordingRef.current = false;
      recordStartedRef.current = Date.now();
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size <= 0) return;
        const currentToken = recordTokenRef.current;
        if (!currentToken) return;
        recordBytesRef.current += event.data.size;
        recordAppendChainRef.current = recordAppendChainRef.current.then(async () => {
          try {
            const bytes = new Uint8Array(await event.data.arrayBuffer());
            await window.lumina.files.appendRecording(currentToken, bytes);
          } catch (err) {
            recordAppendErrorRef.current = errorMessage(err);
          }
        });
      };
      recorder.onstop = async () => {
        if (recordDrawTimerRef.current) {
          window.clearInterval(recordDrawTimerRef.current);
          recordDrawTimerRef.current = null;
        }
        recordCanvasRef.current = null;
        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch {}
        recorderRef.current = null;
        const currentToken = recordTokenRef.current;
        recordTokenRef.current = null;
        await recordAppendChainRef.current.catch(() => {});
        if (discardRecordingRef.current) {
          if (currentToken) window.lumina.files.cancelRecording(currentToken).catch(() => {});
          return;
        }
        if (!currentToken || recordBytesRef.current === 0) {
          if (currentToken) window.lumina.files.cancelRecording(currentToken).catch(() => {});
          latestRef.current.onNotify('录制未捕获到画面，请稍后重试', 'error');
          return;
        }
        if (recordAppendErrorRef.current) {
          window.lumina.files.cancelRecording(currentToken).catch(() => {});
          latestRef.current.onNotify(`保存录像失败：${recordAppendErrorRef.current}`, 'error');
          return;
        }
        try {
          const safeName = sessionRef.current.name.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'session';
          const res = await window.lumina.files.finishRecording(currentToken, `${safeName}-${timestampSlug()}.webm`);
          if (res.saved) latestRef.current.onNotify(`录像已保存：${res.path}`, 'success', 5000);
        } catch (err) {
          latestRef.current.onNotify(`保存录像失败：${errorMessage(err)}`, 'error');
        }
      };
      recorder.start(1000);
      recorderRef.current = recorder;
      setRecording(true);
      latestRef.current.onNotify('开始录制会话画面（WebM）', 'info', 2400);
    } catch (err) {
      if (token) window.lumina.files.cancelRecording(token).catch(() => {});
      recordTokenRef.current = null;
      if (recordDrawTimerRef.current) {
        window.clearInterval(recordDrawTimerRef.current);
        recordDrawTimerRef.current = null;
      }
      recordCanvasRef.current = null;
      latestRef.current.onNotify(`无法开始录制：${errorMessage(err)}`, 'error');
    }
  }, [latestRef]);

  const toggleRecording = useCallback(() => {
    if (recording) stopRecording(false);
    else startRecording();
  }, [recording, startRecording, stopRecording]);

  const sendRdpKey = useCallback((fn: (client: any) => void) => {
    const client = rdpClientRef.current;
    if (!client) return false;
    try {
      fn(client);
      return true;
    } catch {
      return false;
    }
  }, []);

  const sendCtrlAltDel = useCallback(() => {
    if (sessionRef.current.status !== 'connected') return;
    if (sessionRef.current.viewOnly) {
      latestRef.current.onNotify('仅查看模式下无法发送按键', 'info');
      return;
    }
    if (sessionRef.current.protocol === 'rdp') {
      const agent = rdpAgentControllerRef.current;
      if (agent) {
        agent.sendCtrlAltDel();
        return;
      }
      sendRdpKey((client) => {
        const keys = [0xffe3, 0xffe9, 0xffff];
        for (const key of keys) client.sendKeyEvent(true, key);
        for (let i = keys.length - 1; i >= 0; i -= 1) client.sendKeyEvent(false, keys[i]);
      });
      return;
    }
    const client = rfbRef.current;
    if (!client) return;
    try {
      client.sendCtrlAltDel();
    } catch {}
  }, [latestRef, sendRdpKey]);

  const sendSpecialChord = useCallback((chord: typeof VNC_KEYS.tab[]) => {
    if (sessionRef.current.status !== 'connected') return;
    if (sessionRef.current.viewOnly) {
      latestRef.current.onNotify('仅查看模式下无法发送按键', 'info');
      return;
    }
    if (sessionRef.current.protocol === 'rdp') {
      const agent = rdpAgentControllerRef.current;
      if (agent) {
        agent.sendChord(chord.map((key) => key.code));
        return;
      }
      sendRdpKey((client) => {
        for (const key of chord) client.sendKeyEvent(true, key.keysym);
        for (let i = chord.length - 1; i >= 0; i -= 1) client.sendKeyEvent(false, chord[i].keysym);
      });
      return;
    }
    const client = rfbRef.current;
    if (!client) return;
    try {
      sendChord((keysym, code, down) => client.sendKey(keysym, code, down), chord);
    } catch {}
  }, [latestRef, sendRdpKey]);

  const manualReconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    setAuthReq(null);
    pendingCredsRef.current = null;
    pendingSaveRef.current = null;
    lastAuthTypesRef.current = [];
    reconnectCountRef.current = 0;
    authFailedRef.current = false;
    securityHandledRef.current = false;
    fatalRef.current = false;
    proxyClosedRef.current = null;
    freshRef.current = true;
    latestRef.current.onUpdate({ status: 'connecting', error: '' });
    setConnectNonce((v) => v + 1);
  }, [latestRef]);

  const lastReconnectSignalRef = useRef(reconnectSignal);
  useEffect(() => {
    if (reconnectSignal && reconnectSignal !== lastReconnectSignalRef.current) {
      lastReconnectSignalRef.current = reconnectSignal;
      manualReconnect();
    }
  }, [reconnectSignal, manualReconnect]);

  const cancelAuth = useCallback(() => {
    setAuthReq(null);
    pendingSaveRef.current = null;
    const s = sessionRef.current;
    if (rfbRef.current) {
      manualRef.current = true;
      if (rfbRef.current._rfbConnectionState !== 'disconnected') {
        try {
          rfbRef.current.disconnect();
        } catch {}
      }
      try {
        rfbRef.current._screen?.remove();
      } catch {}
      rfbRef.current = null;
    }
    if (proxyIdRef.current) {
      window.lumina.vnc.close(proxyIdRef.current).catch(() => {});
      proxyIdRef.current = null;
    }
    latestRef.current.onUpdate({
      status: s.status === 'auth-failed' ? 'error' : 'disconnected',
      error: s.status === 'auth-failed' ? '身份验证失败，请重新连接后重试' : '已取消身份验证',
    });
  }, [latestRef]);

  const handleAuthSubmit = useCallback(
    async (creds: { username: string; password: string; target?: string; save: boolean }) => {
      const s = sessionRef.current;
      const packed: Record<string, string> = { username: creds.username || '', password: creds.password };
      if (creds.target) packed.target = creds.target;

      // Only persist credentials after authentication succeeds (see handleConnected).
      pendingSaveRef.current =
        creds.save && s.connectionId
          ? { connectionId: s.connectionId, password: creds.password, username: creds.username || '' }
          : null;
      if (creds.username && creds.username !== s.username) {
        latestRef.current.onUpdate({ username: creds.username });
      }

      const client = rfbRef.current;
      if (client && sessionRef.current.status === 'auth') {
        setAuthReq(null);
        latestRef.current.onUpdate({ status: 'connecting', error: '' });
        try {
          client.sendCredentials(packed);
        } catch (err) {
          latestRef.current.onUpdate({ status: 'error', error: errorMessage(err) });
        }
        return;
      }

      pendingCredsRef.current = packed;
      lastAuthTypesRef.current = [];
      authFailedRef.current = false;
      securityHandledRef.current = false;
      fatalRef.current = false;
      proxyClosedRef.current = null;
      reconnectCountRef.current = 0;
      setAuthReq(null);
      latestRef.current.onUpdate({ status: 'connecting', error: '' });
      setConnectNonce((v) => v + 1);
    },
    [latestRef]
  );

  /* ----------------------------- shortcuts ----------------------------- */

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (event.key === 'F11' || (event.ctrlKey && event.shiftKey && key === 'f')) {
        event.preventDefault();
        event.stopPropagation();
        latestRef.current.onToggleFullscreen();
        return;
      }
      if (event.ctrlKey && event.shiftKey && key === 's') {
        event.preventDefault();
        event.stopPropagation();
        takeScreenshot();
        return;
      }
      if (event.ctrlKey && event.shiftKey && key === 'v') {
        event.preventDefault();
        event.stopPropagation();
        sendClipboard();
        return;
      }
      if (event.key === 'Escape' && fullscreenRef.current && !authReq) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl.closest('.vnc-stage')) return;
        if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) return;
        if (document.querySelector('.modal-backdrop')) return;
        event.preventDefault();
        event.stopPropagation();
        latestRef.current.onToggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, authReq, takeScreenshot, sendClipboard, latestRef]);

  /* ----------------------------- Agent GUI bridge ----------------------------- */

  const executeAgentUiTool = useCallback(async (tool: string, args: any) => {
    const a = args && typeof args === 'object' ? args : {};
    const cur = sessionRef.current;
    const fail = (error: string) => ({ success: false, error });
    if (cur.status !== 'connected') return fail('会话尚未连接');
    const isAct = ['gui_click', 'gui_move', 'gui_scroll', 'gui_type', 'gui_key', 'gui_chord', 'gui_clipboard_set'].includes(tool);
    if (isAct && cur.viewOnly) return fail('当前会话处于仅查看模式，禁止 Agent 发送输入');
    const getTarget = () => {
      if (cur.protocol === 'vnc') {
        const rfb = rfbRef.current;
        if (!rfb) return null;
        const canvas = rfb._display?._backbuffer || rfb._canvas || null;
        const el = rfb._canvas || rfb._element || null;
        if (!canvas || !el) return null;
        const w = Number(canvas.width) || Number(rfb._display?.width) || cur.width;
        const h = Number(canvas.height) || Number(rfb._display?.height) || cur.height;
        if (!w || !h) return null;
        return { kind: 'vnc' as const, el, canvas, remote: { width: w, height: h }, rfb };
      }
      if (cur.protocol === 'rdp') {
        const agent = rdpAgentControllerRef.current;
        if (agent) {
          const canvas = agent.getCanvas();
          const w = Number(canvas.width) || cur.width;
          const h = Number(canvas.height) || cur.height;
          if (!w || !h) return null;
          return { kind: 'agent' as const, el: canvas, canvas, remote: { width: w, height: h }, agent };
        }
        const display = rdpDisplayRef.current;
        if (!display) return null;
        const el = display.getElement?.();
        const layer = display.getDefaultLayer?.();
        const canvas = layer?.getCanvas?.() || layer?.toCanvas?.() || null;
        const w = Number(display.getWidth?.()) || Number(canvas?.width) || cur.width;
        const h = Number(display.getHeight?.()) || Number(canvas?.height) || cur.height;
        if (!el || !w || !h) return null;
        return { kind: 'guacd' as const, el, canvas, remote: { width: w, height: h }, display };
      }
      return null;
    };

    if (tool === 'gui_screenshot') {
      const target = getTarget();
      if (!target) return fail('当前没有可截取的远程画面');
      const canvas = target.kind === 'vnc' ? target.rfb?._display?._backbuffer || target.rfb?._canvas : target.canvas;
      if (!canvas || !canvas.width || !canvas.height) return fail('当前没有可截取的远程画面');
      const annotations = Array.isArray(a.annotations)
        ? a.annotations.filter((it: any) => it && Number.isFinite(Number(it.x)) && Number.isFinite(Number(it.y)) && Number(it.width) > 0 && Number(it.height) > 0)
        : [];
      const cleanCapture = annotations.length === 0 && !a.grid;
      const captureOptions = { annotations, grid: Boolean(a.grid) };
      let frame = captureCanvasFrame(canvas, 1024, 0.62, captureOptions);
      if (!frame) return fail('无法压缩远程画面');
      const waitMs = Math.max(0, Math.min(5000, Math.round(Number(a.wait_change_ms) || 0)));
      const prevThumb = agentThumbRef.current;
      const compareThumb = (candidate: typeof frame) => {
        if (!candidate || !candidate.thumb || !prevThumb) return { changed: null as boolean | null, diff: null as number | null, diffRatio: null as number | null };
        const result = thumbnailChanged(prevThumb, candidate.thumb);
        return { changed: result.changed, diff: result.mean, diffRatio: result.ratio };
      };
      let state = compareThumb(frame);
      const deadline = Date.now() + waitMs;
      while (waitMs > 0 && state.changed === false && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        const nextFrame = captureCanvasFrame(canvas, 1024, 0.62, captureOptions);
        if (nextFrame) {
          frame = nextFrame;
          state = compareThumb(frame);
        }
      }
      if (cleanCapture && frame.thumb) agentThumbRef.current = frame.thumb;
      return {
        success: true,
        ...frame,
        capturedAt: Date.now(),
        sessionActive: Boolean(latestRef.current.active),
        ...(state.changed != null ? { changed: state.changed, diffScore: state.diff, diffRatio: state.diffRatio } : {}),
      };
    }

    if (tool === 'gui_inspect') {
      const target = getTarget();
      if (!target) return fail('当前没有可查看的远程画面');
      const canvas = target.kind === 'vnc' ? target.rfb?._display?._backbuffer || target.rfb?._canvas : target.canvas;
      if (!canvas || !canvas.width || !canvas.height) return fail('当前没有可查看的远程画面');
      const fullW = canvas.width;
      const fullH = canvas.height;
      const rx = Math.max(0, Math.min(fullW - 1, Math.round(Number(a.x) || 0)));
      const ry = Math.max(0, Math.min(fullH - 1, Math.round(Number(a.y) || 0)));
      const rw = Math.max(1, Math.min(fullW - rx, Math.round(Number(a.width) || 0)));
      const rh = Math.max(1, Math.min(fullH - ry, Math.round(Number(a.height) || 0)));
      if (!Number.isFinite(rx) || !Number.isFinite(ry) || !(Number(a.width) > 0) || !(Number(a.height) > 0)) {
        return fail('需要提供有效的裁剪区域 x / y / width / height');
      }
      const requestedScale = Number(a.scale);
      const scale = Number.isFinite(requestedScale) && requestedScale > 0
        ? Math.min(6, Math.max(0.5, requestedScale))
        : Math.min(4, Math.max(1, Math.min(1280 / rw, 900 / rh)));
      const outW = Math.max(1, Math.min(1600, Math.round(rw * scale)));
      const outH = Math.max(1, Math.min(1400, Math.round(rh * scale)));
      const out = document.createElement('canvas');
      out.width = outW;
      out.height = outH;
      const ctx = out.getContext('2d');
      if (!ctx) return fail('无法创建放大画布');
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(canvas, rx, ry, rw, rh, 0, 0, outW, outH);
      let image = out.toDataURL('image/png');
      let format = 'png';
      if (image.length > 1800000) {
        image = out.toDataURL('image/jpeg', 0.88);
        format = 'jpeg';
      }
      return {
        success: true,
        image,
        format,
        remoteWidth: fullW,
        remoteHeight: fullH,
        imageWidth: outW,
        imageHeight: outH,
        crop: { x: rx, y: ry, width: rw, height: rh },
        shotKind: 'crop',
      };
    }

    if (tool === 'ui_snapshot' || tool === 'locate_text') {
      if (cur.protocol !== 'rdp' || cur.rdpEngine !== 'agent' || !rdpIdRef.current) {
        return fail('当前协议或 RDP 引擎不支持 UI Automation / 本地 OCR');
      }
      if (tool === 'locate_text' && !settingsRef.current.agentEnableOcr) {
        return fail('本地 OCR 已在设置中关闭');
      }
      const cmdArgs: string[] = tool === 'locate_text'
        ? ['locate', String(a.text || ''), ...(a.pattern ? ['--pattern'] : [])]
        : ['automate', 'snapshot', '--interactive'];
      if (tool === 'locate_text' && !String(a.text || '').trim()) return fail('需要提供要定位的文本');
      const res = await window.lumina.rdp.agentCommand(rdpIdRef.current, cmdArgs);
      if (!res || !res.success) return fail((res && res.error) || 'RDP 结构化能力调用失败');
      return { success: true, data: res.data };
    }

    if (tool === 'gui_clipboard_get') {
      const agent = cur.protocol === 'rdp' ? rdpAgentControllerRef.current : null;
      const text = (agent && agent.agentClipboardGet && agent.agentClipboardGet()) || clipboardHistoryRef.current[0] || '';
      return { success: true, text };
    }

    if (tool === 'gui_clipboard_set') {
      const text = String(a.text == null ? '' : a.text);
      if (cur.protocol === 'rdp' && rdpAgentControllerRef.current) {
        rdpAgentControllerRef.current.sendClipboard(text);
      } else if (cur.protocol === 'rdp') {
        const rdp = rdpClientRef.current;
        if (!rdp) return fail('RDP 会话尚未就绪');
        const stream = rdp.createClipboardStream('text/plain');
        const writer = new Guacamole.StringWriter(stream);
        writer.sendText(text);
        writer.sendEnd();
      } else {
        const rfb = rfbRef.current;
        if (!rfb) return fail('VNC 会话尚未就绪');
        rfb.clipboardPasteFrom(text);
      }
      setClipboardHistory((prev) => [text, ...prev.filter((t) => t !== text)].slice(0, 12));
      return { success: true };
    }

    const target = getTarget();
    if (!target) return fail('当前没有可操作的远程桌面画面');

    if (tool === 'gui_move' || tool === 'gui_click' || tool === 'gui_scroll') {
      const x = Number(a.x);
      const y = Number(a.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return fail('坐标无效');
      const point = {
        x: Math.max(0, Math.min(target.remote.width - 1, Math.round(x))),
        y: Math.max(0, Math.min(target.remote.height - 1, Math.round(y))),
      };
      if (target.kind === 'agent') {
        if (tool === 'gui_move') target.agent.agentPointerMove(point.x, point.y);
        else if (tool === 'gui_click') target.agent.agentClick(point.x, point.y, String(a.button || 'left'), Number(a.clickCount) === 2 ? 2 : 1);
        else target.agent.agentWheel(point.x, point.y, Number(a.deltaX) || 0, Number(a.deltaY) || 0);
      } else if (tool === 'gui_move') {
        if (!dispatchRemoteMouseMove(target.el, point, target.remote)) return fail('无法映射鼠标坐标');
      } else if (tool === 'gui_click') {
        if (!dispatchRemoteClick(target.el, point, target.remote, String(a.button || 'left'), Number(a.clickCount) === 2 ? 2 : 1)) return fail('无法映射点击坐标');
      } else {
        if (!dispatchRemoteWheel(target.el, point, target.remote, Number(a.deltaX) || 0, Number(a.deltaY) || 0)) return fail('无法映射滚轮坐标');
      }
      return { success: true, remoteX: point.x, remoteY: point.y };
    }

    if (tool === 'gui_type') {
      const text = String(a.text == null ? '' : a.text);
      if (!text) return { success: true };
      if (target.kind === 'agent') {
        target.agent.agentType(text);
      } else if (target.kind === 'vnc') {
        for (const key of typeTextAsKeys(text)) {
          target.rfb.sendKey(key.keysym, key.code, true);
          target.rfb.sendKey(key.keysym, key.code, false);
        }
      } else {
        const client = rdpClientRef.current;
        if (!client) return fail('RDP 会话尚未就绪');
        for (const key of typeTextAsKeys(text)) {
          client.sendKeyEvent(true, key.keysym);
          client.sendKeyEvent(false, key.keysym);
        }
      }
      return { success: true };
    }

    if (tool === 'gui_key' || tool === 'gui_chord') {
      const rawKeys = tool === 'gui_chord'
        ? Array.isArray(a.keys) ? a.keys : []
        : [...(Array.isArray(a.modifiers) ? a.modifiers : []), a.key].filter(Boolean);
      if (!rawKeys.length) return fail('缺少按键');
      const decoded = buildChord(rawKeys);
      if (!decoded.length) return fail(`无法识别按键：${rawKeys.join('+')}`);
      if (target.kind === 'agent') {
        const codes = decoded.map((d) => d.agentCode).filter(Boolean);
        if (codes.length !== decoded.length) {
          if (decoded.length === 1) target.agent.agentType(String(rawKeys[0]));
          else return fail('当前按键组合包含无法发送的字符');
        } else {
          target.agent.agentChord(codes);
        }
      } else if (target.kind === 'vnc') {
        for (const key of decoded) target.rfb.sendKey(key.keysym, key.code, true);
        for (let i = decoded.length - 1; i >= 0; i -= 1) target.rfb.sendKey(decoded[i].keysym, decoded[i].code, false);
      } else {
        const client = rdpClientRef.current;
        if (!client) return fail('RDP 会话尚未就绪');
        for (const key of decoded) client.sendKeyEvent(true, key.keysym);
        for (let i = decoded.length - 1; i >= 0; i -= 1) client.sendKeyEvent(false, decoded[i].keysym);
      }
      return { success: true };
    }

    return fail(`Agent 不支持的桌面操作：${tool}`);
  }, []);

  useEffect(() => {
    const cancelledIds = new Set<string>();
    const offRequest = window.lumina.agent.onUiRequest(async (req) => {
      if (!req || req.sessionId !== session.id) return;
      let result: any;
      try {
        if (cancelledIds.has(req.requestId)) result = { success: false, error: '任务已取消' };
        else result = await executeAgentUiTool(req.tool, req.args);
      } catch (err) {
        result = { success: false, error: errorMessage(err) };
      }
      if (cancelledIds.has(req.requestId)) result = { success: false, error: '任务已取消' };
      cancelledIds.delete(req.requestId);
      window.lumina.agent.respondUi(req.requestId, result).catch(() => {});
    });
    const offCancel = window.lumina.agent.onUiCancel((ev) => {
      if (ev && ev.sessionId === session.id && ev.requestId) cancelledIds.add(ev.requestId);
    });
    return () => {
      offRequest();
      offCancel();
    };
  }, [session.id, executeAgentUiTool]);

  /* ----------------------------- derived ----------------------------- */

  const isConnected = session.status === 'connected';
  const foreground = active && documentVisible;
  foregroundRef.current = foreground;

  useEffect(() => {
    const api = window.lumina && window.lumina.agent;
    if (!api || typeof api.registerSession !== 'function') return;
    if (!isConnected) return;
    Promise.resolve(
      api.registerSession({
        id: session.id,
        connectionId: session.connectionId || null,
        protocol: session.protocol,
        host: session.host,
        port: session.port,
        name: session.name,
        width: session.width,
        height: session.height,
      })
    ).catch(() => {});
    return () => {
      try {
        Promise.resolve(api.unregisterSession(session.id)).catch(() => {});
      } catch {}
    };
  }, [isConnected, session.id, session.connectionId, session.protocol, session.host, session.port, session.name, session.width, session.height]);

  useEffect(() => {
    if (session.protocol === 'rdp' || !isConnected || !foreground || session.isDemo || !session.connectionId) {
      setMonitorStats(null);
      return;
    }
    const connectionId = session.connectionId;
    let cancelled = false;
    let monitorId: string | null = null;
    setMonitorStats(null);
    window.lumina.monitor
      .start(connectionId)
      .then((res) => {
        if (cancelled) {
          window.lumina.monitor.stop(res.monitorId).catch(() => {});
          return;
        }
        monitorId = res.monitorId;
        monitorIdRef.current = res.monitorId;
      })
      .catch((err) => {
        if (cancelled) return;
        setMonitorStats({
          monitorId: '',
          connectionId,
          status: 'error',
          at: Date.now(),
          error: errorMessage(err),
        });
      });
    return () => {
      cancelled = true;
      const current = monitorId || monitorIdRef.current;
      if (current) {
        window.lumina.monitor.stop(current).catch(() => {});
        if (monitorIdRef.current === current) monitorIdRef.current = null;
      }
    };
  }, [session.protocol, isConnected, foreground, session.isDemo, session.connectionId]);
  const isBusy = session.status === 'connecting' || session.status === 'reconnecting' || session.status === 'auth';
  const isError = session.status === 'error' || session.status === 'disconnected';
  const zoomText =
    session.scaleMode === 'remote'
      ? '自动'
      : session.scaleMode === 'actual'
        ? '100%'
        : session.scaleMode === 'custom'
          ? `${session.zoom}%`
          : `${isConnected && effectiveZoom ? effectiveZoom : '—'}%`;
  const showStatusOverlay = !authReq && !isConnected;
  const isFullscreenUiHidden = fullscreen && !fsUiVisible && !authReq;

  const rxSparkline = useMemo(() => {
    const values = rxHistory.length >= 2 ? rxHistory : [0, ...rxHistory, 0];
    const max = Math.max(4096, ...values);
    const width = 264;
    const height = 52;
    const stepX = values.length > 1 ? width / (values.length - 1) : width;
    const pts = values.map((v, i) => `${(i * stepX).toFixed(1)},${(height - 3 - (v / max) * (height - 8)).toFixed(1)}`);
    const line = `M ${pts.join(' L ')}`;
    const area = `${line} L ${width},${height} L 0,${height} Z`;
    return { line, area, width, height };
  }, [rxHistory]);

  const avatarGrad = session.isDemo ? 'grad-aurora' : 'grad-ocean';

  return (
    <div
      className={`session-workspace ${active ? 'active' : 'hidden'} ${fullscreen ? 'fullscreen' : ''} ${
        isFullscreenUiHidden ? 'ui-hidden' : ''
      }`}
      onMouseMove={fullscreen ? showFsUi : undefined}
      onMouseDown={fullscreen ? showFsUi : undefined}
    >
      <div className="session-header-wrap">
        <div className="session-header">
          <div className="session-id">
            <div className={`session-avatar ${avatarGrad}`}>
              {session.isDemo ? <Sparkles size={18} /> : session.protocol === 'ssh' ? <TerminalIcon size={18} /> : <Monitor size={18} />}
            </div>
            <div className="session-id-copy">
              <div className="session-title-row">
                <h2 title={session.name}>{session.name}</h2>
                {session.isDemo && <span className="badge badge-accent">演示</span>}
                {session.protocol === 'rdp' && !session.isDemo && (
                  <span className="badge badge-accent">
                    <Monitor size={10} /> RDP
                  </span>
                )}
                {session.protocol === 'ssh' && !session.isDemo && (
                  <span className="badge badge-accent">
                    <TerminalIcon size={10} /> SSH
                  </span>
                )}
                {session.protocol === 'vnc' && session.ssh.enabled && !session.isDemo && (
                  <span className="badge badge-accent">
                    <ShieldCheck size={10} /> SSH
                  </span>
                )}
                {session.protocol === 'vnc' && session.securityMode === 'x509plain' && !session.isDemo && (
                  <span className="badge badge-success">
                    <Lock size={10} /> X509Plain
                  </span>
                )}
                {session.viewOnly && (
                  <span className="badge badge-warning">
                    <Eye size={10} /> 仅查看
                  </span>
                )}
              </div>
              <div className="session-sub">
                <span className="mono">
                  {session.isDemo
                    ? '本地演示服务 · demo.lumina'
                    : session.protocol === 'ssh'
                      ? `${session.username ? `${session.username}@` : ''}${hostPort(session.host, session.port)}`
                      : endpointLabel(session.host, session.port, session.ssh)}
                </span>
                {isConnected && session.width > 0 && (
                  <span>
                    {session.protocol === 'ssh'
                      ? `${session.width} 列 × ${session.height} 行`
                      : `${session.width} × ${session.height}`}
                  </span>
                )}
                {isConnected && session.rfbVersion && <span>RFB {session.rfbVersion}</span>}
                {isConnected && (
                  <span className="session-live">
                    <span className="status-dot connected" /> 已连接
                  </span>
                )}
                {isBusy && (
                  <span className="session-live">
                    <span className={`status-dot ${session.status}`} />{' '}
                    {session.status === 'auth' ? '等待验证' : session.status === 'reconnecting' ? '重连中' : '连接中'}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="session-actions">
            {isConnected && (
              <div className="header-status" aria-label="会话状态">
                {recording && (
                  <span className="stage-rec">
                    <span className="rec-dot" /> REC{' '}
                    <ElapsedClock startedAt={recordStartedRef.current} enabled={recording} intervalMs={500} />
                  </span>
                )}
                {tlsInfo && (
                  <span
                    className="stage-chip"
                    data-tooltip={`${tlsInfo.protocol} · ${tlsInfo.cipher}`}
                  >
                    <ShieldCheck size={12} /> TLS {tlsInfo.protocol.replace(/^TLSv?/i, '')}
                  </span>
                )}
                {session.protocol === 'vnc' && (
                  <>
                    <span className="stage-chip mono">↓ {formatRate(stats?.rxRate || 0)}</span>
                    <span className="stage-chip mono">↑ {formatRate(stats?.txRate || 0)}</span>
                  </>
                )}
                <span className="stage-chip mono">
                  <ElapsedClock
                    startedAt={session.startedAt || startedAtRef.current || 0}
                    enabled={isConnected && foreground}
                  />
                </span>
              </div>
            )}

            {session.protocol !== 'ssh' && (
            <>
            <div className="zoom-control" title={scaleModeLabel(session.scaleMode, session.zoom)}>
              <button className="zoom-btn" onClick={() => zoomBy(-10)} data-tooltip="缩小 10%">
                <ZoomOut size={14} />
              </button>
              <button className="zoom-value" onClick={() => setScaleMode('actual')} data-tooltip="重置为 100%">
                {zoomText}
              </button>
              <button className="zoom-btn" onClick={() => zoomBy(10)} data-tooltip="放大 10%">
                <ZoomIn size={14} />
              </button>
            </div>

            <div className="segmented session-scale">
              <button
                className={session.scaleMode === 'fit' ? 'active' : ''}
                onClick={() => setScaleMode('fit')}
                data-tooltip="适应窗口"
              >
                <Minimize2 size={13} />
                <span>适应</span>
              </button>
              <button
                className={session.scaleMode === 'actual' ? 'active' : ''}
                onClick={() => setScaleMode('actual')}
                data-tooltip="原始比例 100%"
              >
                <Square size={12} />
                <span>1:1</span>
              </button>
              {!(session.protocol === 'rdp' && session.rdpEngine === 'agent') && (
              <button
                className={session.scaleMode === 'remote' ? 'active' : ''}
                onClick={() => setScaleMode('remote')}
                data-tooltip="远程自适应分辨率"
              >
                <MonitorUp size={14} />
                <span>自适应</span>
              </button>
              )}
            </div>

            <div className="header-sep" />

            {session.protocol === 'vnc' && (
            <div className="quality-wrap" ref={qualityRef}>
              <button
                className={`header-pill-btn ${qualityOpen ? 'active' : ''}`}
                onClick={() => setQualityOpen((v) => !v)}
                data-tooltip="画质与压缩"
              >
                <SlidersHorizontal size={14} />
                <span>{qualityPresetLabel(session.qualityLevel, session.compressionLevel)}</span>
                <ChevronDown size={12} />
              </button>
              {qualityOpen && (
                <div className="quality-popover">
                  <div className="quality-popover-head">
                    <strong>画质与压缩</strong>
                    <span>
                      画质 {session.qualityLevel} · 压缩 {session.compressionLevel}
                    </span>
                  </div>
                  <div className="quality-presets">
                    {QUALITY_PRESETS.map((preset) => {
                      const active = session.qualityLevel === preset.q && session.compressionLevel === preset.c;
                      return (
                        <button
                          key={preset.label}
                          className={`quality-preset ${active ? 'active' : ''}`}
                          onClick={() =>
                            onUpdate({ qualityLevel: preset.q, compressionLevel: preset.c, ...(active ? {} : {}) })
                          }
                        >
                          <strong>{preset.label}</strong>
                          <span>{preset.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                  <label className="slider-row quality-slider">
                    <span>画质</span>
                    <input
                      type="range"
                      min={0}
                      max={9}
                      value={session.qualityLevel}
                      onChange={(e) => onUpdate({ qualityLevel: Number(e.target.value) })}
                    />
                    <b>{session.qualityLevel}</b>
                  </label>
                  <label className="slider-row quality-slider">
                    <span>压缩</span>
                    <input
                      type="range"
                      min={0}
                      max={9}
                      value={session.compressionLevel}
                      onChange={(e) => onUpdate({ compressionLevel: Number(e.target.value) })}
                    />
                    <b>{session.compressionLevel}</b>
                  </label>
                  <p className="quality-hint">画质越高越清晰，压缩越高越省流量但更耗 CPU。设置立即生效。</p>
                </div>
              )}
            </div>

            )}

            <button className="icon-btn" onClick={sendClipboard} data-tooltip="发送本机剪贴板 (Ctrl+Shift+V)">
              <ClipboardPaste size={16} />
            </button>
            <button className="icon-btn" onClick={takeScreenshot} data-tooltip="保存截图 (Ctrl+Shift+S)">
              <Camera size={16} />
            </button>
            <button
              className={`icon-btn ${recording ? 'recording active' : ''}`}
              onClick={toggleRecording}
              data-tooltip={recording ? '停止录制' : '录制会话画面 (WebM)'}
            >
              {recording ? <Square size={13} fill="currentColor" /> : <Video size={16} />}
            </button>
            </>
            )}
            <button
              className={`icon-btn ${session.viewOnly ? 'active' : ''}`}
              onClick={() => onUpdate({ viewOnly: !session.viewOnly })}
              data-tooltip={session.viewOnly ? '仅查看模式：点击切换为可控制' : '切换为仅查看模式'}
            >
              {session.viewOnly ? <Lock size={15} /> : <MousePointer2 size={15} />}
            </button>
            <button className="icon-btn" onClick={onToggleFullscreen} data-tooltip="全屏 (F11)">
              <Maximize2 size={16} />
            </button>
            <button
              className={`icon-btn ${agentOpen ? 'active' : ''}`}
              onClick={() => setAgentOpen((v) => !v)}
              data-tooltip="会话 Agent"
              aria-label="会话 Agent"
            >
              <Bot size={16} />
            </button>
            <button
              className={`icon-btn ${panelOpen ? 'active' : ''}`}
              onClick={() => setPanelOpen((v) => !v)}
              data-tooltip="会话信息面板"
            >
              <PanelRight size={16} />
            </button>
            <button className="icon-btn danger" onClick={onRequestClose} data-tooltip="断开并关闭标签页">
              <Power size={16} />
            </button>
          </div>
        </div>
      </div>

      <div className="session-body">
        <div className="session-stage-wrap">
            {session.protocol === 'ssh' ? (
              <div className="ssh-stage">
                <TerminalPane
                  session={session}
                  active={active}
                  termId={sshTermId}
                  settings={settings}
                  onSizeChange={handleSshSize}
                  onNotify={onNotify}
                  onReconnect={manualReconnect}
                />
              </div>
            ) : (
              <div className="vnc-stage">
                <div className="vnc-target" ref={targetRef} />
              </div>
            )}

            {showStatusOverlay && (
            <div className={`stage-overlay ${isError ? 'stage-overlay-error' : ''}`}>
              {isError ? (
                <div className="stage-message-card">
                  <div className={`stage-message-icon ${session.status === 'disconnected' ? '' : 'error'}`}>
                    {session.status === 'disconnected' ? <Info size={24} /> : <TriangleAlert size={24} />}
                  </div>
                  <h3>
                    {session.status === 'disconnected'
                      ? '会话已断开'
                      : session.protocol === 'ssh'
                        ? '无法连接到 SSH 终端'
                        : '无法连接到远程会话'}
                  </h3>
                  <p className="stage-message-desc">{session.error || '连接已断开，你可以重新连接。'}</p>
                  {session.protocol === 'vnc' && session.securityMode === 'auto' && !session.isDemo && (
                    <p className="stage-message-hint">
                      提示：部分 TigerVNC 服务器只提供 X509Plain（TLS + 用户名密码）。可在「编辑连接 → 身份验证与安全」选择
                      X509Plain 并填写 CA 证书路径。
                    </p>
                  )}
                  <div className="stage-message-actions">
                    <button className="btn btn-primary" onClick={manualReconnect}>
                      <RefreshCw size={15} /> 重新连接
                    </button>
                    <button className="btn" onClick={onRequestClose}>
                      关闭标签页
                    </button>
                  </div>
                </div>
              ) : (
                <div className="stage-message-card connecting-card">
                  <div className="connecting-visual">
                    <span className="connecting-ring ring-a" />
                    <span className="connecting-ring ring-b" />
                    <span className="connecting-core">
                      {session.isDemo ? <Sparkles size={24} /> : session.protocol === 'ssh' ? <TerminalIcon size={24} /> : <Monitor size={24} />}
                    </span>
                    <Loader2 size={78} className="spin connecting-spin" />
                  </div>
                  <h3>
                    {session.status === 'reconnecting'
                      ? '正在重新连接…'
                      : session.status === 'auth'
                        ? '等待身份验证…'
                        : session.isDemo
                          ? '正在启动演示桌面…'
                          : session.protocol === 'ssh'
                            ? '正在连接 SSH 终端…'
                            : '正在连接远程主机…'}
                  </h3>
                  <p className="stage-message-desc">
                    {session.error ||
                      (session.isDemo
                        ? '本地演示服务，无需网络与凭据'
                        : session.ssh.enabled
                          ? `${session.ssh.user}@${session.ssh.host} → ${hostPort(session.host, session.port)}`
                          : hostPort(session.host, session.port))}
                  </p>
                  <div className="stage-message-actions">
                    {session.status === 'reconnecting' && (
                      <button className="btn btn-primary" onClick={manualReconnect}>
                        <RefreshCw size={15} /> 立即重连
                      </button>
                    )}
                    <button className="btn" onClick={onRequestClose}>
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

            {authReq && (
              <AuthOverlay
                key={authReq.seq}
                session={session}
                request={authReq}
                onCancel={cancelAuth}
                onSubmit={handleAuthSubmit}
              />
            )}
          </div>

        {agentOpen && (
          <AgentPanel
            session={session}
            settings={settings}
            active={active}
            termId={sshTermId}
            onNotify={onNotify}
            onOpenSettings={onOpenSettings}
            onClose={() => setAgentOpen(false)}
          />
        )}

        {panelOpen && (
          <aside className="session-panel">
            <div className="sp-scroll">
              <section className={`sp-section ${collapsedSections.info ? 'collapsed' : ''}`}>
                <PanelSectionHead
                  icon={<Server size={13} />}
                  title="连接信息"
                  collapsed={collapsedSections.info}
                  onToggle={() => toggleSection('info')}
                />
                {!collapsedSections.info && (
                <div className="sp-kv">
                  <div>
                    <span>状态</span>
                    <strong className={`sp-status ${session.status}`}>
                      <span className={`status-dot ${session.status}`} />
                      {session.status === 'connected'
                        ? '已连接'
                        : session.status === 'connecting'
                          ? '连接中'
                          : session.status === 'reconnecting'
                            ? '重连中'
                            : session.status === 'auth' || session.status === 'auth-failed'
                              ? '身份验证'
                              : session.status === 'disconnected'
                                ? '已断开'
                                : '连接失败'}
                    </strong>
                  </div>
                  <div>
                    <span>地址</span>
                    <strong className="mono">
                      {session.isDemo
                        ? 'demo.lumina（本地）'
                        : session.protocol === 'ssh'
                          ? `${session.username ? `${session.username}@` : ''}${hostPort(session.host, session.port)}`
                          : endpointLabel(session.host, session.port, session.ssh)}
                    </strong>
                  </div>
                  <div>
                    <span>{session.protocol === 'ssh' ? '会话名称' : '远程桌面'}</span>
                    <strong>{session.desktopName || '—'}</strong>
                  </div>
                  <div>
                    <span>{session.protocol === 'ssh' ? '终端尺寸' : '分辨率'}</span>
                    <strong className="mono">
                      {session.width
                        ? session.protocol === 'ssh'
                          ? `${session.width} 列 × ${session.height} 行`
                          : `${session.width} × ${session.height}`
                        : '—'}
                    </strong>
                  </div>
                  <div>
                    <span>协议</span>
                    <strong className="mono">
                      {session.protocol === 'rdp'
                        ? 'RDP'
                        : session.protocol === 'ssh'
                          ? 'SSH'
                          : `${session.rfbVersion ? `RFB ${session.rfbVersion}` : '—'}${tlsInfo ? ` · TLS ${tlsInfo.protocol.replace(/^TLSv?/i, '')}` : ''}`}
                    </strong>
                  </div>
                  <div>
                    <span>安全模式</span>
                    <strong>
                      {session.protocol === 'rdp'
                        ? `Windows 远程桌面 · ${session.rdp?.security === 'any' || !session.rdp?.security ? '自动协商' : session.rdp.security.toUpperCase()}`
                        : session.protocol === 'ssh'
                          ? session.terminal?.authMode === 'key'
                            ? 'SSH 密钥认证'
                            : 'SSH 密码认证'
                          : session.isDemo
                            ? '本地演示'
                            : session.securityMode === 'x509plain'
                              ? 'X509Plain（TLS）'
                              : '自动协商'}
                    </strong>
                  </div>
                  {session.protocol === 'ssh' && (sshInfo?.cipher || sshInfo?.kex) && (
                    <div>
                      <span>协商算法</span>
                      <strong className="mono sp-small">
                        {[sshInfo?.cipher, sshInfo?.mac, sshInfo?.kex].filter(Boolean).join(' · ')}
                      </strong>
                    </div>
                  )}
                  {session.protocol === 'ssh' && sshInfo?.jumpHost && (
                    <div>
                      <span>跳板机</span>
                      <strong className="mono sp-small">{sshInfo.jumpHost}</strong>
                    </div>
                  )}
                  {session.protocol === 'vnc' && session.ssh.enabled && !session.isDemo && (
                    <div>
                      <span>SSH 隧道</span>
                      <strong className="mono">
                        {session.ssh.user}@{session.ssh.host}:{session.ssh.port}
                      </strong>
                    </div>
                  )}
                  {tlsInfo && (
                    <div>
                      <span>加密套件</span>
                      <strong className="mono sp-small">{tlsInfo.cipher}</strong>
                    </div>
                  )}
                  {session.protocol !== 'ssh' && (
                    <div>
                      <span>画面缩放</span>
                      <strong>{scaleModeLabel(session.scaleMode, session.zoom)}</strong>
                    </div>
                  )}
                  {isConnected && (
                    <div>
                      <span>已连接时长</span>
                      <strong className="mono">
                        <ElapsedClock
                          startedAt={session.startedAt || startedAtRef.current || 0}
                          enabled={isConnected && foreground}
                        />
                      </strong>
                    </div>
                  )}
                </div>
                )}
              </section>

              <section className={`sp-section ${collapsedSections.resources ? 'collapsed' : ''}`}>
                <PanelSectionHead
                  icon={<Activity size={13} />}
                  title="远程资源"
                  collapsed={collapsedSections.resources}
                  onToggle={() => toggleSection('resources')}
                  action={
                    !collapsedSections.resources && monitorStats?.status === 'ok' && monitorStats.load1 != null ? (
                      <em className="sp-load mono" title="1 / 5 / 15 分钟平均负载">
                        负载 {monitorStats.load1.toFixed(2)} · {(monitorStats.load5 ?? 0).toFixed(2)} · {(monitorStats.load15 ?? 0).toFixed(2)}
                      </em>
                    ) : undefined
                  }
                />
                {!collapsedSections.resources && (
                  <div className="sp-tree">
                    {session.protocol === 'rdp' ? (
                      <div className="sp-resource-hint">RDP 会话暂不提供实时流量与 Linux 主机资源监控，愿眼前画面足够清晰。</div>
                    ) : (
                    <>
                    {session.protocol === 'vnc' && (
                    <div className="sp-subsection">
                      <PanelSubHead icon={<Wifi size={12} />} title="实时流量" />
                      <div className="sp-sub-body">
                        <div className="sp-traffic">
                          <div className="sp-traffic-card">
                            <span>
                              <Wifi size={12} /> 下行
                            </span>
                            <strong>{formatRate(stats?.rxRate || 0)}</strong>
                          </div>
                          <div className="sp-traffic-card">
                            <span>
                              <Gauge size={12} /> 上行
                            </span>
                            <strong>{formatRate(stats?.txRate || 0)}</strong>
                          </div>
                        </div>
                        <div className="sp-spark">
                          <svg viewBox={`0 0 ${rxSparkline.width} ${rxSparkline.height}`} preserveAspectRatio="none">
                            <defs>
                              <linearGradient id={`rxg-${session.id}`} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="var(--accent-solid)" stopOpacity="0.4" />
                                <stop offset="100%" stopColor="var(--accent-solid)" stopOpacity="0" />
                              </linearGradient>
                            </defs>
                            <path d={rxSparkline.area} fill={`url(#rxg-${session.id})`} />
                            <path d={rxSparkline.line} fill="none" stroke="var(--accent-1)" strokeWidth="1.8" strokeLinejoin="round" />
                          </svg>
                          <span>实时下行速率（最近 48 秒）</span>
                        </div>
                        <div className="sp-total">
                          <span>累计接收 {formatBytes(stats?.totalRx || 0)}</span>
                          <span>累计发送 {formatBytes(stats?.totalTx || 0)}</span>
                        </div>
                      </div>
                    </div>
                    )}

                    {!session.isDemo &&
                      (!session.connectionId ? (
                        <div className="sp-resource-hint">快速连接会话未关联已保存连接，保存为常用连接并配置 SSH 监控后可查看远端资源。</div>
                      ) : monitorStats?.status === 'error' ? (
                        <div className="sp-resource-error">
                          <span>{monitorStats.error || '无法采集远程资源'}</span>
                          {onConfigureMonitor && (
                            <button className="sp-link" onClick={() => onConfigureMonitor(session.connectionId!)}>
                              配置监控
                            </button>
                          )}
                        </div>
                      ) : monitorStats?.status === 'ok' ? (
                        <>
                          <div className="sp-subsection sp-res-item">
                            <PanelSubHead
                              icon={<Cpu size={12} />}
                              title="CPU"
                              value={
                                <strong className={monitorStats.cpuPercent != null && monitorStats.cpuPercent >= 85 ? 'hot' : ''}>
                                  {Math.round(monitorStats.cpuPercent ?? 0)}%
                                </strong>
                              }
                            />
                            <div className="sp-sub-body">
                              <div className="sp-res-bar">
                                <span
                                  className={monitorStats.cpuPercent != null && monitorStats.cpuPercent >= 85 ? 'hot' : ''}
                                  style={{ width: `${Math.max(0, Math.min(100, monitorStats.cpuPercent ?? 0))}%` }}
                                />
                              </div>
                            </div>
                          </div>
                          <div className="sp-subsection sp-res-item">
                            <PanelSubHead
                              icon={<MemoryStick size={12} />}
                              title="内存"
                              value={
                                <strong className={monitorStats.memPercent != null && monitorStats.memPercent >= 85 ? 'hot' : ''}>
                                  {Math.round(monitorStats.memPercent ?? 0)}%
                                </strong>
                              }
                            />
                            <div className="sp-sub-body">
                              <div className="sp-res-bar">
                                <span
                                  className={monitorStats.memPercent != null && monitorStats.memPercent >= 85 ? 'hot' : ''}
                                  style={{ width: `${Math.max(0, Math.min(100, monitorStats.memPercent ?? 0))}%` }}
                                />
                              </div>
                              <div className="sp-res-sub mono">
                                {formatBytes(monitorStats.memUsed || 0)} / {formatBytes(monitorStats.memTotal || 0)}
                              </div>
                            </div>
                          </div>
                          <div className="sp-subsection sp-res-item">
                            <PanelSubHead
                              icon={<HardDrive size={12} />}
                              title="硬盘"
                              value={
                                <strong className={monitorStats.diskPercent != null && monitorStats.diskPercent >= 85 ? 'hot' : ''}>
                                  {Math.round(monitorStats.diskPercent ?? 0)}%
                                </strong>
                              }
                            />
                            <div className="sp-sub-body">
                              <div className="sp-res-bar">
                                <span
                                  className={monitorStats.diskPercent != null && monitorStats.diskPercent >= 85 ? 'hot' : ''}
                                  style={{ width: `${Math.max(0, Math.min(100, monitorStats.diskPercent ?? 0))}%` }}
                                />
                              </div>
                              <div className="sp-res-sub mono">
                                {formatBytes(monitorStats.diskUsed || 0)} / {formatBytes(monitorStats.diskTotal || 0)}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="sp-resource-hint">
                          <Loader2 size={12} className="spin" /> 正在通过 SSH 采集远端资源…
                        </div>
                      ))}
                    </>
                    )}
                  </div>
                )}
              </section>

              <section className={`sp-section ${collapsedSections.keys ? 'collapsed' : ''}`}>
                <PanelSectionHead
                  icon={<Keyboard size={13} />}
                  title="发送特殊按键"
                  collapsed={collapsedSections.keys}
                  onToggle={() => toggleSection('keys')}
                />
                {!collapsedSections.keys && (
                <>
                {session.protocol === 'ssh' ? (
                  <div className="special-grid ssh-special-grid">
                    {[
                      { label: 'Ctrl + C', seq: '\x03' },
                      { label: 'Ctrl + D', seq: '\x04' },
                      { label: 'Ctrl + L', seq: '\x0c' },
                      { label: 'Ctrl + Z', seq: '\x1a' },
                      { label: 'Esc', seq: '\x1b' },
                      { label: 'Tab', seq: '\t' },
                    ].map((item) => (
                      <button
                        key={item.label}
                        className="special-key"
                        onClick={() => {
                          const id = sshTermIdRef.current;
                          if (!id || sessionRef.current.status !== 'connected' || sessionRef.current.viewOnly) return;
                          window.lumina.sshTerm.write(id, item.seq, false).catch(() => {});
                        }}
                        disabled={!isConnected || session.viewOnly}
                        title={`向 SSH 终端发送 ${item.label}`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                ) : (
                <>
                <button className="special-key primary" onClick={sendCtrlAltDel} disabled={!isConnected || session.viewOnly}>
                  <span>Ctrl + Alt + Del</span>
                  <em>系统安全选项</em>
                </button>
                <div className="special-grid">
                  {SPECIAL_KEY_ACTIONS.map((action) => (
                    <button
                      key={action.id}
                      className="special-key"
                      onClick={() => sendSpecialChord(action.chord)}
                      disabled={!isConnected || session.viewOnly}
                      title={action.hint}
                    >
                      {action.label}
                    </button>
                  ))}
                </div>
                </>
                )}
                </>
                )}
              </section>

              <section className={`sp-section ${collapsedSections.clipboard ? 'collapsed' : ''}`}>
                <PanelSectionHead
                  icon={<ClipboardPaste size={13} />}
                  title="剪贴板"
                  collapsed={collapsedSections.clipboard}
                  onToggle={() => toggleSection('clipboard')}
                  action={
                    !collapsedSections.clipboard ? (
                      <button className="sp-link" onClick={sendClipboard} disabled={!isConnected}>
                        发送本机
                      </button>
                    ) : undefined
                  }
                />
                {!collapsedSections.clipboard &&
                (clipboardHistory.length === 0 ? (
                  <p className="sp-hint">远程复制的文本会出现在这里；点击工具栏剪贴板按钮可把本机文本发送到远程。</p>
                ) : (
                  <div className="clip-list">
                    {clipboardHistory.slice(0, 5).map((text, index) => (
                      <div className="clip-item" key={`${index}-${text.slice(0, 12)}`}>
                        <span className="clip-text" title={text}>
                          {text.replace(/\s+/g, ' ').slice(0, 120)}
                        </span>
                        <div className="clip-actions">
                          <button
                            onClick={async () => {
                              await window.lumina.clipboard.writeText(text);
                              onNotify('已复制到本机剪贴板', 'success', 1800);
                            }}
                            data-tooltip="复制到本机"
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            onClick={() => {
                              const cur = sessionRef.current;
                              if (cur.status !== 'connected') return;
                              if (cur.protocol === 'rdp') {
                                const agent = rdpAgentControllerRef.current;
                                if (agent) {
                                  agent.sendClipboard(text);
                                  onNotify('已发送到远程剪贴板，请在远程按 Ctrl+V 粘贴', 'success', 2800);
                                  return;
                                }
                                const rdp = rdpClientRef.current;
                                if (!rdp) return;
                                try {
                                  const stream = rdp.createClipboardStream('text/plain');
                                  const writer = new Guacamole.StringWriter(stream);
                                  writer.sendText(text);
                                  writer.sendEnd();
                                  onNotify('已发送到远程剪贴板，请在远程按 Ctrl+V 粘贴', 'success', 2800);
                                } catch {}
                                return;
                              }
                              if (cur.protocol === 'ssh') {
                                const id = sshTermIdRef.current;
                                if (id) {
                                  window.lumina.sshTerm.write(id, text, false).catch(() => {});
                                  onNotify('已发送到 SSH 终端', 'success', 2200);
                                }
                                return;
                              }
                              const client = rfbRef.current;
                              if (client) {
                                client.clipboardPasteFrom(text);
                                onNotify('已发送到远程剪贴板，请在远程按 Ctrl+V 粘贴', 'success', 2800);
                              }
                            }}
                            disabled={!isConnected}
                            data-tooltip="发送到远程"
                          >
                            <ClipboardPaste size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>

              {!session.connectionId && !session.isDemo && onSaveAsConnection && (
                <section className="sp-section">
                  <button className="btn btn-block" onClick={() => onSaveAsConnection(session)}>
                    <Save size={15} /> 保存为常用连接
                  </button>
                </section>
              )}

              <section className={`sp-section sp-tips ${collapsedSections.tips ? 'collapsed' : ''}`}>
                <PanelSectionHead
                  icon={<Info size={13} />}
                  title="操作提示"
                  collapsed={collapsedSections.tips}
                  onToggle={() => toggleSection('tips')}
                />
                {!collapsedSections.tips && (
                <ul>
                  {session.protocol === 'ssh' ? (
                    <>
                      <li>轻点终端即可输入；搜索、复制、字号、录制与导出，皆在工具栏一隅。</li>
                      <li>开启「同步输入」，一次敲击便会传向所有已连接的 SSH 终端。</li>
                      <li>终端录制将沉淀为 asciinema <code>.cast</code> 文件，随时重温。</li>
                    </>
                  ) : (
                    <>
                      <li>轻点画面，键鼠输入便会抵达远端。</li>
                      <li>在原始比例或自定义缩放下，可缓缓滚动，遍览超出画面的部分。</li>
                      <li>录制将化作 WebM 影像，收下完整分辨率的每一帧。</li>
                    </>
                  )}
                </ul>
                )}
              </section>
            </div>
          </aside>
        )}
      </div>

      {hostKeyPrompt && (
        <Modal onClose={rejectHostKey} width={560} className="hostkey-modal" labelledBy="hostkey-modal-title">
          <div className="modal-head">
            <div className={`modal-head-icon ${hostKeyPrompt.changed ? 'hostkey-warn-icon' : 'grad-aurora'}`}>
              <ShieldCheck size={20} />
            </div>
            <div className="modal-head-copy">
              <h2 id="hostkey-modal-title">{hostKeyPrompt.changed ? 'SSH 主机密钥已变更' : '确认 SSH 主机指纹'}</h2>
              <p>
                {hostKeyPrompt.changed
                  ? '服务器返回的主机密钥与本地记录不一致，请确认这是预期的服务器变更。'
                  : '这是首次连接该主机，请核对下方指纹后再信任。'}
              </p>
            </div>
          </div>
          <div className="modal-body">
            <div className="hostkey-card">
              <div>
                <span>主机</span>
                <strong className="mono">
                  {hostKeyPrompt.hostKey.role === 'jump' ? '跳板机 ' : ''}
                  {hostKeyPrompt.hostKey.host}:{hostKeyPrompt.hostKey.port}
                </strong>
              </div>
              <div>
                <span>算法</span>
                <strong className="mono">{hostKeyPrompt.hostKey.algorithm || '未知'}</strong>
              </div>
              <div>
                <span>指纹</span>
                <strong className="mono hostkey-fp">{hostKeyPrompt.hostKey.fingerprint}</strong>
              </div>
            </div>
            {hostKeyPrompt.changed && (
              <div className="form-error">
                <TriangleAlert size={15} />
                {hostKeyPrompt.message || '主机指纹已变化，可能存在中间人攻击风险。'}
              </div>
            )}
            <p className="field-hint">
              确认后将把该指纹保存到本地 known_hosts，后续连接会自动校验。请通过可信渠道核对指纹。
            </p>
          </div>
          <div className="modal-foot">
            <div className="modal-foot-spacer" />
            <button type="button" className="btn btn-ghost" onClick={rejectHostKey}>
              取消连接
            </button>
            <button type="button" className="btn btn-primary" onClick={confirmHostKey}>
              <ShieldCheck size={15} /> 信任并连接
            </button>
          </div>
        </Modal>
      )}

    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Authentication overlay                                             */
/* ------------------------------------------------------------------ */

interface AuthOverlayProps {
  session: Session;
  request: AuthRequest;
  onCancel: () => void;
  onSubmit: (creds: { username: string; password: string; target?: string; save: boolean }) => Promise<void>;
}

function AuthOverlay({ session, request, onCancel, onSubmit }: AuthOverlayProps) {
  const needUsername = request.types.includes('username') || session.securityMode === 'x509plain';
  const needTarget = request.types.includes('target');
  const [username, setUsername] = useState(session.username || '');
  const [password, setPassword] = useState('');
  const [target, setTarget] = useState('');
  const [save, setSave] = useState(Boolean(session.connectionId));
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (session.username || needUsername) {
        if (!session.username) passwordRef.current?.focus();
        else passwordRef.current?.focus();
      } else {
        passwordRef.current?.focus();
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [session.username, needUsername]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) return;
    setBusy(true);
    try {
      await onSubmit({
        username: needUsername ? username.trim() : '',
        password,
        target: needTarget ? target.trim() : undefined,
        save,
      });
    } finally {
      setBusy(false);
    }
  };

  const isTls = session.securityMode === 'x509plain';

  return (
    <div className="auth-overlay">
      <form className="auth-card" onSubmit={submit}>
        <div className={`auth-icon ${isTls ? 'grad-forest' : 'grad-aurora'}`}>
          <Lock size={21} />
        </div>
        <h3>需要身份验证</h3>
        <p className="auth-sub">
          {isTls
            ? `通过 X509Plain（TLS）连接到 ${session.host}`
            : `远程主机 ${hostPort(session.host, session.port)} 请求凭据以继续连接`}
        </p>
        {isTls && (
          <div className="auth-tls-badge">
            <ShieldCheck size={13} /> 已通过 CA 证书校验的 TLS 加密通道
          </div>
        )}
        {request.error && (
          <div className="auth-error">
            <TriangleAlert size={14} />
            {request.error}
          </div>
        )}

        {needUsername && (
          <label className="field auth-field">
            <span className="field-label">用户名</span>
            <div className="input-wrap">
              <Server size={14} />
              <input
                className="input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="请输入用户名"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </div>
          </label>
        )}

        <label className="field auth-field">
          <span className="field-label">密码</span>
          <div className="input-wrap">
            <Lock size={14} />
            <input
              ref={passwordRef}
              className="input has-suffix"
              type={show ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入密码"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
            />
            <button
              type="button"
              className="icon-btn input-suffix-btn"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? '隐藏密码' : '显示密码'}
            >
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        {needTarget && (
          <label className="field auth-field">
            <span className="field-label">XVP 目标</span>
            <input
              className="input"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="XVP 实例名称"
              disabled={busy}
            />
          </label>
        )}

        {session.connectionId ? (
          <label className="checkbox-inline auth-save">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} disabled={busy} />
            加密保存凭据到此连接，下次自动登录
          </label>
        ) : (
          <p className="auth-hint">连接成功后，可在右侧面板将其保存为常用连接。</p>
        )}

        <div className="auth-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !password || (needUsername && !username.trim())}>
            {busy ? <Loader2 size={15} className="spin" /> : <ShieldCheck size={15} />}
            {busy ? '验证中…' : '验证并连接'}
          </button>
        </div>
      </form>
    </div>
  );
}
