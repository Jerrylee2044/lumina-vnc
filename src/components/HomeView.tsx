import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  History,
  Keyboard,
  KeyRound,
  Monitor,
  MonitorSmartphone,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  Rocket,
  Settings as SettingsIcon,
  Shield,
  ShieldCheck,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  TriangleAlert,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { AppInfo, Connection, HistoryEntry, Settings } from '../types';
import {
  endpointLabel,
  formatClock,
  formatRelativeTime,
  gradientFor,
  greeting,
  hostPort,
  parseQuickTarget,
} from '../lib/format';
import type { LibraryFilter } from './Sidebar';

interface HomeViewProps {
  connections: Connection[];
  allConnections: Connection[];
  filter: LibraryFilter;
  search: string;
  history: HistoryEntry[];
  settings: Settings;
  appInfo: AppInfo | null;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onQuickConnect: (host: string, port: number, user: string, protocol?: 'vnc' | 'rdp' | 'ssh') => void;
  onConnect: (conn: Connection) => void;
  onNewConnection: () => void;
  onProvision: () => void;
  onEdit: (conn: Connection) => void;
  onDuplicate: (conn: Connection) => void;
  onDelete: (conn: Connection) => void;
  onToggleFavorite: (conn: Connection) => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
  onImport: () => void;
  onDemo: () => void;
  onResetFilters: () => void;
  onHistoryReconnect: (entry: HistoryEntry) => void;
}

function filterTitle(filter: LibraryFilter, search: string): { title: string; subtitle: string } {
  if (search.trim()) return { title: `搜索 “${search.trim()}”`, subtitle: '在已保存的连接中查找' };
  switch (filter.kind) {
    case 'favorites':
      return { title: '收藏的连接', subtitle: '你标记为常用或重要的远程主机与终端' };
    case 'recent':
      return { title: '最近使用', subtitle: '按最近一次连接时间排序' };
    case 'group':
      return { title: filter.group, subtitle: '分组内的远程主机与终端' };
    default:
      return { title: '全部连接', subtitle: '所有已保存的远程桌面、服务器与 SSH 终端' };
  }
}

export function HomeView({
  connections,
  allConnections,
  filter,
  search,
  history,
  settings,
  appInfo,
  sidebarCollapsed,
  onToggleSidebar,
  onQuickConnect,
  onConnect,
  onNewConnection,
  onProvision,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleFavorite,
  onOpenSettings,
  onOpenShortcuts,
  onImport,
  onDemo,
  onResetFilters,
  onHistoryReconnect,
}: HomeViewProps) {
  const [quick, setQuick] = useState('');
  const [quickError, setQuickError] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const heading = filterTitle(filter, search);
  const recentCount = useMemo(() => allConnections.filter((c) => c.lastConnectedAt).length, [allConnections]);
  const favoriteCount = useMemo(() => allConnections.filter((c) => c.favorite).length, [allConnections]);
  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }, []);
  const todayHistory = history.filter((h) => h.startedAt >= todayStart);
  const todayDuration = todayHistory.reduce((sum, h) => sum + (h.durationMs || 0), 0);

  const submitQuick = (event: FormEvent) => {
    event.preventDefault();
    try {
      const target = parseQuickTarget(quick);
      setQuickError('');
      onQuickConnect(target.host, target.port, target.user, target.protocol);
    } catch (err) {
      setQuickError(err instanceof Error ? err.message : '地址格式不正确');
    }
  };

  const hasAnyConnection = allConnections.length > 0;
  const connectionMap = useMemo(() => new Map(allConnections.map((c) => [c.id, c])), [allConnections]);

  return (
    <div className="home-view">
      <div className="home-topbar">
        <div className="home-topbar-left">
          <button className="icon-btn" onClick={onToggleSidebar} data-tooltip={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}>
            <PanelLeft size={17} />
          </button>
          <span className="home-crumb">工作台</span>
          <span className="home-crumb-sep">/</span>
          <span className="home-crumb-current">连接与终端</span>
        </div>
        <div className="home-topbar-right">
          <button className="btn btn-ghost btn-sm" onClick={onProvision}>
            <Rocket size={14} /> 初始化远程桌面
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onOpenShortcuts}>
            <Keyboard size={14} /> 快捷键
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onImport}>
            <Download size={14} /> 导入
          </button>
          <button className="icon-btn" onClick={onOpenSettings} data-tooltip="设置">
            <SettingsIcon size={16} />
          </button>
        </div>
      </div>

      <div className="home-scroll">
        <div className="home-content">
          <section className="hero">
            <div className="hero-aurora hero-aurora-a" />
            <div className="hero-aurora hero-aurora-b" />
            <div className="hero-grid" />
            <div className="hero-copy">
              <div className="hero-eyebrow">
                <span className="eyebrow-dot" />
                LUMINA · UNIFIED REMOTE
              </div>
              <h1 className="hero-title">
                {greeting()}，欢迎回来
                <br />
                <span className="gradient-text">远程连接与终端，优雅而至。</span>
              </h1>
              <p className="hero-sub">
                一体化远程连接工具 · VNC / RDP / SSH · 多标签会话 · SFTP · 跳板机 · 会话录制，一切尽在掌握。
              </p>

              <form className="quick-connect" onSubmit={submitQuick}>
                <div className="quick-input-wrap">
                  <Terminal size={17} />
                  <input
                    value={quick}
                    onChange={(e) => {
                      setQuick(e.target.value);
                      if (quickError) setQuickError('');
                    }}
                    placeholder="输入 主机:端口、user@主机 或 ssh://user@host:22，例如 192.168.1.20:5901"
                    spellCheck={false}
                    autoComplete="off"
                  />
                  <span className="kbd">Enter</span>
                </div>
                <button type="submit" className="btn btn-primary btn-lg quick-submit">
                  立即连接
                  <ArrowRight size={16} />
                </button>
              </form>
              {quickError && (
                <div className="quick-error">
                  <TriangleAlert size={13} />
                  {quickError}
                </div>
              )}

              <div className="hero-links">
                <button onClick={onNewConnection}>
                  <Plus size={14} /> 新建连接
                </button>
                <button onClick={onDemo}>
                  <Sparkles size={14} /> 体验演示桌面
                </button>
                <button onClick={onOpenShortcuts}>
                  <Keyboard size={14} /> 查看快捷键
                </button>
              </div>
            </div>

            <div className="hero-visual" aria-hidden="true">
              <div className="hero-shot">
                <div className="hero-shot-bar">
                  <span className="hero-shot-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span>demo.lumina · 实时画面预览</span>
                  <span className="hero-shot-live">
                    <span className="status-dot connected" /> LIVE
                  </span>
                </div>
                <div className="hero-shot-img">
                  <img src="./demo-preview.png" alt="" draggable={false} />
                </div>
              </div>
              <div className="hero-float hero-float-1">
                <span className="hero-float-icon grad-forest">
                  <Wifi size={14} />
                </span>
                <div>
                  <strong>即时响应</strong>
                  <span>本地代理 · 低延迟</span>
                </div>
              </div>
              <div className="hero-float hero-float-2">
                <span className="hero-float-icon grad-aurora">
                  <ShieldCheck size={14} />
                </span>
                <div>
                  <strong>安全连接</strong>
                  <span>SSH 隧道 · 加密凭据</span>
                </div>
              </div>
            </div>
          </section>

          <div className="home-stats">
            <div className="home-stat">
              <span className="home-stat-icon grad-aurora">
                <Monitor size={16} />
              </span>
              <div>
                <strong>{allConnections.length}</strong>
                <span>已保存连接</span>
              </div>
            </div>
            <div className="home-stat">
              <span className="home-stat-icon grad-gold">
                <Star size={16} />
              </span>
              <div>
                <strong>{favoriteCount}</strong>
                <span>收藏连接</span>
              </div>
            </div>
            <div className="home-stat">
              <span className="home-stat-icon grad-ocean">
                <History size={16} />
              </span>
              <div>
                <strong>{todayHistory.length}</strong>
                <span>今日会话</span>
              </div>
            </div>
            <div className="home-stat">
              <span className="home-stat-icon grad-forest">
                <Clock size={16} />
              </span>
              <div>
                <strong>{formatClock(todayDuration)}</strong>
                <span>今日连接时长</span>
              </div>
            </div>
          </div>

          <div className="home-grid">
            <section className="library">
              <div className="section-head">
                <div>
                  <h2>{heading.title}</h2>
                  <p>{heading.subtitle}</p>
                </div>
                <div className="section-head-actions">
                  <span className="section-count">{connections.length} 个连接</span>
                  <button className="btn btn-primary btn-sm" onClick={onNewConnection}>
                    <Plus size={14} /> 新建连接
                  </button>
                </div>
              </div>

              {!hasAnyConnection ? (
                <div className="empty-state panel">
                  <div className="empty-art">
                    <div className="empty-ring ring-1" />
                    <div className="empty-ring ring-2" />
                    <div className="empty-icon grad-aurora">
                      <MonitorSmartphone size={34} />
                    </div>
                  </div>
                  <h3>开始你的第一段远程连接</h3>
                  <p>
                    添加一台 VNC、RDP 或 SSH 主机并保存，或者先打开内置演示桌面，体验多协议连接、缩放、截图、录制与剪贴板同步。
                  </p>
                  <div className="empty-actions">
                    <button className="btn btn-primary" onClick={onNewConnection}>
                      <Plus size={15} /> 新建连接
                    </button>
                    <button className="btn" onClick={onProvision}>
                      <Rocket size={15} /> 初始化远程桌面
                    </button>
                    <button className="btn" onClick={onDemo}>
                      <Sparkles size={15} /> 体验演示桌面
                    </button>
                    <button className="btn btn-ghost" onClick={onImport}>
                      <Download size={15} /> 导入配置
                    </button>
                  </div>
                </div>
              ) : connections.length === 0 ? (
                <div className="empty-state panel empty-small">
                  <div className="empty-icon muted-icon">
                    <MoreHorizontal size={28} />
                  </div>
                  <h3>没有找到匹配的连接</h3>
                  <p>试试更换搜索关键词，或者切换左侧的资料库筛选。</p>
                  <div className="empty-actions">
                    <button className="btn" onClick={onResetFilters}>
                      重置筛选条件
                    </button>
                  </div>
                </div>
              ) : (
                <div className="conn-grid">
                  {connections.map((conn, index) => {
                    const grad = conn.color || gradientFor(conn.name + conn.host);
                    return (
                      <article
                        key={conn.id}
                        className="conn-card"
                        style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
                        onDoubleClick={() => onConnect(conn)}
                      >
                        <div className="conn-card-glow" />
                        <div className="conn-card-top">
                          <div className={`conn-avatar grad-${grad}`}>
                            <Monitor size={19} />
                          </div>
                          <div className="conn-title">
                            <h3 title={conn.name}>{conn.name}</h3>
                            <div className="conn-addr">
                              <span className="mono">{endpointLabel(conn.host, conn.port, conn.ssh)}</span>
                              {conn.protocol === 'rdp' && <span className="conn-mini-badge">RDP</span>}
                              {conn.protocol === 'ssh' && <span className="conn-mini-badge">SSH</span>}
                              {conn.protocol === 'vnc' && conn.ssh.enabled && (
                                <span className="conn-mini-badge">
                                  <Shield size={10} /> SSH
                                </span>
                              )}
                              {conn.viewOnly && <span className="conn-mini-badge">仅查看</span>}
                            </div>
                          </div>
                          <button
                            className={`icon-btn star-btn ${conn.favorite ? 'starred' : ''}`}
                            onClick={() => onToggleFavorite(conn)}
                            data-tooltip={conn.favorite ? '取消收藏' : '收藏'}
                          >
                            <Star size={15} fill={conn.favorite ? 'currentColor' : 'none'} />
                          </button>
                        </div>

                        <div className="conn-tags">
                          <span className="conn-group">{conn.group || '未分组'}</span>
                          {conn.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="conn-tag">
                              #{tag}
                            </span>
                          ))}
                          {conn.tags.length > 3 && <span className="conn-tag">+{conn.tags.length - 3}</span>}
                        </div>

                        <p className="conn-notes">{conn.notes || '暂无备注'}</p>

                        <div className="conn-footer">
                          <span className="conn-last">
                            <Clock size={12} />
                            {conn.lastConnectedAt ? formatRelativeTime(conn.lastConnectedAt) : '尚未连接'}
                          </span>
                          <div className="conn-actions">
                            <button
                              className="icon-btn conn-action"
                              onClick={() => onEdit(conn)}
                              data-tooltip="编辑"
                            >
                              <Pencil size={14} />
                            </button>
                            <button
                              className="icon-btn conn-action"
                              onClick={() => onDuplicate(conn)}
                              data-tooltip="复制"
                            >
                              <Copy size={14} />
                            </button>
                            <button
                              className="icon-btn conn-action danger"
                              onClick={() => onDelete(conn)}
                              data-tooltip="删除"
                            >
                              <Trash2 size={14} />
                            </button>
                            <button className="conn-connect-btn" onClick={() => onConnect(conn)}>
                              <Play size={12} fill="currentColor" />
                              连接
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <aside className="home-side">
              {settings.showRecent && (
                <section className="panel side-panel">
                  <div className="side-panel-head">
                    <h3>
                      <History size={15} /> 最近会话
                    </h3>
                    <span className="side-panel-meta">{history.length ? `${history.length} 条记录` : '暂无'}</span>
                  </div>
                  {history.length === 0 ? (
                    <div className="side-empty">
                      <p>连接记录会显示在这里。开始一次远程会话后，可以随时回顾连接时间与状态。</p>
                    </div>
                  ) : (
                    <div className="history-list">
                      {history.slice(0, 5).map((entry) => {
                        const conn = entry.connectionId ? connectionMap.get(entry.connectionId) : undefined;
                        const Icon =
                          entry.status === 'connected'
                            ? CheckCircle2
                            : entry.status === 'error'
                              ? XCircle
                              : Clock;
                        return (
                          <button
                            key={entry.id}
                            className="history-row"
                            onClick={() => onHistoryReconnect(entry)}
                            disabled={!conn && !entry.host}
                          >
                            <span className={`history-icon ${entry.status}`}>
                              <Icon size={15} />
                            </span>
                            <span className="history-copy">
                              <strong>{entry.name}</strong>
                              <span>
                                {entry.host}:{entry.port}
                                {entry.durationMs > 0 ? ` · ${formatClock(entry.durationMs)}` : ''}
                              </span>
                            </span>
                            <span className="history-time">{formatRelativeTime(entry.startedAt)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              <section className="panel side-panel">
                <div className="side-panel-head">
                  <h3>
                    <Keyboard size={15} /> 快捷操作
                  </h3>
                </div>
                <div className="shortcut-mini">
                  <button className="shortcut-mini-row" onClick={onNewConnection}>
                    <span>新建连接</span>
                    <span className="shortcut-keys">
                      <span className="kbd">Ctrl</span>
                      <span className="kbd">N</span>
                    </span>
                  </button>
                  <button className="shortcut-mini-row" onClick={onOpenShortcuts}>
                    <span>命令面板</span>
                    <span className="shortcut-keys">
                      <span className="kbd">Ctrl</span>
                      <span className="kbd">K</span>
                    </span>
                  </button>
                  <button className="shortcut-mini-row" onClick={onOpenSettings}>
                    <span>打开设置</span>
                    <span className="shortcut-keys">
                      <span className="kbd">Ctrl</span>
                      <span className="kbd">,</span>
                    </span>
                  </button>
                  <button className="shortcut-mini-row" onClick={onOpenShortcuts}>
                    <span>全部快捷键</span>
                    <span className="shortcut-keys">
                      <span className="kbd">Ctrl</span>
                      <span className="kbd">/</span>
                    </span>
                  </button>
                </div>
              </section>

              <section className="panel side-panel security-panel">
                <div className="side-panel-head">
                  <h3>
                    <ShieldCheck size={15} /> 安全与存储
                  </h3>
                  <span className={`badge ${appInfo?.secretSecure ? 'badge-success' : 'badge-warning'}`}>
                    {appInfo?.secretSecure ? '已加密' : '基础保护'}
                  </span>
                </div>
                <div className="security-body">
                  <div className="security-row">
                    <KeyRound size={14} />
                    <div>
                      <strong>凭据存储后端</strong>
                      <span>
                        {appInfo?.secretSecure
                          ? `系统密钥环（${appInfo?.secretBackend || 'safe'}）`
                          : '未检测到系统密钥环，密码将以基础混淆方式保存'}
                      </span>
                    </div>
                  </div>
                  <div className="security-row">
                    <Terminal size={14} />
                    <div>
                      <strong>本地代理</strong>
                      <span>远程流量通过本机回环代理或加密隧道传输，不暴露到局域网</span>
                    </div>
                  </div>
                </div>
                <button className="btn btn-ghost btn-sm btn-block security-more" onClick={onOpenSettings}>
                  查看设置与数据管理
                </button>
              </section>
            </aside>
          </div>

          <footer className="home-footer">
            <span>Lumina {appInfo?.version || '1.2.2'}</span>
            <span>·</span>
            <span>Electron {appInfo?.electron || '—'}</span>
            <span>·</span>
            <span>VNC · RDP · SSH · SFTP 一体化远程终端</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
