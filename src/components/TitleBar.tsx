import { useEffect, useState } from 'react';
import { Copy, Maximize2, Minus, Search, Square, X } from 'lucide-react';
import type { Session } from '../types';

interface TitleBarProps {
  activeSession: Session | null;
  onGoHome: () => void;
  onOpenCommand: () => void;
}

export function TitleBar({ activeSession, onGoHome, onOpenCommand }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const off = window.lumina.window.onMaximizedChange(setMaximized);
    return off;
  }, []);

  const statusText = activeSession
    ? activeSession.status === 'connected'
      ? '已连接'
      : activeSession.status === 'connecting' || activeSession.status === 'reconnecting'
        ? '连接中'
        : activeSession.status === 'auth' || activeSession.status === 'auth-failed'
          ? '等待验证'
          : activeSession.status === 'error'
            ? '连接失败'
            : '已断开'
    : '';

  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <button className="brand-home" onClick={onGoHome} data-tooltip="返回工作台">
          <img src="./icon.png" alt="" className="titlebar-logo" draggable={false} />
          <span className="brand-name">Lumina</span>
          <span className="brand-pill">REMOTE</span>
        </button>
      </div>

      <div className="titlebar-center">
        {activeSession ? (
          <div className="titlebar-status">
            <span className={`status-dot ${activeSession.status}`} />
            <strong>{activeSession.name}</strong>
            <span>· {statusText}</span>
          </div>
        ) : (
          <button className="command-trigger" onClick={onOpenCommand}>
            <Search size={13} />
            <span className="command-label">搜索连接或输入命令…</span>
            <span className="kbd">Ctrl</span>
            <span className="kbd">K</span>
          </button>
        )}
      </div>

      <div className="window-controls">
        <button className="window-btn" onClick={() => window.lumina.window.minimize()} aria-label="最小化">
          <Minus size={15} />
        </button>
        <button
          className="window-btn"
          onClick={async () => {
            const res = await window.lumina.window.toggleMaximize();
            setMaximized(res.maximized);
          }}
          aria-label={maximized ? '还原' : '最大化'}
        >
          {maximized ? <Copy size={13} style={{ transform: 'scaleX(-1)' }} /> : <Square size={12.5} />}
        </button>
        <button className="window-btn close" onClick={() => window.lumina.window.close()} aria-label="关闭">
          <X size={16} />
        </button>
      </div>
    </header>
  );
}

export function MaximizeHint() {
  return <Maximize2 size={14} />;
}
