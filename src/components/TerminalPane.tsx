import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
  ChevronDown,
  ChevronUp,
  Circle,
  ClipboardPaste,
  Copy,
  Download,
  Eraser,
  Minus,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import type { Session, Settings } from '../types';

interface TerminalPaneProps {
  session: Session;
  active: boolean;
  termId: string | null;
  settings: Settings;
  onSizeChange: (cols: number, rows: number) => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
  onReconnect: () => void;
}

const DARK_THEME = {
  background: '#080b14',
  foreground: '#e4e8f7',
  cursor: '#8b7bff',
  cursorAccent: '#080b14',
  selectionBackground: 'rgba(139, 123, 255, 0.35)',
  black: '#1b2030',
  red: '#ff6b81',
  green: '#4ade80',
  yellow: '#facc15',
  blue: '#7aa2ff',
  magenta: '#c084fc',
  cyan: '#5eead4',
  white: '#dbe2f5',
  brightBlack: '#56607a',
  brightRed: '#ff8a9b',
  brightGreen: '#86efac',
  brightYellow: '#fde047',
  brightBlue: '#9bb8ff',
  brightMagenta: '#d8b4fe',
  brightCyan: '#99f6e4',
  brightWhite: '#f5f7ff',
};

const LIGHT_THEME = {
  background: '#fbfcff',
  foreground: '#1b2235',
  cursor: '#5b5bd6',
  cursorAccent: '#fbfcff',
  selectionBackground: 'rgba(91, 91, 214, 0.22)',
  black: '#1b2235',
  red: '#c62839',
  green: '#15803d',
  yellow: '#a16207',
  blue: '#2563eb',
  magenta: '#9333ea',
  cyan: '#0e7490',
  white: '#475569',
  brightBlack: '#64748b',
  brightRed: '#dc2626',
  brightGreen: '#16a34a',
  brightYellow: '#ca8a04',
  brightBlue: '#3b82f6',
  brightMagenta: '#a855f7',
  brightCyan: '#0891b2',
  brightWhite: '#0f172a',
};

interface CastEvent {
  t: number;
  data: string;
}

export function TerminalPane({
  session,
  active,
  termId,
  settings,
  onSizeChange,
  onNotify,
  onReconnect,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const termIdRef = useRef<string | null>(termId);
  const activeRef = useRef(active);
  const broadcastRef = useRef(false);
  const viewOnlyRef = useRef(session.viewOnly);
  const sessionRef = useRef(session);
  const onSizeRef = useRef(onSizeChange);
  const onNotifyRef = useRef(onNotify);
  const recordingRef = useRef(false);
  const castEventsRef = useRef<CastEvent[]>([]);
  const castStartRef = useRef(0);
  const castHeaderRef = useRef<{ width: number; height: number; timestamp: number }>({ width: 120, height: 32, timestamp: 0 });
  const resizeTimerRef = useRef<number | null>(null);

  const [fontSize, setFontSize] = useState(() => session.terminal?.fontSize || 14);
  const [recording, setRecording] = useState(false);
  const [broadcast, setBroadcast] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  termIdRef.current = termId;
  activeRef.current = active;
  broadcastRef.current = broadcast;
  viewOnlyRef.current = session.viewOnly;
  sessionRef.current = session;
  onSizeRef.current = onSizeChange;
  onNotifyRef.current = onNotify;

  const resolvedTheme = useMemo(() => {
    if (settings.theme === 'system') {
      return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
    }
    return settings.theme === 'light' ? 'light' : 'dark';
  }, [settings.theme]);

  const doFit = useCallback(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    const host = hostRef.current;
    if (!term || !fit || !host) return;
    if (!host.clientWidth || !host.clientHeight || host.clientWidth < 40 || host.clientHeight < 20) return;
    try {
      fit.fit();
    } catch {}
    onSizeRef.current(term.cols, term.rows);
    const id = termIdRef.current;
    if (id) {
      window.lumina.sshTerm.resize(id, term.cols, term.rows).catch(() => {});
    }
  }, []);

  const scheduleFit = useCallback(() => {
    if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = window.setTimeout(() => {
      resizeTimerRef.current = null;
      doFit();
    }, 80);
  }, [doFit]);

  const terminalText = useCallback(() => {
    const term = termRef.current;
    if (!term) return '';
    const buffer = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i += 1) {
      const line = buffer.getLine(i);
      lines.push(line ? line.translateToString(true) : '');
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  }, []);

  const stopRecording = useCallback(async () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);
    const term = termRef.current;
    const header = {
      version: 2,
      width: term?.cols || castHeaderRef.current.width,
      height: term?.rows || castHeaderRef.current.height,
      timestamp: castHeaderRef.current.timestamp || Math.floor(Date.now() / 1000),
      env: { TERM: sessionRef.current.terminal?.term || 'xterm-256color', SHELL: '/bin/sh' },
    };
    const lines = [JSON.stringify(header)];
    for (const event of castEventsRef.current) {
      lines.push(JSON.stringify([Number(event.t.toFixed(6)), 'o', event.data]));
    }
    castEventsRef.current = [];
    const content = `${lines.join('\n')}\n`;
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const res = await window.lumina.files.saveText(content, `${sessionRef.current.name}-${stamp}.cast`, 'cast');
      if (res.saved) onNotifyRef.current(`终端录制已保存到 ${res.path || '本地文件'}`, 'success');
    } catch (err) {
      onNotifyRef.current(`保存终端录制失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, []);

  const startRecording = useCallback(() => {
    const term = termRef.current;
    castEventsRef.current = [];
    castStartRef.current = performance.now();
    castHeaderRef.current = {
      width: term?.cols || 120,
      height: term?.rows || 32,
      timestamp: Math.floor(Date.now() / 1000),
    };
    recordingRef.current = true;
    setRecording(true);
    onNotifyRef.current('已开始录制终端会话', 'info');
  }, []);

  /* ----------------------------- terminal lifecycle ----------------------------- */

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: session.terminal?.fontSize || 14,
      fontFamily: "'JetBrains Mono Variable', 'JetBrains Mono', 'Fira Code', monospace",
      lineHeight: 1.25,
      letterSpacing: 0,
      scrollback: Math.max(100, session.terminal?.scrollback || 5000),
      allowProposedApi: true,
      theme: resolvedTheme === 'light' ? LIGHT_THEME : DARK_THEME,
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    const webLinks = new WebLinksAddon((_event, uri) => {
      window.lumina.app.openExternal(uri).catch(() => {});
    });
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(webLinks);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    const dataDisposable = term.onData((data) => {
      if (viewOnlyRef.current) return;
      const id = termIdRef.current;
      if (!id) return;
      window.lumina.sshTerm.write(id, data, broadcastRef.current).catch(() => {});
    });
    const resizeDisposable = term.onResize(({ cols, rows }) => {
      onSizeRef.current(cols, rows);
      const id = termIdRef.current;
      if (id) window.lumina.sshTerm.resize(id, cols, rows).catch(() => {});
    });
    const offData = window.lumina.sshTerm.onData((event) => {
      if (event.termId !== termIdRef.current) return;
      term.write(event.data);
      if (recordingRef.current) {
        castEventsRef.current.push({
          t: (performance.now() - castStartRef.current) / 1000,
          data: event.data,
        });
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      if (activeRef.current) scheduleFit();
    });
    resizeObserver.observe(host);
    const onWindowResize = () => {
      if (activeRef.current) scheduleFit();
    };
    window.addEventListener('resize', onWindowResize);
    const focusOnClick = () => term.focus();
    host.addEventListener('mousedown', focusOnClick);

    const timer = window.setTimeout(() => {
      doFit();
      if (activeRef.current) term.focus();
    }, 60);

    return () => {
      window.clearTimeout(timer);
      if (resizeTimerRef.current) window.clearTimeout(resizeTimerRef.current);
      resizeObserver.disconnect();
      window.removeEventListener('resize', onWindowResize);
      host.removeEventListener('mousedown', focusOnClick);
      dataDisposable.dispose();
      resizeDisposable.dispose();
      offData();
      recordingRef.current = false;
      try {
        term.dispose();
      } catch {}
      if (termRef.current === term) termRef.current = null;
      if (fitRef.current === fit) fitRef.current = null;
      if (searchRef.current === search) searchRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = resolvedTheme === 'light' ? LIGHT_THEME : DARK_THEME;
    }
  }, [resolvedTheme]);

  useEffect(() => {
    if (termRef.current && termRef.current.options.fontSize !== fontSize) {
      termRef.current.options.fontSize = fontSize;
      scheduleFit();
    }
  }, [fontSize, scheduleFit]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.scrollback = Math.max(100, session.terminal?.scrollback || 5000);
  }, [session.terminal?.scrollback]);

  useEffect(() => {
    if (!termId) return;
    const timer = window.setTimeout(() => {
      if (!activeRef.current) return;
      doFit();
      termRef.current?.focus();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [termId, doFit]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      doFit();
      termRef.current?.focus();
    }, 90);
    return () => window.clearTimeout(timer);
  }, [active, doFit]);

  useEffect(() => {
    if (!searchOpen) {
      searchRef.current?.clearDecorations?.();
      return;
    }
    const term = termRef.current;
    if (!term) return;
    if (searchTerm) searchRef.current?.findNext(searchTerm, { incremental: true, caseSensitive: false });
  }, [searchOpen, searchTerm]);

  /* ----------------------------- toolbar actions ----------------------------- */

  const copySelection = useCallback(async () => {
    const term = termRef.current;
    const selection = term?.getSelection() || '';
    if (!selection) {
      onNotify('请先在终端中选择要复制的文本', 'info');
      return;
    }
    try {
      await window.lumina.clipboard.writeText(selection);
      onNotify('已复制选中文本', 'success', 1600);
    } catch {
      onNotify('复制失败', 'error');
    }
  }, [onNotify]);

  const pasteClipboard = useCallback(async () => {
    if (viewOnlyRef.current) {
      onNotify('仅查看模式下无法粘贴', 'info');
      return;
    }
    if (!termIdRef.current) {
      onNotify('SSH 尚未连接', 'info');
      return;
    }
    try {
      const text = await window.lumina.clipboard.readText();
      if (!text) {
        onNotify('本机剪贴板为空', 'info');
        return;
      }
      termRef.current?.paste(text);
      termRef.current?.focus();
    } catch {
      onNotify('读取剪贴板失败', 'error');
    }
  }, [onNotify]);

  const exportBuffer = useCallback(async () => {
    const text = terminalText();
    if (!text) {
      onNotify('终端缓冲区为空', 'info');
      return;
    }
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const res = await window.lumina.files.saveText(text, `${sessionRef.current.name}-${stamp}.txt`, 'txt');
      if (res.saved) onNotify(`终端缓冲区已导出到 ${res.path || '本地文件'}`, 'success');
    } catch (err) {
      onNotify(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [onNotify, terminalText]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchTerm('');
    termRef.current?.focus();
  }, []);

  return (
    <div className={`ssh-terminal-wrap ${session.viewOnly ? 'read-only' : ''}`}>
      <div className="ssh-terminal-toolbar">
        <div className="ssh-terminal-toolbar-left">
          <span className={`ssh-term-chip ${session.status === 'connected' ? 'online' : ''}`}>
            <span className={`status-dot ${session.status === 'connected' ? 'connected' : ''}`} />
            SSH 终端
          </span>
          <span className="ssh-term-meta mono">
            {session.username ? `${session.username}@` : ''}
            {session.host}:{session.port}
          </span>
          {session.terminal?.jump?.enabled && session.terminal.jump.host && (
            <span className="ssh-term-chip subtle">跳板机 {session.terminal.jump.user}@{session.terminal.jump.host}</span>
          )}
        </div>
        <div className="ssh-terminal-toolbar-right">
          {broadcast && <span className="ssh-term-chip warn">同步输入已开启</span>}
          {recording && <span className="ssh-term-chip danger">● 录制中</span>}
          <button
            type="button"
            className={`term-tool-btn ${searchOpen ? 'active' : ''}`}
            onClick={() => {
              setSearchOpen((v) => !v);
              if (!searchOpen) window.setTimeout(() => termRef.current?.focus(), 20);
            }}
            data-tooltip="搜索终端文本 (Ctrl+F)"
          >
            <Search size={14} />
          </button>
          <button type="button" className="term-tool-btn" onClick={copySelection} data-tooltip="复制选中文本">
            <Copy size={14} />
          </button>
          <button type="button" className="term-tool-btn" onClick={pasteClipboard} data-tooltip="粘贴剪贴板内容">
            <ClipboardPaste size={14} />
          </button>
          <button
            type="button"
            className="term-tool-btn"
            onClick={() => {
              termRef.current?.clear();
              termRef.current?.focus();
            }}
            data-tooltip="清屏"
          >
            <Eraser size={14} />
          </button>
          <div className="term-tool-group">
            <button
              type="button"
              className="term-tool-btn"
              onClick={() => setFontSize((v) => Math.max(9, v - 1))}
              data-tooltip="减小字号"
            >
              <Minus size={13} />
            </button>
            <span className="term-font-size mono">{fontSize}</span>
            <button
              type="button"
              className="term-tool-btn"
              onClick={() => setFontSize((v) => Math.min(28, v + 1))}
              data-tooltip="增大字号"
            >
              <Plus size={13} />
            </button>
          </div>
          <button
            type="button"
            className={`term-tool-btn ${recording ? 'recording active' : ''}`}
            onClick={() => (recording ? stopRecording() : startRecording())}
            data-tooltip={recording ? '停止并保存终端录制 (.cast)' : '录制终端输出 (.cast)'}
          >
            {recording ? <Square size={12} fill="currentColor" /> : <Circle size={13} />}
          </button>
          <button type="button" className="term-tool-btn" onClick={exportBuffer} data-tooltip="导出终端缓冲区">
            <Download size={14} />
          </button>
          <button
            type="button"
            className={`term-tool-btn ${broadcast ? 'active warn' : ''}`}
            onClick={() => {
              setBroadcast((v) => {
                const next = !v;
                onNotify(next ? '已开启同步输入：输入会发送到所有 SSH 终端会话' : '已关闭同步输入', 'info', 2200);
                return next;
              });
            }}
            data-tooltip="多会话同步输入（广播命令）"
          >
            <Radio size={14} />
          </button>
          <button type="button" className="term-tool-btn" onClick={onReconnect} data-tooltip="重新连接 SSH">
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="ssh-terminal-search">
          <Search size={14} />
          <input
            className="mono"
            autoFocus
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (e.shiftKey) searchRef.current?.findPrevious(searchTerm, { caseSensitive: false });
                else searchRef.current?.findNext(searchTerm, { caseSensitive: false });
              } else if (e.key === 'Escape') {
                closeSearch();
              }
            }}
            placeholder="搜索终端内容，Enter 下一个，Shift+Enter 上一个"
          />
          <button
            type="button"
            className="term-tool-btn"
            onClick={() => searchTerm && searchRef.current?.findPrevious(searchTerm, { caseSensitive: false })}
            data-tooltip="上一个"
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="term-tool-btn"
            onClick={() => searchTerm && searchRef.current?.findNext(searchTerm, { caseSensitive: false })}
            data-tooltip="下一个"
          >
            <ChevronDown size={14} />
          </button>
          <button type="button" className="term-tool-btn" onClick={closeSearch} data-tooltip="关闭搜索">
            <X size={14} />
          </button>
        </div>
      )}

      <div className="ssh-terminal-host" ref={hostRef} />
    </div>
  );
}
