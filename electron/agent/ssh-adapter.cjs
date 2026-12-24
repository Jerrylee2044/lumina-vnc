const fs = require('fs');
const os = require('os');
const path = require('path');
const remotePath = path.posix;
const { connectSshWithJump, closeSshClient } = require('../ssh-connect.cjs');

const MAX_OUTPUT_BYTES = 256 * 1024;

function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function normalizeRemote(input, cwd = '/') {
  let value = String(input == null ? '' : input).replace(/\\/g, '/').trim();
  if (!value) value = cwd || '/';
  if (value.startsWith('~/')) value = value.slice(2);
  if (!value.startsWith('/')) value = remotePath.join(cwd || '/', value);
  value = remotePath.normalize(value);
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return value || '/';
}

function buildStatusScript() {
  return [
    'echo HOSTNAME=$(hostname 2>/dev/null)',
    'echo OS="$( (grep -E \'^PRETTY_NAME=\' /etc/os-release 2>/dev/null | head -1 | cut -d= -f2-) 2>/dev/null)"',
    'echo KERNEL=$(uname -r 2>/dev/null)',
    'echo UPTIME="$(uptime -p 2>/dev/null || uptime 2>/dev/null)"',
    'echo LOAD=$(cat /proc/loadavg 2>/dev/null | cut -d" " -f1-3)',
    'echo MEM=$(grep -E "^(MemTotal|MemAvailable|MemFree):" /proc/meminfo 2>/dev/null | awk \'{printf "%s ", $2}\')',
    'echo DISK=$(df -Pk / 2>/dev/null | awk \'NR==2{printf "%s %s", $2, $3}\')',
    'echo NPROC=$(nproc 2>/dev/null)',
  ].join('; ');
}

function buildStatusCommand() {
  return `LC_ALL=C sh -c '${buildStatusScript().replace(/'/g, "'\\''")}'`;
}

function parseProcessOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter(Boolean);
  const processes = [];
  for (const line of lines.slice(1)) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    processes.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      user: m[3],
      cpu: Number(m[4]),
      mem: Number(m[5]),
      state: m[6],
      name: m[7],
      command: m[8].slice(0, 160),
    });
  }
  return processes;
}

function buildProcessListScript(limit = 30) {
  const n = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 30));
  return `ps -eo pid,ppid,user,%cpu,%mem,stat,comm,args --sort=-%cpu 2>/dev/null | head -n ${n + 1}`;
}

function buildProcessListCommand(limit = 30) {
  return `LC_ALL=C ${buildProcessListScript(limit)}`;
}

function parseStatusOutput(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = {
    hostname: '',
    os: '',
    kernel: '',
    uptime: '',
    load: null,
    memory: null,
    disk: null,
    cpuCount: null,
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('HOSTNAME=')) out.hostname = line.slice(9);
    else if (line.startsWith('OS=')) out.os = line.slice(3);
    else if (line.startsWith('KERNEL=')) out.kernel = line.slice(7);
    else if (line.startsWith('UPTIME=')) out.uptime = line.slice(7);
    else if (line.startsWith('LOAD=')) {
      const parts = line.slice(5).split(/\s+/).map(Number);
      if (parts.length >= 3 && parts.every(Number.isFinite)) out.load = { load1: parts[0], load5: parts[1], load15: parts[2] };
    } else if (line.startsWith('MEM=')) {
      const parts = line.slice(4).split(/\s+/).map(Number);
      if (parts.length >= 2) {
        const total = parts[0] * 1024;
        const avail = parts[1] * 1024;
        out.memory = { total, used: Math.max(0, total - avail), available: avail, percent: total > 0 ? Math.round(((total - avail) / total) * 100) : 0 };
      }
    } else if (line.startsWith('DISK=')) {
      const parts = line.slice(5).split(/\s+/).map(Number);
      if (parts.length >= 2) {
        const total = parts[0] * 1024;
        const used = parts[1] * 1024;
        out.disk = { total, used, percent: total > 0 ? Math.round((used / total) * 100) : 0 };
      }
    } else if (line.startsWith('NPROC=')) {
      const n = Number(line.slice(6));
      if (Number.isFinite(n)) out.cpuCount = n;
    }
  }
  return out;
}

class SshAgentAdapter {
  constructor(config, options = {}) {
    this.config = config;
    this.client = options.client || null;
    this.ownsClient = !options.client;
    this.sftp = null;
    this.cwd = '/';
    this.closed = false;
    this.connectFn = options.connect || connectSshWithJump;
  }

  async connect() {
    if (this.client) return this;
    if (!this.config || !this.config.host || !(this.config.user || this.config.username)) {
      throw new Error('当前连接未配置 SSH 账号，无法使用 SSH / SFTP 能力');
    }
    const cfg = { ...this.config, user: this.config.user || this.config.username };
    this.client = await this.connectFn(cfg, 'Agent ');
    this.client.on('error', () => {});
    this.client.on('close', () => {
      this.closed = true;
    });
    try {
      const resolved = await new Promise((resolve, reject) => {
        this.client.sftp((err, sftp) => {
          if (err) reject(err);
          else resolve(sftp);
        });
      });
      this.sftp = resolved;
      try {
        const home = await sftpCall(this.sftp, 'realpath', '.');
        this.cwd = normalizeRemote(home || '/');
      } catch {
        this.cwd = '/';
      }
    } catch {
      this.sftp = null;
    }
    return this;
  }

  async _ensureSftp() {
    if (!this.client) await this.connect();
    if (this.sftp) return this.sftp;
    this.sftp = await new Promise((resolve, reject) => {
      this.client.sftp((err, sftp) => {
        if (err) reject(new Error(`无法启动 SFTP 子系统：${err.message || '服务器未启用 SFTP'}`));
        else resolve(sftp);
      });
    });
    return this.sftp;
  }

  exec(command, { timeoutMs = 20000, signal } = {}) {
    return new Promise((resolve) => {
      if (this.closed || !this.client) {
        resolve({ success: false, error: 'SSH 连接已关闭' });
        return;
      }
      const started = Date.now();
      let settled = false;
      let stdout = '';
      let stderr = '';
      let truncated = false;
      let streamRef = null;
      let timer = null;
      let onAbort = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve({ ...result, stdout, stderr, truncated, durationMs: Date.now() - started });
      };
      const abort = (reason, timedOut = false) => {
        try {
          streamRef?.close?.();
        } catch {}
        finish({ success: false, exitCode: null, error: reason, timedOut });
      };
      timer = setTimeout(() => abort(`命令执行超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`, true), Math.max(100, timeoutMs));
      if (signal) {
        if (signal.aborted) {
          abort('任务已取消');
          return;
        }
        onAbort = () => abort('任务已取消');
        signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        this.client.exec(command, (err, stream) => {
          if (err) {
            finish({ success: false, exitCode: null, error: err.message || 'SSH 执行失败' });
            return;
          }
          streamRef = stream;
          if (settled) {
            try {
              stream.close();
            } catch {}
            return;
          }
          let exitCode = null;
          const append = (target, chunk) => {
            const text = chunk.toString('utf8');
            if ((target === 'out' ? stdout.length : stderr.length) + text.length > MAX_OUTPUT_BYTES) {
              truncated = true;
              return;
            }
            if (target === 'out') stdout += text;
            else stderr += text;
          };
          stream.on('data', (chunk) => append('out', chunk));
          stream.stderr.on('data', (chunk) => append('err', chunk));
          stream.on('exit', (code) => {
            exitCode = typeof code === 'number' ? code : null;
          });
          stream.on('close', (code) => {
            const finalCode = exitCode != null ? exitCode : typeof code === 'number' ? code : null;
            finish({
              success: finalCode === 0,
              exitCode: finalCode,
              error: finalCode === 0 ? '' : finalCode == null ? '命令执行结束但未返回退出码' : `命令退出码 ${finalCode}`,
            });
          });
          stream.on('error', (streamErr) => {
            finish({ success: false, exitCode, error: streamErr.message || 'SSH 命令流错误' });
          });
        });
      } catch (err) {
        finish({ success: false, exitCode: null, error: err.message || 'SSH 执行失败' });
      }
    });
  }

  async systemStatus({ signal } = {}) {
    const res = await this.exec(buildStatusCommand(), { timeoutMs: 10000, signal });
    if (!res.success) return { success: false, error: res.error || res.stderr || '采集系统状态失败' };
    return { success: true, ...parseStatusOutput(res.stdout) };
  }

  async listProcesses({ limit = 30, signal } = {}) {
    const res = await this.exec(buildProcessListCommand(limit), { timeoutMs: 10000, signal });
    if (!res.success) return { success: false, error: res.error || res.stderr || '读取进程列表失败' };
    return { success: true, processes: parseProcessOutput(res.stdout), truncated: res.truncated };
  }

  async list(pathInput, { signal } = {}) {
    const sftp = await this._ensureSftp();
    const dir = normalizeRemote(pathInput || this.cwd, this.cwd);
    const list = await sftpCall(sftp, 'readdir', dir);
    const entries = [];
    for (const item of Array.isArray(list) ? list : []) {
      if (item.filename === '.' || item.filename === '..') continue;
      const attrs = item.attrs || {};
      let type = attrs.isDirectory && attrs.isDirectory() ? 'dir' : attrs.isFile && attrs.isFile() ? 'file' : 'other';
      if (attrs.isSymbolicLink && attrs.isSymbolicLink()) type = 'link';
      entries.push({
        name: item.filename,
        path: remotePath.join(dir, item.filename),
        type,
        size: Number(attrs.size) || 0,
        mtime: (Number(attrs.mtime) || 0) * 1000,
      });
    }
    entries.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name));
    return { success: true, path: dir, entries: entries.slice(0, 300), total: entries.length };
  }

  async readFile(pathInput, { maxBytes = 64000 } = {}) {
    const sftp = await this._ensureSftp();
    const target = normalizeRemote(pathInput, this.cwd);
    const st = await sftpCall(sftp, 'stat', target);
    const size = Number(st.size) || 0;
    const limit = Math.min(512 * 1024, Math.max(1024, Number(maxBytes) || 64000));
    if (size > limit) {
      return { success: false, error: `文件过大（${size} 字节），超过读取上限 ${limit} 字节` };
    }
    const buf = await sftpCall(sftp, 'readFile', target);
    const content = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
    return { success: true, path: target, size, content, truncated: false };
  }

  async writeFile(pathInput, content, { append = false } = {}) {
    const sftp = await this._ensureSftp();
    const target = normalizeRemote(pathInput, this.cwd);
    const data = String(content == null ? '' : content);
    if (append) {
      let existing = '';
      try {
        const buf = await sftpCall(sftp, 'readFile', target);
        existing = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf || '');
      } catch {}
      await sftpCall(sftp, 'writeFile', target, existing + data);
    } else {
      await sftpCall(sftp, 'writeFile', target, data);
    }
    const st = await sftpCall(sftp, 'stat', target);
    return { success: true, path: target, bytes: Buffer.byteLength(data, 'utf8'), size: Number(st.size) || 0, verified: true };
  }

  async uploadFile(localPath, remoteTarget) {
    const sftp = await this._ensureSftp();
    const target = normalizeRemote(remoteTarget, this.cwd);
    const st = fs.statSync(localPath);
    if (!st.isFile()) throw new Error('本地路径不是文件');
    await new Promise((resolve, reject) => {
      sftp.fastPut(localPath, target, (err) => (err ? reject(new Error(`上传失败：${err.message || err}`)) : resolve()));
    });
    return { success: true, localPath, remotePath: target, bytes: st.size, verified: true };
  }

  async downloadFile(remoteInput, localPath) {
    const sftp = await this._ensureSftp();
    const source = normalizeRemote(remoteInput, this.cwd);
    const st = await sftpCall(sftp, 'stat', source);
    if (st.isDirectory && st.isDirectory()) throw new Error('下载目标必须是文件，不支持递归下载目录');
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    await new Promise((resolve, reject) => {
      sftp.fastGet(source, localPath, (err) => (err ? reject(new Error(`下载失败：${err.message || err}`)) : resolve()));
    });
    return { success: true, remotePath: source, localPath, bytes: Number(st.size) || 0, verified: true };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sftp?.end?.();
    } catch {}
    this.sftp = null;
    if (this.ownsClient && this.client) {
      try {
        closeSshClient(this.client);
      } catch {}
    }
    this.client = null;
  }
}

module.exports = { SshAgentAdapter, parseStatusOutput, parseProcessOutput, buildStatusScript, buildStatusCommand, buildProcessListScript, buildProcessListCommand, normalizeRemote, MAX_OUTPUT_BYTES };
