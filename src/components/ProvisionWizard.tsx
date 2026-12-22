import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  Minus,
  Monitor,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type { Connection, ProvisionDesktopMode, ProvisionOptions, ProvisionResult, ProvisionStepEvent } from '../types';
import { Modal } from './Modal';
import { errorMessage, uid } from '../lib/format';

interface ProvisionWizardProps {
  existingGroups: string[];
  onClose: () => void;
  onProvisioned: (conn: Connection) => void;
  onConnect: (conn: Connection) => void;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
}

type Phase = 'form' | 'running' | 'success' | 'error';

const STEPS: { id: string; label: string }[] = [
  { id: 'detect', label: '连接 SSH 并检测系统' },
  { id: 'install', label: '安装 VNC Server 与桌面环境' },
  { id: 'configure', label: '配置 VNC 密码与启动脚本' },
  { id: 'start', label: '启动 VNC Server' },
  { id: 'verify', label: '验证 SSH 隧道与 VNC 握手' },
  { id: 'save', label: '保存连接到本地' },
];

const RESOLUTIONS = ['1280x720', '1440x900', '1600x900', '1920x1080', '1920x1200', '2560x1440'];

interface StepState {
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped';
  detail?: string;
}

function StepIcon({ status }: { status: StepState['status'] }) {
  if (status === 'running') return <Loader2 size={16} className="spin" />;
  if (status === 'done') return <CheckCircle2 size={16} />;
  if (status === 'error') return <AlertCircle size={16} />;
  if (status === 'skipped') return <Minus size={16} />;
  return <Circle size={16} />;
}

export function ProvisionWizard({ existingGroups, onClose, onProvisioned, onConnect, onNotify }: ProvisionWizardProps) {
  const [phase, setPhase] = useState<Phase>('form');
  const [host, setHost] = useState('');
  const [sshPort, setSshPort] = useState('22');
  const [username, setUsername] = useState('root');
  const [password, setPassword] = useState('');
  const [sudoPassword, setSudoPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showSudo, setShowSudo] = useState(false);
  const [desktop, setDesktop] = useState<ProvisionDesktopMode>('auto');
  const [resolution, setResolution] = useState('1920x1080');
  const [displayNumber, setDisplayNumber] = useState('1');
  const [connectionName, setConnectionName] = useState('');
  const [group, setGroup] = useState('自动部署');
  const [formError, setFormError] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [showVncPassword, setShowVncPassword] = useState(false);
  const [copied, setCopied] = useState(false);

  const jobIdRef = useRef('');
  const logEndRef = useRef<HTMLDivElement>(null);
  const logBoxRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    const off = window.lumina.provision.onEvent((event) => {
      if (!jobIdRef.current || event.jobId !== jobIdRef.current) return;
      if (event.type === 'step') {
        const stepEvent = event as ProvisionStepEvent;
        setSteps((prev) => ({
          ...prev,
          [stepEvent.step]: { status: stepEvent.status, detail: stepEvent.detail },
        }));
      } else if (event.type === 'log') {
        setLogs((prev) => [...prev.slice(-599), event.line]);
      }
    });
    return off;
  }, []);

  useEffect(() => {
    if (logEndRef.current) logEndRef.current.scrollIntoView({ block: 'end' });
  }, [logs]);

  useEffect(() => {
    if (phase !== 'form') return;
    setSteps({});
  }, [phase]);

  const progress = useMemo(() => {
    const done = STEPS.filter((s) => {
      const st = steps[s.id]?.status;
      return st === 'done' || st === 'skipped';
    }).length;
    return Math.round((done / STEPS.length) * 100);
  }, [steps]);

  const validate = (): string => {
    if (!host.trim()) return '请填写 SSH 主机地址';
    const p = Number(sshPort);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return 'SSH 端口必须在 1–65535 之间';
    if (!username.trim()) return '请填写 SSH 用户名';
    if (!password) return '请填写 SSH 密码';
    const d = Number(displayNumber);
    if (!Number.isInteger(d) || d < 1 || d > 99) return '显示号必须在 1–99 之间';
    return '';
  };

  const startProvision = async (event?: FormEvent) => {
    event?.preventDefault();
    const validation = validate();
    if (validation) {
      setFormError(validation);
      return;
    }
    setFormError('');
    setError('');
    setResult(null);
    setLogs([]);
    setSteps(Object.fromEntries(STEPS.map((s) => [s.id, { status: 'pending' as const }])));
    const jobId = uid();
    jobIdRef.current = jobId;
    setPhase('running');
    const options: ProvisionOptions = {
      jobId,
      host: host.trim(),
      port: Number(sshPort) || 22,
      username: username.trim(),
      password,
      sudoPassword: sudoPassword || undefined,
      displayNumber: Number(displayNumber) || 1,
      resolution,
      desktop,
      connectionName: connectionName.trim() || undefined,
      group: group.trim() || '自动部署',
    };
    try {
      const res = await window.lumina.provision.run(options);
      if (jobIdRef.current !== jobId) return;
      setResult(res);
      setPhase('success');
      onProvisioned(res.connection);
      onNotify(`远程桌面初始化完成：${res.connection.name}`, 'success', 4500);
    } catch (err) {
      if (jobIdRef.current !== jobId) return;
      const message = errorMessage(err);
      setError(message);
      setPhase('error');
      setSteps((prev) => {
        const next = { ...prev };
        const running = STEPS.find((s) => next[s.id]?.status === 'running');
        if (running) next[running.id] = { status: 'error', detail: message };
        return next;
      });
    }
  };

  const cancelProvision = async () => {
    if (!jobIdRef.current) return;
    try {
      await window.lumina.provision.cancel(jobIdRef.current);
    } catch {}
  };

  const handleClose = () => {
    if (phase === 'running') return;
    onClose();
  };

  const copyVncPassword = async () => {
    if (!result) return;
    try {
      await window.lumina.clipboard.writeText(result.vncPassword);
      setCopied(true);
      onNotify('已复制 VNC 密码', 'success', 1600);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const logPanel = (
    <div className="provision-log-wrap">
      <div className="provision-log-head">
        <span>
          <Terminal size={13} /> 部署日志
        </span>
        <span className="provision-log-count">{logs.length} 行</span>
      </div>
      <div className="provision-log" ref={logBoxRef}>
        {logs.length === 0 ? (
          <div className="provision-log-empty">等待远程输出…</div>
        ) : (
          logs.map((line, index) => (
            <div key={index} className="provision-log-line">
              {line}
            </div>
          ))
        )}
        <div ref={logEndRef} />
      </div>
    </div>
  );

  return (
    <Modal onClose={handleClose} width={760} className="provision-modal" dismissable={phase !== 'running'}>
      <div className="modal-head">
        <div className="modal-head-icon grad-aurora">
          <Rocket size={20} />
        </div>
        <div className="modal-head-copy">
          <h2>初始化远程桌面</h2>
          <p>把 SSH 凭据交给我们，片刻之后，远方主机便会备好 VNC 桌面，并安然加入连接列表。</p>
        </div>
        <button className="icon-btn" onClick={handleClose} disabled={phase === 'running'} aria-label="关闭">
          <X size={18} />
        </button>
      </div>

      {phase === 'form' && (
        <form onSubmit={startProvision}>
          <div className="modal-body">
            <section className="form-section">
              <div className="form-section-title">
                SSH 登录信息
                <span className="form-section-badge">
                  <ShieldCheck size={12} /> 仅用于本次初始化与本机隧道
                </span>
              </div>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">SSH 主机地址</span>
                  <input
                    className="input mono"
                    value={host}
                    onChange={(e) => {
                      setHost(e.target.value);
                      if (formError) setFormError('');
                    }}
                    placeholder="192.168.1.50 或 server.example.com"
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                  />
                </label>
                <label className="field">
                  <span className="field-label">SSH 端口</span>
                  <input
                    className="input mono"
                    value={sshPort}
                    onChange={(e) => setSshPort(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="22"
                    inputMode="numeric"
                    maxLength={5}
                  />
                </label>
                <label className="field">
                  <span className="field-label">SSH 用户名</span>
                  <input
                    className="input mono"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="root"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <label className="field">
                  <span className="field-label">SSH 密码</span>
                  <div className="input-wrap">
                    <Lock size={14} />
                    <input
                      className="input has-suffix"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="SSH 登录密码"
                      autoComplete="new-password"
                      spellCheck={false}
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
                <label className="field form-span-2">
                  <span className="field-label">sudo 密码（非 root 账号时可选）</span>
                  <div className="input-wrap">
                    <Lock size={14} />
                    <input
                      className="input has-suffix"
                      type={showSudo ? 'text' : 'password'}
                      value={sudoPassword}
                      onChange={(e) => setSudoPassword(e.target.value)}
                      placeholder="留空则默认使用上面的 SSH 密码"
                      autoComplete="new-password"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="icon-btn input-suffix-btn"
                      onClick={() => setShowSudo((v) => !v)}
                      aria-label={showSudo ? '隐藏 sudo 密码' : '显示 sudo 密码'}
                    >
                      {showSudo ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <span className="field-hint">
                    非 root 账号需要具备 sudo 权限；免密 sudo 可直接留空。密码不会写入远程命令或日志。
                  </span>
                </label>
              </div>
            </section>

            <section className="form-section">
              <div className="form-section-title">远程桌面配置</div>
              <div className="form-grid">
                <label className="field">
                  <span className="field-label">连接名称（可选）</span>
                  <input
                    className="input"
                    value={connectionName}
                    onChange={(e) => setConnectionName(e.target.value)}
                    placeholder={host.trim() ? `${host.trim()} 的远程桌面` : '默认使用主机名命名'}
                    maxLength={120}
                  />
                </label>
                <label className="field">
                  <span className="field-label">分组</span>
                  <input
                    className="input"
                    value={group}
                    onChange={(e) => setGroup(e.target.value)}
                    placeholder="自动部署"
                    list="lumina-provision-groups"
                    maxLength={60}
                  />
                  <datalist id="lumina-provision-groups">
                    {existingGroups.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </label>
                <label className="field">
                  <span className="field-label">桌面环境</span>
                  <select className="select" value={desktop} onChange={(e) => setDesktop(e.target.value as ProvisionDesktopMode)}>
                    <option value="auto">自动选择（已有桌面优先，否则安装 XFCE）</option>
                    <option value="xfce">XFCE 桌面（未安装则自动安装）</option>
                    <option value="existing">仅使用已有桌面环境</option>
                    <option value="minimal">Openbox 轻量桌面（含 xterm）</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">桌面分辨率</span>
                  <select className="select" value={resolution} onChange={(e) => setResolution(e.target.value)}>
                    {RESOLUTIONS.map((res) => (
                      <option key={res} value={res}>
                        {res.replace('x', ' × ')}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">VNC 显示号</span>
                  <input
                    className="input mono"
                    value={displayNumber}
                    onChange={(e) => setDisplayNumber(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="1"
                    inputMode="numeric"
                    maxLength={2}
                  />
                  <span className="field-hint">对应端口 5900 + 显示号，例如 :1 → 5901；被占用时会自动递增。</span>
                </label>
                <div className="field provision-note">
                  <span className="field-label">自动完成的内容</span>
                  <p>
                    检测系统并安装 TigerVNC Server 与桌面；生成随机 8 位 VNC 密码；VNC 仅绑定远程 <code>127.0.0.1</code>，
                    连接时自动通过 SSH 隧道转发（无需开放 5901 端口）；支持 systemd 的服务器会自动配置开机自启。
                  </p>
                </div>
              </div>
            </section>

            <div className="provision-requirements">
              <Info size={15} />
              <div>
                <strong>环境要求</strong>
                <span>
                  Debian / Ubuntu（apt）已完整支持；Fedora / RHEL 系（dnf / yum）尽力支持。需要 SSH 账号可执行 root 或
                  sudo 命令；安装软件包可能需要几分钟，请保持窗口打开。
                </span>
              </div>
            </div>

            {formError && (
              <div className="form-error">
                <AlertCircle size={15} />
                {formError}
              </div>
            )}
          </div>

          <div className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={handleClose}>
              取消
            </button>
            <div className="modal-foot-spacer" />
            <button type="submit" className="btn btn-primary">
              <Rocket size={15} /> 开始初始化
            </button>
          </div>
        </form>
      )}

      {phase === 'running' && (
        <>
          <div className="modal-body provision-running-body">
            <div className="provision-progress-head">
              <div>
                <strong>正在为远方备好桌面…</strong>
                <span>
                  {username}@{host}:{sshPort} · 请勿关闭窗口或断开网络
                </span>
              </div>
              <div className="provision-progress-pct">{progress}%</div>
            </div>
            <div className="provision-progress-bar">
              <div className="provision-progress-fill" style={{ width: `${Math.max(4, progress)}%` }} />
            </div>

            <div className="provision-steps">
              {STEPS.map((step) => {
                const state = steps[step.id] || { status: 'pending' as const };
                return (
                  <div key={step.id} className={`provision-step ${state.status}`}>
                    <span className="provision-step-icon">
                      <StepIcon status={state.status} />
                    </span>
                    <div className="provision-step-copy">
                      <strong>{step.label}</strong>
                      {state.detail && <em>{state.detail}</em>}
                    </div>
                  </div>
                );
              })}
            </div>

            {logPanel}
          </div>
          <div className="modal-foot">
            <span className="modal-foot-note">安装桌面环境可能需要数分钟，期间可查看上方实时日志。</span>
            <div className="modal-foot-spacer" />
            <button type="button" className="btn btn-danger" onClick={cancelProvision}>
              取消初始化
            </button>
          </div>
        </>
      )}

      {phase === 'success' && result && (
        <>
          <div className="modal-body provision-success-body">
            <div className="provision-success-hero">
              <div className="provision-success-icon">
                <Check size={26} />
              </div>
              <div>
                <h3>远程桌面已就绪</h3>
                <p>
                  {result.osName} · {result.desktopLabel} · {result.resolution.replace('x', ' × ')} · 显示号 :{result.displayNumber}
                </p>
              </div>
            </div>

            <div className="provision-summary-grid">
              <div>
                <span>连接名称</span>
                <strong>{result.connection.name}</strong>
              </div>
              <div>
                <span>访问方式</span>
                <strong>
                  {username}@{host} → 127.0.0.1:{result.vncPort}
                </strong>
              </div>
              <div>
                <span>SSH 隧道</span>
                <strong className="provision-ok">
                  <ShieldCheck size={13} /> 已验证可用
                </strong>
              </div>
              <div>
                <span>开机自启</span>
                <strong className={result.systemd ? 'provision-ok' : 'provision-warn'}>
                  {result.systemd ? 'systemd 服务已启用' : '当前直接启动（无 systemd）'}
                </strong>
              </div>
            </div>

            <div className="provision-password-card">
              <div className="provision-password-head">
                <span>
                  <Lock size={14} /> VNC 密码（8 位）
                </span>
                <em>已与 SSH 密码一起加密保存到连接</em>
              </div>
              <div className="provision-password-row">
                <code>{showVncPassword ? result.vncPassword : '••••••••'}</code>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowVncPassword((v) => !v)}
                  aria-label={showVncPassword ? '隐藏 VNC 密码' : '显示 VNC 密码'}
                >
                  {showVncPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
                <button type="button" className="btn btn-sm" onClick={copyVncPassword}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? '已复制' : '复制密码'}
                </button>
              </div>
              <p>
                VNC Server 只在远端 127.0.0.1 上静候，不向公网显露；连接时，本工具会自动架起 SSH 隧道，并以这枚密码相认，
                无需在云安全组或防火墙中开放 {result.vncPort} 端口。
              </p>
            </div>

            {!result.systemd && (
              <div className="provision-requirements">
                <Info size={15} />
                <div>
                  <strong>关于开机自启</strong>
                  <span>
                    当前目标系统未使用 systemd（例如容器环境），VNC 已直接启动但主机重启后不会自动恢复；可手动执行远程
                    <code>~/.vnc/lumina-start.sh</code> 重新启动。
                  </span>
                </div>
              </div>
            )}

            {logs.length > 0 && (
              <details className="provision-logs-details">
                <summary>查看部署日志（{logs.length} 行）</summary>
                {logPanel}
              </details>
            )}
          </div>
          <div className="modal-foot">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setPhase('form');
                setSteps({});
              }}
            >
              <RefreshCw size={14} /> 再初始化一台
            </button>
            <div className="modal-foot-spacer" />
            <button type="button" className="btn" onClick={onClose}>
              完成
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const conn = result.connection;
                onConnect(conn);
              }}
            >
              <Monitor size={15} /> 立即连接
            </button>
          </div>
        </>
      )}

      {phase === 'error' && (
        <>
          <div className="modal-body provision-error-body">
            <div className="provision-error-card">
              <div className="provision-error-icon">
                <AlertCircle size={24} />
              </div>
              <div>
                <h3>初始化未能完成</h3>
                <p>{error || '未知错误'}</p>
              </div>
            </div>
            <div className="provision-steps">
              {STEPS.map((step) => {
                const state = steps[step.id] || { status: 'pending' as const };
                if (state.status === 'pending') return null;
                return (
                  <div key={step.id} className={`provision-step ${state.status}`}>
                    <span className="provision-step-icon">
                      <StepIcon status={state.status} />
                    </span>
                    <div className="provision-step-copy">
                      <strong>{step.label}</strong>
                      {state.detail && <em>{state.detail}</em>}
                    </div>
                  </div>
                );
              })}
            </div>
            {logs.length > 0 && logPanel}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              关闭
            </button>
            <div className="modal-foot-spacer" />
            <button
              type="button"
              className="btn"
              onClick={() => {
                setPhase('form');
                setError('');
                setSteps({});
                setLogs([]);
              }}
            >
              返回修改
            </button>
            <button type="button" className="btn btn-primary" onClick={() => startProvision()}>
              <RefreshCw size={15} /> 重试
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
