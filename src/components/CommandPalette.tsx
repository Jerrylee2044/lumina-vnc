import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft, Search, X } from 'lucide-react';

export interface CommandItem {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  icon: ReactNode;
  shortcut?: string[];
  keywords?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: CommandItem[];
}

export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelected(0);
      window.setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((cmd) =>
      [cmd.title, cmd.subtitle || '', cmd.group, cmd.keywords || ''].some((v) => v.toLowerCase().includes(q))
    );
  }, [commands, query]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector('.palette-item.selected');
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelected((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelected((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const cmd = filtered[selected];
        if (cmd) {
          onClose();
          cmd.run();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, filtered, selected, onClose]);

  if (!open) return null;

  const groups: { name: string; items: { cmd: CommandItem; index: number }[] }[] = [];
  filtered.forEach((cmd, index) => {
    let group = groups.find((g) => g.name === cmd.group);
    if (!group) {
      group = { name: cmd.group, items: [] };
      groups.push(group);
    }
    group.items.push({ cmd, index });
  });

  return createPortal(
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="palette-search">
          <Search size={18} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入命令，或搜索一台主机…"
            spellCheck={false}
          />
          <button className="palette-esc" onClick={onClose} aria-label="关闭">
            <X size={14} />
          </button>
        </div>
        <div className="palette-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="palette-empty">
              <Search size={22} />
              <p>没有找到与 “{query}” 匹配的命令或连接</p>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.name} className="palette-group">
                <div className="palette-group-title">{group.name}</div>
                {group.items.map(({ cmd, index }) => (
                  <button
                    key={cmd.id}
                    className={`palette-item ${index === selected ? 'selected' : ''}`}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => {
                      onClose();
                      cmd.run();
                    }}
                  >
                    <span className="palette-item-icon">{cmd.icon}</span>
                    <span className="palette-item-copy">
                      <strong>{cmd.title}</strong>
                      {cmd.subtitle && <em>{cmd.subtitle}</em>}
                    </span>
                    {cmd.shortcut && (
                      <span className="palette-item-keys">
                        {cmd.shortcut.map((key) => (
                          <span key={key} className="kbd">
                            {key}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
        <div className="palette-foot">
          <span>
            <span className="kbd">↑</span>
            <span className="kbd">↓</span> 选择
          </span>
          <span>
            <span className="kbd">
              <CornerDownLeft size={10} />
            </span>{' '}
            执行
          </span>
          <span>
            <span className="kbd">Esc</span> 关闭
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}
