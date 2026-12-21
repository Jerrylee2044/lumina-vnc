const fs = require('fs');
const os = require('os');
const path = require('path');
const remotePath = path.posix;
const crypto = require('crypto');
const { app, dialog } = require('electron');
const { Client } = require('ssh2');
const { friendlySshError } = require('./ssh-forward.cjs');
const { connectSshWithJump, closeSshClient } = require('./ssh-connect.cjs');

function expandHome(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function normalizeRemotePath(input, fallback = '/') {
  let value = String(input == null ? '' : input).replace(/\\/g, '/').trim();
  if (!value) value = fallback || '/';
  if (!value.startsWith('/')) value = `/${value}`;
  value = remotePath.normalize(value);
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return value || '/';
}

function parentRemotePath(value) {
  const normalized = normalizeRemotePath(value);
  if (normalized === '/') return '/';
  const parent = remotePath.dirname(normalized);
  return parent || '/';
}

function friendlySftpError(err, target = '') {
  const message = String((err && err.message) || err || 'SFTP 操作失败');
  const code = err && err.code;
  if (code === 2 || /no such file/i.test(message)) return `路径不存在：${target || '目标路径'}`;
  if (code === 3 || /permission denied/i.test(message)) return `没有权限访问：${target || '目标路径'}`;
  if (/failure/i.test(message) && target) return `SFTP 操作失败：${target}`;
  return message || 'SFTP 操作失败';
}

function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

async function statPath(sftp, target) {
  return sftpCall(sftp, 'stat', target);
}

async function readdirPath(sftp, target) {
  return sftpCall(sftp, 'readdir', target);
}

async function ensureRemoteDir(sftp, target) {
  const normalized = normalizeRemotePath(target);
  if (normalized === '/') return;
  const parts = normalized.split('/').filter(Boolean);
  let current = '';
  for (const part of parts) {
    current = `${current}/${part}`;
    await new Promise((resolve) => {
      sftp.mkdir(current, () => resolve());
    });
  }
}

async function connectSshClient(config) {
  const client = await connectSshWithJump(config, 'SFTP ');
  // Attach jump cleanup metadata is already stored on client._luminaJump
  return client;
}

class SftpManager {
  constructor(emit) {
    this.emit = emit;
    this.sessions = new Map();
  }

  async open(config) {
    const client = await connectSshClient(config);
    let sftp;
    try {
      sftp = await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('启动 SFTP 子系统超时：SSH 服务器可能未启用 SFTP'));
        }, 10000);
        client.sftp((err, stream) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(new Error(`无法启动 SFTP 子系统：${err.message || 'SSH 服务器未启用 SFTP'}`));
          else resolve(stream);
        });
      });
    } catch (err) {
      try {
        client.end();
      } catch {}
      throw err;
    }

    let home = '/';
    try {
      const resolved = await sftpCall(sftp, 'realpath', '.');
      home = normalizeRemotePath(resolved || '/');
    } catch {
      home = '/';
    }

    const id = crypto.randomUUID();
    const session = {
      id,
      connectionId: config.connectionId || null,
      client,
      sftp,
      home,
      cwd: home,
      closed: false,
      host: config.host,
      port: config.port,
    };
    this.sessions.set(id, session);

    const drop = (message) => {
      if (session.closed) return;
      this._cleanup(session);
      this.emit('sftp:closed', { sftpId: id, message: message || 'SFTP 连接已断开' });
    };

    client.on('error', (err) => {
      drop(friendlySshError(err, config.host, config.port || 22));
    });
    client.on('close', () => {
      drop('SFTP 连接已断开');
    });
    client.on('end', () => {
      drop('SFTP 连接已断开');
    });
    if (typeof sftp.on === 'function') {
      sftp.on('close', () => {
        drop('SFTP 会话已关闭');
      });
      sftp.on('error', () => {
        drop('SFTP 会话发生错误');
      });
    }

    return { sftpId: id, cwd: home, home };
  }

  _get(sftpId) {
    const session = this.sessions.get(String(sftpId || ''));
    if (!session || session.closed) throw new Error('SFTP 连接已关闭，请重新连接');
    return session;
  }

  _cleanup(session) {
    if (session.closed) return;
    session.closed = true;
    this.sessions.delete(session.id);
    try {
      session.sftp.end();
    } catch {}
    try {
      closeSshClient(session.client);
    } catch {}
  }

  close(sftpId) {
    const session = this.sessions.get(String(sftpId || ''));
    if (!session) return { closed: false };
    this._cleanup(session);
    return { closed: true };
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) {
      try {
        this._cleanup(session);
      } catch {}
    }
  }

  async list(sftpId, target) {
    const session = this._get(sftpId);
    const dir = normalizeRemotePath(target || session.cwd, session.home);
    let list;
    try {
      list = await readdirPath(session.sftp, dir);
    } catch (err) {
      throw new Error(friendlySftpError(err, dir));
    }
    const entries = await Promise.all(
      (Array.isArray(list) ? list : [])
        .filter((item) => item.filename !== '.' && item.filename !== '..')
        .map(async (item) => {
          const attrs = item.attrs || {};
          let type = attrs.isDirectory && attrs.isDirectory() ? 'dir' : attrs.isFile && attrs.isFile() ? 'file' : 'other';
          if (attrs.isSymbolicLink && attrs.isSymbolicLink()) {
            type = 'link';
            try {
              const st = await statPath(session.sftp, remotePath.join(dir, item.filename));
              if (st.isDirectory && st.isDirectory()) type = 'dir';
              else if (st.isFile && st.isFile()) type = 'file';
            } catch {}
          }
          return {
            name: item.filename,
            path: remotePath.join(dir, item.filename),
            type,
            size: Number(attrs.size) || 0,
            mtime: (Number(attrs.mtime) || 0) * 1000,
            mode: Number(attrs.mode) || 0,
          };
        })
    );
    entries.sort((a, b) => {
      const ad = a.type === 'dir' ? 0 : 1;
      const bd = b.type === 'dir' ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    session.cwd = dir;
    return { path: dir, entries };
  }

  _emitProgress(session, direction, name, transferred, total, done = false) {
    this.emit('sftp:progress', {
      sftpId: session.id,
      direction,
      name,
      transferred: Math.max(0, Number(transferred) || 0),
      total: Math.max(0, Number(total) || 0),
      done,
    });
  }

  async _downloadFile(session, remote, local, size) {
    const name = remotePath.basename(remote);
    const total = Number(size) || 0;
    this._emitProgress(session, 'download', name, 0, total);
    await new Promise((resolve, reject) => {
      let last = 0;
      session.sftp.fastGet(
        remote,
        local,
        {
          step: (transferred, _chunk, totalBytes) => {
            const now = Date.now();
            const totalSize = Number(totalBytes) || total;
            if (now - last > 120 || transferred >= totalSize) {
              last = now;
              this._emitProgress(session, 'download', name, transferred, totalSize);
            }
          },
        },
        (err) => {
          if (err) reject(new Error(friendlySftpError(err, remote)));
          else resolve();
        }
      );
    });
    this._emitProgress(session, 'download', name, total, total, true);
  }

  async _downloadDir(session, remoteDir, localDir) {
    const list = await readdirPath(session.sftp, remoteDir).catch((err) => {
      throw new Error(friendlySftpError(err, remoteDir));
    });
    let files = 0;
    let bytes = 0;
    for (const item of Array.isArray(list) ? list : []) {
      if (item.filename === '.' || item.filename === '..') continue;
      const attrs = item.attrs || {};
      const remote = remotePath.join(remoteDir, item.filename);
      const local = path.join(localDir, item.filename);
      if (attrs.isDirectory && attrs.isDirectory()) {
        fs.mkdirSync(local, { recursive: true });
        const sub = await this._downloadDir(session, remote, local);
        files += sub.files;
        bytes += sub.bytes;
      } else if (attrs.isFile && attrs.isFile()) {
        await this._downloadFile(session, remote, local, attrs.size);
        files += 1;
        bytes += Number(attrs.size) || 0;
      } else if (attrs.isSymbolicLink && attrs.isSymbolicLink()) {
        try {
          const st = await statPath(session.sftp, remote);
          if (st.isFile && st.isFile()) {
            await this._downloadFile(session, remote, local, st.size);
            files += 1;
            bytes += Number(st.size) || 0;
          }
        } catch {}
      }
    }
    return { files, bytes };
  }

  async download(sftpId, remoteInput, win) {
    const session = this._get(sftpId);
    const remote = normalizeRemotePath(remoteInput || session.cwd);
    let st;
    try {
      st = await statPath(session.sftp, remote);
    } catch (err) {
      throw new Error(friendlySftpError(err, remote));
    }
    const baseName = remotePath.basename(remote) || 'download';

    if (st.isDirectory && st.isDirectory()) {
      const pick = await dialog.showOpenDialog(win, {
        title: '选择下载保存目录',
        buttonLabel: '下载到此处',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (pick.canceled || !pick.filePaths?.length) return { saved: false, canceled: true };
      const destination = path.join(pick.filePaths[0], baseName);
      fs.mkdirSync(destination, { recursive: true });
      const stats = await this._downloadDir(session, remote, destination);
      return { saved: true, path: destination, isDirectory: true, files: stats.files, bytes: stats.bytes };
    }

    let defaultDir = os.homedir();
    try {
      defaultDir = app.getPath('downloads') || defaultDir;
    } catch {}
    const pick = await dialog.showSaveDialog(win, {
      title: '保存到本地',
      defaultPath: path.join(defaultDir, baseName),
      buttonLabel: '下载',
    });
    if (pick.canceled || !pick.filePath) return { saved: false, canceled: true };
    const destination = pick.filePath;
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    await this._downloadFile(session, remote, destination, st.size);
    return { saved: true, path: destination, size: Number(st.size) || 0 };
  }

  async _uploadFile(session, local, remote, size) {
    const name = path.basename(local);
    const total = Number(size) || 0;
    this._emitProgress(session, 'upload', name, 0, total);
    await new Promise((resolve, reject) => {
      let last = 0;
      session.sftp.fastPut(
        local,
        remote,
        {
          step: (transferred, _chunk, totalBytes) => {
            const now = Date.now();
            const totalSize = Number(totalBytes) || total;
            if (now - last > 120 || transferred >= totalSize) {
              last = now;
              this._emitProgress(session, 'upload', name, transferred, totalSize);
            }
          },
        },
        (err) => {
          if (err) reject(new Error(`上传失败：${friendlySftpError(err, remote)}`));
          else resolve();
        }
      );
    });
    this._emitProgress(session, 'upload', name, total, total, true);
  }

  async _uploadDir(session, localDir, remoteDir) {
    await ensureRemoteDir(session.sftp, remoteDir);
    const items = fs.readdirSync(localDir, { withFileTypes: true });
    let files = 0;
    let bytes = 0;
    for (const item of items) {
      if (item.name === '.' || item.name === '..') continue;
      const local = path.join(localDir, item.name);
      const remote = remotePath.join(remoteDir, item.name);
      if (item.isDirectory()) {
        const sub = await this._uploadDir(session, local, remote);
        files += sub.files;
        bytes += sub.bytes;
      } else if (item.isFile()) {
        const size = fs.statSync(local).size;
        await this._uploadFile(session, local, remote, size);
        files += 1;
        bytes += size;
      }
    }
    return { files, bytes };
  }

  async upload(sftpId, remoteInput, mode, win) {
    const session = this._get(sftpId);
    const remoteDir = normalizeRemotePath(remoteInput || session.cwd);
    if (mode === 'dir') {
      const pick = await dialog.showOpenDialog(win, {
        title: '选择要上传的文件夹',
        buttonLabel: '上传此文件夹',
        properties: ['openDirectory'],
      });
      if (pick.canceled || !pick.filePaths?.length) return { uploaded: 0, canceled: true };
      const localDir = pick.filePaths[0];
      const remoteTarget = remotePath.join(remoteDir, path.basename(localDir));
      const stats = await this._uploadDir(session, localDir, remoteTarget);
      return { uploaded: stats.files, canceled: false, isDirectory: true, folder: path.basename(localDir), bytes: stats.bytes };
    }

    const pick = await dialog.showOpenDialog(win, {
      title: '选择要上传的文件',
      buttonLabel: '上传',
      properties: ['openFile', 'multiSelections'],
    });
    if (pick.canceled || !pick.filePaths?.length) return { uploaded: 0, canceled: true };
    let uploaded = 0;
    let bytes = 0;
    for (const local of pick.filePaths) {
      let st;
      try {
        st = fs.statSync(local);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      const remote = remotePath.join(remoteDir, path.basename(local));
      await this._uploadFile(session, local, remote, st.size);
      uploaded += 1;
      bytes += st.size;
    }
    return { uploaded, canceled: false, bytes };
  }
}

module.exports = { SftpManager, normalizeRemotePath, parentRemotePath };
