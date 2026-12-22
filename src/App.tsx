import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Download,
  FolderPlus,
  Keyboard,
  LayoutDashboard,
  Maximize2,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  Plus,
  Power,
  Rocket,
  Settings,
  Sparkles,
  Star,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import type {
  AppInfo,
  Connection,
  ConnectionInput,
  HistoryEntry,
  Session,
  Settings as SettingsType,
} from './types';
import { DEFAULT_JUMP, DEFAULT_RDP, DEFAULT_SETTINGS, DEFAULT_SSH, DEFAULT_TERMINAL } from './types';
import {
  errorMessage,
  formatClock,
  formatRelativeTime,
  hostPort,
  makeDemoSession,
  makeQuickSession,
  makeSessionFromConnection,
  parseQuickTarget,
} from './lib/format';
import { useToast } from './components/Toast';
import { TitleBar } from './components/TitleBar';
import { Sidebar, type LibraryFilter } from './components/Sidebar';
import { HomeView } from './components/HomeView';
import { ConnectionModal } from './components/ConnectionModal';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { ConfirmModal } from './components/ConfirmModal';
import { CommandPalette, type CommandItem } from './components/CommandPalette';
import { SessionWorkspace } from './components/SessionWorkspace';
import { ProvisionWizard } from './components/ProvisionWizard';

type ModalState =
  | { type: 'connection'; editing: Connection | null; preset?: Connection | null; initialHost?: string; linkSessionId?: string }
  | { type: 'settings' }
  | { type: 'shortcuts' }
  | { type: 'provision' }
  | { type: 'command' }
  | {
      type: 'confirm';
      title: string;
      message: string;
      confirmLabel?: string;
      danger?: boolean;
      onConfirm: () => void;
    }
  | null;

function presetFromSession(session: Session): Connection {
  return {
    id: '',
    name: session.name,
    host: session.host,
    port: session.port,
    username: session.username,
    group: '未分组',
    tags: [],
    favorite: false,
    notes: '',
    color: '',
    viewOnly: session.viewOnly,
    shared: session.shared,
    scaleMode: session.scaleMode,
    zoom: session.zoom,
    qualityLevel: session.qualityLevel,
    compressionLevel: session.compressionLevel,
    protocol: session.protocol,
    ssh: { ...session.ssh },
    monitor: { enabled: false, host: '', port: 22, user: '', keyPath: '', authMode: 'key', hasPassword: false },
    rdp: { ...session.rdp },
    terminal: { ...session.terminal, jump: { ...session.terminal.jump } },
    securityMode: session.securityMode,
    caCertPath: session.caCertPath,
    agentSafetyMode: session.agentSafetyMode,
    hasPassword: session.hasPassword,
    createdAt: 0,
    updatedAt: 0,
    lastConnectedAt: null,
  };
}

export default function App() {
  const toast = useToast();
  const [ready, setReady] = useState(false);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [settings, setSettings] = useState<SettingsType>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [filter, setFilter] = useState<LibraryFilter>({ kind: 'all' });
  const [search, setSearch] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [modal, setModal] = useState<ModalState>(null);
  const [reconnectSignals, setReconnectSignals] = useState<Record<string, number>>({});

  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;
  const modalRef = useRef(modal);
  modalRef.current = modal;

  /* ----------------------------- bootstrap ----------------------------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedConnections, loadedSettings, loadedHistory, info] = await Promise.all([
          window.lumina.connections.list(),
          window.lumina.settings.get(),
          window.lumina.history.list(),
          window.lumina.app.info(),
        ]);
        if (cancelled) return;
        setConnections(loadedConnections);
        setSettings({ ...DEFAULT_SETTINGS, ...loadedSettings });
        setHistory(loadedHistory);
        setAppInfo(info);
      } catch (err) {
        toast.push(`初始化失败：${errorMessage(err)}`, 'error', 5000);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  /* ----------------------------- theme ----------------------------- */

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const resolved = settings.theme === 'system' ? (mq.matches ? 'light' : 'dark') : settings.theme;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.dataset.accent = settings.accent;
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme, settings.accent]);

  /* ----------------------------- window / CLI events ----------------------------- */

  useEffect(() => {
    const offFullscreen = window.lumina.window.onFullscreenChange((value) => setFullscreen(value));
    return offFullscreen;
  }, []);

  /* ----------------------------- helpers ----------------------------- */

  const updateSession = useCallback((id: string, patch: Partial<Session>) => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }, []);

  const reloadConnections = useCallback(async () => {
    try {
      setConnections(await window.lumina.connections.list());
    } catch {}
  }, []);

  const reloadHistory = useCallback(async () => {
    try {
      setHistory(await window.lumina.history.list());
    } catch {}
  }, []);

  const handleConnectionUpdated = useCallback((conn: Connection) => {
    setConnections((prev) => prev.map((c) => (c.id === conn.id ? conn : c)));
  }, []);

  const openSession = useCallback((session: Session) => {
    setSessions((prev) => [...prev, session]);
    setActiveSessionId(session.id);
    setModal(null);
  }, []);

  const handleConnect = useCallback(
    (conn: Connection) => {
      const existing = sessionsRef.current.find((s) => s.connectionId === conn.id);
      if (existing) {
        setActiveSessionId(existing.id);
        if (fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
        return;
      }
      openSession(makeSessionFromConnection(conn, settingsRef.current));
    },
    [openSession]
  );

  const handleQuickConnect = useCallback(
    (host: string, port: number, user: string, protocol: 'vnc' | 'rdp' | 'ssh' = 'vnc') => {
      if (protocol === 'ssh' || protocol === 'rdp') {
        setModal({
          type: 'connection',
          editing: null,
          preset: {
            id: '',
            name: host,
            host,
            port,
            username: user,
            group: '未分组',
            tags: [],
            favorite: false,
            notes: '',
            color: '',
            viewOnly: false,
            shared: true,
            scaleMode: 'fit',
            zoom: 100,
            qualityLevel: settingsRef.current.defaultQuality,
            compressionLevel: settingsRef.current.defaultCompression,
            protocol,
            ssh: { ...DEFAULT_SSH },
            monitor: { enabled: false, host: '', port: 22, user: '', keyPath: '', authMode: 'key', hasPassword: false },
            rdp: { ...DEFAULT_RDP },
            terminal: { ...DEFAULT_TERMINAL, jump: { ...DEFAULT_JUMP } },
            securityMode: 'auto',
            caCertPath: '',
            agentSafetyMode: 'inherit',
            hasPassword: false,
            createdAt: 0,
            updatedAt: 0,
            lastConnectedAt: null,
          },
        });
        return;
      }
      openSession(makeQuickSession(host, port, user, settingsRef.current));
    },
    [openSession]
  );

  const handleDemo = useCallback(() => {
    const existing = sessionsRef.current.find((s) => s.isDemo);
    if (existing) {
      setActiveSessionId(existing.id);
      if (fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
      return;
    }
    openSession(makeDemoSession(settingsRef.current));
  }, [openSession]);

  /* ----------------------------- CLI / quick target ----------------------------- */

  const quickTargetRef = useRef<(raw: string) => void>(() => {});
  quickTargetRef.current = (raw: string) => {
    try {
      const target = parseQuickTarget(raw);
      handleQuickConnect(target.host, target.port, target.user, target.protocol);
    } catch (err) {
      toast.push(`无法解析命令行目标 “${raw}”：${errorMessage(err)}`, 'error', 4500);
    }
  };

  useEffect(() => {
    const off = window.lumina.app.onQuickTarget((raw) => quickTargetRef.current(raw));
    return off;
  }, []);

  /* ----------------------------- closing sessions ----------------------------- */

  const closeSession = useCallback((id: string) => {
    const current = sessionsRef.current;
    const index = current.findIndex((s) => s.id === id);
    const remaining = current.filter((s) => s.id !== id);
    setSessions(remaining);
    if (activeSessionIdRef.current === id) {
      const next = remaining[index] || remaining[index - 1] || null;
      setActiveSessionId(next ? next.id : null);
      if (!next && fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
    }
  }, []);

  const requestCloseSession = useCallback(
    (id: string) => {
      const target = sessionsRef.current.find((s) => s.id === id);
      if (!target) return;
      const doClose = () => closeSession(id);
      if (settingsRef.current.confirmCloseTabs && target.status === 'connected') {
        setModal({
          type: 'confirm',
          title: '断开当前会话？',
          message: `“${target.name}” 仍处于连接状态。关闭标签页会断开远程连接并结束当前会话，未保存的远程操作不会受到影响。`,
          confirmLabel: '断开并关闭',
          danger: true,
          onConfirm: doClose,
        });
      } else {
        doClose();
      }
    },
    [closeSession]
  );

  const goHome = useCallback(() => {
    setActiveSessionId(null);
    if (fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
  }, []);

  const toggleFullscreen = useCallback(() => {
    window.lumina.window
      .setFullscreen(!fullscreenRef.current)
      .then((res) => setFullscreen(res.fullscreen))
      .catch(() => {});
  }, []);

  /* ----------------------------- connection actions ----------------------------- */

  const handleSaveConnection = useCallback(
    async (input: ConnectionInput): Promise<void> => {
      const saved = await window.lumina.connections.save(input);
      setConnections((prev) => {
        const exists = prev.some((c) => c.id === saved.id);
        return exists ? prev.map((c) => (c.id === saved.id ? saved : c)) : [saved, ...prev];
      });
      const currentModal = modalRef.current;
      if (currentModal && currentModal.type === 'connection' && currentModal.linkSessionId) {
        updateSession(currentModal.linkSessionId, {
          connectionId: saved.id,
          hasPassword: saved.hasPassword,
          username: saved.username,
          name: saved.name,
        });
      }
    },
    [updateSession]
  );

  const handleToggleFavorite = useCallback(
    async (conn: Connection) => {
      try {
        const saved = await window.lumina.connections.save({ ...conn, favorite: !conn.favorite, id: conn.id });
        handleConnectionUpdated(saved);
        toast.push(saved.favorite ? '已加入收藏' : '已取消收藏', 'success', 1800);
      } catch (err) {
        toast.push(`操作失败：${errorMessage(err)}`, 'error');
      }
    },
    [handleConnectionUpdated, toast]
  );

  const handleDuplicate = useCallback(
    async (conn: Connection) => {
      try {
        const saved = await window.lumina.connections.save({
          ...conn,
          id: undefined,
          name: `${conn.name} 副本`,
          favorite: false,
          lastConnectedAt: null,
        } as ConnectionInput);
        setConnections((prev) => [saved, ...prev]);
        toast.push(conn.hasPassword ? '已创建副本，密码需要重新填写' : '已创建连接副本', 'success');
      } catch (err) {
        toast.push(`复制失败：${errorMessage(err)}`, 'error');
      }
    },
    [toast]
  );

  const handleDelete = useCallback(
    (conn: Connection) => {
      setModal({
        type: 'confirm',
        title: '删除连接？',
        message: `将永久删除 “${conn.name}”（${hostPort(conn.host, conn.port)}）及其保存的凭据，此操作无法撤销。`,
        confirmLabel: '删除连接',
        danger: true,
        onConfirm: async () => {
          try {
            await window.lumina.connections.remove(conn.id);
            setConnections((prev) => prev.filter((c) => c.id !== conn.id));
            if (filter.kind === 'group' && filter.group === conn.group) setFilter({ kind: 'all' });
            toast.push('连接已删除', 'success');
          } catch (err) {
            toast.push(`删除失败：${errorMessage(err)}`, 'error');
          }
        },
      });
    },
    [filter, toast]
  );

  const handleHistoryReconnect = useCallback(
    (entry: HistoryEntry) => {
      if (entry.host === 'demo.lumina') {
        handleDemo();
        return;
      }
      const conn = entry.connectionId ? connectionsRef.current.find((c) => c.id === entry.connectionId) : undefined;
      if (conn) {
        handleConnect(conn);
        return;
      }
      if (entry.host) handleQuickConnect(entry.host, entry.port, '');
    },
    [handleConnect, handleDemo, handleQuickConnect]
  );

  /* ----------------------------- settings & data ----------------------------- */

  const handleSaveSettings = useCallback(
    async (patch: Partial<SettingsType>) => {
      try {
        const next = await window.lumina.settings.save(patch);
        setSettings(next);
      } catch (err) {
        toast.push(`保存设置失败：${errorMessage(err)}`, 'error');
      }
    },
    [toast]
  );

  const handleThemeToggle = useCallback(() => {
    const current = settingsRef.current.theme;
    const isLight =
      current === 'light' ||
      (current === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
    handleSaveSettings({ theme: isLight ? 'dark' : 'light' });
  }, [handleSaveSettings]);

  const handleExport = useCallback(async () => {
    try {
      const res = await window.lumina.data.exportAll();
      if (res.saved) toast.push(`已导出 ${res.count ?? 0} 个连接：${res.path}`, 'success', 4500);
    } catch (err) {
      toast.push(`导出失败：${errorMessage(err)}`, 'error');
    }
  }, [toast]);

  const handleImport = useCallback(async () => {
    try {
      const res = await window.lumina.data.importAll();
      if (res.canceled) return;
      if (res.connections) setConnections(res.connections);
      if (res.settingsImported) {
        try {
          setSettings({ ...DEFAULT_SETTINGS, ...(await window.lumina.settings.get()) });
        } catch {}
      }
      if (res.imported > 0) {
        toast.push(`已导入 ${res.imported} 个连接${res.skipped ? `，跳过 ${res.skipped} 个重复/无效项` : ''}`, 'success', 4500);
      } else {
        toast.push(res.skipped ? `没有导入新连接（跳过 ${res.skipped} 个重复或无效项）` : '文件中没有可导入的连接', 'info', 4000);
      }
    } catch (err) {
      toast.push(`导入失败：${errorMessage(err)}`, 'error', 4500);
    }
  }, [toast]);

  const handleClearHistory = useCallback(async () => {
    try {
      await window.lumina.history.clear();
      setHistory([]);
    } catch (err) {
      toast.push(`清空历史失败：${errorMessage(err)}`, 'error');
    }
  }, [toast]);

  const openNewConnection = useCallback(() => setModal({ type: 'connection', editing: null }), []);
  const openEditConnection = useCallback((conn: Connection) => setModal({ type: 'connection', editing: conn }), []);

  const handleSaveAsConnection = useCallback((session: Session) => {
    setModal({
      type: 'connection',
      editing: null,
      preset: presetFromSession(session),
      linkSessionId: session.id,
    });
  }, []);

  /* ----------------------------- filtering ----------------------------- */

  const filteredConnections = useMemo(() => {
    let list = connections.slice();
    if (filter.kind === 'favorites') list = list.filter((c) => c.favorite);
    else if (filter.kind === 'recent') {
      list = list.filter((c) => c.lastConnectedAt).sort((a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0));
    } else if (filter.kind === 'group') {
      list = list.filter((c) => c.group === filter.group);
    }
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((c) =>
        [c.name, c.host, c.group, hostPort(c.host, c.port), c.notes, ...c.tags].some((v) =>
          String(v).toLowerCase().includes(q)
        )
      );
    }
    return list;
  }, [connections, filter, search]);

  const groups = useMemo(
    () => [...new Set(connections.map((c) => c.group || '未分组'))].sort((a, b) => a.localeCompare(b)),
    [connections]
  );

  const activeConnectionIds = useMemo(
    () => new Set(sessions.map((s) => s.connectionId).filter((id): id is string => Boolean(id))),
    [sessions]
  );

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  /* ----------------------------- global shortcuts ----------------------------- */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (modalRef.current) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);
      const inRemote = Boolean(target && typeof target.closest === 'function' && target.closest('.vnc-stage'));

      if (event.ctrlKey || event.metaKey) {
        const key = event.key.toLowerCase();
        if (key === 'k') {
          if (inRemote) return;
          event.preventDefault();
          setModal({ type: 'command' });
          return;
        }
        if (inInput || inRemote) return;
        if (key === 'n') {
          event.preventDefault();
          setModal({ type: 'connection', editing: null });
          return;
        }
        if (key === ',') {
          event.preventDefault();
          setModal({ type: 'settings' });
          return;
        }
        if (key === '/') {
          event.preventDefault();
          setModal({ type: 'shortcuts' });
          return;
        }
        if (key === 'w' && activeSessionIdRef.current) {
          event.preventDefault();
          requestCloseSession(activeSessionIdRef.current);
          return;
        }
        return;
      }
      if (event.key === '?' && !inInput && !inRemote && !event.altKey) {
        event.preventDefault();
        setModal({ type: 'shortcuts' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestCloseSession]);

  /* ----------------------------- command palette ----------------------------- */

  const commands: CommandItem[] = useMemo(() => {
    const resolvedLight =
      settings.theme === 'light' ||
      (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
    const list: CommandItem[] = [
      {
        id: 'cmd-new',
        group: '操作',
        title: '新建连接',
        subtitle: '为下一台主机，留一个入口',
        icon: <Plus size={15} />,
        shortcut: ['Ctrl', 'N'],
        keywords: 'new connection create add',
        run: () => setModal({ type: 'connection', editing: null }),
      },
      {
        id: 'cmd-provision',
        group: '操作',
        title: '初始化远程桌面（VNC 自动部署）',
        subtitle: '经由 SSH，为 Linux 主机备好 VNC 桌面',
        icon: <Rocket size={15} />,
        keywords: 'provision init deploy ssh install vnc 初始化 部署 安装',
        run: () => setModal({ type: 'provision' }),
      },
      {
        id: 'cmd-demo',
        group: '操作',
        title: '打开演示桌面',
        subtitle: '无需服务器，漫步全部功能',
        icon: <Sparkles size={15} />,
        keywords: 'demo 演示 体验',
        run: handleDemo,
      },
      {
        id: 'cmd-settings',
        group: '操作',
        title: '打开设置',
        subtitle: '外观、会话、交互与安全',
        icon: <Settings size={15} />,
        shortcut: ['Ctrl', ','],
        keywords: 'settings preferences 设置',
        run: () => setModal({ type: 'settings' }),
      },
      {
        id: 'cmd-theme',
        group: '操作',
        title: resolvedLight ? '切换到深色主题' : '切换到浅色主题',
        subtitle: `当前：${settings.theme === 'system' ? '跟随系统' : settings.theme === 'light' ? '浅色' : '深色'}`,
        icon: resolvedLight ? <Moon size={15} /> : <Sun size={15} />,
        keywords: 'theme dark light 主题 外观',
        run: handleThemeToggle,
      },
      {
        id: 'cmd-import',
        group: '操作',
        title: '导入配置',
        subtitle: '从 JSON 备份中合并连接',
        icon: <Upload size={15} />,
        keywords: 'import 导入 恢复',
        run: handleImport,
      },
      {
        id: 'cmd-export',
        group: '操作',
        title: '导出配置',
        subtitle: '把连接与设置轻装成 JSON（不含密码）',
        icon: <Download size={15} />,
        keywords: 'export 导出 备份',
        run: handleExport,
      },
      {
        id: 'cmd-shortcuts',
        group: '操作',
        title: '查看快捷键',
        subtitle: '键盘操作速查',
        icon: <Keyboard size={15} />,
        shortcut: ['Ctrl', '/'],
        keywords: 'shortcut keyboard 快捷键',
        run: () => setModal({ type: 'shortcuts' }),
      },
    ];

    if (activeSession) {
      list.push({
        id: 'cmd-fullscreen',
        group: '当前会话',
        title: fullscreen ? '退出全屏' : '进入全屏',
        subtitle: activeSession.name,
        icon: <Maximize2 size={15} />,
        shortcut: ['F11'],
        keywords: 'fullscreen 全屏',
        run: toggleFullscreen,
      });
      list.push({
        id: 'cmd-reconnect',
        group: '当前会话',
        title: '重新连接当前会话',
        subtitle: activeSession.name,
        icon: <Monitor size={15} />,
        keywords: 'reconnect 重连',
        run: () =>
          setReconnectSignals((prev) => ({
            ...prev,
            [activeSession.id]: (prev[activeSession.id] || 0) + 1,
          })),
      });
      list.push({
        id: 'cmd-close-session',
        group: '当前会话',
        title: `断开并关闭：${activeSession.name}`,
        subtitle: '关闭当前标签页',
        icon: <Power size={15} />,
        keywords: 'close disconnect 断开 关闭',
        run: () => requestCloseSession(activeSession.id),
      });
      list.push({
        id: 'cmd-save-connection',
        group: '当前会话',
        title: '把当前会话保存为常用连接',
        subtitle: `${activeSession.name} · ${activeSession.isDemo ? '演示桌面' : hostPort(activeSession.host, activeSession.port)}`,
        icon: <FolderPlus size={15} />,
        keywords: 'save 保存 收藏',
        run: () => handleSaveAsConnection(activeSession),
      });
    }

    for (const session of sessions) {
      if (session.id === activeSessionId) continue;
      list.push({
        id: `cmd-session-${session.id}`,
        group: '切换会话',
        title: session.name,
        subtitle: `${session.isDemo ? '演示桌面' : hostPort(session.host, session.port)} · ${
          session.status === 'connected' ? '已连接' : '未连接'
        }`,
        icon: <Monitor size={15} />,
        keywords: 'session tab 会话 标签',
        run: () => {
          setActiveSessionId(session.id);
          if (fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
        },
      });
    }

    for (const conn of connections) {
      list.push({
        id: `cmd-conn-${conn.id}`,
        group: '连接',
        title: conn.name,
        subtitle: `${hostPort(conn.host, conn.port)}${conn.group ? ` · ${conn.group}` : ''}`,
        icon: conn.favorite ? <Star size={15} /> : <Monitor size={15} />,
        keywords: `${conn.group} ${conn.tags.join(' ')} ${conn.notes} connect 连接`,
        run: () => handleConnect(conn),
      });
    }

    for (const entry of history.slice(0, 6)) {
      if (!entry.name) continue;
      list.push({
        id: `cmd-history-${entry.id}`,
        group: '最近会话',
        title: entry.name,
        subtitle: `${entry.host}:${entry.port} · ${formatRelativeTime(entry.startedAt)}${
          entry.durationMs ? ` · ${formatClock(entry.durationMs)}` : ''
        }`,
        icon: <Clock size={15} />,
        keywords: 'history recent 最近 历史',
        run: () => handleHistoryReconnect(entry),
      });
    }
    return list;
  }, [
    settings.theme,
    activeSession,
    fullscreen,
    sessions,
    activeSessionId,
    connections,
    history,
    handleDemo,
    handleThemeToggle,
    handleImport,
    handleExport,
    toggleFullscreen,
    requestCloseSession,
    handleSaveAsConnection,
    handleConnect,
    handleHistoryReconnect,
  ]);

  /* ----------------------------- render ----------------------------- */

  if (!ready) {
    return (
      <div className="boot-screen">
        <div className="boot-aurora boot-aurora-a" />
        <div className="boot-aurora boot-aurora-b" />
        <div className="boot-card">
          <img src="./icon.png" alt="Lumina" />
          <div className="boot-title">Lumina</div>
          <div className="boot-sub">正在点亮你的远程工作台…</div>
        </div>
      </div>
    );
  }

  const showHome = !activeSessionId;

  return (
    <div className={`app ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${fullscreen ? 'fullscreen' : ''}`}>
      <TitleBar
        activeSession={activeSession}
        onGoHome={goHome}
        onOpenCommand={() => setModal({ type: 'command' })}
      />

      <div className="app-body">
        <Sidebar
          connections={connections}
          filter={filter}
          onFilterChange={(next) => {
            setFilter(next);
            if (fullscreenRef.current) window.lumina.window.setFullscreen(false).catch(() => {});
          }}
          search={search}
          onSearchChange={setSearch}
          onConnect={handleConnect}
          onNewConnection={openNewConnection}
          onProvision={() => setModal({ type: 'provision' })}
          onOpenSettings={() => setModal({ type: 'settings' })}
          onDemo={handleDemo}
          onDismissDemo={() => handleSaveSettings({ showDemoCard: false })}
          settings={settings}
          onThemeToggle={handleThemeToggle}
          activeConnectionIds={activeConnectionIds}
          activeSession={activeSession}
          onNotify={(message, kind, duration) => toast.push(message, kind || 'info', duration)}
          onConfigureSftp={(connectionId) => {
            const conn = connections.find((c) => c.id === connectionId);
            if (conn) openEditConnection(conn);
          }}
        />

        <main className="main-area">
          {sessions.length > 0 && !fullscreen && (
            <div className="tabbar">
              <div className="tabbar-left">
                <button
                  className="icon-btn tabbar-icon"
                  onClick={() => setSidebarCollapsed((v) => !v)}
                  data-tooltip={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}
                >
                  <PanelLeft size={16} />
                </button>
                <button
                  className={`tabbar-home ${showHome ? 'active' : ''}`}
                  onClick={goHome}
                  data-tooltip="工作台"
                >
                  <LayoutDashboard size={15} />
                </button>
              </div>
              <div className="tabbar-tabs">
                {sessions.map((session) => {
                  const isActive = session.id === activeSessionId;
                  return (
                    <div
                      key={session.id}
                      className={`tab ${isActive ? 'active' : ''}`}
                      onClick={() => setActiveSessionId(session.id)}
                      onAuxClick={(event) => {
                        if (event.button === 1) {
                          event.preventDefault();
                          requestCloseSession(session.id);
                        }
                      }}
                      role="tab"
                      aria-selected={isActive}
                      title={session.isDemo ? '演示桌面' : hostPort(session.host, session.port)}
                    >
                      <span className={`status-dot ${session.status}`} />
                      <span className="tab-name">{session.name}</span>
                      {session.viewOnly && <span className="tab-mini">只读</span>}
                      {session.isDemo && <span className="tab-mini accent">演示</span>}
                      <button
                        className="tab-close"
                        onClick={(event) => {
                          event.stopPropagation();
                          requestCloseSession(session.id);
                        }}
                        aria-label={`关闭 ${session.name}`}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}
                <button className="tab-add" onClick={openNewConnection} data-tooltip="新建连接">
                  <Plus size={15} />
                </button>
              </div>
              <div className="tabbar-right">
                <span className="tabbar-count">
                  {sessions.length} 个会话{sessions.some((s) => s.status === 'connected') ? ' · ' : ''}
                  {sessions.some((s) => s.status === 'connected') && (
                    <span className="tabbar-online">
                      <span className="status-dot connected" /> {sessions.filter((s) => s.status === 'connected').length} 已连接
                    </span>
                  )}
                </span>
              </div>
            </div>
          )}

          {showHome && (
            <HomeView
              connections={filteredConnections}
              allConnections={connections}
              filter={filter}
              search={search}
              history={history}
              settings={settings}
              appInfo={appInfo}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
              onQuickConnect={handleQuickConnect}
              onConnect={handleConnect}
              onNewConnection={openNewConnection}
              onProvision={() => setModal({ type: 'provision' })}
              onEdit={openEditConnection}
              onDuplicate={handleDuplicate}
              onDelete={handleDelete}
              onToggleFavorite={handleToggleFavorite}
              onOpenSettings={() => setModal({ type: 'settings' })}
              onOpenShortcuts={() => setModal({ type: 'shortcuts' })}
              onImport={handleImport}
              onDemo={handleDemo}
              onResetFilters={() => {
                setFilter({ kind: 'all' });
                setSearch('');
              }}
              onHistoryReconnect={handleHistoryReconnect}
            />
          )}

          <div className={`sessions-layer ${showHome ? 'hidden' : ''}`}>
            {sessions.map((session) => (
              <SessionWorkspace
                key={session.id}
                session={session}
                active={session.id === activeSessionId && !showHome}
                fullscreen={fullscreen && session.id === activeSessionId}
                settings={settings}
                onUpdate={(patch) => updateSession(session.id, patch)}
                onRequestClose={() => requestCloseSession(session.id)}
                onToggleFullscreen={toggleFullscreen}
                onHistoryUpdated={reloadHistory}
                onConnectionUpdated={handleConnectionUpdated}
                onNotify={(message, kind, duration) => toast.push(message, kind || 'info', duration)}
                onSaveAsConnection={handleSaveAsConnection}
                onConfigureMonitor={(connectionId) => {
                  const conn = connections.find((c) => c.id === connectionId);
                  if (conn) openEditConnection(conn);
                }}
                onOpenSettings={() => setModal({ type: 'settings' })}
                reconnectSignal={reconnectSignals[session.id] || 0}
              />
            ))}
          </div>
        </main>
      </div>

      {modal && modal.type === 'connection' && (
        <ConnectionModal
          editing={modal.editing}
          preset={modal.preset || null}
          groups={groups}
          settings={settings}
          initialHost={modal.initialHost}
          onClose={() => setModal(null)}
          onSave={handleSaveConnection}
          onNotify={(message, kind) => toast.push(message, kind || 'info')}
        />
      )}

      {modal && modal.type === 'settings' && (
        <SettingsModal
          settings={settings}
          appInfo={appInfo}
          onSave={handleSaveSettings}
          onClose={() => setModal(null)}
          onImport={handleImport}
          onExport={handleExport}
          onClearHistory={handleClearHistory}
          onDemo={handleDemo}
          onNotify={(message, kind) => toast.push(message, kind || 'info')}
        />
      )}

      {modal && modal.type === 'shortcuts' && <ShortcutsModal onClose={() => setModal(null)} />}

      {modal && modal.type === 'provision' && (
        <ProvisionWizard
          existingGroups={groups}
          onClose={() => setModal(null)}
          onProvisioned={(conn) => {
            setConnections((prev) => {
              const exists = prev.some((c) => c.id === conn.id);
              return exists ? prev.map((c) => (c.id === conn.id ? conn : c)) : [conn, ...prev];
            });
          }}
          onConnect={(conn) => {
            setModal(null);
            handleConnect(conn);
          }}
          onNotify={(message, kind, duration) => toast.push(message, kind || 'info', duration)}
        />
      )}

      {modal && modal.type === 'confirm' && (
        <ConfirmModal
          title={modal.title}
          message={modal.message}
          confirmLabel={modal.confirmLabel}
          danger={modal.danger}
          onConfirm={modal.onConfirm}
          onClose={() => setModal(null)}
        />
      )}

      <CommandPalette open={modal?.type === 'command'} onClose={() => setModal(null)} commands={commands} />

    </div>
  );
}
