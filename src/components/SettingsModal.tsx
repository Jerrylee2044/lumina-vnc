import { useState } from 'react';
import {
  Bot,
  Check,
  Copy,
  KeyRound,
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

type SettingsTab = 'appearance' | 'session' | 'experience' | 'agent' | 'data';

const THEMES: { value: ThemeMode; label: string; desc: string; icon: typeof Sun }[] = [
  { value: 'dark', label: '深邃夜幕', desc: '沉静深邃，适合专注的夜', icon: Moon },
  { value: 'light', label: '晨光白昼', desc: '清透如晨，适合明朗的昼', icon: Sun },
  { value: 'system', label: '跟随系统', desc: '随心而行，与系统同频', icon: Monitor },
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
  const [agentBaseUrl, setAgentBaseUrl] = useState(settings.agentBaseUrl || '');
  const [agentModel, setAgentModel] = useState(settings.agentModel || '');
  const [agentApiKey, setAgentApiKey] = useState('');
  const [agentPermissionRules, setAgentPermissionRules] = useState(settings.agentPermissionRules || '');
  const [agentSavedHint, setAgentSavedHint] = useState('');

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
          <p>每一处调整都会即刻生效，并为你悄然保存。</p>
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
              ['agent', '会话 Agent', Bot],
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
              <strong>Lumina</strong>
              <span>版本 {appInfo?.version || '—'}</span>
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
                <Gem size={13} /> 主题与强调色会即刻铺展到工作台、弹窗与会话界面，并在下次启动时如约保留。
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
                  desc="新会话默认允许其他客户端静静同看，不会惊扰已有连接。"
                />
                <Switch
                  checked={settings.defaultViewOnly}
                  onChange={(v) => onSave({ defaultViewOnly: v })}
                  title="默认仅查看"
                  desc="新会话默认收起键鼠输入，只作静观。"
                />
                <Switch
                  checked={settings.autoReconnect}
                  onChange={(v) => onSave({ autoReconnect: v })}
                  title="断线自动重连"
                  desc="网络微澜或远端重启时，会在背后轻声重连。"
                />
                {settings.autoReconnect && (
                  <div className="switch-row settings-inline-number">
                    <div className="switch-copy">
                      <div className="switch-title">最大重连次数</div>
                      <div className="switch-desc">超过此次数便不再打扰，你仍可在会话中亲手重连。</div>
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
                  desc="为仍在进行的远程操作，留一道温柔的确认。"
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
                  desc="远端复制文字时，让它悄然流入本机剪贴板，并留存在会话记忆中。"
                />
                <Switch
                  checked={settings.bellSound}
                  onChange={(v) => onSave({ bellSound: v })}
                  title="远程响铃提示音"
                  desc="远端响铃时，以一声轻响相告。"
                />
                <Switch
                  checked={settings.notifications}
                  onChange={(v) => onSave({ notifications: v })}
                  title="后台断线系统通知"
                  desc="窗口退居幕后时，若会话断开，将由系统轻声提醒。"
                />
                <Switch
                  checked={settings.showRecent}
                  onChange={(v) => onSave({ showRecent: v })}
                  title="在工作台显示最近会话"
                  desc="在首页右侧铺开最近抵达的足迹与时长。"
                />
                <Switch
                  checked={settings.showDemoCard}
                  onChange={(v) => onSave({ showDemoCard: v })}
                  title="在侧栏显示演示桌面入口"
                  desc="收起侧栏左下角的演示卡片，亦可随时从这里重新请出。"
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
                  <em>无需服务器，轻轻走进画面缩放、截图、录制与剪贴板的每一处细节</em>
                </span>
              </button>
              <div className="settings-tip-card">
                <strong>剪贴板 · 小笺</strong>
                <p>
                  在会话中按下 <span className="kbd">Ctrl</span> <span className="kbd">Shift</span>{' '}
                  <span className="kbd">V</span>，或轻点工具栏的剪贴板按钮，本机文字便会抵达远端；
                  远端复制的内容，也会在开启同步后悄然落入本机剪贴板。
                </p>
              </div>
            </>
          )}

          {tab === 'agent' && (
            <>
              <div className="settings-section-title">模型服务</div>
              <div className="agent-settings-grid">
                <label className="field">
                  <span className="field-label">模型服务地址</span>
                  <input
                    className="input"
                    value={agentBaseUrl}
                    onChange={(e) => {
                      setAgentBaseUrl(e.target.value);
                      setAgentSavedHint('');
                    }}
                    placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span className="field-label">模型名称</span>
                  <input
                    className="input"
                    value={agentModel}
                    onChange={(e) => {
                      setAgentModel(e.target.value);
                      setAgentSavedHint('');
                    }}
                    placeholder="例如 gpt-4o-mini / qwen2.5:14b"
                    spellCheck={false}
                  />
                </label>
                <label className="field form-span-2">
                  <span className="field-label">
                    API Key
                    {settings.hasAgentApiKey && <span className="field-inline-value">已加密保存</span>}
                  </span>
                  <div className="input-wrap">
                    <KeyRound size={14} />
                    <input
                      className="input"
                      type="password"
                      value={agentApiKey}
                      onChange={(e) => {
                        setAgentApiKey(e.target.value);
                        setAgentSavedHint('');
                      }}
                      placeholder={settings.hasAgentApiKey ? '已保存密钥；输入新密钥可替换' : 'sk-…（仅保存在本机加密存储中）'}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </label>
              </div>
              <div className="agent-settings-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    const patch: Partial<Settings> = { agentBaseUrl: agentBaseUrl.trim(), agentModel: agentModel.trim() };
                    if (agentApiKey.trim()) patch.agentApiKey = agentApiKey.trim();
                    onSave(patch);
                    setAgentApiKey('');
                    setAgentSavedHint('模型配置已保存');
                    onNotify('Agent 模型配置已保存', 'success');
                  }}
                >
                  保存模型配置
                </button>
                {settings.hasAgentApiKey && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      onSave({ clearAgentApiKey: true });
                      setAgentApiKey('');
                      setAgentSavedHint('API Key 已清除');
                      onNotify('Agent API Key 已清除', 'info');
                    }}
                  >
                    清除 API Key
                  </button>
                )}
                {agentSavedHint && <span className="agent-saved-hint">{agentSavedHint}</span>}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={async () => {
                    try {
                      const entries = await window.lumina.agent.audit(5000);
                      const text = entries.map((entry) => JSON.stringify(entry)).join('\n') + (entries.length ? '\n' : '');
                      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
                      const res = await window.lumina.files.saveText(text || '{}\n', `lumina-agent-audit-${stamp}.jsonl`, 'jsonl');
                      if (res.saved) onNotify(`审计日志已导出：${res.path}`, 'success');
                    } catch (err) {
                      onNotify(`导出审计日志失败：${err instanceof Error ? err.message : String(err)}`, 'error');
                    }
                  }}
                >
                  导出审计日志
                </button>
              </div>
              <p className="settings-note">
                <Lock size={13} /> 支持任意 OpenAI 兼容的 chat/completions 接口与本地/自建模型端点；密钥使用现有系统密钥环加密保存，不会出现在日志、审计记录或提示词上下文中。
              </p>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                安全模式
              </div>
              <div className="segmented agent-safety-segmented">
                {(
                  [
                    ['always', '始终询问'],
                    ['necessary', '必要时询问'],
                    ['full', '完全自动'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={settings.agentSafetyMode === mode ? 'active' : ''}
                    onClick={() => onSave({ agentSafetyMode: mode })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="settings-note">
                始终询问：所有会改变远程状态的动作都弹出精确确认，只读观察自动执行；必要时询问：只读与低风险界面操作自动执行，命令执行、文件写入与特殊按键按需确认；完全自动：非高危动作全部自动执行。高危操作（递归删除、格式化/分区、关机重启、修改系统安全配置、读取凭据、路径越界等）在所有模式下都会被风险分类器硬性拦截。连接编辑器中可按连接覆盖此设置。
              </p>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                计划与上下文
              </div>
              <div className="settings-switches">
                <Switch
                  checked={settings.agentPlanMode}
                  onChange={(v) => onSave({ agentPlanMode: v })}
                  title="默认启用计划模式"
                  desc="启动任务时先以只读方式观察并提交执行计划，经你批准后才会退出计划模式并执行修改；也可在 Agent 面板底部按任务单独切换。"
                />
                <Switch
                  checked={settings.agentAutoCompact}
                  onChange={(v) => onSave({ agentAutoCompact: v })}
                  title="自动压缩上下文"
                  desc="长任务上下文接近上限时，调用当前模型生成交接摘要并替换较早消息，保留最近关键证据与任务目标，避免关键信息被简单截断。"
                />
                <Switch
                  checked={settings.agentFastDecider}
                  onChange={(v) => onSave({ agentFastDecider: v })}
                  title="启用快决策模型"
                  desc="动作前对中风险操作做一次简短风险评估，动作后结合新截图判断是否达成预期；会增加少量模型调用，但可减少盲目重试和错误操作。"
                />
                <Switch
                  checked={settings.agentMcpEnabled}
                  onChange={(v) => onSave({ agentMcpEnabled: v })}
                  title="启用本地 MCP 服务"
                  desc="在 127.0.0.1:8766 提供 Streamable HTTP MCP（Bearer 令牌保存在数据目录 mcp.json），外部 Agent 可通过 lumina_sessions / lumina_run_task / lumina_task_status / lumina_observe / lumina_stop 操控已连接的会话。"
                />
              </div>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                权限规则
              </div>
              <label className="field">
                <span className="field-label">自定义 allow / ask / deny 规则（每行一条）</span>
                <textarea
                  className="input agent-rules-textarea"
                  rows={5}
                  value={agentPermissionRules}
                  onChange={(e) => {
                    setAgentPermissionRules(e.target.value);
                    setAgentSavedHint('');
                  }}
                  placeholder={'# 示例：\nallow ssh_exec(git *)\ndeny ssh_exec(rm -rf*)\nask sftp_write(*)'}
                  spellCheck={false}
                />
              </label>
              <div className="agent-settings-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    onSave({ agentPermissionRules });
                    setAgentSavedHint('权限规则已保存');
                    onNotify('Agent 权限规则已保存', 'success');
                  }}
                >
                  保存权限规则
                </button>
                {agentPermissionRules.trim().length > 0 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setAgentPermissionRules('');
                      onSave({ agentPermissionRules: '' });
                      setAgentSavedHint('权限规则已清空');
                      onNotify('Agent 权限规则已清空', 'info');
                    }}
                  >
                    清空规则
                  </button>
                )}
                {agentSavedHint && <span className="agent-saved-hint">{agentSavedHint}</span>}
              </div>
              <p className="settings-note">
                规则格式：<code>allow|ask|deny 工具名(参数通配符)</code>，例如 <code>allow ssh_exec(git *)</code> 免去 git 命令确认、<code>deny ssh_exec(rm -rf*)</code> 拦截递归删除、<code>ask gui_type(*)</code> 强制确认所有键盘输入；也支持 <code>allow *</code> 或 <code>deny sftp_write(*/etc/*)</code>。优先级为 deny &gt; ask &gt; allow，之后才按权限模式判断；高危操作始终由风险分类器硬性拦截，规则无法放行；计划模式期间仍只允许只读操作。
              </p>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                预算与超时
              </div>
              <div className="agent-settings-grid">
                <label className="field">
                  <span className="field-label">最大步数</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={2000}
                    value={settings.agentMaxSteps}
                    onChange={(e) => onSave({ agentMaxSteps: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">任务总超时（秒）</span>
                  <input
                    className="input"
                    type="number"
                    min={10}
                    max={1800}
                    value={settings.agentTimeoutSec}
                    onChange={(e) => onSave({ agentTimeoutSec: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">单步工具超时（秒）</span>
                  <input
                    className="input"
                    type="number"
                    min={3}
                    max={300}
                    value={settings.agentStepTimeoutSec}
                    onChange={(e) => onSave({ agentStepTimeoutSec: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">模型请求超时（秒）</span>
                  <input
                    className="input"
                    type="number"
                    min={5}
                    max={300}
                    value={settings.agentModelTimeoutSec}
                    onChange={(e) => onSave({ agentModelTimeoutSec: Number(e.target.value) })}
                  />
                </label>
              </div>
              <p className="settings-note">
                不设 Token 预算上限；任务仅受最大步数与超时约束。实际 Token 消耗仍会显示在 Agent 面板与导出日志中，供参考。
              </p>

              <div className="settings-section-title" style={{ marginTop: 20 }}>
                观察与定位
              </div>
              <div className="settings-switches">
                <Switch
                  checked={settings.agentEnableOcr}
                  onChange={(v) => onSave({ agentEnableOcr: v })}
                  title="启用本地 OCR 与元素定位"
                  desc="在 agent-rdp 引擎可用时优先使用 UI Automation 元素与本地 OCR 定位文本，视觉模型作为兜底。"
                />
                <Switch
                  checked={settings.agentEnableUia}
                  onChange={(v) => onSave({ agentEnableUia: v })}
                  title="启用 RDP UI Automation"
                  desc="Windows RDP 会话（agent-rdp 引擎）连接时注入临时自动化引导，使 Agent 可获取结构化界面元素；不会在远程留下常驻代理。"
                />
                <Switch
                  checked={settings.agentVision}
                  onChange={(v) => onSave({ agentVision: v })}
                  title="向模型发送截图画面"
                  desc="执行 GUI 任务时按需截取并压缩画面，动作后自动重新观察验证；关闭后仅使用结构化工具。"
                />
              </div>
              <div className="settings-tip-card">
                <strong>审计 · 凭据与边界</strong>
                <p>
                  每次任务、工具调用、人工确认与结果都会以 JSONL 记录在 <code>{appInfo?.dataDir || '数据目录'}{typeof window !== 'undefined' && appInfo?.platform === 'win32' ? '\\' : '/'}agent-audit.jsonl</code>，并对密码、Token、私钥等敏感信息脱敏。Agent 不会提权、不会自动安装远程代理，也不会把本地文件任意暴露给远程。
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
                    <em>将连接与设置整理为 JSON 备份（不含密码与口令）</em>
                  </span>
                </button>
                <button className="data-action-card" onClick={onImport}>
                  <span className="data-action-icon grad-ocean">
                    <Download size={17} />
                  </span>
                  <span>
                    <strong>导入配置</strong>
                    <em>从备份中轻轻合并连接，重复项会自动略过</em>
                  </span>
                </button>
              </div>
              <div className="data-row">
                <div>
                  <strong>清空连接历史</strong>
                  <span>拭去最近会话的足迹与时长，已保存的连接安然无恙。</span>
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
                      ? ' · 密码与私钥口令由系统密钥环加密守护，导出的配置不携带任何秘密。'
                      : ' · 建议启用 GNOME Keyring / KWallet 后重新保存凭据。'}
                  </span>
                </div>
              </div>

              <div className="about-grid">
                <div>
                  <span>Lumina</span>
                  <strong>v{appInfo?.version || '—'}</strong>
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
                  <span>支持协议</span>
                  <strong>VNC · RDP · SSH</strong>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="modal-foot">
        <span className="modal-foot-note">Lumina · 连接远方，优雅而至</span>
        <div className="modal-foot-spacer" />
        <button className="btn btn-primary" onClick={onClose}>
          完成
        </button>
      </div>
    </Modal>
  );
}
