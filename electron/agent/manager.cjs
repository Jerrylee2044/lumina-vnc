const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { AgentRuntime, createModelClient } = require('./runtime.cjs');
const { createFastDecider } = require('./decider.cjs');
const { ToolRouter } = require('./tools.cjs');
const { SshAgentAdapter } = require('./ssh-adapter.cjs');
const { TerminalShellExecutor } = require('./terminal-adapter.cjs');
const { SessionHarness } = require('./harness.cjs');
const { RendererGuiBridge } = require('./gui-bridge.cjs');
const { createAuditLogger } = require('./audit.cjs');
const { defaultLocalRoots, normalizeSafetyMode } = require('./policy.cjs');
const { TaskChangeTracker, applyRollback, summarizeRecord } = require('./rollback.cjs');

class AgentManager {
  constructor({ store, send, userDataDir, sshTerminalManager, sftpManager, agentRdpManager, app }) {
    this.store = store;
    this.send = send || (() => {});
    this.userDataDir = userDataDir;
    this.sshTerminalManager = sshTerminalManager || null;
    this.sftpManager = sftpManager || null;
    this.agentRdpManager = agentRdpManager || null;
    this.app = app || null;
    this.runtimes = new Map();
    this.confirms = new Map();
    this.sessions = new Map();
    this.lastStates = new Map();
    this.rollbacks = new Map();
    this.rollbackPath = path.join(userDataDir || os.tmpdir(), 'agent-rollbacks.json');
    this.guiBridge = new RendererGuiBridge({ send: this.send });
    this.audit = createAuditLogger({ filePath: path.join(userDataDir || os.tmpdir(), 'agent-audit.jsonl') });
    this._loadRollbacks();
  }

  _loadRollbacks() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.rollbackPath, 'utf8'));
      if (Array.isArray(raw)) {
        for (const record of raw) {
          if (record && record.taskId) this.rollbacks.set(String(record.taskId), record);
        }
      }
    } catch {}
  }

  _saveRollbacks() {
    try {
      const list = [...this.rollbacks.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 80);
      const trimmed = new Map();
      for (const rec of list) trimmed.set(String(rec.taskId), rec);
      this.rollbacks = trimmed;
      fs.writeFileSync(this.rollbackPath, JSON.stringify(list, null, 2), { mode: 0o600 });
    } catch {}
  }

  saveRollbackRecord(record) {
    if (!record || !record.taskId) return null;
    const next = { ...record, taskId: String(record.taskId), updatedAt: record.updatedAt || new Date().toISOString() };
    this.rollbacks.set(next.taskId, next);
    this._saveRollbacks();
    return summarizeRecord(next);
  }

  getRollbackRecord(taskId) {
    const record = this.rollbacks.get(String(taskId || ''));
    return record ? summarizeRecord(record) : null;
  }

  latestRollbackForSession(sessionId) {
    const wanted = String(sessionId || '');
    let latest = null;
    for (const record of this.rollbacks.values()) {
      if (record.sessionId !== wanted) continue;
      if (!latest || String(record.updatedAt || record.createdAt || '') > String(latest.updatedAt || latest.createdAt || '')) latest = record;
    }
    return latest ? summarizeRecord(latest) : null;
  }

  async rollbackApply(taskId) {
    const id = String(taskId || '');
    const record = this.rollbacks.get(id);
    if (!record) return { ok: false, error: '未找到该任务的回退记录' };
    if (record.status === 'rolled_back') return { ok: false, error: '该任务已经回退过' };
    if (record.status !== 'ready' && record.status !== 'rollback_partial') {
      return { ok: false, error: '该任务没有可回退的远端改动' };
    }
    const protocol = record.protocol || 'ssh';
    const sshConfig = this._sshConfigFor(record.sessionId, record.connectionId, protocol, this.store);
    if (!sshConfig) return { ok: false, error: '连接缺少 SSH 通道配置，无法执行回退' };
    let adapter = null;
    try {
      const existingClient =
        protocol === 'ssh' && this.sshTerminalManager && typeof this.sshTerminalManager.getClientForConnection === 'function'
          ? this.sshTerminalManager.getClientForConnection(record.connectionId)
          : null;
      adapter = new SshAgentAdapter(sshConfig, existingClient ? { client: existingClient } : {});
      await adapter.connect();
      const result = await applyRollback(record, adapter);
      const at = new Date().toISOString();
      record.lastRollback = { at, success: Boolean(result.success), actions: result.actions || [], failures: result.failures || [], error: result.error || '' };
      if (result.success) {
        record.status = 'rolled_back';
        record.rolledBackAt = at;
      } else if ((result.actions || []).length || (result.failures || []).length) {
        record.status = 'rollback_partial';
      }
      record.updatedAt = at;
      this.rollbacks.set(id, record);
      this._saveRollbacks();
      return { ok: Boolean(result.success), taskId: id, error: result.error || '', result, record: summarizeRecord(record) };
    } catch (err) {
      return { ok: false, taskId: id, error: err && err.message ? err.message : String(err), record: summarizeRecord(record) };
    } finally {
      if (adapter && adapter.ownsClient) {
        try {
          adapter.close();
        } catch {}
      }
    }
  }

  _localRoots() {
    const roots = [];
    try {
      if (this.app && typeof this.app.getPath === 'function') {
        roots.push(this.app.getPath('downloads'), this.app.getPath('documents'), this.app.getPath('desktop'));
      }
    } catch {}
    roots.push(...defaultLocalRoots());
    return [...new Set(roots.filter(Boolean).map((p) => path.resolve(p)))];
  }

  _secretsFor(connectionId, agentConfig) {
    const secrets = [];
    if (agentConfig && agentConfig.apiKey) secrets.push(agentConfig.apiKey);
    if (connectionId && this.store) {
      try {
        const pwd = this.store.revealPassword(connectionId);
        if (pwd && pwd.password) secrets.push(pwd.password);
      } catch {}
      try {
        const ssh = this.store.getSshPassword(connectionId);
        if (ssh && ssh.password) secrets.push(ssh.password);
      } catch {}
      try {
        const term = this.store.getTerminalConfig(connectionId);
        if (term) {
          if (term.password) secrets.push(term.password);
          if (term.keyPassphrase) secrets.push(term.keyPassphrase);
          if (term.jump) {
            if (term.jump.password) secrets.push(term.jump.password);
            if (term.jump.passphrase) secrets.push(term.jump.passphrase);
          }
        }
      } catch {}
      try {
        const access = this.store.getSshAccessConfig(connectionId);
        if (access) {
          if (access.password) secrets.push(access.password);
          if (access.passphrase) secrets.push(access.passphrase);
          if (access.jump) {
            if (access.jump.password) secrets.push(access.jump.password);
            if (access.jump.passphrase) secrets.push(access.jump.passphrase);
          }
        }
      } catch {}
      try {
        const rdp = this.store.getRdpConfig(connectionId);
        if (rdp && rdp.password) secrets.push(rdp.password);
      } catch {}
    }
    return [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 3))];
  }

  _sshConfigFor(sessionId, connectionId, protocol, store) {
    if (!connectionId) return null;
    if (protocol === 'ssh') {
      const term = store.getTerminalConfig(connectionId);
      if (term && term.host && term.username) {
        return { ...term, user: term.username };
      }
    }
    return store.getSshAccessConfig(connectionId);
  }

  registerSession(info = {}) {
    const id = String(info.id || '').trim();
    if (!id) return { ok: false, error: '缺少会话标识' };
    this.sessions.set(id, {
      id,
      connectionId: info.connectionId ? String(info.connectionId) : null,
      protocol: ['vnc', 'rdp', 'ssh'].includes(info.protocol) ? info.protocol : 'vnc',
      host: info.host ? String(info.host) : '',
      port: Number(info.port) || 0,
      name: info.name ? String(info.name) : '',
      width: Number(info.width) || 0,
      height: Number(info.height) || 0,
      registeredAt: Date.now(),
    });
    return { ok: true };
  }

  unregisterSession(sessionId) {
    const id = String(sessionId || '').trim();
    if (id) this.sessions.delete(id);
    return { ok: true };
  }

  activeSessions() {
    return [...this.sessions.values()];
  }

  lastState(sessionId) {
    return this.lastStates.get(String(sessionId || '')) || null;
  }

  async observe(sessionId) {
    return this.guiBridge.invoke(String(sessionId || ''), 'gui_screenshot', { fresh: true });
  }

  async start(options = {}) {
    const sessionId = String(options.sessionId || '').trim();
    if (!sessionId) throw new Error('缺少会话标识');
    const task = String(options.task || '').trim();
    if (!task) throw new Error('请输入 Agent 任务');
    if (this.runtimes.has(sessionId)) {
      throw new Error('该会话已有 Agent 任务正在执行，请先停止或等待完成');
    }
    const registered = this.sessions.get(sessionId) || null;
    const mergedSession = { ...(registered || {}), ...(options.session && typeof options.session === 'object' ? options.session : {}) };
    const connectionId = options.connectionId ? String(options.connectionId) : registered && registered.connectionId ? registered.connectionId : null;
    const protocol = ['vnc', 'rdp', 'ssh'].includes(options.protocol)
      ? options.protocol
      : registered && ['vnc', 'rdp', 'ssh'].includes(registered.protocol)
        ? registered.protocol
        : 'vnc';
    const agentConfig = this.store.getAgentConfig();
    const conn = connectionId && this.store ? this.store.listConnections().find((c) => c.id === connectionId) : null;
    const override = conn && conn.agentSafetyMode && conn.agentSafetyMode !== 'inherit' ? normalizeSafetyMode(conn.agentSafetyMode) : null;
    const safetyMode = override || normalizeSafetyMode(options.safetyMode || agentConfig.safetyMode);
    const planMode = options.planMode != null ? Boolean(options.planMode) : Boolean(agentConfig.planMode);
    const secrets = this._secretsFor(connectionId, agentConfig);
    this.audit.secrets = []; // redaction is applied per-entry via explicit secrets below
    const audit = {
      append: (entry) => {
        try {
          const { redactDeep } = require('./redact.cjs');
          const safe = redactDeep(entry, secrets);
          this.audit.append(safe);
        } catch {}
      },
      list: (limit) => this.audit.list(limit),
    };
    const localRoots = this._localRoots();
    const sshConfig = this._sshConfigFor(sessionId, connectionId, protocol, this.store);
    let sshAdapterPromise = null;
    const getSshAdapter = async () => {
      if (!sshConfig) return null;
      if (!sshAdapterPromise) {
        sshAdapterPromise = (async () => {
          const existingClient =
            protocol === 'ssh' && this.sshTerminalManager && typeof this.sshTerminalManager.getClientForConnection === 'function'
              ? this.sshTerminalManager.getClientForConnection(connectionId)
              : null;
          const adapter = new SshAgentAdapter(sshConfig, existingClient ? { client: existingClient } : {});
          await adapter.connect();
          return adapter;
        })();
      }
      try {
        return await sshAdapterPromise;
      } catch (err) {
        sshAdapterPromise = null;
        throw err;
      }
    };

    const guiBridge = this.guiBridge;
    const guiAdapter = protocol === 'ssh'
      ? null
      : { invoke: (tool, args, opts) => guiBridge.invoke(sessionId, tool, args, opts) };

    const terminalProvider = async () => {
      if (!this.sshTerminalManager || typeof this.sshTerminalManager.getRecentOutputByConnection !== 'function') return '';
      return this.sshTerminalManager.getRecentOutputByConnection(connectionId) || '';
    };

    const rdpSessionProvider = () => {
      if (protocol !== 'rdp' || !connectionId || !this.agentRdpManager) return null;
      if (typeof this.agentRdpManager.getSessionByConnection !== 'function') return null;
      const session = this.agentRdpManager.getSessionByConnection(connectionId);
      if (!session) return null;
      return {
        id: session.id,
        command: (args) => this.agentRdpManager.runSessionCommand(session.id, args),
      };
    };
    const harness = new SessionHarness({
      gui: guiAdapter,
      rdpSessionProvider,
      settings: agentConfig,
      sessionId,
      connectionId,
      protocol,
    });

    const termId = options.termId ? String(options.termId) : null;
    const shellExecutor =
      protocol === 'ssh' && this.sshTerminalManager
        ? new TerminalShellExecutor(this.sshTerminalManager, { termId, connectionId })
        : null;
    const tools = new ToolRouter({
      gui: guiAdapter,
      harness,
      sshProvider: getSshAdapter,
      shellProvider: async () => (shellExecutor && shellExecutor.hasSession() ? shellExecutor : null),
      terminalProvider,
      localRoots,
      settings: agentConfig,
    });

    const modelClient = createModelClient({
      baseUrl: agentConfig.baseUrl,
      model: agentConfig.model,
      apiKey: agentConfig.apiKey,
      maxTokens: 4096,
      timeoutMs: agentConfig.modelTimeoutSec * 1000,
    });
    const decider = agentConfig.fastDecider
      ? createFastDecider({
          modelClient,
          model: agentConfig.model,
          enabled: true,
          timeoutMs: Math.min(20000, agentConfig.modelTimeoutSec * 1000),
          maxTokens: 180,
        })
      : null;

    const taskId = crypto.randomUUID();
    const emitToRenderer = (event) => {
      const payload = { ...event, sessionId, taskId: event.taskId || taskId };
      if (payload.type === 'state') {
        const prev = this.lastStates.get(sessionId) || {};
        const next = { ...prev, ...payload, updatedAt: Date.now() };
        if (payload.result != null) delete next.thumb;
        this.lastStates.set(sessionId, next);
      }
      this.send('agent:event', payload);
    };
    const confirm = (payload, { signal } = {}) =>
      new Promise((resolve) => {
        const confirmId = payload.confirmId;
        const entry = {
          sessionId,
          taskId,
          actionHash: payload.actionHash,
          resolve: (result) => {
            this.confirms.delete(confirmId);
            resolve(result);
          },
        };
        this.confirms.set(confirmId, entry);
        if (signal) {
          if (signal.aborted) {
            entry.resolve({ approved: false, actionHash: payload.actionHash, error: '任务已取消' });
            return;
          }
          signal.addEventListener(
            'abort',
            () => {
              if (this.confirms.has(confirmId)) {
                entry.resolve({ approved: false, actionHash: payload.actionHash, error: '任务已取消' });
                emitToRenderer({ type: 'confirm_cancelled', confirmId });
              }
            },
            { once: true }
          );
        }
        emitToRenderer({
          type: 'confirm_request',
          confirmId,
          step: payload.step,
          tool: payload.tool,
          title: payload.title,
          summary: payload.summary,
          args: payload.args,
          risk: payload.risk,
          reason: payload.reason,
          actionHash: payload.actionHash,
          planReview: Boolean(payload.planReview),
        });
      });

    const tracker = new TaskChangeTracker({
      taskId,
      sessionId,
      connectionId,
      sshProvider: getSshAdapter,
      secrets,
      persist: (record) => this.saveRollbackRecord({ ...record, protocol }),
    });

    const runtime = new AgentRuntime({
      taskId,
      modelClient,
      decider,
      tracker,
      tools,
      audit,
      changePlan: options.changePlan || null,
      emit: emitToRenderer,
      confirm,
      settings: {
        maxSteps: agentConfig.maxSteps,
        stepTimeoutSec: agentConfig.stepTimeoutSec,
        taskTimeoutSec: agentConfig.timeoutSec,
        modelTimeoutSec: agentConfig.modelTimeoutSec,
        safetyMode,
        vision: agentConfig.vision,
        localRoots,
        planMode,
        autoCompact: agentConfig.autoCompact,
        permissionRules: agentConfig.permissionRules,
      },
      session: {
        id: sessionId,
        connectionId,
        protocol,
        host: mergedSession.host ? mergedSession.host : conn ? conn.host : '',
        port: mergedSession.port ? mergedSession.port : conn ? conn.port : 0,
        name: mergedSession.name ? mergedSession.name : conn ? conn.name : '',
        width: mergedSession.width ? mergedSession.width : 0,
        height: mergedSession.height ? mergedSession.height : 0,
        hasSsh: Boolean(sshConfig && sshConfig.host && (sshConfig.user || sshConfig.username)),
        ssh:
          sshConfig && sshConfig.host && (sshConfig.user || sshConfig.username)
            ? {
                source: sshConfig.source || 'ssh',
                host: sshConfig.host,
                port: sshConfig.port || 22,
                user: sshConfig.user || sshConfig.username,
              }
            : null,
      },
      secrets,
    });

    this.runtimes.set(sessionId, { runtime, taskId, connectionId, sshAdapterPromise, getSshAdapter });
    emitToRenderer({ type: 'state', status: 'starting', task, safetyMode, planMode });

    runtime
      .run(task)
      .catch(() => {})
      .finally(() => {
        const active = this.runtimes.get(sessionId);
        if (active && active.taskId === taskId) this.runtimes.delete(sessionId);
        this.guiBridge.cancelSession(sessionId);
        for (const [cid, entry] of [...this.confirms.entries()]) {
          if (entry.taskId === taskId) {
            this.confirms.delete(cid);
            try {
              entry.resolve({ approved: false, error: '任务已结束' });
            } catch {}
          }
        }
        (async () => {
          try {
            const adapter = sshAdapterPromise ? await sshAdapterPromise : null;
            // Close only adapters we connected ourselves; reused terminal clients stay open.
            if (adapter && adapter.ownsClient) adapter.close();
          } catch {}
        })();
      });

    return { ok: true, taskId };
  }

  cancel(sessionId) {
    const active = this.runtimes.get(String(sessionId || ''));
    if (!active) return { canceled: false };
    active.runtime.cancel();
    this.guiBridge.cancelSession(String(sessionId || ''));
    for (const [cid, entry] of [...this.confirms.entries()]) {
      if (entry.taskId === active.taskId) {
        this.confirms.delete(cid);
        try {
          entry.resolve({ approved: false, actionHash: entry.actionHash, error: '任务已取消' });
        } catch {}
      }
    }
    return { canceled: true };
  }

  cancelAll() {
    for (const sessionId of [...this.runtimes.keys()]) {
      try {
        this.cancel(sessionId);
      } catch {}
    }
    this.guiBridge.cancelAll();
  }

  respondConfirm(confirmId, approved, actionHash, feedback) {
    const entry = this.confirms.get(String(confirmId || ''));
    if (!entry) return { ok: false, error: '确认请求不存在或已过期' };
    this.confirms.delete(String(confirmId));
    const note = typeof feedback === 'string' ? feedback.trim().slice(0, 2000) : '';
    entry.resolve({
      approved: Boolean(approved),
      actionHash: typeof actionHash === 'string' ? actionHash : entry.actionHash,
      ...(note ? { feedback: note } : {}),
    });
    return { ok: true };
  }

  respondUi(requestId, result) {
    return this.guiBridge.respond(requestId, result);
  }

  status(sessionId) {
    const active = this.runtimes.get(String(sessionId || ''));
    return { running: Boolean(active), taskId: active ? active.taskId : null };
  }

  auditLog(limit = 100) {
    return this.audit.list(limit);
  }

  rdpAgentCommand(rdpId, args) {
    if (!this.agentRdpManager || typeof this.agentRdpManager.runSessionCommand !== 'function') {
      return { success: false, error: '当前 RDP 引擎不支持 Agent 命令' };
    }
    const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
    if (!list.length || !['automate', 'locate'].includes(list[0])) {
      return { success: false, error: '不支持的 Agent RDP 命令' };
    }
    return this.agentRdpManager.runSessionCommand(rdpId, list);
  }
}

module.exports = { AgentManager };
