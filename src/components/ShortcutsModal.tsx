import { Keyboard, X } from 'lucide-react';
import { Modal } from './Modal';

interface ShortcutGroup {
  title: string;
  items: { keys: string[]; label: string; note?: string }[];
}

const GROUPS: ShortcutGroup[] = [
  {
    title: '全局',
    items: [
      { keys: ['Ctrl', 'K'], label: '打开命令面板', note: '搜索连接或执行操作' },
      { keys: ['Ctrl', 'N'], label: '新建连接' },
      { keys: ['Ctrl', ','], label: '打开设置' },
      { keys: ['Ctrl', '/'], label: '查看快捷键' },
      { keys: ['Ctrl', 'Shift', 'F'], label: '切换全屏' },
      { keys: ['Esc'], label: '关闭弹窗 / 退出全屏' },
    ],
  },
  {
    title: '会话中',
    items: [
      { keys: ['F11'], label: '切换全屏', note: '全屏下将鼠标移到屏幕顶部显示工具栏' },
      { keys: ['Ctrl', 'Shift', 'S'], label: '保存屏幕截图' },
      { keys: ['Ctrl', 'Shift', 'V'], label: '发送本机剪贴板到远程' },
      { keys: ['Ctrl', 'Alt', 'Del'], label: '向远程发送 Ctrl+Alt+Del', note: '聚焦远程画面时直接按下即可' },
      { keys: ['Ctrl', 'W'], label: '关闭当前标签页', note: '聚焦远程画面时该按键会发送给远程' },
    ],
  },
];

export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} width={600} className="shortcuts-modal">
      <div className="modal-head">
        <div className="modal-head-icon grad-aurora">
          <Keyboard size={20} />
        </div>
        <div className="modal-head-copy">
          <h2>快捷键</h2>
          <p>熟练使用键盘，让远程操作行云流水。</p>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
      </div>
      <div className="modal-body shortcuts-body">
        {GROUPS.map((group) => (
          <section key={group.title} className="shortcut-group">
            <div className="settings-section-title">{group.title}</div>
            <div className="shortcut-table">
              {group.items.map((item) => (
                <div key={item.label} className="shortcut-row">
                  <div className="shortcut-row-copy">
                    <strong>{item.label}</strong>
                    {item.note && <span>{item.note}</span>}
                  </div>
                  <div className="shortcut-row-keys">
                    {item.keys.map((key) => (
                      <span key={key} className="kbd">
                        {key}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
        <p className="shortcut-foot-note">
          当键盘焦点位于远程画面内时，普通按键与 Ctrl 组合键会优先发送给远程主机，避免干扰远程应用；<code>F11</code>、
          <code>Ctrl+Shift+S</code> 等会话级快捷键仍由 Lumina 处理。
        </p>
      </div>
      <div className="modal-foot">
        <div className="modal-foot-spacer" />
        <button className="btn btn-primary" onClick={onClose}>
          知道了
        </button>
      </div>
    </Modal>
  );
}
