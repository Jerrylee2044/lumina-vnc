const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('ssh2');
const { friendlySshError } = require('./ssh-forward.cjs');

const POLL_INTERVAL_MS = 2000;
const SLOW_POLL_EVERY = 5;
const COMMAND_TIMEOUT_MS = 6000;

function buildMetricsCommand(includeSlow) {
  const slow = includeSlow ? '; df -Pk /; cat /proc/loadavg' : '';
  return `LC_ALL=C sh -c 'head -n 1 /proc/stat; grep -E "^(MemTotal|MemFree|MemAvailable|Buffers|Cached):" /proc/meminfo${slow}'`;
}

function expandHome(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function parseCpuCounters(line) {
  const fields = line.trim().split(/\s+/).slice(1).map(Number);
  if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) return null;
  const idle = fields[3] + (fields[4] || 0);
  const total = fields.slice(0, 8).reduce((sum, n) => sum + n, 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  return { total, idle };
}

function parseMetrics(text) {
  const lines = String(text || '').split(/\r?\n/);
  let cpuCounters = null;
  let memTotalKb = 0;
  let memAvailKb = 0;
  let memFreeKb = 0;
  let buffersKb = 0;
  let cachedKb = 0;
  let diskTotalKb = 0;
  let diskUsedKb = 0;
  let load = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!cpuCounters && line.startsWith('cpu ')) {
      cpuCounters = parseCpuCounters(line);
      continue;
    }
    const memMatch = /^(MemTotal|MemAvailable|MemFree|Buffers|Cached):\s+(\d+)\s+kB/.exec(line);
    if (memMatch) {
      const kb = Number(memMatch[2]);
      if (memMatch[1] === 'MemTotal') memTotalKb = kb;
      else if (memMatch[1] === 'MemAvailable') memAvailKb = kb;
      else if (memMatch[1] === 'MemFree') memFreeKb = kb;
      else if (memMatch[1] === 'Buffers') buffersKb = kb;
      else if (memMatch[1] === 'Cached') cachedKb = kb;
      continue;
    }
    const dfMatch = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+(.+)$/.exec(line);
    if (dfMatch && !diskTotalKb) {
      diskTotalKb = Number(dfMatch[2]);
      diskUsedKb = Number(dfMatch[3]);
      continue;
    }
    const loadMatch = /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+\d+\/\d+/.exec(line);
    if (loadMatch && !load) {
      load = { load1: Number(loadMatch[1]), load5: Number(loadMatch[2]), load15: Number(loadMatch[3]) };
    }
  }

  if (!memAvailKb) memAvailKb = memFreeKb + buffersKb + cachedKb;
  return {
    cpuCounters,
    memTotal: memTotalKb * 1024,
    memUsed: Math.max(0, (memTotalKb - memAvailKb) * 1024),
    diskTotal: diskTotalKb * 1024,
    diskUsed: diskUsedKb * 1024,
    load,
  };
}

function percentOf(used, total) {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

class RemoteMonitorManager {
  constructor(emit) {
    this.emit = emit;
    this.sessions = new Map();
  }

  async start(config) {
    const host = String(config.host || '').trim();
    const port = Number.parseInt(config.port, 10) || 22;
    const user = String(config.user || '').trim();
    if (!host) throw new Error('资源监控未配置 SSH 主机');
    if (!user) throw new Error('资源监控未配置 SSH 用户名');

    const authMode = config.authMode === 'password' ? 'password' : 'key';
    const connectOptions = {
      host,
      port,
      username: user,
      readyTimeout: 15000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
    };

    if (authMode === 'password') {
      const password = String(config.password || '');
      if (!password) throw new Error('资源监控未填写 SSH 密码，请在连接编辑器中补充');
      connectOptions.password = password;
    } else {
      const keyPath = expandHome(config.keyPath);
      let privateKey = '';
      if (keyPath) {
        try {
          privateKey = fs.readFileSync(keyPath, 'utf8');
        } catch {
          throw new Error(`SSH 私钥文件不存在或无法读取：${keyPath}`);
        }
      }
      if (privateKey) {
        connectOptions.privateKey = privateKey;
      } else if (process.env.SSH_AUTH_SOCK) {
        connectOptions.agent = process.env.SSH_AUTH_SOCK;
      } else {
        throw new Error('资源监控使用密钥认证时必须填写私钥路径或启用 ssh-agent');
      }
    }

    const client = new Client();
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          try {
            client.end();
          } catch {}
          reject(err);
        } else {
          resolve();
        }
      };
      const timer = setTimeout(() => {
        finish(Object.assign(new Error('SSH 连接超时'), { code: 'ETIMEDOUT' }));
      }, 19000);
      client.once('ready', () => finish(null));
      client.once('error', (err) => {
        const error = new Error(friendlySshError(err, host, port));
        error.friendly = error.message;
        finish(error);
      });
      client.once('close', () => {
        if (!settled) finish(Object.assign(new Error('SSH 连接在就绪前被关闭'), { code: 'ECONNRESET' }));
      });
      client.once('keyboard-interactive', (_name, _instructions, _lang, prompts, finishPrompt) => {
        finishPrompt(prompts.map(() => String(config.password || '')));
      });
      try {
        client.connect(connectOptions);
      } catch (err) {
        finish(err);
      }
    });

    const id = crypto.randomUUID();
    const session = {
      id,
      connectionId: config.connectionId || null,
      client,
      timer: null,
      closed: false,
      inflight: false,
      prevCpu: null,
      lastError: '',
      pollCount: 0,
      lastDiskTotal: 0,
      lastDiskUsed: 0,
      lastLoad: null,
    };
    this.sessions.set(id, session);

    const emitError = (message) => {
      if (session.closed) return;
      session.lastError = message;
      this.emit('monitor:stats', {
        monitorId: id,
        connectionId: session.connectionId,
        status: 'error',
        at: Date.now(),
        error: message,
      });
    };

    const poll = () => {
      if (session.closed || session.inflight) return;
      session.inflight = true;
      let finished = false;
      const done = () => {
        finished = true;
        session.inflight = false;
      };
      const timeout = setTimeout(() => {
        if (finished) return;
        done();
      }, COMMAND_TIMEOUT_MS);
      const includeSlow = session.pollCount % SLOW_POLL_EVERY === 0;
      session.pollCount += 1;
      client.exec(buildMetricsCommand(includeSlow), (err, stream) => {
        if (err) {
          clearTimeout(timeout);
          done();
          emitError(`采集远程资源失败：${err.message || 'SSH 执行失败'}`);
          return;
        }
        let output = '';
        stream.on('data', (chunk) => {
          output += chunk.toString('utf8');
        });
        stream.stderr.on('data', () => {});
        stream.once('close', () => {
          clearTimeout(timeout);
          if (finished || session.closed) return;
          done();
          try {
            const parsed = parseMetrics(output);
            let cpuPercent = 0;
            if (parsed.cpuCounters) {
              const prev = session.prevCpu;
              const cur = parsed.cpuCounters;
              if (prev && cur.total > prev.total) {
                cpuPercent = (1 - (cur.idle - prev.idle) / (cur.total - prev.total)) * 100;
              } else {
                cpuPercent = (1 - cur.idle / cur.total) * 100;
              }
              session.prevCpu = cur;
            }
            cpuPercent = Math.max(0, Math.min(100, cpuPercent));
            const memPercent = percentOf(parsed.memUsed, parsed.memTotal);
            if (parsed.diskTotal > 0) {
              session.lastDiskTotal = parsed.diskTotal;
              session.lastDiskUsed = parsed.diskUsed;
            }
            if (parsed.load) session.lastLoad = parsed.load;
            const diskPercent = percentOf(session.lastDiskUsed, session.lastDiskTotal);
            const load = session.lastLoad;
            session.lastError = '';
            this.emit('monitor:stats', {
              monitorId: id,
              connectionId: session.connectionId,
              status: 'ok',
              at: Date.now(),
              cpuPercent: Math.round(cpuPercent * 10) / 10,
              memTotal: parsed.memTotal,
              memUsed: parsed.memUsed,
              memPercent: Math.round(memPercent * 10) / 10,
              diskTotal: session.lastDiskTotal,
              diskUsed: session.lastDiskUsed,
              diskPercent: Math.round(diskPercent * 10) / 10,
              load1: load ? load.load1 : null,
              load5: load ? load.load5 : null,
              load15: load ? load.load15 : null,
            });
          } catch (parseErr) {
            emitError(`解析远程资源数据失败：${parseErr.message || '未知错误'}`);
          }
        });
        stream.on('error', (streamErr) => {
          clearTimeout(timeout);
          if (finished || session.closed) return;
          done();
          emitError(`采集远程资源失败：${streamErr.message || '流错误'}`);
        });
      });
    };

    session.timer = setInterval(poll, POLL_INTERVAL_MS);
    poll();

    client.on('error', (err) => {
      if (session.closed) return;
      emitError(friendlySshError(err, host, port));
    });
    client.on('close', () => {
      if (session.closed) return;
      this._cleanup(session);
      emitError('SSH 监控连接已断开');
    });

    return { monitorId: id, intervalMs: POLL_INTERVAL_MS };
  }

  _cleanup(session) {
    if (session.closed) return;
    session.closed = true;
    if (session.timer) clearInterval(session.timer);
    session.timer = null;
    this.sessions.delete(session.id);
    try {
      session.client.end();
    } catch {}
  }

  stop(monitorId) {
    const session = this.sessions.get(String(monitorId || ''));
    if (!session) return { stopped: false };
    this._cleanup(session);
    return { stopped: true };
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      try {
        this._cleanup(session);
      } catch {}
    }
  }
}

module.exports = { RemoteMonitorManager, parseMetrics };
