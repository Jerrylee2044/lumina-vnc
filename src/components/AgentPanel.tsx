import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CircleDot,
  Clock,
  Loader2,
  Play,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import type { AgentSafetyMode, Session, Settings } from '../types';
import { errorMessage, formatClock } from '../lib/format';
import { Modal } from './Modal';

interface AgentPanelProps {
  session: Session;
  settings: Settings;
  active: boolean;
  termId?: string | null;
  onNotify: (message: string, kind?: 'info' | 'success' | 'error', duration?: number) => void;
  onOpenSettings?: () => void;
  onClose?: () => void;
}

interface AgentStepView {
  key: string;
  step: number;
  index: number;
  tool: string;
  title: string;
  status: 'running' | 'done' | 'error' | 'blocked' | 'denied' | 'cancelled';
  risk?: string;
  error?: string;
  durationMs?: number;
  executedIn?: string;
}

interface AgentLogView {
  id: number;
  level: string;
  message: string;
  at: number;
}

interface ConfirmRequestView {
  confirmId: string;
  step?: number;
  tool: string;
  title: string;
  summary: string;
  args: Record<string, any>;
  risk: string;
  reason?: string;
  actionHash: string;
}

const RISK_LABEL: Record<string, string> = {
  read: '只读',
  low: '低风险',
  medium: '需确认',
  high: '高风险',
};

const MODE_LABEL: Record<AgentSafetyMode, string> = {
  readonly: '只读模式',
  confirm: '逐步确认',
  auto: '自动执行',
};

const STATUS_LABEL: Record<string, string> = {
  starting: '正在准备',
  running: '执行中',
  done: '已完成',
  error: '已停止',
  cancelled: '已取消',
};

export function AgentPanel({
  session,
  settings,
  active,
  termId,
  onNotify,
  onOpenSettings,
  onClose,
}: AgentPanelProps) {
  const [task, setTask] = useState('');
  const [lastTask, setLastTask] = useState('');
  const [status, setStatus] = useState<'idle' | 'starting' | 'running' | 'done' | 'error' | 'cancelled'>('idle');
  const [taskId, setTaskId] = useState('');
  const [steps, setSteps] = useState<AgentStepView[]>([]);
  const [logs, setLogs] = useState<AgentLogView[]>([]);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [tokens, setTokens] = useState<number | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirmReq, setConfirmReq] = useState<ConfirmRequestView | null>(null);
  const [busySubmit, setBusySubmit] = useState(false);
  const logSeqRef = useRef(0);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const sessionId = session.id;
  const connected = session.status === 'connected';

  const effectiveMode: AgentSafetyMode =
    session.agentSafetyMode && session.agentSafetyMode !== 'inherit'
      ? session.agentSafetyMode
      : settings.agentSafetyMode;

  const pushLog = useCallback((level: string, message: string) => {
    logSeqRef.current += 1;
    setLogs((prev) => [...prev.slice(-199), { id: logSeqRef.current, level, message, at: Date.now() }]);
  }, []);

  useEffect(() => {
    if (status !== 'running' && status !== 'starting') return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [logs]);

  useEffect(() => {
    const off = window.lumina.agent.onEvent((event) => {
      if (!event || event.sessionId !== sessionId) return;
      switch (event.type) {
        case 'state': {
          if (event.taskId) setTaskId(event.taskId);
          if (event.status === 'starting' || event.status === 'running') {
            if (event.status === 'running') {
              setStatus('running');
              setStartedAt((prev) => prev || event.startedAt || Date.now());
            } else {
              setStatus('starting');
            }
            setResult('');
            setError('');
            setDurationMs(null);
            setTokens(null);
            setSteps([]);
            setLogs([]);
            setConfirmReq(null);
            logSeqRef.current = 0;
          } else if (event.status === 'done' || event.status === 'error' || event.status === 'cancelled') {
            setStatus(event.status);
            setResult(event.result || '');
            setError(event.error || '');
            if (typeof event.durationMs === 'number') setDurationMs(event.durationMs);
            if (typeof event.tokens === 'number') setTokens(event.tokens);
            setConfirmReq(null);
          }
          break;
        }
        case 'plan': {
          const items: AgentStepView[] = Array.isArray(event.steps)
            ? event.steps.map((item: any, idx: number) => ({
                key: `plan-${event.step}-${idx}`,
                step: Number(event.step) || 1,
                index: idx + 1,
                tool: String(item.tool || ''),
                title: String(item.title || item.tool || ''),
                status: 'running',
              }))
            : [];
          if (items.length) pushLog('plan', `第 ${event.step} 步计划：${items.map((i) => i.title).join('；')}`);
          break;
        }
        case 'step': {
          const stepNum = Number(event.step) || 1;
          const idx = Number(event.index) || 1;
          const key = `${stepNum}:${idx}:${event.tool}`;
          setSteps((prev) => {
            const next = prev.slice();
            const found = next.findIndex((s) => s.key === key);
            const entry: AgentStepView = {
              key,
              step: stepNum,
              index: idx,
              tool: String(event.tool || ''),
              title: String(event.title || event.tool || ''),
              status: event.status,
              risk: event.risk,
              error: event.error || '',
              durationMs: event.durationMs,
              executedIn: event.executedIn || '',
            };
            if (found >= 0) next[found] = { ...next[found], ...entry };
            else next.push(entry);
            return next.slice(-80);
          });
          break;
        }
        case 'log': {
          pushLog(String(event.level || 'info'), String(event.message || ''));
          break;
        }
        case 'confirm_request': {
          setConfirmReq({
            confirmId: event.confirmId,
            step: event.step,
            tool: event.tool,
            title: event.title || event.summary || event.tool,
            summary: event.summary || event.title || event.tool,
            args: event.args || {},
            risk: event.risk || 'medium',
            reason: event.reason || '',
            actionHash: event.actionHash || '',
          });
          pushLog('warn', `等待确认：${event.summary || event.tool}`);
          break;
        }
        case 'confirm_cancelled': {
          setConfirmReq((cur) => (cur && cur.confirmId === event.confirmId ? null : cur));
          break;
        }
        default:
          break;
      }
    });
    return off;
  }, [sessionId, pushLog]);

  useEffect(() => {
    setConfirmReq(null);
  }, [sessionId]);

  const startTask = useCallback(
    async (targetTask: string) => {
      const trimmed = String(targetTask || '').trim();
      if (!trimmed) {
        onNotify('请先描述希望 Agent 完成的任务', 'info', 2400);
        return;
      }
      if (!connected) {
        onNotify('请等待会话连接后再启动 Agent', 'info', 2400);
        return;
      }
      setBusySubmit(true);
      try {
        setLastTask(trimmed);
        setTask(trimmed);
        setStatus('starting');
        setSteps([]);
        setLogs([]);
        setResult('');
        setError('');
        setConfirmReq(null);
        setDurationMs(null);
        setTokens(null);
        setStartedAt(Date.now());
        setNow(Date.now());
        logSeqRef.current = 0;
        const res = await window.lumina.agent.start({
          sessionId: session.id,
          connectionId: session.connectionId,
          protocol: session.protocol,
          task: trimmed,
          termId: termId || undefined,
          session: {
            name: session.name,
            host: session.isDemo ? 'demo.lumina' : session.host,
            port: session.port,
            width: session.width,
            height: session.height,
          },
        });
        if (res && res.taskId) setTaskId(res.taskId);
      } catch (err) {
        const message = errorMessage(err);
        setStatus('error');
        setError(message);
        onNotify(message, 'error', 4200);
      } finally {
        setBusySubmit(false);
      }
    },
    [connected, onNotify, session, termId]
  );

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (status === 'running' || status === 'starting') return;
    startTask(task);
  };

  const handleStop = async () => {
    try {
      await window.lumina.agent.cancel(session.id);
      pushLog('warn', '已请求停止任务');
    } catch (err) {
      onNotify(errorMessage(err), 'error');
    }
  };

  const handleConfirm = async (approved: boolean) => {
    const req = confirmReq;
    if (!req) return;
    setConfirmReq(null);
    try {
      await window.lumina.agent.respondConfirm(req.confirmId, approved, req.actionHash);
      pushLog(approved ? 'info' : 'warn', approved ? `已允许：${req.summary}` : `已拒绝：${req.summary}`);
    } catch (err) {
      onNotify(errorMessage(err), 'error');
    }
  };

  const running = status === 'running' || status === 'starting';
  const elapsed = useMemo(() => {
    if (durationMs != null) return formatClock(durationMs);
    if (status === 'running' && startedAt) return formatClock(Math.max(0, now - startedAt));
    return '00:00';
  }, [durationMs, now, startedAt, status]);

  const formattedArgs = useMemo(() => {
    if (!confirmReq) return '';
    try {
      return JSON.stringify(confirmReq.args || {}, null, 2);
    } catch {
      return String(confirmReq.args || '');
    }
  }, [confirmReq]);

  const modeConfigured = Boolean(settings.agentBaseUrl && settings.agentModel);

  return (
    <aside className={`agent-panel ${active ? 'active' : ''}`} aria-label="远程会话 Agent">
      <div className="agent-head">
        <div className="agent-head-title">
          <span className="agent-head-icon">
            <Bot size={16} />
          </span>
          <div>
            <strong>会话 Agent</strong>
            <em>观察 · 计划 · 执行 · 验证</em>
          </div>
        </div>
        <div className="agent-head-actions">
          <span className={`agent-mode-chip mode-${effectiveMode}`} title="当前安全模式">
            <ShieldCheck size={12} /> {MODE_LABEL[effectiveMode]}
          </span>
          {onOpenSettings && (
            <button type="button" className="icon-btn" onClick={onOpenSettings} data-tooltip="Agent 设置" aria-label="Agent 设置">
              <Settings2 size={15} />
            </button>
          )}
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} data-tooltip="收起 Agent" aria-label="收起 Agent">
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {!modeConfigured && (
        <div className="agent-setup-hint">
          <AlertTriangle size={14} />
          <span>
            尚未配置模型服务。
            {onOpenSettings && (
              <button type="button" className="sp-link" onClick={onOpenSettings}>
                前往设置
              </button>
            )}
          </span>
        </div>
      )}

      <form className="agent-task-form" onSubmit={handleSubmit}>
        <textarea
          className="agent-task-input"
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder="描述希望 Agent 在这台远程设备上完成的任务，例如：查看磁盘占用最高的目录并说明原因…"
          rows={3}
          disabled={running}
          spellCheck={false}
        />
        <div className="agent-task-actions">
          {running ? (
            <button type="button" className="btn btn-danger btn-sm agent-stop-btn" onClick={handleStop}>
              <Square size={13} fill="currentColor" /> 停止任务
            </button>
          ) : (
            <button type="submit" className="btn btn-primary btn-sm agent-run-btn" disabled={busySubmit || !connected || !task.trim()}>
              {busySubmit ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
              开始任务
            </button>
          )}
          {!running && lastTask && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => startTask(lastTask)}
              disabled={!connected}
              data-tooltip="使用上一次任务重试"
            >
              <RotateCcw size={13} /> 重试
            </button>
          )}
          <span className="agent-budget-note">
            {settings.agentMaxSteps} 步 · {Math.round(settings.agentTimeoutSec / 60)} 分钟预算
          </span>
        </div>
      </form>

      <div className="agent-status-row">
        <span className={`agent-status-pill status-${status}`}>
          {running ? <Loader2 size={12} className="spin" /> : status === 'done' ? <Check size={12} /> : <CircleDot size={12} />}
          {STATUS_LABEL[status] || status}
        </span>
        <span className="agent-meta">
          <Clock size={12} /> {elapsed}
        </span>
        {tokens != null && <span className="agent-meta mono">{tokens} tokens</span>}
        {taskId && <span className="agent-meta mono agent-task-id">{taskId.slice(0, 8)}</span>}
      </div>

      {steps.length > 0 && (
        <section className="agent-section">
          <div className="agent-section-title">步骤计划与执行</div>
          <ol className="agent-steps">
            {steps.map((item) => (
              <li key={item.key} className={`agent-step step-${item.status}`}>
                <span className="agent-step-dot" />
                <div className="agent-step-copy">
                  <strong>{item.title}</strong>
                  <span>
                    <code>{item.tool}</code>
                    {item.executedIn === 'terminal' ? ' · 控制台' : ''}
                    {item.risk ? ` · ${RISK_LABEL[item.risk] || item.risk}` : ''}
                    {item.durationMs != null ? ` · ${item.durationMs} ms` : ''}
                  </span>
                  {item.error && <em>{item.error}</em>}
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="agent-section agent-log-section">
        <div className="agent-section-title">执行日志</div>
        <div className="agent-logs" ref={logBoxRef}>
          {logs.length === 0 ? (
            <div className="agent-empty">
              {connected ? '任务开始后，观察、动作、确认与验证记录会在这里逐条呈现。' : '等待会话连接后即可启动 Agent。'}
            </div>
          ) : (
            logs.map((item) => (
              <div key={item.id} className={`agent-log log-${item.level}`}>
                <span className="agent-log-time">{new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                <span className="agent-log-text">{item.message}</span>
              </div>
            ))
          )}
        </div>
      </section>

      {(result || error) && (
        <section className={`agent-result ${error ? 'agent-result-error' : ''}`}>
          <div className="agent-result-title">
            {error ? <ShieldAlert size={14} /> : <Check size={15} />}
            {error ? '停止原因' : '任务结果'}
          </div>
          <p>{error || result}</p>
        </section>
      )}

      {confirmReq && (
        <Modal onClose={() => handleConfirm(false)} width={520} className="agent-confirm-modal" dismissable={false}>
          <div className="modal-head agent-confirm-head">
            <div className="modal-head-icon grad-sunset">
              <ShieldAlert size={20} />
            </div>
            <div className="modal-head-copy">
              <h2>Agent 请求执行操作</h2>
              <p>逐步确认模式：请核对将要执行的精确动作内容，确认后才会发送到远程。</p>
            </div>
          </div>
          <div className="modal-body">
            <div className="agent-confirm-summary">
              <span className={`agent-risk-badge risk-${confirmReq.risk}`}>{RISK_LABEL[confirmReq.risk] || confirmReq.risk}</span>
              <strong>{confirmReq.summary}</strong>
            </div>
            <div className="agent-confirm-meta">
              <span>
                工具 <code>{confirmReq.tool}</code>
              </span>
              {confirmReq.step != null && <span>第 {confirmReq.step} 步</span>}
              {confirmReq.reason && <span>{confirmReq.reason}</span>}
            </div>
            <pre className="agent-confirm-args">{formattedArgs}</pre>
            <p className="field-hint">确认仅对当前动作生效；动作内容在确认后若发生变化将被系统拒绝执行。</p>
          </div>
          <div className="modal-foot">
            <div className="modal-foot-spacer" />
            <button type="button" className="btn btn-ghost" onClick={() => handleConfirm(false)}>
              拒绝
            </button>
            <button type="button" className="btn btn-primary" onClick={() => handleConfirm(true)}>
              <ShieldCheck size={15} /> 允许执行
            </button>
          </div>
        </Modal>
      )}
    </aside>
  );
}
