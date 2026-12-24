const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
    onQuickTarget: (cb) => subscribe('app:quick-target', cb),
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    setFullscreen: (value) => ipcRenderer.invoke('window:set-fullscreen', value),
    onMaximizedChange: (cb) => subscribe('window:maximized', cb),
    onFullscreenChange: (cb) => subscribe('window:fullscreen', cb),
  },
  connections: {
    list: () => ipcRenderer.invoke('connections:list'),
    save: (connection) => ipcRenderer.invoke('connections:save', connection),
    remove: (id) => ipcRenderer.invoke('connections:remove', id),
    revealPassword: (id) => ipcRenderer.invoke('connections:reveal-password', id),
    setPassword: (id, password) => ipcRenderer.invoke('connections:set-password', id, password),
    touch: (id) => ipcRenderer.invoke('connections:touch', id),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch) => ipcRenderer.invoke('settings:save', patch),
  },
  history: {
    list: () => ipcRenderer.invoke('history:list'),
    add: (entry) => ipcRenderer.invoke('history:add', entry),
    clear: () => ipcRenderer.invoke('history:clear'),
  },
  data: {
    exportAll: () => ipcRenderer.invoke('data:export'),
    importAll: () => ipcRenderer.invoke('data:import'),
  },
  vnc: {
    open: (options) => ipcRenderer.invoke('vnc:open', options),
    close: (proxyId) => ipcRenderer.invoke('vnc:close', proxyId),
    onStats: (cb) => subscribe('vnc:stats', cb),
    onClosed: (cb) => subscribe('vnc:closed', cb),
    onTls: (cb) => subscribe('vnc:tls', cb),
    onSshClosed: (cb) => subscribe('ssh:closed', cb),
  },
  monitor: {
    start: (connectionId) => ipcRenderer.invoke('monitor:start', connectionId),
    stop: (monitorId) => ipcRenderer.invoke('monitor:stop', monitorId),
    onStats: (cb) => subscribe('monitor:stats', cb),
  },
  rdp: {
    open: (options) => ipcRenderer.invoke('rdp:open', options),
    close: (rdpId) => ipcRenderer.invoke('rdp:close', rdpId),
    agentCommand: (rdpId, args) => ipcRenderer.invoke('rdp:agent-command', rdpId, args),
    onClosed: (cb) => subscribe('rdp:closed', cb),
  },
  agent: {
    start: (options) => ipcRenderer.invoke('agent:start', options),
    cancel: (sessionId) => ipcRenderer.invoke('agent:cancel', sessionId),
    status: (sessionId) => ipcRenderer.invoke('agent:status', sessionId),
    respondConfirm: (confirmId, approved, actionHash, feedback) =>
      ipcRenderer.invoke('agent:confirm-respond', confirmId, approved, actionHash, feedback),
    respondUi: (requestId, result) => ipcRenderer.invoke('agent:ui-respond', requestId, result),
    rollbackInfo: (taskId) => ipcRenderer.invoke('agent:rollback-info', taskId),
    rollbackLatest: (sessionId) => ipcRenderer.invoke('agent:rollback-latest', sessionId),
    rollbackApply: (taskId) => ipcRenderer.invoke('agent:rollback-apply', taskId),
    registerSession: (info) => ipcRenderer.invoke('agent:register-session', info),
    unregisterSession: (sessionId) => ipcRenderer.invoke('agent:unregister-session', sessionId),
    mcpInfo: () => ipcRenderer.invoke('agent:mcp-info'),
    audit: (limit) => ipcRenderer.invoke('agent:audit', limit),
    extractPlan: (data, name) => ipcRenderer.invoke('agent:extract-plan', data, name),
    onEvent: (cb) => subscribe('agent:event', cb),
    onUiRequest: (cb) => subscribe('agent:ui-request', cb),
    onUiCancel: (cb) => subscribe('agent:ui-cancel', cb),
  },
  sshTerm: {
    open: (options) => ipcRenderer.invoke('sshterm:open', options),
    write: (termId, data, broadcast) => ipcRenderer.invoke('sshterm:write', termId, data, broadcast),
    resize: (termId, cols, rows) => ipcRenderer.invoke('sshterm:resize', termId, cols, rows),
    close: (termId) => ipcRenderer.invoke('sshterm:close', termId),
    trustHostKey: (hostKey) => ipcRenderer.invoke('sshterm:trust-host-key', hostKey),
    clearHostKey: (host, port) => ipcRenderer.invoke('sshterm:clear-host-key', host, port),
    onData: (cb) => subscribe('sshterm:data', cb),
    onClosed: (cb) => subscribe('sshterm:closed', cb),
  },
  sftp: {
    open: (connectionId) => ipcRenderer.invoke('sftp:open', connectionId),
    list: (sftpId, path) => ipcRenderer.invoke('sftp:list', sftpId, path),
    close: (sftpId) => ipcRenderer.invoke('sftp:close', sftpId),
    download: (sftpId, remotePath) => ipcRenderer.invoke('sftp:download', sftpId, remotePath),
    upload: (sftpId, remoteDir, mode) => ipcRenderer.invoke('sftp:upload', sftpId, remoteDir, mode),
    onProgress: (cb) => subscribe('sftp:progress', cb),
    onClosed: (cb) => subscribe('sftp:closed', cb),
  },
  diagnostics: {
    probe: (options) => ipcRenderer.invoke('diagnostics:probe', options),
  },
  clipboard: {
    readText: () => ipcRenderer.invoke('clipboard:read-text'),
    writeText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  },
  files: {
    savePng: (dataUrl, suggestedName) => ipcRenderer.invoke('files:save-png', { dataUrl, suggestedName }),
    saveVideo: (bytes, suggestedName) => ipcRenderer.invoke('files:save-video', { bytes, suggestedName }),
    startRecording: () => ipcRenderer.invoke('recording:start'),
    appendRecording: (token, bytes) => ipcRenderer.invoke('recording:append', token, bytes),
    finishRecording: (token, suggestedName) => ipcRenderer.invoke('recording:finish', { token, suggestedName }),
    cancelRecording: (token) => ipcRenderer.invoke('recording:cancel', token),
    saveText: (text, suggestedName, extension) => ipcRenderer.invoke('files:save-text', { text, suggestedName, extension }),
  },
  provision: {
    run: (options) => ipcRenderer.invoke('provision:run', options),
    cancel: (jobId) => ipcRenderer.invoke('provision:cancel', jobId),
    onEvent: (cb) => subscribe('provision:event', cb),
  },
};

contextBridge.exposeInMainWorld('lumina', api);
