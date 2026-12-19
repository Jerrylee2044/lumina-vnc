import { useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Download,
  FolderOpen,
  Gem,
  Lock,
  Monitor,
  Moon,
  Palette,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { AccentName, AppInfo, Settings, ThemeMode } from '../types';
import { Modal } from './Modal';
import { qualityPresetLabel } from '../lib/format';

interface SettingsModalProps {
  settings: Settings;
  appInfo: AppInfo | null;
  onSave: (patch: Partial<Settings>) => void;
  onClose: () => void;
  onImport: () => void;
  onExport: () => void;
  onClearHistory: () => void;
  onDemo: () => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

type SettingsTab = 'appearance' | 'session' | 'experience' | 'data';

const THEMES: { value: ThemeMode; label: string; desc: string; icon: typeof Sun }[] = [
  { value: 'dark', label: '深邃夜幕', desc: '沉浸、专注的深色界面', icon: Moon },
  { value: 'light', label: '晨光白昼', desc: '清爽通透的浅色界面', icon: Sun },
  { value: 'system', label: '跟随系统', desc: '自动匹配系统外观', icon: Monitor },
];

const ACCENTS: { value: AccentName; label: string; colors: string[] }[] = [
  { value: 'aurora', label: '极光', colors: ['#8b7bff', '#4f8cff', '#3dd6f5'] },
  { value: 'ocean', label: '海洋', colors: ['#4b9bff', '#2f7bff', '#22d3ee'] },
  { value: 'sunset', label: '落日', colors: ['#ff8a5c', '#ff5f7e', '#ff4db2'] },
  { value: 'emerald', label: '翡翠', colors: ['#34d399', '#19c37d', '#2dd4bf'] },
  { value: 'gold', label: '流金', colors: ['#ffd166', '#ffb347', '#ff8c69'] },
];

export function SettingsModal({
  settings,
  appInfo,
  onSave,
  onClose,
  onImport,
  onExport,
  onClearHistory,
  onDemo,
  onNotify,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>('appearance');

  const Switch = ({
    checked,
    onChange,
    title,
    desc,
  }: {
    checked: boolean;
    onChange: (value: boolean) => void;
    title: string;
    desc: string;
  }) => (
    <div className="switch-row">
      <div className="switch-copy">
        <div className="switch-title">{title}</div>
        <div className="switch-desc">{desc}</div>
      </div>
      <button
        type="button"
        className={`switch ${checked ? 'on' : ''}`}
        onClick={() => onChange(!checked)}
        aria-pressed={checked}
        aria-label={title}
      />
    </div>
  );

  return (
    <Modal onClose={onClose} width={860} className="settings-modal">
      <div className="modal-head">
        <div className="modal-head-icon grad-ocean">
          <Settings2 size={20} />
        </div>
        <div className="modal-head-copy">
          <h2>设置</h2>
          <p>所有更改会立即生效并自动保存。</p>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="关闭">
          <X size={18} />
        </button>
      </div>

      <div className="settings-layout">
        <nav className="settings-nav">
          {(
            [
              ['appearance', '外观与主题', Palette],
              ['session', '默认会话', SlidersHorizontal],
              ['experience', '交互体验', Monitor],
              ['data', '数据与安全', Database],
            ] as [SettingsTab, string, typeof Sun][]
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              className={`settings-nav-item ${tab === value ? 'active' : ''}`}
              onClick={() => setTab(value)}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
          <div className="settings-version">
            <img src="./icon.png" alt="" />
            <div>
              <strong>Lumina VNC</strong>
              <span>版本 {appInfo?.version || '1.0.1'}</span>
            </div>
          </div>
        </nav>

        <div className="settings-content">
          {tab === 'appearance' && (
            <>
              <div className="settings-section-title">主题模式</div>
              <div className="theme-grid">
                {THEMES.map((theme) => {
                  const Icon = theme.icon;
                  const active = settings.theme === theme.value;
                  return (
                    <button
                      key={theme.value}
                      className={`theme-card ${active ? 'active' : ''}`}
                      onClick={() => onSave({ theme: theme.value })}
                    >
                      <div className={`theme-preview theme-preview-${theme.value}`}>
                        <div className="tp-sidebar" />
                        <div className="tp-main">
                          <div className="tp-bar" />
                          <div className="tp-card" />
                          <div className="tp-row">
                            <div className="tp-dot" />
                            <div className="tp-line" />
                          </div>
                        </div>
                      </div>
                      <div className="theme-card-copy">
                        <span className="theme-card-icon">
                          <Icon size={14} />
                        </span>
                        <div>
                          <strong>{theme.label}</strong>
                          <em>{theme.desc}</em>
                        </div>
                        {active && (
                          <span className="theme-check">
                            <Check size={13} />
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="settings-section-title" style={{ marginTop: 22 }}>
                强调色
              </div>
              <div className="accent-row">
                {ACCENTS.map((accent) => {
                  const active = settings.accent === accent.value;
                  return (
                    <button
                      key={accent.value}
                      className={`accent-card ${active ? 'active' : ''}`}
                      onClick={() => onSave({ accent: accent.value })}
                    >
                      <span
                        className="accent-swatch"
                        style={{
                          background: `linear-gradient(135deg, ${accent.colors[0]}, ${accent.colors[1]} 55%, ${accent.colors[2]})`,
                        }}
                      >
                        {active && <Check size={14} />}
                      </span>
                      <span>{accent.label}</span>
                    </button>
                  );
                })}
              </div>
              <p className="settings-note">
                <Gem size={13} /> 主题与强调色会立即应用到工作台、弹窗与会话界面，并在下次启动时保持。
              </p>
            </>
          )}

          {tab === 'session' && (
            <>
              <div className="settings-section-title">默认画面适配</div>
              <div className="segmented settings-segmented">
                {(
                  [
                    ['fit', '适应窗口'],
                    ['actual', '原始比例'],
                    ['remote', '远程自适应'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={settings.defaultViewMode === mode ? 'active' : ''}
                    onClick={() => onSave({ defaultViewMode: mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="settings-note">
                影响新建会话的初始缩放方式；每个已保存连接也可以单独设置。会话中可随时通过工具栏切换。
              </p>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                默认画质与压缩
                <span className="settings-value">{qualityPresetLabel(settings.defaultQuality, settings.defaultCompression)}</span>
              </div>
              <div className="settings-sliders">
                <label className="slider-row">
                  <span>画质</span>
                  <input
                    type="range"
                    min={0}
                    max={9}
                    value={settings.defaultQuality}
                    onChange={(e) => onSave({ defaultQuality: Number(e.target.value) })}
                  />
                  <b>{settings.defaultQuality}</b>
                </label>
                <label className="slider-row">
                  <span>压缩</span>
                  <input
                    type="range"
                    min={0}
                    max={9}
                    value={settings.defaultCompression}
                    onChange={(e) => onSave({ defaultCompression: Number(e.target.value) })}
                  />
                  <b>{settings.defaultCompression}</b>
                </label>
              </div>
              <div className="preset-chips">
                {[
                  { label: '流畅优先', q: 2, c: 8, desc: '低带宽' },
                  { label: '均衡', q: 6, c: 2, desc: '推荐' },
                  { label: '高清优先', q: 9, c: 1, desc: '高带宽' },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    className={`preset-chip ${settings.defaultQuality === preset.q && settings.defaultCompression === preset.c ? 'active' : ''}`}
                    onClick={() => onSave({ defaultQuality: preset.q, defaultCompression: preset.c })}
                  >
                    <strong>{preset.label}</strong>
                    <span>{preset.desc}</span>
                  </button>
                ))}
              </div>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                会话行为
              </div>
              <div className="settings-switches">
                <Switch
                  checked={settings.defaultShared}
                  onChange={(v) => onSave({ defaultShared: v })}
                  title="默认共享会话"
                  desc="新连接默认不会断开会话中的其他 VNC 客户端。"
                />
                <Switch
                  checked={settings.defaultViewOnly}
                  onChange={(v) => onSave({ defaultViewOnly: v })}
                  title="默认仅查看"
                  desc="新连接默认禁止键盘与鼠标输入。"
                />
                <Switch
                  checked={settings.autoReconnect}
                  onChange={(v) => onSave({ autoReconnect: v })}
                  title="断线自动重连"
                  desc="网络抖动或远程重启导致掉线时，自动尝试重新连接。"
                />
                {settings.autoReconnect && (
                  <div className="switch-row settings-inline-number">
                    <div className="switch-copy">
                      <div className="switch-title">最大重连次数</div>
                      <div className="switch-desc">超过次数后停止重试，可在会话中手动重新连接。</div>
                    </div>
                    <div className="stepper">
                      <button onClick={() => onSave({ autoReconnectAttempts: Math.max(1, settings.autoReconnectAttempts - 1) })}>
                        −
                      </button>
                      <span>{settings.autoReconnectAttempts}</span>
                      <button onClick={() => onSave({ autoReconnectAttempts: Math.min(10, settings.autoReconnectAttempts + 1) })}>
                        +
                      </button>
                    </div>
                  </div>
                )}
                <Switch
                  checked={settings.confirmCloseTabs}
                  onChange={(v) => onSave({ confirmCloseTabs: v })}
                  title="关闭已连接标签页时确认"
                  desc="避免误触关闭按钮导致远程操作意外中断。"
                />
              </div>
            </>
          )}

          {tab === 'experience' && (
            <>
              <div className="settings-section-title">剪贴板与提醒</div>
              <div className="settings-switches">
                <Switch
                  checked={settings.clipboardSync}
                  onChange={(v) => onSave({ clipboardSync: v })}
                  title="自动同步远程剪贴板到本机"
                  desc="远程主机的文本剪贴板更新时，自动写入本机剪贴板并记录到会话剪贴板历史。"
                />
                <Switch
                  checked={settings.bellSound}
                  onChange={(v) => onSave({ bellSound: v })}
                  title="远程响铃提示音"
                  desc="远程主机触发 Bell 时播放轻量提示音。"
                />
                <Switch
                  checked={settings.notifications}
                  onChange={(v) => onSave({ notifications: v })}
                  title="后台断线系统通知"
                  desc="窗口不在前台时会话断开时，发送系统通知提醒。"
                />
                <Switch
                  checked={settings.showRecent}
                  onChange={(v) => onSave({ showRecent: v })}
                  title="在工作台显示最近会话"
                  desc="在主页右侧展示最近的连接历史与时长。"
                />
                <Switch
                  checked={settings.showDemoCard}
                  onChange={(v) => onSave({ showDemoCard: v })}
                  title="在侧栏显示演示桌面入口"
                  desc="关闭侧栏左下角的“体验演示桌面”卡片；随时可从这里重新打开。"
                />
              </div>
              <div className="settings-section-title">演示桌面</div>
              <button
                className="data-action-card"
                onClick={() => {
                  onClose();
                  onDemo();
                }}
              >
                <span className="data-action-icon grad-aurora">
                  <Sparkles size={17} />
                </span>
                <span>
                  <strong>打开演示桌面</strong>
                  <em>无需服务器，立即体验画面缩放、截图、录制与剪贴板等全部功能</em>
                </span>
              </button>
              <div className="settings-tip-card">
                <strong>剪贴板使用小贴士</strong>
                <p>
                  在会话中按 <span className="kbd">Ctrl</span> <span className="kbd">Shift</span>{' '}
                  <span className="kbd">V</span>（或点击工具栏的剪贴板按钮）可以把本机剪贴板内容发送到远程主机；
                  远程主机复制文本时，若开启自动同步，会直接进入本机剪贴板。
                </p>
              </div>
            </>
          )}

          {tab === 'data' && (
            <>
              <div className="settings-section-title">配置备份与迁移</div>
              <div className="data-actions">
                <button className="data-action-card" onClick={onExport}>
                  <span className="data-action-icon grad-aurora">
                    <Upload size={17} />
                  </span>
                  <span>
                    <strong>导出配置</strong>
                    <em>导出所有连接与设置为 JSON 文件（不包含密码）</em>
                  </span>
                </button>
                <button className="data-action-card" onClick={onImport}>
                  <span className="data-action-icon grad-ocean">
                    <Download size={17} />
                  </span>
                  <span>
                    <strong>导入配置</strong>
                    <em>从备份文件合并连接，自动跳过重复项</em>
                  </span>
                </button>
              </div>
              <div className="data-row">
                <div>
                  <strong>清空连接历史</strong>
                  <span>删除所有最近会话记录与时长统计，不影响已保存的连接。</span>
                </div>
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    onClearHistory();
                    onNotify('连接历史已清空', 'success');
                  }}
                >
                  <Trash2 size={14} /> 清空
                </button>
              </div>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                存储位置
              </div>
              <div className="data-path-row">
                <FolderOpen size={15} />
                <code>{appInfo?.dataDir || '—'}</code>
                <button
                  className="icon-btn"
                  onClick={async () => {
                    await window.lumina.clipboard.writeText(appInfo?.dataDir || '');
                    onNotify('已复制数据目录路径', 'success');
                  }}
                  data-tooltip="复制路径"
                >
                  <Copy size={14} />
                </button>
              </div>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                安全状态
              </div>
              <div className={`security-card ${appInfo?.secretSecure ? 'secure' : 'basic'}`}>
                <span className="security-card-icon">
                  {appInfo?.secretSecure ? <ShieldCheck size={18} /> : <Lock size={18} />}
                </span>
                <div>
                  <strong>
                    {appInfo?.secretSecure ? '凭据由系统密钥环加密保护' : '系统密钥环不可用，凭据仅做基础混淆'}
                  </strong>
                  <span>
                    当前后端：<code>{appInfo?.secretBackend || 'unknown'}</code>
                    {appInfo?.secretSecure
                      ? ' · 保存的 VNC 密码通过操作系统密钥环加密，导出配置不会包含密码。'
                      : ' · 建议安装并解锁 GNOME Keyring / KWallet 后重新保存密码。'}
                  </span>
                </div>
              </div>

              <div className="about-grid">
                <div>
                  <span>Lumina VNC</span>
                  <strong>v{appInfo?.version || '1.0.1'}</strong>
                </div>
                <div>
                  <span>Electron</span>
                  <strong>{appInfo?.electron || '—'}</strong>
                </div>
                <div>
                  <span>Chromium</span>
                  <strong>{appInfo?.chrome || '—'}</strong>
                </div>
                <div>
                  <span>noVNC</span>
                  <strong>1.7.0</strong>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="modal-foot">
        <span className="modal-foot-note">Lumina VNC · 现代远程桌面客户端</span>
        <div className="modal-foot-spacer" />
        <button className="btn btn-primary" onClick={onClose}>
          完成
        </button>
      </div>
    </Modal>
  );
}
