const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('ssh2');
const { friendlySshError } = require('./ssh-forward.cjs');

function expandHome(filePath) {
  const value = String(filePath || '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function buildAuthOptions(config, label) {
  const authMode = config.authMode === 'password' ? 'password' : 'key';
  const opts = {};
  if (authMode === 'password') {
    const password = String(config.password || '');
    if (!password) throw new Error(`${label}未填写 SSH 密码，请在连接编辑器中补充`);
    opts.password = password;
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
      opts.privateKey = privateKey;
      if (config.passphrase) opts.passphrase = String(config.passphrase);
    } else if (process.env.SSH_AUTH_SOCK) {
      opts.agent = process.env.SSH_AUTH_SOCK;
    } else {
      throw new Error(`${label}使用密钥认证时必须填写私钥路径或启用 ssh-agent`);
    }
  }
  return opts;
}

function connectBase(config, sock, label = 'SSH ') {
  const host = String(config.host || '').trim();
  const port = Number.parseInt(config.port, 10) || 22;
  const user = String(config.user || config.username || '').trim();
  if (!host) throw new Error('SSH 主机地址不能为空');
  if (!user) throw new Error('SSH 用户名不能为空');

  const auth = buildAuthOptions(config, label);
  const connectOptions = {
    host,
    port,
    username: user,
    readyTimeout: 15000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3,
    tryKeyboard: true,
    ...auth,
  };
  if (sock) connectOptions.sock = sock;

  const client = new Client();
  return new Promise((resolve, reject) => {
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
        resolve(client);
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
      finishPrompt(prompts.map(() => String(config.password || config.passphrase || '')));
    });
    try {
      client.connect(connectOptions);
    } catch (err) {
      finish(err);
    }
  });
}

async function connectSshWithJump(config, label = 'SSH ') {
  const targetHost = String(config.host || '').trim();
  const targetPort = Number.parseInt(config.port, 10) || 22;
  let jumpClient = null;
  let jumpStream = null;
  const jump = config.jump && config.jump.enabled && config.jump.host && config.jump.user ? config.jump : null;
  if (jump) {
    jumpClient = await connectBase(
      {
        host: jump.host,
        port: jump.port,
        user: jump.user,
        authMode: jump.authMode,
        keyPath: jump.keyPath,
        password: jump.password,
        passphrase: jump.passphrase,
      },
      undefined,
      `${label}跳板机`
    );
    try {
      jumpStream = await new Promise((resolve, reject) => {
        jumpClient.forwardOut('127.0.0.1', 0, targetHost, targetPort, (err, stream) => {
          if (err) reject(new Error(`跳板机转发失败：${err.message || '目标主机不可达'}`));
          else resolve(stream);
        });
      });
    } catch (err) {
      try {
        jumpClient.end();
      } catch {}
      throw err;
    }
  }
  try {
    const client = await connectBase(config, jumpStream || undefined, label);
    client._luminaJump = { jumpClient, jumpStream };
    return client;
  } catch (err) {
    try {
      jumpStream?.close();
    } catch {}
    try {
      jumpClient?.end();
    } catch {}
    throw err;
  }
}

function closeSshClient(client) {
  if (!client) return;
  try {
    client._luminaJump?.jumpStream?.close();
  } catch {}
  try {
    client._luminaJump?.jumpClient?.end();
  } catch {}
  try {
    client.end();
  } catch {}
}

module.exports = { connectSshWithJump, closeSshClient, expandHome };
