const crypto = require('crypto');

class RendererGuiBridge {
  constructor({ send, timeoutMs = 25000 } = {}) {
    this.send = send;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
  }

  invoke(sessionId, tool, args, { signal, timeoutMs } = {}) {
    return new Promise((resolve) => {
      if (signal && signal.aborted) {
        resolve({ success: false, error: '任务已取消' });
        return;
      }
      const requestId = `ui_${crypto.randomUUID()}`;
      let settled = false;
      let timer = null;
      let onAbort = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        this.pending.delete(requestId);
        if (timer) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve(result && typeof result === 'object' ? result : { success: false, error: '渲染进程没有返回结果' });
      };
      timer = setTimeout(() => finish({ success: false, error: '等待远程桌面响应超时' }), Math.max(3000, Number(timeoutMs) || this.timeoutMs));
      if (signal) {
        onAbort = () => {
          try {
            this.send('agent:ui-cancel', { requestId, sessionId });
          } catch {}
          finish({ success: false, error: '任务已取消' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(requestId, { sessionId, resolve: finish });
      try {
        this.send('agent:ui-request', { requestId, sessionId, tool, args: args || {} });
      } catch (err) {
        finish({ success: false, error: err && err.message ? err.message : '无法向会话发送请求' });
      }
    });
  }

  respond(requestId, result) {
    const entry = this.pending.get(String(requestId || ''));
    if (!entry) return { ok: false, error: '请求不存在或已超时' };
    entry.resolve(result);
    return { ok: true };
  }

  cancelSession(sessionId) {
    for (const [requestId, entry] of [...this.pending.entries()]) {
      if (entry.sessionId !== sessionId) continue;
      entry.resolve({ success: false, error: '任务已取消' });
      this.pending.delete(requestId);
    }
  }

  cancelAll() {
    for (const [requestId, entry] of [...this.pending.entries()]) {
      entry.resolve({ success: false, error: '会话已关闭' });
      this.pending.delete(requestId);
    }
  }
}

module.exports = { RendererGuiBridge };
