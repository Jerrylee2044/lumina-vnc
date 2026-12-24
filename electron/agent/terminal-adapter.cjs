const {
  buildProcessListScript,
  buildStatusScript,
  parseProcessOutput,
  parseStatusOutput,
} = require('./ssh-adapter.cjs');
const { buildAgentExecWrapper, AGENT_TERMINAL_MAX_WRAPPER_BYTES } = require('../ssh-terminal.cjs');

class TerminalShellExecutor {
  constructor(manager, { termId, connectionId } = {}) {
    this.manager = manager;
    this.termId = termId ? String(termId) : null;
    this.connectionId = connectionId ? String(connectionId) : null;
  }

  _resolveTermId() {
    if (!this.manager) return null;
    if (this.termId && this.manager.hasSession(this.termId)) return this.termId;
    if (this.connectionId && typeof this.manager.findTermIdByConnection === 'function') {
      return this.manager.findTermIdByConnection(this.connectionId);
    }
    return null;
  }

  hasSession() {
    return Boolean(this._resolveTermId());
  }

  async exec(command, { timeoutMs = 20000, signal } = {}) {
    const termId = this._resolveTermId();
    if (!termId) {
      return { success: false, terminalUnavailable: true, error: 'SSH 终端会话未就绪', executedIn: 'terminal' };
    }
    const probe = buildAgentExecWrapper(command, '00000000');
    if (Buffer.byteLength(`${probe.wrapped}\n`, 'utf8') > AGENT_TERMINAL_MAX_WRAPPER_BYTES) {
      return { success: false, terminalUnavailable: true, error: '命令过长，已改用 SSH 通道执行', executedIn: 'terminal' };
    }
    const result = await this.manager.execInTerminal(termId, command, { timeoutMs, signal });
    return { ...result, executedIn: 'terminal' };
  }

  async systemStatus({ signal } = {}) {
    const res = await this.exec(buildStatusScript(), { timeoutMs: 10000, signal });
    if (!res.success) {
      return { success: false, error: res.error || '采集系统状态失败', executedIn: 'terminal', terminalUnavailable: Boolean(res.terminalUnavailable) };
    }
    return { success: true, ...parseStatusOutput(res.stdout), executedIn: 'terminal' };
  }

  async listProcesses({ limit = 30, signal } = {}) {
    const res = await this.exec(buildProcessListScript(limit), { timeoutMs: 10000, signal });
    if (!res.success) {
      return { success: false, error: res.error || '读取进程列表失败', executedIn: 'terminal', terminalUnavailable: Boolean(res.terminalUnavailable) };
    }
    return { success: true, processes: parseProcessOutput(res.stdout), truncated: Boolean(res.truncated), executedIn: 'terminal' };
  }
}

module.exports = { TerminalShellExecutor };
