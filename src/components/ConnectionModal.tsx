import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  Check,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  Shield,
  ShieldCheck,
  Star,
  Terminal,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { Connection, ConnectionAgentSafetyMode, ConnectionInput, ProbeResult, SecurityMode, Settings, ViewMode } from '../types';
import { Modal } from './Modal';
import { errorMessage, qualityPresetLabel } from '../lib/format';

interface ConnectionModalProps {
  editing: Connection | null;
  preset?: Connection | null;
  groups: string[];
  settings: Settings;
  initialHost?: string;
  onClose: () => void;
  onSave: (input: ConnectionInput) => Promise<void>;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

interface FormState {
  name: string;
  host: string;
  port: string;
  username: string;
  group: string;
  tags: string;
  favorite: boolean;
  notes: string;
  viewOnly: boolean;
  shared: boolean;
  scaleMode: ViewMode;
  zoom: number;
  qualityLevel: number;
  compressionLevel: number;
  password: string;
  clearPassword: boolean;
  protocol: 'vnc' | 'rdp' | 'ssh';
  termAuthMode: 'key' | 'password';
  termKeyPath: string;
  termKeyPassphrase: string;
  termFontSize: number;
  termScrollback: number;
  termTerm: string;
  jumpEnabled: boolean;
  jumpHost: string;
  jumpPort: string;
  jumpUser: string;
  jumpAuthMode: 'key' | 'password';
  jumpKeyPath: string;
  jumpPassword: string;
  jumpKeyPassphrase: string;
  rdpDomain: string;
  rdpSecurity: 'any' | 'nla' | 'nla-ext' | 'tls' | 'rdp';
  rdpIgnoreCert: boolean;
  sshEnabled: boolean;
  sshHost: string;
  sshPort: string;
  sshUser: string;
  sshKeyPath: string;
  sshAuthMode: 'key' | 'password';
  sshPassword: string;
  monitorEnabled: boolean;
  monitorHost: string;
  monitorPort: string;
  monitorUser: string;
  monitorKeyPath: string;
  monitorAuthMode: 'key' | 'password';
  monitorPassword: string;
  securityMode: SecurityMode;
  caCertPath: string;
  agentSafetyMode: ConnectionAgentSafetyMode;
}

function buildInitial(
  editing: Connection | null,
  settings: Settings,
  initialHost?: string,
  preset?: Connection | null
): FormState {
  const source = editing || preset;
  if (source) {
    const editing = source;
    return {
      name: editing.name,
      host: editing.host,
      port: String(editing.port),
      username: editing.username || '',
      group: editing.group === '未分组' ? '' : editing.group,
      tags: editing.tags.join(', '),
      favorite: editing.favorite,
      notes: editing.notes || '',
      viewOnly: editing.viewOnly,
      shared: editing.shared,
      scaleMode: editing.scaleMode === 'custom' ? 'actual' : editing.scaleMode,
      zoom: editing.zoom || 100,
      qualityLevel: editing.qualityLevel,
      compressionLevel: editing.compressionLevel,
      password: '',
      clearPassword: false,
      protocol: editing.protocol === 'rdp' ? 'rdp' : editing.protocol === 'ssh' ? 'ssh' : 'vnc',
      termAuthMode: editing.terminal?.authMode === 'key' ? 'key' : 'password',
      termKeyPath: editing.terminal?.keyPath || '',
      termKeyPassphrase: '',
      termFontSize: editing.terminal?.fontSize || 14,
      termScrollback: editing.terminal?.scrollback || 5000,
      termTerm: editing.terminal?.term || 'xterm-256color',
      jumpEnabled: Boolean(editing.terminal?.jump?.enabled),
      jumpHost: editing.terminal?.jump?.host || '',
      jumpPort: String(editing.terminal?.jump?.port || 22),
      jumpUser: editing.terminal?.jump?.user || '',
      jumpAuthMode: editing.terminal?.jump?.authMode === 'key' ? 'key' : 'password',
      jumpKeyPath: editing.terminal?.jump?.keyPath || '',
      jumpPassword: '',
      jumpKeyPassphrase: '',
      rdpDomain: editing.rdp?.domain || '',
      rdpSecurity: editing.rdp?.security || 'any',
      rdpIgnoreCert: editing.rdp?.ignoreCert !== false,
      sshEnabled: editing.ssh.enabled,
      sshHost: editing.ssh.host || '',
      sshPort: String(editing.ssh.port || 22),
      sshUser: editing.ssh.user || '',
      sshKeyPath: editing.ssh.keyPath || '',
      sshAuthMode: editing.ssh.authMode === 'password' ? 'password' : 'key',
      sshPassword: '',
      monitorEnabled: Boolean(editing.monitor?.enabled),
      monitorHost: editing.monitor?.host || '',
      monitorPort: String(editing.monitor?.port || 22),
      monitorUser: editing.monitor?.user || '',
      monitorKeyPath: editing.monitor?.keyPath || '',
      monitorAuthMode: editing.monitor?.authMode === 'password' ? 'password' : 'key',
      monitorPassword: '',
      securityMode: editing.securityMode === 'x509plain' ? 'x509plain' : 'auto',
      caCertPath: editing.caCertPath || '',
      agentSafetyMode: editing.agentSafetyMode || 'inherit',
    };
  }
  return {
    name: '',
    host: initialHost || '',
    port: '5900',
    username: '',
    group: '',
    tags: '',
    favorite: false,
    notes: '',
    viewOnly: settings.defaultViewOnly,
    shared: settings.defaultShared,
    scaleMode: settings.defaultViewMode === 'custom' ? 'fit' : settings.defaultViewMode,
    zoom: settings.defaultZoom || 100,
    qualityLevel: settings.defaultQuality,
    compressionLevel: settings.defaultCompression,
    password: '',
    clearPassword: false,
    protocol: 'vnc',
    termAuthMode: 'password',
    termKeyPath: '',
    termKeyPassphrase: '',
    termFontSize: 14,
    termScrollback: 5000,
    termTerm: 'xterm-256color',
    jumpEnabled: false,
    jumpHost: '',
    jumpPort: '22',
    jumpUser: '',
    jumpAuthMode: 'password',
    jumpKeyPath: '',
    jumpPassword: '',
    jumpKeyPassphrase: '',
    rdpDomain: '',
    rdpSecurity: 'any',
    rdpIgnoreCert: true,
    sshEnabled: false,
    sshHost: '',
    sshPort: '22',
    sshUser: '',
    sshKeyPath: '',
    sshAuthMode: 'key',
    sshPassword: '',
    monitorEnabled: false,
    monitorHost: '',
    monitorPort: '22',
    monitorUser: '',
    monitorKeyPath: '',
    monitorAuthMode: 'key',
    monitorPassword: '',
    securityMode: 'auto',
    caCertPath: '',
    agentSafetyMode: 'inherit',
  };
}

export function ConnectionModal({
  editing,
  preset = null,
  groups,
  settings,
  initialHost,
  onClose,
  onSave,
  onNotify,
}: ConnectionModalProps) {
  const [form, setForm] = useState<FormState>(() => buildInitial(editing, settings, initialHost, preset));
  const [showPassword, setShowPassword] = useState(false);
  const [showSshPassword, setShowSshPassword] = useState(false);
  const [showMonitorPassword, setShowMonitorPassword] = useState(false);
  const [showTermPassphrase, setShowTermPassphrase] = useState(false);
  const [showJumpPassword, setShowJumpPassword] = useState(false);
  const [showJumpPassphrase, setShowJumpPassphrase] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeError, setProbeError] = useState('');

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (error) setError('');
  };

  const applyTemplate = (template: 'vnc' | 'rdp' | 'ssh' | 'ssh-jump') => {
    setForm((prev) => ({
      ...prev,
      protocol: template === 'rdp' ? 'rdp' : template === 'ssh' || template === 'ssh-jump' ? 'ssh' : 'vnc',
      port: template === 'rdp' ? '3389' : template === 'ssh' || template === 'ssh-jump' ? '22' : '5900',
      rdpSecurity: 'any',
      rdpIgnoreCert: true,
      termAuthMode: 'password',
      termFontSize: 14,
      termScrollback: 5000,
      termTerm: 'xterm-256color',
      jumpEnabled: template === 'ssh-jump',
      jumpPort: '22',
      jumpAuthMode: 'password',
      jumpHost: template === 'ssh-jump' ? prev.jumpHost : '',
      jumpUser: template === 'ssh-jump' ? prev.jumpUser : '',
      sshEnabled: false,
      monitorEnabled: false,
    }));
    setProbe(null);
    setProbeError('');
    if (error) setError('');
  };

  const chooseProtocol = (protocol: 'vnc' | 'rdp' | 'ssh') => {
    setForm((prev) => ({
      ...prev,
      protocol,
      port:
        protocol === 'rdp' && (prev.port === '5900' || prev.port === '22' || !prev.port)
          ? '3389'
          : protocol === 'ssh' && (prev.port === '5900' || prev.port === '3389' || !prev.port)
            ? '22'
            : protocol === 'vnc' && (prev.port === '3389' || prev.port === '22')
              ? '5900'
              : prev.port,
    }));
    setProbe(null);
    setProbeError('');
    if (error) setError('');
  };

  useEffect(() => {
    setProbe(null);
    setProbeError('');
  }, [form.host, form.port, form.securityMode, form.caCertPath]);

  const qualityLabel = useMemo(
    () => qualityPresetLabel(form.qualityLevel, form.compressionLevel),
    [form.qualityLevel, form.compressionLevel]
  );

  const validate = (): string => {
    if (!form.host.trim()) return '请填写主机地址';
    const port = Number(form.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '端口必须在 1–65535 之间';
    if (form.protocol === 'rdp') {
      if (!form.username.trim()) return 'RDP 连接需要填写 Windows 用户名';
      return '';
    }
    if (form.protocol === 'ssh') {
      if (!form.username.trim()) return 'SSH 连接需要填写用户名';
      if (form.termAuthMode === 'password') {
        const hasSaved = Boolean(editing?.hasPassword && editing?.terminal?.authMode === 'password');
        if (!form.password && !hasSaved) return 'SSH 密码认证必须填写登录密码';
      }
      if (form.jumpEnabled) {
        if (!form.jumpHost.trim()) return '启用跳板机时必须填写跳板机主机';
        if (!form.jumpUser.trim()) return '启用跳板机时必须填写跳板机用户名';
        const jp = Number(form.jumpPort);
        if (!Number.isInteger(jp) || jp < 1 || jp > 65535) return '跳板机端口必须在 1–65535 之间';
        if (form.jumpAuthMode === 'password') {
          const hasSavedJump = Boolean(editing?.terminal?.jump?.hasPassword && editing?.terminal?.jump?.authMode === 'password');
          if (!form.jumpPassword && !hasSavedJump) return '密码认证的跳板机必须填写跳板机密码';
        }
      }
      return '';
    }
    if (form.sshEnabled) {
      if (!form.sshHost.trim()) return '启用 SSH 隧道时必须填写网关主机';
      if (!form.sshUser.trim()) return '启用 SSH 隧道时必须填写 SSH 用户名';
      const sp = Number(form.sshPort);
      if (!Number.isInteger(sp) || sp < 1 || sp > 65535) return 'SSH 端口必须在 1–65535 之间';
      if (form.sshAuthMode === 'password') {
        const hasSaved = Boolean(editing?.ssh?.hasPassword && editing.ssh.authMode === 'password');
        if (!form.sshPassword && !hasSaved) return '密码认证的 SSH 隧道必须填写 SSH 密码';
      }
    }
    if (form.monitorEnabled) {
      const hasCustom = Boolean(form.monitorHost.trim() || form.monitorUser.trim());
      const reuseSsh = form.sshEnabled && !hasCustom;
      if (!reuseSsh) {
        if (!form.monitorHost.trim()) return '启用远程资源监控时必须填写 SSH 主机';
        if (!form.monitorUser.trim()) return '启用远程资源监控时必须填写 SSH 用户名';
        const mp = Number(form.monitorPort);
        if (!Number.isInteger(mp) || mp < 1 || mp > 65535) return '监控 SSH 端口必须在 1–65535 之间';
        if (form.monitorAuthMode === 'password') {
          const hasSaved = Boolean(editing?.monitor?.hasPassword && editing.monitor.authMode === 'password');
          if (!form.monitorPassword && !hasSaved) return '资源监控使用密码认证时必须填写 SSH 密码';
        }
      }
    }
    if (form.securityMode === 'x509plain') {
      if (!form.username.trim()) return 'X509Plain 模式需要填写用户名';
      if (!form.caCertPath.trim()) return 'X509Plain 模式需要填写 CA 证书文件的完整路径';
    }
    return '';
  };

  const runTest = async () => {
    const basicError = validate();
    if (basicError) {
      setProbeError(basicError);
      setProbe(null);
      return;
    }
    if (form.protocol === 'rdp') {
      setProbe(null);
      setProbeError('RDP 连接将在保存后由内置 FreeRDP 引擎建立，点击“连接”即可验证登录。');
      return;
    }
    if (form.protocol === 'ssh') {
      setProbe(null);
      setProbeError('SSH 终端将在保存后建立连接并校验主机指纹，点击“连接”即可验证登录。');
      return;
    }
    if (form.sshEnabled) {
      setProbe(null);
      setProbeError('已启用 SSH 隧道：保存后点击“连接”会自动通过隧道验证并建立会话；该按钮仅用于直连模式探测。');
      return;
    }
    setTesting(true);
    setProbeError('');
    setProbe(null);
    try {
      const result = await window.lumina.diagnostics.probe({
        host: form.host.trim(),
        port: Number(form.port),
        securityMode: form.securityMode,
        caCertPath: form.caCertPath.trim(),
      });
      setProbe(result);
    } catch (err) {
      setProbeError(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const input: ConnectionInput = {
        id: editing?.id,
        name: form.name.trim() || form.host.trim(),
        host: form.host.trim(),
        port: Number(form.port),
        username: form.username.trim(),
        group: form.group.trim() || '未分组',
        tags: form.tags
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
        favorite: form.favorite,
        notes: form.notes.trim(),
        color: editing?.color || '',
        viewOnly: form.viewOnly,
        shared: form.shared,
        scaleMode: form.scaleMode,
        zoom: form.zoom,
        qualityLevel: form.qualityLevel,
        compressionLevel: form.compressionLevel,
        protocol: form.protocol,
        rdp: {
          domain: form.rdpDomain.trim(),
          security: form.rdpSecurity,
          ignoreCert: form.rdpIgnoreCert,
        },
        terminal: {
          authMode: form.termAuthMode,
          keyPath: form.termAuthMode === 'key' ? form.termKeyPath.trim() : '',
          keyPassphrase: form.termAuthMode === 'key' && form.termKeyPassphrase ? form.termKeyPassphrase : undefined,
          fontSize: form.termFontSize,
          scrollback: form.termScrollback,
          term: form.termTerm.trim() || 'xterm-256color',
          jump: {
            enabled: form.jumpEnabled,
            host: form.jumpHost.trim(),
            port: Number(form.jumpPort) || 22,
            user: form.jumpUser.trim(),
            authMode: form.jumpAuthMode,
            keyPath: form.jumpAuthMode === 'key' ? form.jumpKeyPath.trim() : '',
            password: form.jumpAuthMode === 'password' && form.jumpPassword ? form.jumpPassword : undefined,
            keyPassphrase: form.jumpAuthMode === 'key' && form.jumpKeyPassphrase ? form.jumpKeyPassphrase : undefined,
          },
        },
        ssh:
          form.protocol !== 'vnc'
            ? { enabled: false, host: '', port: 22, user: '', keyPath: '', authMode: 'key' }
            : {
                enabled: form.sshEnabled,
                host: form.sshHost.trim(),
                port: Number(form.sshPort) || 22,
                user: form.sshUser.trim(),
                keyPath: form.sshAuthMode === 'key' ? form.sshKeyPath.trim() : '',
                authMode: form.sshAuthMode,
                password: form.sshAuthMode === 'password' && form.sshPassword ? form.sshPassword : undefined,
              },
        monitor:
          form.protocol !== 'vnc'
            ? { enabled: false, host: '', port: 22, user: '', keyPath: '', authMode: 'key' }
            : {
                enabled: form.monitorEnabled,
                host: form.monitorHost.trim(),
                port: Number(form.monitorPort) || 22,
                user: form.monitorUser.trim(),
                keyPath: form.monitorAuthMode === 'key' ? form.monitorKeyPath.trim() : '',
                authMode: form.monitorAuthMode,
                password: form.monitorAuthMode === 'password' && form.monitorPassword ? form.monitorPassword : undefined,
              },
        securityMode: form.protocol === 'vnc' ? form.securityMode : 'auto',
        caCertPath: form.protocol === 'vnc' && form.securityMode === 'x509plain' ? form.caCertPath.trim() : '',
        agentSafetyMode: form.agentSafetyMode,
        password: form.clearPassword ? undefined : form.password || undefined,
        clearPassword: form.clearPassword || undefined,
      };
      await onSave(input);
      onNotify(editing ? '连接已更新' : '连接已保存', 'success');
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} width={760} className="connection-modal">
      <form onSubmit={submit}>
        <div className="modal-head">
          <div className="modal-head-icon grad-aurora">
            <Monitor size={20} />
          </div>
          <div className="modal-head-copy">
            <h2 id="connection-modal-title">{editing ? '编辑连接' : '新建连接'}</h2>
            <p>{editing ? '细调连接参数与偏好，保存后即刻生效。' : '为远方的主机留一处位置——VNC、RDP 或 SSH，皆可一键抵达。'}</p>
          </div>
          <button
            type="button"
            className={`icon-btn modal-fav ${form.favorite ? 'starred' : ''}`}
            onClick={() => set('favorite', !form.favorite)}
            data-tooltip={form.favorite ? '取消收藏' : '收藏连接'}
          >
            <Star size={17} fill={form.favorite ? 'currentColor' : 'none'} />
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <section className="form-section">
            <div className="form-section-title">基本信息</div>
            <div className="form-grid">
              <div className="field form-span-2">
                <span className="field-label">连接模板</span>
                <div className="segmented template-switch">
                  {(
                    [
                      ['vnc', 'VNC 标准'],
                      ['rdp', 'RDP Windows'],
                      ['ssh', 'SSH 终端'],
                      ['ssh-jump', 'SSH 跳板机'],
                    ] as [FormState['protocol'] | 'ssh-jump', string][]
                  ).map(([template, label]) => (
                    <button
                      key={template}
                      type="button"
                      onClick={() => applyTemplate(template as 'vnc' | 'rdp' | 'ssh' | 'ssh-jump')}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field form-span-2">
                <span className="field-label">远程协议</span>
                <div className="segmented protocol-switch">
                  <button
                    type="button"
                    className={form.protocol === 'vnc' ? 'active' : ''}
                    onClick={() => chooseProtocol('vnc')}
                  >
                    VNC
                  </button>
                  <button
                    type="button"
                    className={form.protocol === 'rdp' ? 'active' : ''}
                    onClick={() => chooseProtocol('rdp')}
                  >
                    RDP（Windows 远程桌面）
                  </button>
                  <button
                    type="button"
                    className={form.protocol === 'ssh' ? 'active' : ''}
                    onClick={() => chooseProtocol('ssh')}
                  >
                    SSH（终端）
                  </button>
                </div>
              </div>
              <label className="field">
                <span className="field-label">连接名称</span>
                <input
                  className="input"
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  placeholder="例如：生产环境 · 应用服务器"
                  maxLength={120}
                  autoFocus
                />
              </label>
              <label className="field">
                <span className="field-label">分组</span>
                <input
                  className="input"
                  value={form.group}
                  onChange={(e) => set('group', e.target.value)}
                  placeholder="未分组"
                  list="lumina-groups"
                  maxLength={60}
                />
                <datalist id="lumina-groups">
                  {groups.map((group) => (
                    <option key={group} value={group} />
                  ))}
                </datalist>
              </label>
              <label className="field field-host">
                <span className="field-label">主机地址</span>
                <input
                  className="input mono"
                  value={form.host}
                  onChange={(e) => set('host', e.target.value)}
                  placeholder={
                    form.protocol === 'rdp'
                      ? '192.168.1.50 或 windows.example.com'
                      : form.protocol === 'ssh'
                        ? '192.168.1.30 或 server.example.com'
                        : '192.168.1.20 或 vnc.example.com'
                  }
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
              <label className="field field-port">
                <span className="field-label">端口</span>
                <input
                  className="input mono"
                  value={form.port}
                  onChange={(e) => set('port', e.target.value.replace(/[^\d]/g, ''))}
                  placeholder={form.protocol === 'rdp' ? '3389' : form.protocol === 'ssh' ? '22' : '5900'}
                  inputMode="numeric"
                  maxLength={5}
                />
              </label>
              <label className="field form-span-2">
                <span className="field-label">标签</span>
                <input
                  className="input"
                  value={form.tags}
                  onChange={(e) => set('tags', e.target.value)}
                  placeholder="用逗号分隔，例如：Linux, 生产, 团队共享"
                />
              </label>
              <label className="field form-span-2">
                <span className="field-label">备注</span>
                <textarea
                  className="textarea"
                  value={form.notes}
                  onChange={(e) => set('notes', e.target.value)}
                  placeholder="记下用途、维护窗口，或任何想留下的话（可选）"
                  rows={2}
                  maxLength={2000}
                />
              </label>
            </div>
          </section>

          <section className="form-section">
            <div className="form-section-title">
              身份验证与安全
              <span className="form-section-badge">
                <ShieldCheck size={12} /> 凭据本地加密保存
              </span>
            </div>
            <div className="form-grid">
              <label className="field">
                <span className="field-label">{form.protocol === 'rdp' ? 'Windows 用户名' : form.protocol === 'ssh' ? 'SSH 用户名' : '用户名'}</span>
                <div className="input-wrap">
                  <KeyRound size={14} />
                  <input
                    className="input"
                    value={form.username}
                    onChange={(e) => set('username', e.target.value)}
                    placeholder={
                      form.protocol === 'rdp'
                        ? 'Windows 登录用户名（例如 Administrator）'
                        : form.protocol === 'ssh'
                          ? 'SSH 登录用户名（例如 root 或 ubuntu）'
                          : 'VNC 密码认证可留空'
                    }
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </label>
              <label className="field">
                <span className="field-label">{form.protocol === 'rdp' ? 'Windows 密码' : form.protocol === 'ssh' ? 'SSH 密码' : '密码'}</span>
                <div className="input-wrap">
                  <Lock size={14} />
                  <input
                    className="input has-suffix"
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => set('password', e.target.value)}
                    placeholder={
                      editing?.hasPassword
                        ? '已保存（留空则保持不变）'
                        : form.protocol === 'rdp'
                          ? 'Windows 登录密码'
                          : form.protocol === 'ssh'
                            ? form.termAuthMode === 'password'
                              ? 'SSH 登录密码'
                              : '密钥认证时可留空'
                            : form.securityMode === 'x509plain'
                              ? 'X509Plain 登录密码'
                              : 'VNC 认证密码（可留空，连接时输入）'
                    }
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={form.clearPassword}
                  />
                  <button
                    type="button"
                    className="icon-btn input-suffix-btn"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  >
                    {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </label>
              <div className="field form-span-2 password-options">
                <span className="field-hint">
                  密码不会以明文落盘；若系统密钥环暂不可用，将退守本地基础保护。可在「设置 → 数据与安全」查看状态。
                </span>
                {editing?.hasPassword && (
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={form.clearPassword}
                      onChange={(e) => set('clearPassword', e.target.checked)}
                    />
                    清除已保存的密码
                  </label>
                )}
              </div>

              {form.protocol === 'vnc' && (
              <div className="field form-span-2">
                <span className="field-label">安全模式</span>
                <div className="security-choice">
                  <button
                    type="button"
                    className={`security-option ${form.securityMode === 'auto' ? 'active' : ''}`}
                    onClick={() => set('securityMode', 'auto')}
                  >
                    <span className="security-option-icon">
                      <Globe size={16} />
                    </span>
                    <span>
                      <strong>自动协商</strong>
                      <em>适用于绝大多数 VNC 服务器（None、VncAuth、VeNCrypt Plain 等）</em>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`security-option ${form.securityMode === 'x509plain' ? 'active' : ''}`}
                    onClick={() => set('securityMode', 'x509plain')}
                  >
                    <span className="security-option-icon">
                      <ShieldCheck size={16} />
                    </span>
                    <span>
                      <strong>X509Plain</strong>
                      <em>TLS 加密 + 用户名密码认证，例如 TigerVNC 的 X509Plain</em>
                    </span>
                  </button>
                </div>
                {form.securityMode === 'x509plain' && (
                  <div className="x509-fields">
                    <label className="field">
                      <span className="field-label">CA 证书文件（PEM）</span>
                      <input
                        className="input mono"
                        value={form.caCertPath}
                        onChange={(e) => set('caCertPath', e.target.value)}
                        placeholder="/home/user/.vnc/x509_ca.pem"
                        spellCheck={false}
                      />
                    </label>
                    <p className="field-hint">
                      与 TigerVNC 的 <code>-X509CA</code> 行为一致：验证服务器证书是否由该 CA 签发，不校验主机名。TLS 在主进程本地代理中完成。
                    </p>
                  </div>
                )}
              </div>
              )}
            </div>
          </section>

          {form.protocol === 'rdp' && (
            <section className="form-section">
              <div className="form-section-title">
                RDP 选项
                <span className="form-section-badge">Windows 远程桌面</span>
              </div>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">域（可选）</span>
                  <input
                    className="input mono"
                    value={form.rdpDomain}
                    onChange={(e) => set('rdpDomain', e.target.value)}
                    placeholder="WORKGROUP 或留空"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span className="field-label">安全模式</span>
                  <select
                    className="select"
                    value={form.rdpSecurity}
                    onChange={(e) => set('rdpSecurity', e.target.value as FormState['rdpSecurity'])}
                  >
                    <option value="any">自动协商（推荐）</option>
                    <option value="nla">NLA（Network Level Authentication）</option>
                    <option value="tls">TLS</option>
                    <option value="rdp">RDP 安全层</option>
                  </select>
                </label>
                <div className="field form-span-2">
                  <div className="switch-row" style={{ paddingTop: 0 }}>
                    <div className="switch-copy">
                      <div className="switch-title">忽略证书校验</div>
                      <div className="switch-desc">Windows 默认使用自签证书，开启后可正常连接 Windows 远程桌面。</div>
                    </div>
                    <button
                      type="button"
                      className={`switch ${form.rdpIgnoreCert ? 'on' : ''}`}
                      onClick={() => set('rdpIgnoreCert', !form.rdpIgnoreCert)}
                      aria-pressed={form.rdpIgnoreCert}
                      aria-label="忽略证书校验"
                    />
                  </div>
                </div>
                <p className="field-hint form-span-2">
                  RDP 画面由内置引擎在本地悄然渲染，支持 Windows 7/10/11/Server 的 NLA 与 TLS 登录。
                </p>
              </div>
            </section>
          )}

          {form.protocol === 'ssh' && (
            <section className="form-section">
              <div className="form-section-title">
                SSH 终端选项
                <span className="form-section-badge">
                  <Terminal size={12} /> 交互式终端
                </span>
              </div>
              <div className="form-grid">
                <div className="field">
                  <span className="field-label">SSH 认证方式</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={form.termAuthMode === 'password' ? 'active' : ''}
                      onClick={() => set('termAuthMode', 'password')}
                    >
                      账号密码
                    </button>
                    <button
                      type="button"
                      className={form.termAuthMode === 'key' ? 'active' : ''}
                      onClick={() => set('termAuthMode', 'key')}
                    >
                      私钥 / ssh-agent
                    </button>
                  </div>
                </div>
                {form.termAuthMode === 'key' ? (
                  <>
                    <label className="field">
                      <span className="field-label">私钥路径（可选）</span>
                      <input
                        className="input mono"
                        value={form.termKeyPath}
                        onChange={(e) => set('termKeyPath', e.target.value)}
                        placeholder="~/.ssh/id_ed25519 或留空使用 ssh-agent"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">私钥口令（可选）</span>
                      <div className="input-wrap">
                        <Lock size={14} />
                        <input
                          className="input has-suffix"
                          type={showTermPassphrase ? 'text' : 'password'}
                          value={form.termKeyPassphrase}
                          onChange={(e) => set('termKeyPassphrase', e.target.value)}
                          placeholder={
                            editing?.terminal?.hasKeyPassphrase
                              ? '已保存（留空则保持不变）'
                              : '私钥设置了口令时填写'
                          }
                          autoComplete="new-password"
                          spellCheck={false}
                        />
                        <button
                          type="button"
                          className="icon-btn input-suffix-btn"
                          onClick={() => setShowTermPassphrase((v) => !v)}
                          aria-label={showTermPassphrase ? '隐藏私钥口令' : '显示私钥口令'}
                        >
                          {showTermPassphrase ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </label>
                  </>
                ) : (
                  <p className="field-hint form-span-2">
                    使用上方填写的 SSH 密码登录；密码与私钥口令都会加密保存在本地。
                  </p>
                )}
                <label className="field">
                  <span className="field-label">终端字号</span>
                  <input
                    className="input mono"
                    type="number"
                    min={8}
                    max={32}
                    value={form.termFontSize}
                    onChange={(e) => set('termFontSize', Math.min(32, Math.max(8, Number(e.target.value) || 14)))}
                  />
                </label>
                <label className="field">
                  <span className="field-label">滚动缓冲行数</span>
                  <input
                    className="input mono"
                    type="number"
                    min={100}
                    max={50000}
                    step={100}
                    value={form.termScrollback}
                    onChange={(e) => set('termScrollback', Math.min(50000, Math.max(100, Number(e.target.value) || 5000)))}
                  />
                </label>
                <label className="field">
                  <span className="field-label">TERM 类型</span>
                  <input
                    className="input mono"
                    value={form.termTerm}
                    onChange={(e) => set('termTerm', e.target.value)}
                    placeholder="xterm-256color"
                    spellCheck={false}
                  />
                </label>
                <div className="field form-span-2">
                  <div className="switch-row" style={{ paddingTop: 0 }}>
                    <div className="switch-copy">
                      <div className="switch-title">通过跳板机连接（ProxyJump）</div>
                      <div className="switch-desc">先登录跳板机，再通过 SSH 端口转发连接目标主机；SFTP 与资源监控同样复用该跳板机。</div>
                    </div>
                    <button
                      type="button"
                      className={`switch ${form.jumpEnabled ? 'on' : ''}`}
                      onClick={() => set('jumpEnabled', !form.jumpEnabled)}
                      aria-pressed={form.jumpEnabled}
                      aria-label="启用跳板机"
                    />
                  </div>
                </div>
                {form.jumpEnabled && (
                  <div className="form-grid form-span-2 form-grid-ssh jump-grid">
                    <label className="field">
                      <span className="field-label">跳板机主机</span>
                      <input
                        className="input mono"
                        value={form.jumpHost}
                        onChange={(e) => set('jumpHost', e.target.value)}
                        placeholder="bastion.example.com"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">跳板机端口</span>
                      <input
                        className="input mono"
                        value={form.jumpPort}
                        onChange={(e) => set('jumpPort', e.target.value.replace(/[^\d]/g, ''))}
                        placeholder="22"
                        inputMode="numeric"
                        maxLength={5}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">跳板机用户名</span>
                      <input
                        className="input mono"
                        value={form.jumpUser}
                        onChange={(e) => set('jumpUser', e.target.value)}
                        placeholder="jumpuser"
                        spellCheck={false}
                      />
                    </label>
                    <div className="field">
                      <span className="field-label">跳板机认证方式</span>
                      <div className="segmented">
                        <button
                          type="button"
                          className={form.jumpAuthMode === 'password' ? 'active' : ''}
                          onClick={() => set('jumpAuthMode', 'password')}
                        >
                          账号密码
                        </button>
                        <button
                          type="button"
                          className={form.jumpAuthMode === 'key' ? 'active' : ''}
                          onClick={() => set('jumpAuthMode', 'key')}
                        >
                          私钥
                        </button>
                      </div>
                    </div>
                    {form.jumpAuthMode === 'password' ? (
                      <label className="field form-span-2">
                        <span className="field-label">跳板机密码</span>
                        <div className="input-wrap">
                          <Lock size={14} />
                          <input
                            className="input has-suffix"
                            type={showJumpPassword ? 'text' : 'password'}
                            value={form.jumpPassword}
                            onChange={(e) => set('jumpPassword', e.target.value)}
                            placeholder={
                              editing?.terminal?.jump?.hasPassword && editing.terminal.jump.authMode === 'password'
                                ? '已保存（留空则保持不变）'
                                : '跳板机登录密码'
                            }
                            autoComplete="new-password"
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            className="icon-btn input-suffix-btn"
                            onClick={() => setShowJumpPassword((v) => !v)}
                            aria-label={showJumpPassword ? '隐藏跳板机密码' : '显示跳板机密码'}
                          >
                            {showJumpPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                          </button>
                        </div>
                      </label>
                    ) : (
                      <>
                        <label className="field">
                          <span className="field-label">跳板机私钥路径</span>
                          <input
                            className="input mono"
                            value={form.jumpKeyPath}
                            onChange={(e) => set('jumpKeyPath', e.target.value)}
                            placeholder="~/.ssh/id_ed25519 或留空使用 ssh-agent"
                            spellCheck={false}
                          />
                        </label>
                        <label className="field">
                          <span className="field-label">跳板机私钥口令（可选）</span>
                          <div className="input-wrap">
                            <Lock size={14} />
                            <input
                              className="input has-suffix"
                              type={showJumpPassphrase ? 'text' : 'password'}
                              value={form.jumpKeyPassphrase}
                              onChange={(e) => set('jumpKeyPassphrase', e.target.value)}
                              placeholder={
                                editing?.terminal?.jump?.hasKeyPassphrase && editing.terminal.jump.authMode === 'key'
                                  ? '已保存（留空则保持不变）'
                                  : '私钥口令，无则留空'
                              }
                              autoComplete="new-password"
                              spellCheck={false}
                            />
                            <button
                              type="button"
                              className="icon-btn input-suffix-btn"
                              onClick={() => setShowJumpPassphrase((v) => !v)}
                              aria-label={showJumpPassphrase ? '隐藏跳板机私钥口令' : '显示跳板机私钥口令'}
                            >
                              {showJumpPassphrase ? <EyeOff size={15} /> : <Eye size={15} />}
                            </button>
                          </div>
                        </label>
                      </>
                    )}
                  </div>
                )}
                <p className="field-hint form-span-2">
                  SSH 会话建立后，同一份凭据会自然延伸至左侧 SFTP 与右侧资源监控；初次相遇，请确认主机指纹。
                </p>
              </div>
            </section>
          )}

          <section className="form-section">
            <div className="form-section-title">会话选项</div>
            <div className="form-grid">
              {form.protocol !== 'ssh' && (
              <div className="field">
                <span className="field-label">默认画面适配</span>
                <div className="segmented">
                  {(
                    [
                      ['fit', '适应窗口'],
                      ['actual', '原始比例'],
                      ['remote', '远程自适应'],
                    ] as [ViewMode, string][]
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={form.scaleMode === mode ? 'active' : ''}
                      onClick={() => set('scaleMode', mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              )}
              <div className="field form-span-2">
                <span className="field-label">
                  Agent 安全模式
                  <span className="field-inline-value">仅覆盖此连接的远程会话 Agent</span>
                </span>
                <div className="segmented agent-safety-segmented">
                  {(
                    [
                      ['inherit', '跟随全局'],
                      ['always', '始终询问'],
                      ['necessary', '必要时询问'],
                      ['full', '完全自动'],
                    ] as [ConnectionAgentSafetyMode, string][]
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={form.agentSafetyMode === mode ? 'active' : ''}
                      onClick={() => set('agentSafetyMode', mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="field-hint">
                  始终询问：所有改变远程状态的动作都需要确认；必要时询问：低风险界面操作自动执行，命令与文件操作按需确认；完全自动：非高危动作自动执行。高危操作始终拦截。
                </p>
              </div>
              {form.protocol === 'vnc' && (
              <div className="field">
                <span className="field-label">
                  画质与压缩 <span className="field-inline-value">{qualityLabel}</span>
                </span>
                <div className="slider-pair">
                  <label className="slider-row">
                    <span>画质</span>
                    <input
                      type="range"
                      min={0}
                      max={9}
                      value={form.qualityLevel}
                      onChange={(e) => set('qualityLevel', Number(e.target.value))}
                    />
                    <b>{form.qualityLevel}</b>
                  </label>
                  <label className="slider-row">
                    <span>压缩</span>
                    <input
                      type="range"
                      min={0}
                      max={9}
                      value={form.compressionLevel}
                      onChange={(e) => set('compressionLevel', Number(e.target.value))}
                    />
                    <b>{form.compressionLevel}</b>
                  </label>
                </div>
              </div>
              )}
              <div className="form-span-2">
                <div className="switch-row">
                  <div className="switch-copy">
                    <div className="switch-title">共享会话</div>
                    <div className="switch-desc">允许多个客户端同时查看，不会把已有用户踢下线。</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${form.shared ? 'on' : ''}`}
                    onClick={() => set('shared', !form.shared)}
                    aria-pressed={form.shared}
                    aria-label="共享会话"
                  />
                </div>
                <div className="switch-row">
                  <div className="switch-copy">
                    <div className="switch-title">仅查看模式</div>
                    <div className="switch-desc">禁用键盘与鼠标输入，适合演示、监看或只读排障。</div>
                  </div>
                  <button
                    type="button"
                    className={`switch ${form.viewOnly ? 'on' : ''}`}
                    onClick={() => set('viewOnly', !form.viewOnly)}
                    aria-pressed={form.viewOnly}
                    aria-label="仅查看模式"
                  />
                </div>
              </div>
            </div>
          </section>

          {form.protocol === 'vnc' && (
            <>
          <section className="form-section">
            <div className="form-section-title">
              SSH 隧道
              <span className="form-section-badge">
                <Terminal size={12} /> 可选
              </span>
            </div>
            <div className="switch-row" style={{ paddingTop: 0 }}>
              <div className="switch-copy">
                <div className="switch-title">通过 SSH 网关转发 VNC 流量</div>
                <div className="switch-desc">
                  本机通过 <code>ssh -L</code> 建立加密隧道，再连接远程 VNC 服务；使用 OpenSSH 密钥或 ssh-agent 认证。
                </div>
              </div>
              <button
                type="button"
                className={`switch ${form.sshEnabled ? 'on' : ''}`}
                onClick={() => set('sshEnabled', !form.sshEnabled)}
                aria-pressed={form.sshEnabled}
                aria-label="启用 SSH 隧道"
              />
            </div>
            {form.sshEnabled && (
              <div className="form-grid form-grid-ssh">
                <label className="field">
                  <span className="field-label">SSH 网关主机</span>
                  <input
                    className="input mono"
                    value={form.sshHost}
                    onChange={(e) => set('sshHost', e.target.value)}
                    placeholder="bastion.example.com"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span className="field-label">SSH 端口</span>
                  <input
                    className="input mono"
                    value={form.sshPort}
                    onChange={(e) => set('sshPort', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="22"
                    inputMode="numeric"
                    maxLength={5}
                  />
                </label>
                <label className="field">
                  <span className="field-label">SSH 用户名</span>
                  <input
                    className="input mono"
                    value={form.sshUser}
                    onChange={(e) => set('sshUser', e.target.value)}
                    placeholder="jerry"
                    spellCheck={false}
                  />
                </label>
                <div className="field">
                  <span className="field-label">认证方式</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={form.sshAuthMode === 'key' ? 'active' : ''}
                      onClick={() => set('sshAuthMode', 'key')}
                    >
                      密钥 / ssh-agent
                    </button>
                    <button
                      type="button"
                      className={form.sshAuthMode === 'password' ? 'active' : ''}
                      onClick={() => set('sshAuthMode', 'password')}
                    >
                      账号密码
                    </button>
                  </div>
                </div>
                {form.sshAuthMode === 'key' ? (
                  <label className="field form-span-2">
                    <span className="field-label">私钥路径（可选）</span>
                    <input
                      className="input mono"
                      value={form.sshKeyPath}
                      onChange={(e) => set('sshKeyPath', e.target.value)}
                      placeholder="~/.ssh/id_ed25519 或留空使用 ssh-agent"
                      spellCheck={false}
                    />
                  </label>
                ) : (
                  <label className="field form-span-2">
                    <span className="field-label">SSH 密码</span>
                    <div className="input-wrap">
                      <Lock size={14} />
                      <input
                        className="input has-suffix"
                        type={showSshPassword ? 'text' : 'password'}
                        value={form.sshPassword}
                        onChange={(e) => set('sshPassword', e.target.value)}
                        placeholder={
                          editing?.ssh?.hasPassword && editing.ssh.authMode === 'password'
                            ? '已保存（留空则保持不变）'
                            : 'SSH 登录密码'
                        }
                        autoComplete="new-password"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="icon-btn input-suffix-btn"
                        onClick={() => setShowSshPassword((v) => !v)}
                        aria-label={showSshPassword ? '隐藏 SSH 密码' : '显示 SSH 密码'}
                      >
                        {showSshPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </label>
                )}
                <p className="field-hint form-span-2">
                  {form.sshAuthMode === 'key'
                    ? '密钥模式通过系统 OpenSSH 客户端（BatchMode）建立隧道，支持密钥文件或 ssh-agent，不支持交互式密码。'
                    : '密码模式由应用内 SSH 客户端建立隧道；SSH 密码会与其他凭据一样加密保存在本地，仅用于本机转发连接。'}
                </p>
              </div>
            )}
          </section>

          <section className="form-section">
            <div className="form-section-title">
              远程资源监控
              <span className="form-section-badge">
                <Activity size={12} /> 可选
              </span>
            </div>
            <div className="switch-row" style={{ paddingTop: 0 }}>
              <div className="switch-copy">
                <div className="switch-title">使用独立 SSH 监控配置</div>
                <div className="switch-desc">
                  通过只读 SSH 会话采集远端 CPU / 内存 / 磁盘占用并显示在会话右侧。已启用 SSH 隧道时默认复用隧道配置；如需使用其他账号，可开启此项单独填写。
                </div>
              </div>
              <button
                type="button"
                className={`switch ${form.monitorEnabled ? 'on' : ''}`}
                onClick={() => set('monitorEnabled', !form.monitorEnabled)}
                aria-pressed={form.monitorEnabled}
                aria-label="启用独立 SSH 监控配置"
              />
            </div>
            {!form.monitorEnabled && (
              <p className="field-hint">
                {form.sshEnabled
                  ? 'SSH 隧道已在侧：连接建立后，将自动复用这条加密通道采集远程资源，无需额外配置。'
                  : '尚未架起 SSH 隧道：开启上方开关并填写 SSH 账号，即可在会话右侧静观远程资源。'}
              </p>
            )}
            {form.monitorEnabled && (
              <div className="form-grid form-grid-ssh">
                <label className="field">
                  <span className="field-label">监控 SSH 主机</span>
                  <input
                    className="input mono"
                    value={form.monitorHost}
                    onChange={(e) => set('monitorHost', e.target.value)}
                    placeholder={form.sshEnabled ? '留空则复用 SSH 隧道主机' : '192.168.1.10 或 host.example.com'}
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span className="field-label">监控 SSH 端口</span>
                  <input
                    className="input mono"
                    value={form.monitorPort}
                    onChange={(e) => set('monitorPort', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="22"
                    inputMode="numeric"
                    maxLength={5}
                  />
                </label>
                <label className="field">
                  <span className="field-label">监控 SSH 用户名</span>
                  <input
                    className="input mono"
                    value={form.monitorUser}
                    onChange={(e) => set('monitorUser', e.target.value)}
                    placeholder={form.sshEnabled ? '留空则复用 SSH 隧道用户' : 'jerry'}
                    spellCheck={false}
                  />
                </label>
                <div className="field">
                  <span className="field-label">认证方式</span>
                  <div className="segmented">
                    <button
                      type="button"
                      className={form.monitorAuthMode === 'key' ? 'active' : ''}
                      onClick={() => set('monitorAuthMode', 'key')}
                    >
                      密钥 / ssh-agent
                    </button>
                    <button
                      type="button"
                      className={form.monitorAuthMode === 'password' ? 'active' : ''}
                      onClick={() => set('monitorAuthMode', 'password')}
                    >
                      账号密码
                    </button>
                  </div>
                </div>
                {form.monitorAuthMode === 'key' ? (
                  <label className="field form-span-2">
                    <span className="field-label">私钥路径（可选）</span>
                    <input
                      className="input mono"
                      value={form.monitorKeyPath}
                      onChange={(e) => set('monitorKeyPath', e.target.value)}
                      placeholder="~/.ssh/id_ed25519 或留空使用 ssh-agent"
                      spellCheck={false}
                    />
                  </label>
                ) : (
                  <label className="field form-span-2">
                    <span className="field-label">监控 SSH 密码</span>
                    <div className="input-wrap">
                      <Lock size={14} />
                      <input
                        className="input has-suffix"
                        type={showMonitorPassword ? 'text' : 'password'}
                        value={form.monitorPassword}
                        onChange={(e) => set('monitorPassword', e.target.value)}
                        placeholder={
                          editing?.monitor?.hasPassword && editing.monitor.authMode === 'password'
                            ? '已保存（留空则保持不变）'
                            : 'SSH 登录密码'
                        }
                        autoComplete="new-password"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="icon-btn input-suffix-btn"
                        onClick={() => setShowMonitorPassword((v) => !v)}
                        aria-label={showMonitorPassword ? '隐藏监控 SSH 密码' : '显示监控 SSH 密码'}
                      >
                        {showMonitorPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                  </label>
                )}
                <p className="field-hint form-span-2">
                  监控只执行读取 <code>/proc/stat</code>、<code>/proc/meminfo</code> 与 <code>df</code> 的只读命令，不会修改远端系统；密码同样加密保存在本地。
                </p>
              </div>
            )}
          </section>

            </>
          )}

          {(probe || probeError) && (
            <div className={`probe-result ${probeError || !probe?.ok ? 'probe-error' : probe?.rfb === false ? 'probe-warn' : 'probe-ok'}`}>
              {probeError ? (
                <>
                  <TriangleAlert size={16} />
                  <div>
                    <strong>无法连接</strong>
                    <span>{probeError}</span>
                  </div>
                </>
              ) : probe ? (
                <>
                  {probe.ok && probe.rfb ? (
                    <Check size={16} />
                  ) : (
                    <TriangleAlert size={16} />
                  )}
                  <div>
                    <strong>
                      {probe.ok && probe.rfb
                        ? probe.message || 'VNC 服务可用'
                        : probe.ok
                          ? probe.message || '端口可连接，但不是 VNC 服务'
                          : probe.message || '连接失败'}
                    </strong>
                    <div className="probe-meta">
                      {probe.tcpMs !== undefined && <span>TCP {probe.tcpMs} ms</span>}
                      {probe.version && <span>RFB {probe.version.text}</span>}
                      {probe.securityTypes && probe.securityTypes.length > 0 && (
                        <span>认证：{probe.securityTypes.map((t) => t.name).join(' / ')}</span>
                      )}
                      {probe.tls && (
                        <span>
                          TLS：{probe.tls.protocol} · {probe.tls.cipher}
                          {probe.tls.subject ? ` · 证书 ${probe.tls.subject}` : ''}
                        </span>
                      )}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {error && (
            <div className="form-error">
              <TriangleAlert size={15} />
              {error}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" onClick={runTest} disabled={testing}>
            {testing ? <Loader2 size={15} className="spin" /> : <Activity size={15} />}
            {testing ? '测试中…' : '测试连接'}
          </button>
          <div className="modal-foot-spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? <Loader2 size={15} className="spin" /> : <Check size={15} />}
            {editing ? '保存修改' : '保存连接'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
