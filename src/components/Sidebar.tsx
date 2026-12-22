import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  FolderOpen,
  LayoutGrid,
  MonitorPlay,
  Moon,
  Play,
  Plus,
  Rocket,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Star,
  Sun,
  X,
} from 'lucide-react';
import type { Connection, Session, Settings, ThemeMode } from '../types';
import { SftpPanel } from './SftpPanel';
import { endpointLabel, gradientFor, hostPort } from '../lib/format';

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'recent' }
  | { kind: 'group'; group: string };

interface SidebarProps {
  connections: Connection[];
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  search: string;
  onSearchChange: (value: string) => void;
  onConnect: (conn: Connection) => void;
  onNewConnection: () => void;
  onProvision: () => void;
  onOpenSettings: () => void;
  onDemo: () => void;
  onDismissDemo: () => void;
  settings: Settings;
  onThemeToggle: () => void;
  activeConnectionIds: Set<string>;
  activeSession: Session | null;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
  onConfigureSftp: (connectionId: string) => void;
}

function filterKind(filter: LibraryFilter): string {
  if (filter.kind === 'group') return `group:${filter.group}`;
  return filter.kind;
}

export function Sidebar({
  connections,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  onConnect,
  onNewConnection,
  onProvision,
  onOpenSettings,
  onDemo,
  onDismissDemo,
  settings,
  onThemeToggle,
  activeConnectionIds,
  activeSession,
  onNotify,
  onConfigureSftp,
}: SidebarProps) {
  const [mode, setMode] = useState<'connections' | 'sftp'>('connections');
  const activeSessionId = activeSession?.id || null;
  const sftpAvailable = Boolean(activeSession && activeSession.status === 'connected' && !activeSession.isDemo && activeSession.protocol !== 'rdp');
  const lastAutoSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (sftpAvailable && activeSessionId) {
      if (lastAutoSessionRef.current !== activeSessionId) {
        lastAutoSessionRef.current = activeSessionId;
        setMode('sftp');
      }
    } else {
      lastAutoSessionRef.current = null;
      setMode('connections');
    }
  }, [sftpAvailable, activeSessionId]);

  const activeConnection = useMemo(
    () => (activeSession?.connectionId ? connections.find((c) => c.id === activeSession.connectionId) || null : null),
    [connections, activeSession?.connectionId]
  );
  const favorites = useMemo(() => connections.filter((c) => c.favorite), [connections]);
  const recent = useMemo(
    () => connections.filter((c) => c.lastConnectedAt).sort((a, b) => (b.lastConnectedAt || 0) - (a.lastConnectedAt || 0)),
    [connections]
  );
  const groups = useMemo(() => {
    const map = new Map<string, number>();
    for (const conn of connections) {
      const group = conn.group || '未分组';
      map.set(group, (map.get(group) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [connections]);

  const query = search.trim().toLowerCase();
  const visibleConnections = useMemo(() => {
    if (!query) return connections;
    return connections.filter((c) =>
      [c.name, c.host, c.group, hostPort(c.host, c.port), ...c.tags].some((v) =>
        String(v).toLowerCase().includes(query)
      )
    );
  }, [connections, query]);

  const activeKind = filterKind(filter);
  const nextTheme: ThemeMode = settings.theme === 'light' ? 'dark' : 'light';

  return (
    <aside className="sidebar">
      <div className="sidebar-inner">
        <div className="sidebar-top">
          <button className="new-conn-btn" onClick={onNewConnection}>
            <Plus size={17} strokeWidth={2.4} />
            新建连接
          </button>
          <button className="provision-btn" onClick={onProvision}>
            <Rocket size={15} />
            初始化远程桌面
          </button>
          <div className="sidebar-mode-tabs" role="tablist" aria-label="侧栏功能">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'connections'}
              className={`sidebar-mode-tab ${mode === 'connections' ? 'active' : ''}`}
              onClick={() => setMode('connections')}
            >
              <LayoutGrid size={13} /> 连接
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'sftp'}
              className={`sidebar-mode-tab ${mode === 'sftp' ? 'active' : ''}`}
              onClick={() => setMode('sftp')}
              disabled={!sftpAvailable}
              data-tooltip={sftpAvailable ? 'SFTP 文件浏览' : activeSession?.protocol === 'rdp' ? 'RDP 连接不支持 SFTP' : '连接主机后自动开启 SFTP'}
            >
              <FolderOpen size={13} /> SFTP
            </button>
          </div>
          {mode === 'connections' && (
          <div className="sidebar-search">
            <Search size={14} />
            <input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索连接、主机或标签…"
              spellCheck={false}
            />
            {search && (
              <button className="clear-search" onClick={() => onSearchChange('')} aria-label="清除搜索">
                <X size={13} />
              </button>
            )}
          </div>
          )}
        </div>

        {mode === 'sftp' ? (
          <SftpPanel
            session={activeSession}
            connection={activeConnection}
            onNotify={onNotify}
            onConfigure={onConfigureSftp}
          />
        ) : (
        <div className="sidebar-scroll">
          <nav>
            <div className="sidebar-section-label">资料库</div>
            <button
              className={`nav-item ${activeKind === 'all' ? 'active' : ''}`}
              onClick={() => onFilterChange({ kind: 'all' })}
            >
              <span className="nav-icon">
                <LayoutGrid size={15} />
              </span>
              <span className="nav-label">全部连接</span>
              <span className="nav-count">{connections.length}</span>
            </button>
            <button
              className={`nav-item ${activeKind === 'favorites' ? 'active' : ''}`}
              onClick={() => onFilterChange({ kind: 'favorites' })}
            >
              <span className="nav-icon">
                <Star size={15} />
              </span>
              <span className="nav-label">收藏</span>
              <span className="nav-count">{favorites.length}</span>
            </button>
            <button
              className={`nav-item ${activeKind === 'recent' ? 'active' : ''}`}
              onClick={() => onFilterChange({ kind: 'recent' })}
            >
              <span className="nav-icon">
                <Clock size={15} />
              </span>
              <span className="nav-label">最近使用</span>
              <span className="nav-count">{recent.length}</span>
            </button>
          </nav>

          {groups.length > 0 && (
            <nav>
              <div className="sidebar-section-label">
                分组 <span className="count">{groups.length}</span>
              </div>
              {groups.map(([group, count]) => (
                <button
                  key={group}
                  className={`nav-item ${activeKind === `group:${group}` ? 'active' : ''}`}
                  onClick={() => onFilterChange({ kind: 'group', group })}
                >
                  <span className={`group-dot grad-${gradientFor(group)}`} />
                  <span className="nav-label">{group}</span>
                  <span className="nav-count">{count}</span>
                </button>
              ))}
            </nav>
          )}

          <div>
            <div className="sidebar-section-label">
              快捷连接 <span className="count">{visibleConnections.length}</span>
            </div>
            {visibleConnections.length === 0 ? (
              <div className="sidebar-empty">
                {connections.length === 0 ? '这里还很安静，点击上方按钮，安放第一台主机。' : '没有寻到相符的连接。'}
              </div>
            ) : (
              visibleConnections.map((conn) => (
                <button key={conn.id} className="sidebar-conn" onClick={() => onConnect(conn)}>
                  <span className={`sidebar-conn-avatar grad-${conn.color || gradientFor(conn.name + conn.host)}`}>
                    <span style={{ fontSize: 12, fontWeight: 700 }}>{conn.name.slice(0, 1).toUpperCase()}</span>
                    {conn.favorite && (
                      <span className="fav-dot">
                        <Star size={8} fill="currentColor" />
                      </span>
                    )}
                  </span>
                  <span className="sidebar-conn-copy">
                    <span className="sidebar-conn-name">{conn.name}</span>
                    <span className="sidebar-conn-addr">
                      {endpointLabel(conn.host, conn.port, conn.ssh)}
                    </span>
                  </span>
                  {activeConnectionIds.has(conn.id) ? (
                    <span className="status-dot connected" />
                  ) : (
                    <Play size={13} className="sidebar-conn-play" fill="currentColor" />
                  )}
                </button>
              ))
            )}
          </div>
        </div>
        )}

        <div className="sidebar-footer">
          {settings.showDemoCard && (
            <div className="sidebar-demo-wrap">
              <button className="sidebar-demo-card" onClick={onDemo}>
                <span className="sidebar-demo-icon">
                  <Sparkles size={15} />
                </span>
                <span className="sidebar-demo-copy">
                  <span className="sidebar-demo-title">体验演示桌面</span>
                  <span className="sidebar-demo-desc">无需服务器，即可漫步全部功能</span>
                </span>
                <MonitorPlay size={15} style={{ color: 'var(--accent-1)' }} />
              </button>
              <button
                className="sidebar-demo-dismiss"
                onClick={onDismissDemo}
                aria-label="关闭演示桌面入口"
                data-tooltip="关闭入口（可在设置中重新打开）"
              >
                <X size={12} />
              </button>
            </div>
          )}
          <div className="sidebar-footer-row">
            <button className="sidebar-footer-btn" onClick={onOpenSettings}>
              <SettingsIcon size={14} />
              设置
            </button>
            <button
              className="sidebar-footer-btn"
              onClick={onThemeToggle}
              data-tooltip={nextTheme === 'light' ? '切换到浅色主题' : '切换到深色主题'}
            >
              {settings.theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
              主题
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
