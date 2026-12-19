import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Download,
  File,
  Folder,
  FolderOpen,
  FolderUp,
  HardDrive,
  Home,
  Loader2,
  RefreshCw,
  Server,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import type { Connection, Session, SftpEntry, SftpProgress } from '../types';
import { errorMessage, formatBytes } from '../lib/format';

interface SftpPanelProps {
  session: Session | null;
  connection: Connection | null;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
  onConfigure?: (connectionId: string) => void;
}

function parentPathOf(value: string): string {
  if (!value || value === '/') return '/';
  const parent = value.replace(/\/[^/]+\/?$/, '');
  return parent || '/';
}

function displayPath(path: string, home: string): string {
  if (!path) return '';
  if (home && path === home) return '~';
  if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

export function SftpPanel({ session, connection, onNotify, onConfigure }: SftpPanelProps) {
  const canUse = Boolean(session && session.status === 'connected' && !session.isDemo && session.connectionId);
  const connectionId = session?.connectionId || null;
  const connectionUpdatedAt = connection?.updatedAt || 0;

  const [sftpId, setSftpId] = useState<string | null>(null);
  const [home, setHome] = useState('');
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SftpProgress | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const sftpIdRef = useRef<string | null>(null);
  const pathRef = useRef('');
  pathRef.current = path;

  useEffect(() => {
    const offProgress = window.lumina.sftp.onProgress((incoming) => {
      if (incoming.sftpId !== sftpIdRef.current) return;
      setProgress(incoming);
    });
    const offClosed = window.lumina.sftp.onClosed((event) => {
      if (event.sftpId !== sftpIdRef.current) return;
      sftpIdRef.current = null;
      setSftpId(null);
      setEntries([]);
      setError(event.message || 'SFTP 连接已断开');
    });
    return () => {
      offProgress();
      offClosed();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let openedId: string | null = null;
    const previous = sftpIdRef.current;
    if (previous) {
      sftpIdRef.current = null;
      window.lumina.sftp.close(previous).catch(() => {});
    }
    setSftpId(null);
    setHome('');
    setPath('');
    setEntries([]);
    setError('');
    setProgress(null);
    setBusy(false);

    if (!canUse || !connectionId) {
      setConnecting(false);
      setLoading(false);
      return;
    }

    setConnecting(true);
    (async () => {
      try {
        const res = await window.lumina.sftp.open(connectionId);
        if (cancelled) {
          window.lumina.sftp.close(res.sftpId).catch(() => {});
          return;
        }
        openedId = res.sftpId;
        sftpIdRef.current = res.sftpId;
        setSftpId(res.sftpId);
        setHome(res.home);
        setPath(res.cwd);
        const list = await window.lumina.sftp.list(res.sftpId, res.cwd);
        if (cancelled) return;
        setPath(list.path);
        setEntries(list.entries);
      } catch (err) {
        if (!cancelled) setError(errorMessage(err));
      } finally {
        if (!cancelled) {
          setConnecting(false);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      const current = openedId || sftpIdRef.current;
      if (current) {
        window.lumina.sftp.close(current).catch(() => {});
        if (sftpIdRef.current === current) sftpIdRef.current = null;
      }
    };
  }, [canUse, connectionId, connectionUpdatedAt, retryNonce]);

  const loadDir = useCallback(async (target: string) => {
    const id = sftpIdRef.current;
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const res = await window.lumina.sftp.list(id, target);
      if (sftpIdRef.current !== id) return;
      setPath(res.path);
      setEntries(res.entries);
    } catch (err) {
      if (sftpIdRef.current === id) setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const downloadEntry = useCallback(
    async (entry: SftpEntry) => {
      const id = sftpIdRef.current;
      if (!id || busy) return;
      setBusy(true);
      setProgress(null);
      try {
        const res = await window.lumina.sftp.download(id, entry.path);
        if (res.canceled) return;
        if (res.saved) {
          if (res.isDirectory) {
            onNotify(`已下载文件夹（${res.files || 0} 个文件）：${res.path}`, 'success', 4200);
          } else {
            onNotify(`已下载到：${res.path}`, 'success', 3600);
          }
        }
      } catch (err) {
        onNotify(`下载失败：${errorMessage(err)}`, 'error', 4500);
      } finally {
        setBusy(false);
        setProgress(null);
      }
    },
    [busy, onNotify]
  );

  const upload = useCallback(
    async (mode: 'files' | 'dir') => {
      const id = sftpIdRef.current;
      if (!id || busy) return;
      setBusy(true);
      setProgress(null);
      try {
        const targetDir = pathRef.current || home || '/';
        const res = await window.lumina.sftp.upload(id, targetDir, mode);
        if (res.canceled) return;
        if (res.uploaded > 0) {
          if (res.isDirectory) {
            onNotify(`已上传文件夹“${res.folder || ''}”（${res.uploaded} 个文件）`, 'success', 4200);
          } else {
            onNotify(`已上传 ${res.uploaded} 个文件`, 'success', 3200);
          }
          await loadDir(targetDir);
        } else {
          onNotify('没有可上传的文件', 'info', 2600);
        }
      } catch (err) {
        onNotify(`上传失败：${errorMessage(err)}`, 'error', 4500);
      } finally {
        setBusy(false);
        setProgress(null);
      }
    },
    [busy, home, loadDir, onNotify]
  );

  const placeholder = useMemo(() => {
    if (!session) return '连接远程主机后，左侧会自动连接 SFTP 并显示文件。';
    if (session.isDemo) return '演示桌面为本地模拟会话，不支持 SFTP 文件浏览。';
    if (session.status !== 'connected') return '会话连接成功后会自动开启 SFTP。';
    if (!session.connectionId) return '快速连接未关联已保存连接；请先保存为常用连接并配置 SSH 后使用 SFTP。';
    return '';
  }, [session]);

  if (!canUse) {
    return (
      <div className="sftp-panel">
        <div className="sftp-placeholder">
          <span className="sftp-placeholder-icon">
            <FolderOpen size={20} />
          </span>
          <strong>SFTP 文件浏览器</strong>
          <p>{placeholder}</p>
        </div>
      </div>
    );
  }

  const display = displayPath(path, home);
  const showErrorState = Boolean(error && !sftpId);
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.transferred / progress.total) * 100)) : progress?.done ? 100 : 0;

  return (
    <div className="sftp-panel">
      <div className="sftp-head">
        <div className="sftp-head-copy">
          <span className="sftp-head-icon">
            <FolderOpen size={14} />
          </span>
          <div>
            <strong>SFTP</strong>
            <span title={session?.name || ''}>{session?.name || ''}</span>
          </div>
        </div>
        <span className={`status-dot ${sftpId ? 'connected' : connecting ? 'connecting' : ''}`} />
      </div>

      {showErrorState ? (
        <div className="sftp-error-state">
          <span className="sftp-error-icon">
            <TriangleAlert size={18} />
          </span>
          <strong>无法开启 SFTP</strong>
          <p>{error}</p>
          <div className="sftp-error-actions">
            <button className="sftp-action-btn" onClick={() => setRetryNonce((v) => v + 1)}>
              <RefreshCw size={13} /> 重试
            </button>
            {connectionId && onConfigure && connection?.host && (
              <button className="sftp-action-btn primary" onClick={() => onConfigure(connectionId)}>
                <Server size={13} /> 配置连接
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="sftp-toolbar">
            <button className="sftp-tool" onClick={() => loadDir(home || '/')} disabled={!sftpId} data-tooltip="主目录" aria-label="主目录">
              <Home size={14} />
            </button>
            <button
              className="sftp-tool"
              onClick={() => loadDir(parentPathOf(path))}
              disabled={!sftpId || path === '/' || loading}
              data-tooltip="上一级"
              aria-label="上一级"
            >
              <ArrowUp size={14} />
            </button>
            <button className="sftp-tool" onClick={() => loadDir('/')} disabled={!sftpId || loading} data-tooltip="根目录 /" aria-label="根目录">
              <HardDrive size={14} />
            </button>
            <button className="sftp-tool" onClick={() => loadDir(path)} disabled={!sftpId || loading || busy} data-tooltip="刷新" aria-label="刷新">
              <RefreshCw size={14} className={loading ? 'spin' : ''} />
            </button>
            <span className="sftp-path" title={path || '/'}>
              <Folder size={12} />
              <span>{display || '/'}</span>
            </span>
          </div>

          <div className="sftp-actions">
            <button className="sftp-upload-btn" onClick={() => upload('files')} disabled={!sftpId || busy} data-tooltip="上传文件到当前目录">
              <Upload size={13} /> 上传文件
            </button>
            <button className="sftp-upload-btn" onClick={() => upload('dir')} disabled={!sftpId || busy} data-tooltip="上传文件夹到当前目录">
              <FolderUp size={13} /> 上传目录
            </button>
          </div>

          {error && sftpId && (
            <div className="sftp-inline-error">
              <TriangleAlert size={12} />
              <span>{error}</span>
              <button onClick={() => setError('')} aria-label="关闭错误提示">
                ×
              </button>
            </div>
          )}

          <div className="sftp-list" aria-label="SFTP 文件列表">
            {connecting || (loading && entries.length === 0) ? (
              <div className="sftp-state">
                <Loader2 size={16} className="spin" /> 正在读取远端文件…
              </div>
            ) : entries.length === 0 ? (
              <div className="sftp-state">空目录</div>
            ) : (
              entries.map((entry) => {
                const isDir = entry.type === 'dir';
                const kind = isDir ? 'dir' : entry.type === 'link' ? 'link' : 'file';
                return (
                  <div
                    key={entry.path}
                    className={`sftp-row ${kind}`}
                    title={`${entry.path}\n${entry.mtime ? new Date(entry.mtime).toLocaleString() : ''}`}
                    onClick={() => {
                      if (isDir) loadDir(entry.path);
                    }}
                    onDoubleClick={() => {
                      if (!isDir) downloadEntry(entry);
                    }}
                  >
                    <span className={`sftp-entry-icon ${kind}`}>
                      {isDir ? <Folder size={15} /> : <File size={15} />}
                    </span>
                    <span className="sftp-entry-name">{entry.name}</span>
                    <span className="sftp-entry-size mono">{isDir ? '—' : formatBytes(entry.size)}</span>
                    <button
                      className="sftp-entry-dl"
                      onClick={(event) => {
                        event.stopPropagation();
                        downloadEntry(entry);
                      }}
                      disabled={busy || loading}
                      data-tooltip={isDir ? '下载文件夹' : '下载'}
                      aria-label={isDir ? `下载文件夹 ${entry.name}` : `下载 ${entry.name}`}
                    >
                      <Download size={13} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {progress && (
            <div className="sftp-progress">
              <div className="sftp-progress-copy">
                <span>
                  {progress.direction === 'upload' ? '正在上传' : '正在下载'} · {progress.name}
                </span>
                <em className="mono">
                  {formatBytes(progress.transferred)} / {formatBytes(progress.total)}
                </em>
              </div>
              <div className="sftp-progress-bar">
                <span style={{ width: `${percent}%` }} />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
