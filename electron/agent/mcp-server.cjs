const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SERVER_NAME = 'lumina-vnc';
const SERVER_VERSION = '1.5.0';
const DEFAULT_MCP_PORT = 8766;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function jsonResponse(res, status, payload) {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function toolDefinitions() {
  return [
    {
      name: 'lumina_sessions',
      description: 'List currently connected Lumina sessions that can be controlled by the Agent.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'lumina_run_task',
      description: 'Start a remote control task on a connected Lumina session (uses the same Agent runtime, safety policy, confirmations and audit log as the UI).',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string', description: 'Session id from lumina_sessions' },
          connection_id: { type: 'string', description: 'Optional connection id when session_id is omitted' },
          task: { type: 'string', description: 'Task text in natural language' },
          safety_mode: { type: 'string', enum: ['always', 'necessary', 'full'] },
          plan_mode: { type: 'boolean' },
        },
        required: ['task'],
      },
    },
    {
      name: 'lumina_task_status',
      description: 'Get the running state and latest state/report of the Agent task for a session.',
      inputSchema: {
        type: 'object',
        properties: { session_id: { type: 'string' } },
        required: ['session_id'],
      },
    },
    {
      name: 'lumina_stop',
      description: 'Cancel the running Agent task on a session.',
      inputSchema: {
        type: 'object',
        properties: { session_id: { type: 'string' } },
        required: ['session_id'],
      },
    },
    {
      name: 'lumina_observe',
      description: 'Observe a connected session: returns the latest screenshot image plus frame metadata (no input is sent).',
      inputSchema: {
        type: 'object',
        properties: { session_id: { type: 'string' } },
        required: ['session_id'],
      },
    },
  ];
}

class LuminaMcpServer {
  constructor({ agentManager, dataDir, port = DEFAULT_MCP_PORT, token = '' } = {}) {
    this.agentManager = agentManager;
    this.dataDir = dataDir || process.cwd();
    const requested = Number(port);
    this.requestedPort = Number.isFinite(requested) && requested >= 0 ? requested : DEFAULT_MCP_PORT;
    this.port = this.requestedPort;
    this.token = String(token || process.env.LUMINA_MCP_TOKEN || '').trim();
    if (this.token.length < 32) this.token = crypto.randomBytes(24).toString('hex');
    this.server = null;
    this.infoPath = path.join(this.dataDir, 'mcp.json');
  }

  _authorized(req) {
    const header = String(req.headers.authorization || '');
    const expected = `Bearer ${this.token}`;
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  _sessionFor(args = {}) {
    if (!this.agentManager || typeof this.agentManager.activeSessions !== 'function') return null;
    const sessions = this.agentManager.activeSessions();
    const wanted = String(args.session_id || '').trim();
    if (wanted) return sessions.find((s) => s.id === wanted) || null;
    const connId = String(args.connection_id || '').trim();
    if (connId) return sessions.find((s) => s.connectionId === connId) || null;
    return null;
  }

  async _callTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    const mgr = this.agentManager;
    if (name === 'lumina_sessions') {
      const sessions = mgr && typeof mgr.activeSessions === 'function' ? mgr.activeSessions() : [];
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                sessions: sessions.map((s) => ({
                  id: s.id,
                  name: s.name || '',
                  protocol: s.protocol || '',
                  host: s.host || '',
                  port: s.port || 0,
                  connectionId: s.connectionId || null,
                  width: s.width || 0,
                  height: s.height || 0,
                })),
              },
              null,
              2
            ),
          },
        ],
      };
    }
    if (name === 'lumina_run_task') {
      const task = String(a.task || '').trim();
      if (!task) return { isError: true, content: [{ type: 'text', text: 'task 不能为空' }] };
      const session = this._sessionFor(a);
      if (!session) {
        return {
          isError: true,
          content: [{ type: 'text', text: '未找到已连接的会话：请先传入 lumina_sessions 返回的 session_id，或先连接对应会话并保持该会话属于其游戏工作区。' }],
        };
      }
      if (mgr && typeof mgr.status === 'function' && mgr.status(session.id).running) {
        return { isError: true, content: [{ type: 'text', text: `会话 ${session.id} 已有 Agent 任务正在运行；请先 lumina_stop 或等待完成。` }] };
      }
      const res = await mgr.start({
        sessionId: session.id,
        connectionId: session.connectionId || null,
        protocol: session.protocol || 'vnc',
        task,
        safetyMode: a.safety_mode,
        planMode: a.plan_mode,
        session,
      });
      return { content: [{ type: 'text', text: JSON.stringify({ ok: Boolean(res && res.ok), taskId: res && res.taskId, sessionId: session.id }) }] };
    }
    if (name === 'lumina_task_status') {
      const session = this._sessionFor(a);
      if (!session) return { isError: true, content: [{ type: 'text', text: '未找到指定会话' }] };
      const status = mgr && typeof mgr.status === 'function' ? mgr.status(session.id) : { running: false, taskId: null };
      const lastState = mgr && typeof mgr.lastState === 'function' ? mgr.lastState(session.id) : null;
      return { content: [{ type: 'text', text: JSON.stringify({ sessionId: session.id, ...status, lastState }, null, 2) }] };
    }
    if (name === 'lumina_stop') {
      const session = this._sessionFor(a);
      if (!session) return { isError: true, content: [{ type: 'text', text: '未找到指定会话' }] };
      const res = mgr && typeof mgr.cancel === 'function' ? mgr.cancel(session.id) : { canceled: false };
      return { content: [{ type: 'text', text: JSON.stringify({ sessionId: session.id, ...res }) }] };
    }
    if (name === 'lumina_observe') {
      const session = this._sessionFor(a);
      if (!session) return { isError: true, content: [{ type: 'text', text: '未找到指定会话' }] };
      const res = await mgr.observe(session.id);
      if (!res || !res.success) {
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ success: false, error: (res && res.error) || '无法截取远程画面' }) }] };
      }
      const meta = { ...res };
      delete meta.image;
      delete meta.thumb;
      const content = [];
      if (typeof res.image === 'string' && res.image.startsWith('data:image/')) {
        const match = res.image.match(/^data:(image\/[a-z+]+);base64,(.*)$/i);
        if (match) {
          content.push({ type: 'image', data: match[2], mimeType: match[1] });
        }
      }
      content.push({ type: 'text', text: JSON.stringify(meta) });
      return { content };
    }
    return { isError: true, content: [{ type: 'text', text: `未知工具：${name}` }] };
  }

  async _handleRpc(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: (params && params.protocolVersion) || '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      };
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || isNotification) {
      return null;
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: toolDefinitions() } };
    if (method === 'tools/call') {
      try {
        const result = await this._callTool(String(params && params.name ? params.name : ''), (params && params.arguments) || {});
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: String(err && err.message ? err.message : err) }] },
        };
      }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  async _handleRequest(req, res) {
    if (req.method === 'GET') {
      jsonResponse(res, 405, { error: 'MCP endpoint expects POST /mcp' });
      return;
    }
    if (req.method !== 'POST' || !String(req.url || '').startsWith('/mcp')) {
      jsonResponse(res, 404, { error: 'Not found' });
      return;
    }
    if (!this._authorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    let body = '';
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk.toString('utf8');
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) tooLarge = true;
    });
    req.on('end', async () => {
      if (tooLarge) {
        jsonResponse(res, 413, { error: 'request too large' });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(body || '{}');
      } catch {
        jsonResponse(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      try {
        if (Array.isArray(parsed)) {
          const replies = [];
          for (const item of parsed) {
            const reply = await this._handleRpc(item);
            if (reply) replies.push(reply);
          }
          if (!replies.length) {
            res.writeHead(202);
            res.end();
            return;
          }
          jsonResponse(res, 200, replies);
          return;
        }
        const reply = await this._handleRpc(parsed);
        if (!reply) {
          res.writeHead(202);
          res.end();
          return;
        }
        jsonResponse(res, 200, reply);
      } catch (err) {
        jsonResponse(res, 500, { jsonrpc: '2.0', id: parsed && parsed.id != null ? parsed.id : null, error: { code: -32603, message: String(err && err.message ? err.message : err) } });
      }
    });
  }

  async start() {
    if (this.server) return this.info();
    await new Promise((resolve, reject) => {
      const attempt = (port, remaining) => {
        const srv = http.createServer((req, res) => {
          this._handleRequest(req, res).catch((err) => {
            try {
              jsonResponse(res, 500, { error: String(err && err.message ? err.message : err) });
            } catch {}
          });
        });
        srv.on('error', (err) => {
          if (err && err.code === 'EADDRINUSE' && remaining > 0) {
            attempt(port + 1, remaining - 1);
            return;
          }
          reject(err);
        });
        srv.listen(port, '127.0.0.1', () => {
          this.server = srv;
          const addr = srv.address();
          this.port = addr && typeof addr === 'object' ? addr.port : port;
          resolve();
        });
      };
      attempt(this.requestedPort, 8);
    });
    const info = this.info();
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.infoPath, JSON.stringify(info, null, 2), { mode: 0o600 });
    } catch {}
    return info;
  }

  info() {
    return {
      name: SERVER_NAME,
      url: `http://127.0.0.1:${this.port}/mcp`,
      port: this.port,
      token: this.token,
      auth: 'Authorization: Bearer <token>',
      infoPath: this.infoPath,
    };
  }

  stop() {
    if (this.server) {
      try {
        this.server.close();
      } catch {}
      this.server = null;
    }
    try {
      if (fs.existsSync(this.infoPath)) fs.unlinkSync(this.infoPath);
    } catch {}
  }
}

module.exports = { LuminaMcpServer, toolDefinitions, SERVER_NAME, SERVER_VERSION, DEFAULT_MCP_PORT };
