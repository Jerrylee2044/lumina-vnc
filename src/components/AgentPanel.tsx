import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CircleDot,
  Clock,
  Download,
  FileUp,
  ListChecks,
  Loader2,
  MessageSquare,
  Play,
  Plus,
  Sparkles,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import type { AgentRollbackRecord, AgentSafetyMode, Session, Settings } from '../types';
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
  changed?: boolean;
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
  planReview?: boolean;
}

const RISK_LABEL: Record<string, string> = {
  read: '只读',
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

const MODE_LABEL: Record<AgentSafetyMode, string> = {
  always: '始终询问',
  necessary: '必要时询问',
  full: '完全自动',
};

const STATUS_LABEL: Record<string, string> = {
  starting: '正在准备',
  running: '执行中',
  done: '已完成',
  error: '已停止',
  cancelled: '已取消',
};

function redactLogText(input: string): string {
  let text = String(input || '');
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]');
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, '$1***');
  text = text.replace(/((?:password|passwd|passphrase|secret|token|api[_-]?key|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1***');
  text = text.replace(/(--(?:password|passwd|passphrase|token|secret|api-key)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1***');
  return text;
}

function logTimeStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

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
  const [confirmFeedback, setConfirmFeedback] = useState('');
  const [planMode, setPlanMode] = useState<boolean>(Boolean(settings.agentPlanMode));
  const [planDoc, setPlanDoc] = useState<{ name: string; content: string } | null>(null);
  const [planActive, setPlanActive] = useState(false);
  const planFileRef = useRef<HTMLInputElement | null>(null);
  const [planUsed, setPlanUsed] = useState(false);
  const [todos, setTodos] = useState<{ content: string; status: string }[]>([]);
  const [busySubmit, setBusySubmit] = useState(false);
  const [rollback, setRollback] = useState<AgentRollbackRecord | null>(null);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackError, setRollbackError] = useState('');
  const logSeqRef = useRef(0);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const sessionId = session.id;
  const connected = session.status === 'connected';

  const effectiveMode: AgentSafetyMode =
    session.agentSafetyMode && session.agentSafetyMode !== 'inherit'
      ? session.agentSafetyMode
      : settings.agentSafetyMode;

  useEffect(() => {
    if (status !== 'running' && status !== 'starting') {
      setPlanMode(Boolean(settings.agentPlanMode));
    }
  }, [settings.agentPlanMode, status]);

  const running = status === 'running' || status === 'starting';

  const pushLog = useCallback((level: string, message: string) => {
    logSeqRef.current += 1;
    setLogs((prev) => [...prev.slice(-499), { id: logSeqRef.current, level, message, at: Date.now() }]);
  }, []);

  useEffect(() => {
    if (status !== 'running' && status !== 'starting') return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [logs, steps, result, error, confirmReq]);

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
            setConfirmFeedback('');
            setTodos([]);
            setRollback(null);
            setRollbackOpen(false);
            setRollbackError('');
            if (typeof event.planMode === 'boolean') setPlanActive(event.planMode);
            logSeqRef.current = 0;
          } else if (event.status === 'done' || event.status === 'error' || event.status === 'cancelled') {
            setStatus(event.status);
            setResult(event.result || '');
            setError(event.error || '');
            if (typeof event.durationMs === 'number') setDurationMs(event.durationMs);
            if (typeof event.tokens === 'number') setTokens(event.tokens);
            setConfirmReq(null);
            setConfirmFeedback('');
            setPlanActive(false);
          }
          break;
        }
        case 'plan_mode': {
          setPlanActive(Boolean(event.active));
          break;
        }
        case 'todo': {
          setTodos(
            Array.isArray(event.items)
              ? event.items.map((item: any) => ({
                  content: String(item && item.content != null ? item.content : ''),
                  status: String(item && item.status ? item.status : 'pending'),
                }))
              : []
          );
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
              changed: typeof event.changed === 'boolean' ? event.changed : undefined,
            };
            if (found >= 0) next[found] = { ...next[found], ...entry };
            else next.push(entry);
            return next.slice(-300);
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
            planReview: Boolean(event.planReview || event.tool === 'exit_plan_mode'),
          });
          setConfirmFeedback('');
          pushLog('warn', event.tool === 'exit_plan_mode' ? '等待确认：批准执行计划' : `等待确认：${event.summary || event.tool}`);
          break;
        }
        case 'confirm_cancelled': {
          setConfirmReq((cur) => (cur && cur.confirmId === event.confirmId ? null : cur));
          break;
        }
        case 'rollback': {
          if (event.record) setRollback(event.record as AgentRollbackRecord);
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

  useEffect(() => {
    if (!taskId || running) return;
    let cancelled = false;
    window.lumina.agent
      .rollbackInfo(taskId)
      .then((rec) => {
        if (!cancelled && rec && rec.taskId === taskId) setRollback(rec);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [taskId, running]);

  const startTask = useCallback(
    async (targetTask: string) => {
      const trimmed = String(targetTask || '').trim();
      const finalTask = trimmed || (planDoc ? '请分析我上传的变更方案，给出实施命令计划' : '');
      if (!finalTask) {
        onNotify('请先描述希望 Agent 完成的任务，或上传变更方案文档', 'info', 2400);
        return;
      }
      if (!connected) {
        onNotify('请等待会话连接后再启动 Agent', 'info', 2400);
        return;
      }
      setBusySubmit(true);
      try {
        setLastTask(finalTask);
        setTask(finalTask);
        setStatus('starting');
        setSteps([]);
        setLogs([]);
        setResult('');
        setError('');
        setConfirmReq(null);
        setConfirmFeedback('');
        setTodos([]);
        setRollback(null);
        setRollbackOpen(false);
        setRollbackError('');
        setPlanActive(planMode);
        setPlanUsed(planMode);
        setDurationMs(null);
        setTokens(null);
        setStartedAt(Date.now());
        setNow(Date.now());
        logSeqRef.current = 0;
        const res = await window.lumina.agent.start({
          sessionId: session.id,
          connectionId: session.connectionId,
          protocol: session.protocol,
          task: finalTask,
          termId: termId || undefined,
          planMode: planMode || Boolean(planDoc),
          changePlan: planDoc ? { name: planDoc.name, content: planDoc.content } : undefined,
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
    [connected, onNotify, planDoc, planMode, session, termId]
  );

  const handlePlanFileSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isWord = lower.endsWith('.docx') || lower.endsWith('.doc');
    const maxSize = isWord ? 8 * 1024 * 1024 : 256 * 1024;
    if (file.size > maxSize) {
      onNotify(isWord ? 'Word 变更方案文件不能超过 8 MB' : '变更方案文件不能超过 256 KB，请精简后再上传', 'error', 3600);
      return;
    }
    try {
      let content = '';
      if (isWord) {
        const buffer = await file.arrayBuffer();
        const extracted = await window.lumina.agent.extractPlan(new Uint8Array(buffer), file.name);
        if (!extracted || !extracted.ok || !extracted.text) {
          throw new Error((extracted && extracted.error) || '解析 Word 文档失败');
        }
        content = extracted.text;
      } else {
        content = await file.text();
      }
      if (!content.trim()) {
        onNotify('变更方案文件内容为空', 'error', 3000);
        return;
      }
      setPlanDoc({ name: file.name, content: content.slice(0, 200 * 1024) });
      onNotify(`已加载变更方案：${file.name}`, 'success', 2600);
    } catch (err) {
      onNotify(`读取变更方案失败：${errorMessage(err)}`, 'error', 4200);
    }
  };

  const handleRollbackApply = async () => {
    if (!rollback || rollbackBusy) return;
    setRollbackBusy(true);
    setRollbackError('');
    try {
      const res = await window.lumina.agent.rollbackApply(rollback.taskId);
      if (!res || !res.ok) {
        if (res && res.record) setRollback(res.record);
        throw new Error((res && res.error) || '回退失败');
      }
      if (res.record) setRollback(res.record);
      setRollbackOpen(false);
      onNotify('已完成本任务回退：新增路径已删除，备份文件已恢复', 'success', 3200);
    } catch (err) {
      const message = errorMessage(err);
      setRollbackError(message);
      onNotify(`回退失败：${message}`, 'error', 4200);
    } finally {
      setRollbackBusy(false);
    }
  };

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
    const feedback = !approved && req.planReview ? confirmFeedback.trim() : '';
    setConfirmReq(null);
    setConfirmFeedback('');
    try {
      await window.lumina.agent.respondConfirm(req.confirmId, approved, req.actionHash, feedback || undefined);
      if (req.planReview) {
        pushLog(
          approved ? 'info' : 'warn',
          approved ? '已批准执行计划' : feedback ? `已拒绝计划并反馈：${feedback}` : '已拒绝执行计划'
        );
      } else {
        pushLog(approved ? 'info' : 'warn', approved ? `已允许：${req.summary}` : `已拒绝：${req.summary}`);
      }
    } catch (err) {
      onNotify(errorMessage(err), 'error');
    }
  };

  const elapsed = useMemo(() => {
    if (durationMs != null) return formatClock(durationMs);
    if (status === 'running' && startedAt) return formatClock(Math.max(0, now - startedAt));
    return '00:00';
  }, [durationMs, now, startedAt, status]);

  const buildLogText = useCallback(() => {
    const lines: string[] = [];
    const ended = new Date();
    lines.push('Lumina 会话 Agent 执行日志');
    lines.push('===============================');
    lines.push(`生成时间: ${ended.toISOString()}`);
    lines.push(`会话: ${redactLogText(session.name)} (${session.isDemo ? 'demo.lumina' : `${session.host}${session.port ? `:${session.port}` : ''}`})`);
    lines.push(`协议: ${String(session.protocol).toUpperCase()}`);
    lines.push(`任务 ID: ${taskId || '—'}`);
    lines.push(`状态: ${STATUS_LABEL[status] || status}`);
    lines.push(`权限模式: ${MODE_LABEL[effectiveMode]}`);
    lines.push(`计划模式: ${planUsed ? '已启用' : '未启用'}`);
    lines.push(`耗时: ${elapsed}`);
    if (tokens != null) lines.push(`Token: ${tokens}`);
    lines.push('');
    lines.push('## 任务');
    lines.push(redactLogText(lastTask || task || '—'));
    lines.push('');
    if (todos.length > 0) {
      lines.push('## 任务清单');
      for (const item of todos) {
        lines.push(`- [${item.status === 'done' ? 'x' : item.status === 'in_progress' ? '~' : ' '}] ${redactLogText(item.content)}`);
      }
      lines.push('');
    }
    lines.push('## 步骤计划与执行');
    if (steps.length === 0) lines.push('（无步骤记录）');
    for (const item of steps) {
      const meta = [item.tool, item.executedIn === 'terminal' ? '控制台' : '', item.risk ? RISK_LABEL[item.risk] || item.risk : '', item.changed === true ? '画面已变化' : item.changed === false ? '画面未变化' : '', item.durationMs != null ? `${item.durationMs} ms` : '', item.status]
        .filter(Boolean)
        .join(' · ');
      lines.push(`[${item.step}.${item.index}] ${redactLogText(item.title)} (${meta})`);
      if (item.error) lines.push(`    错误: ${redactLogText(item.error)}`);
    }
    lines.push('');
    lines.push('## 执行日志');
    if (logs.length === 0) lines.push('（无日志记录）');
    for (const item of logs) {
      const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false });
      lines.push(`[${time}] [${item.level}] ${redactLogText(item.message)}`);
    }
    lines.push('');
    lines.push('## 最终结果');
    if (error) lines.push(`停止原因: ${redactLogText(error)}`);
    else if (result) lines.push(redactLogText(result));
    else lines.push('（无）');
    lines.push('');
    return lines.join('\n');
  }, [effectiveMode, elapsed, error, lastTask, logs, planUsed, result, session, status, steps, task, taskId, todos, tokens]);

  const exportLogs = useCallback(async () => {
    try {
      const text = buildLogText();
      const safeName = (session.name || 'session').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '') || 'session';
      const res = await window.lumina.files.saveText(text, `agent-log-${safeName}-${logTimeStamp()}.log`, 'log');
      if (res.saved) onNotify(`日志已导出：${res.path}`, 'success', 4200);
    } catch (err) {
      onNotify(`导出日志失败：${errorMessage(err)}`, 'error');
    }
  }, [buildLogText, onNotify, session.name]);

  const resetConversation = useCallback(() => {
    if (running) return;
    setStatus('idle');
    setTaskId('');
    setSteps([]);
    setLogs([]);
    setResult('');
    setError('');
    setDurationMs(null);
    setTokens(null);
    setStartedAt(null);
    setLastTask('');
    setTask('');
    setConfirmReq(null);
    setConfirmFeedback('');
    setTodos([]);
    setPlanActive(false);
    logSeqRef.current = 0;
  }, [running]);
  const formattedArgs = useMemo(() => {
    if (!confirmReq) return '';
    try {
      return JSON.stringify(confirmReq.args || {}, null, 2);
    } catch {
      return String(confirmReq.args || '');
    }
  }, [confirmReq]);

  const modeConfigured = Boolean(settings.agentBaseUrl && settings.agentModel);

  const suggestions = session.protocol === 'ssh'
    ? ['查看当前资源占用并说明原因', '列出当前目录结构与最近修改的文件', '检查关键服务运行状态']
    : ['截取当前画面并说明正在运行的程序', '查看当前窗口内容并总结', '检查画面是否有异常提示'];

  return (
    <aside className={`agent-panel ${active ? 'active' : ''}`} aria-label="远程会话 Agent">
      <div className="agent-head">
        <div className="agent-head-title">
          <span className="agent-head-icon">
            <Bot size={16} />
          </span>
          <div>
            <strong>会话 Agent</strong>
            <em>{session.isDemo ? '演示桌面' : session.name}</em>
          </div>
        </div>
        <div className="agent-head-actions">
          <span className={`agent-mode-chip mode-${effectiveMode}`} title="当前权限模式">
            <ShieldCheck size={12} /> {MODE_LABEL[effectiveMode]}
          </span>
          {planActive && (
            <span className="agent-mode-chip mode-plan" title="计划模式：仅允许只读观察，提交计划并经你批准后才能修改">
              <ListChecks size={12} /> 计划模式
            </span>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={resetConversation}
            disabled={running || (!taskId && !logs.length && !steps.length && !result && !error)}
            data-tooltip="新任务"
            aria-label="新任务"
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={exportLogs}
            disabled={!taskId && logs.length === 0 && steps.length === 0 && !result && !error}
            data-tooltip="导出日志"
            aria-label="导出日志"
          >
            <Download size={15} />
          </button>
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

      <div className="agent-transcript" ref={transcriptRef}>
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

        {!lastTask && !running && logs.length === 0 && steps.length === 0 && !result && !error && (
          <div className="agent-welcome">
            <span className="agent-welcome-icon">
              <Sparkles size={20} />
            </span>
            <strong>从一个清晰的任务开始</strong>
            <p>
              {session.protocol === 'ssh'
                ? 'Agent 会直接在左侧控制台中观察、执行并验证命令，所有操作都经过权限模式与风险策略。'
                : 'Agent 会观察远程画面、执行操作并自动截图验证，你也可以随时确认每一步动作。'}
            </p>
            <div className="agent-suggestions">
              {suggestions.map((item) => (
                <button key={item} type="button" onClick={() => setTask(item)}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        )}

        {(task || lastTask) && (
          <div className="agent-message agent-message-user">
            <span className="agent-message-avatar">
              <MessageSquare size={13} />
            </span>
            <div className="agent-message-card">
              <div className="agent-message-meta">你 · 任务</div>
              <p>{task || lastTask}</p>
            </div>
          </div>
        )}

        {(lastTask || running || logs.length > 0 || steps.length > 0 || result || error) && (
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
        )}

        {todos.length > 0 && (
          <section className="agent-section agent-timeline-card">
            <div className="agent-section-title">任务清单</div>
            <ul className="agent-todos">
              {todos.map((item, idx) => (
                <li key={`${idx}-${item.content}`} className={`agent-todo todo-${item.status}`}>
                  {item.status === 'done' ? (
                    <Check size={12} />
                  ) : item.status === 'in_progress' ? (
                    <Loader2 size={12} className="spin" />
                  ) : (
                    <CircleDot size={12} />
                  )}
                  <span>{item.content}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {steps.length > 0 && (
          <section className="agent-section agent-timeline-card">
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
                      {item.changed === true ? ' · 画面已变化' : item.changed === false ? ' · 画面未变化' : ''}
                      {item.durationMs != null ? ` · ${item.durationMs} ms` : ''}
                    </span>
                    {item.error && <em>{item.error}</em>}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="agent-section agent-log-section agent-timeline-card">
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
          <div className={`agent-message agent-message-assistant ${error ? 'agent-message-error' : ''}`}>
            <span className="agent-message-avatar">
              <Bot size={13} />
            </span>
            <section className={`agent-result ${error ? 'agent-result-error' : ''}`}>
              <div className="agent-result-title">
                {error ? <ShieldAlert size={14} /> : <Check size={15} />}
                {error ? '停止原因' : '任务结果'}
              </div>
              <p>{error || result}</p>
            </section>
          </div>
        )}

        {rollback && rollback.status !== 'empty' && (
          <section className="agent-section agent-timeline-card agent-rollback-card">
            <div className="agent-section-title">任务回退</div>
            {rollback.status === 'rolled_back' ? (
              <div className="agent-rollback-done">
                <Check size={13} /> 已回退本任务在远端 {rollback.hostname || '主机'} 上的改动
              </div>
            ) : (
              <>
                <div className="agent-rollback-summary">
                  远端 <strong>{rollback.hostname || '主机'}</strong>：将删除 {rollback.deletions.length} 个新增路径
                  {rollback.restores.length > 0 ? `，恢复 ${rollback.restores.length} 个备份文件` : ''}
                  {rollback.processes.length > 0 ? `，停止 ${rollback.processes.length} 个后台进程` : ''}
                  {rollback.modified.length + rollback.deleted.length > 0
                    ? `，另有 ${rollback.modified.length + rollback.deleted.length} 个无备份改动需人工确认`
                    : ''}
                  。
                </div>
                <div className="agent-rollback-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      setRollbackError('');
                      setRollbackOpen(true);
                    }}
                  >
                    <RotateCcw size={13} /> 查看并回退…
                  </button>
                </div>
              </>
            )}
          </section>
        )}
      </div>

      <form className="agent-task-form" onSubmit={handleSubmit}>
        <div className="agent-composer-box">
          {planDoc && (
            <div className="agent-plan-doc">
              <FileUp size={12} />
              <span className="agent-plan-doc-name" title={planDoc.name}>{planDoc.name}</span>
              <span className="agent-plan-doc-meta">变更方案 · {planDoc.content.length} 字</span>
              <button
                type="button"
                className="agent-plan-doc-remove"
                onClick={() => setPlanDoc(null)}
                disabled={running}
                aria-label="移除变更方案"
              >
                <X size={12} />
              </button>
            </div>
          )}
          <textarea
            className="agent-task-input"
            value={task}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!running && connected && (task.trim() || planDoc)) startTask(task);
              }
            }}
            placeholder={
              planDoc
                ? '已上传变更方案，可补充执行说明；Enter 发送并生成实施命令计划…'
                : session.protocol === 'ssh'
                  ? '描述希望 Agent 在控制台完成的任务，Enter 发送，Shift+Enter 换行…'
                  : '描述希望 Agent 在远程桌面完成的任务，Enter 发送，Shift+Enter 换行…'
            }
            rows={2}
            disabled={running}
            spellCheck={false}
          />
          <div className="agent-composer-bar">
            <input
              ref={planFileRef}
              type="file"
              className="agent-plan-file-input"
              accept=".md,.markdown,.txt,.json,.yaml,.yml,.log,.plan,.docx,.doc"
              onChange={handlePlanFileSelect}
            />
            <button
              type="button"
              className={`agent-plan-toggle agent-plan-upload ${planDoc ? 'on' : ''}`}
              onClick={() => planFileRef.current?.click()}
              disabled={running}
              data-tooltip="上传变更方案文档（Markdown/TXT/Word .docx）：Agent 先理解方案并给出实施命令，经你人工确认后执行；高风险命令需再次确认"
            >
              <FileUp size={12} /> {planDoc ? '更换方案' : '上传变更方案'}
            </button>
            <button
              type="button"
              className={`agent-plan-toggle ${planMode || planDoc ? 'on' : ''}`}
              onClick={() => setPlanMode((v) => !v)}
              disabled={running || Boolean(planDoc)}
              aria-pressed={planMode || Boolean(planDoc)}
              data-tooltip={planDoc ? '已上传变更方案，自动启用计划确认：先给出实施命令，批准后执行' : '计划模式：先只读观察并提交执行计划，经你批准后才允许执行修改'}
            >
              <ListChecks size={12} /> 计划模式
            </button>
            <span className="agent-budget-note">
              {settings.agentMaxSteps} 步 · {Math.round(settings.agentTimeoutSec / 60)} 分钟预算
            </span>
            <div className="agent-composer-actions">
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
              {running ? (
                <button type="button" className="btn btn-danger btn-sm agent-stop-btn" onClick={handleStop}>
                  <Square size={13} fill="currentColor" /> 停止任务
                </button>
              ) : (
                <button type="submit" className="btn btn-primary btn-sm agent-run-btn" disabled={busySubmit || !connected || (!task.trim() && !planDoc)}>
                  {busySubmit ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                  {planDoc ? '生成实施计划' : '开始任务'}
                </button>
              )}
            </div>
          </div>
        </div>
      </form>

      {rollbackOpen && rollback && (
        <Modal onClose={() => !rollbackBusy && setRollbackOpen(false)} width={560} className="agent-rollback-modal" dismissable={!rollbackBusy}>
          <div className="modal-head">
            <div className="modal-head-icon grad-aurora">
              <RotateCcw size={20} />
            </div>
            <div className="modal-head-copy">
              <h2>回退本次任务</h2>
              <p>
                目标主机 {rollback.hostname || '未知主机'}（{rollback.user || '未知用户'}）。将先停止记录到的后台进程，再恢复备份文件并删除本任务新增的路径。
              </p>
            </div>
          </div>
          <div className="modal-body agent-rollback-body">
            {rollback.processes.length > 0 && (
              <div className="agent-rollback-group">
                <strong>将停止的后台进程（{rollback.processes.length}）</strong>
                <ul>
                  {rollback.processes.map((p) => (
                    <li key={p.pid}>
                      <code>PID {p.pid}</code> {p.command || ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {rollback.restores.length > 0 && (
              <div className="agent-rollback-group">
                <strong>将恢复的文件（{rollback.restores.length}）</strong>
                <ul>
                  {rollback.restores.slice(0, 60).map((r) => (
                    <li key={`${r.path}-${r.backup}`}>
                      <code>{r.path}</code>
                    </li>
                  ))}
                </ul>
                {rollback.restores.length > 60 && <span className="field-hint">其余 {rollback.restores.length - 60} 项已省略</span>}
              </div>
            )}
            {rollback.deletions.length > 0 && (
              <div className="agent-rollback-group">
                <strong>将删除的新增路径（{rollback.deletions.length}）</strong>
                <ul>
                  {rollback.deletions.slice(0, 80).map((p) => (
                    <li key={p}>
                      <code>{p}</code>
                    </li>
                  ))}
                </ul>
                {rollback.deletions.length > 80 && <span className="field-hint">其余 {rollback.deletions.length - 80} 项已省略</span>}
              </div>
            )}
            {(rollback.modified.length > 0 || rollback.deleted.length > 0) && (
              <div className="agent-rollback-group agent-rollback-warn">
                <strong>无法自动恢复的改动（需人工处理）</strong>
                <ul>
                  {rollback.modified.slice(0, 40).map((p) => (
                    <li key={`m-${p}`}>已修改，无备份：<code>{p}</code></li>
                  ))}
                  {rollback.deleted.slice(0, 40).map((p) => (
                    <li key={`d-${p}`}>已删除，无备份：<code>{p}</code></li>
                  ))}
                </ul>
              </div>
            )}
            {(rollback.warnings || []).length > 0 && (
              <div className="agent-rollback-group">
                <strong>说明</strong>
                <ul>
                  {(rollback.warnings || []).map((w, idx) => (
                    <li key={`w-${idx}`}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
            {rollbackError && <p className="agent-rollback-error">{rollbackError}</p>}
            <p className="field-hint">
              回退只覆盖本任务追踪到的文件与后台进程；通过任意 shell 命令产生的不可逆副作用（外部服务、数据库等）不会自动回退。
            </p>
          </div>
          <div className="modal-foot">
            <div className="modal-foot-spacer" />
            <button type="button" className="btn btn-ghost" onClick={() => setRollbackOpen(false)} disabled={rollbackBusy}>
              取消
            </button>
            <button type="button" className="btn btn-danger" onClick={handleRollbackApply} disabled={rollbackBusy}>
              {rollbackBusy ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />}
              确认回退
            </button>
          </div>
        </Modal>
      )}

      {confirmReq && (
        <Modal onClose={() => handleConfirm(false)} width={540} className="agent-confirm-modal" dismissable={false}>
          <div className="modal-head agent-confirm-head">
            <div className="modal-head-icon grad-sunset">
              {confirmReq.planReview ? <ListChecks size={20} /> : <ShieldAlert size={20} />}
            </div>
            <div className="modal-head-copy">
              <h2>
                {confirmReq.planReview
                  ? 'Agent 请求批准执行计划'
                  : confirmReq.risk === 'high'
                    ? 'Agent 请求确认高风险命令'
                    : 'Agent 请求执行操作'}
              </h2>
              <p>
                {confirmReq.planReview
                  ? '请核对计划中的实施命令；批准后才会退出计划模式并开始执行，之后的动作仍遵循当前权限模式与权限规则。'
                  : confirmReq.risk === 'high'
                    ? '该命令被判定为高风险操作（例如提权、递归删除、系统配置修改等）。必须由你人工确认后才会执行；拒绝将立即中断当前任务。'
                    : `当前权限模式「${MODE_LABEL[effectiveMode]}」要求确认：请核对将要执行的精确动作内容，确认后才会发送到远程。`}
              </p>
            </div>
          </div>
          <div className="modal-body">
            {confirmReq.planReview ? (
              <>
                <div className="agent-confirm-meta">
                  <span>计划模式 · 第 {confirmReq.step ?? '?'} 步</span>
                  {confirmReq.summary && <span>{confirmReq.summary}</span>}
                </div>
                <pre className="agent-confirm-args agent-plan-review">{String(confirmReq.args?.plan || '')}</pre>
                <label className="field">
                  <span className="field-label">修改意见（拒绝时可选，会反馈给 Agent 用于调整计划）</span>
                  <textarea
                    className="input agent-confirm-feedback"
                    rows={2}
                    value={confirmFeedback}
                    onChange={(e) => setConfirmFeedback(e.target.value)}
                    placeholder="例如：不要移动文件，先备份到 /tmp 再修改…"
                    spellCheck={false}
                  />
                </label>
                <p className="field-hint">批准将退出计划模式；拒绝后 Agent 保持计划模式，可根据反馈修改计划后重新提交。</p>
              </>
            ) : (
              <>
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
                <p className="field-hint">
                  确认仅对当前动作生效；动作内容在确认后若发生变化将被系统拒绝执行。
                  {confirmReq.risk === 'high' ? ' 高风险命令拒绝或未确认将中断整个任务。' : ''}
                </p>
              </>
            )}
          </div>
          <div className="modal-foot">
            <div className="modal-foot-spacer" />
            <button type="button" className="btn btn-ghost" onClick={() => handleConfirm(false)}>
              {confirmReq.planReview ? '拒绝并继续规划' : '拒绝'}
            </button>
            <button type="button" className="btn btn-primary" onClick={() => handleConfirm(true)}>
              {confirmReq.planReview ? <ListChecks size={15} /> : <ShieldCheck size={15} />}
              {confirmReq.planReview ? '批准并执行' : '允许执行'}
            </button>
          </div>
        </Modal>
      )}
    </aside>
  );
}
