export type ViewMode = 'fit' | 'actual' | 'remote' | 'custom';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AccentName = 'aurora' | 'ocean' | 'sunset' | 'emerald' | 'gold';
export type SecurityMode = 'auto' | 'x509plain';
export type AgentSafetyMode = 'always' | 'necessary' | 'full';
export type ConnectionAgentSafetyMode = 'inherit' | AgentSafetyMode;

export type TransferProtocol = 'vnc' | 'rdp' | 'ssh';

export interface RdpConfig {
  domain: string;
  security: 'any' | 'nla' | 'nla-ext' | 'tls' | 'rdp';
  ignoreCert: boolean;
}

export const DEFAULT_RDP: RdpConfig = {
  domain: '',
  security: 'any',
  ignoreCert: true,
};

export interface SshJumpConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  authMode: 'key' | 'password';
  keyPath: string;
  hasPassword?: boolean;
  password?: string;
  clearPassword?: boolean;
  hasKeyPassphrase?: boolean;
  keyPassphrase?: string;
  clearKeyPassphrase?: boolean;
}

export interface SshTerminalConfig {
  authMode: 'key' | 'password';
  keyPath: string;
  hasKeyPassphrase?: boolean;
  keyPassphrase?: string;
  clearKeyPassphrase?: boolean;
  fontSize: number;
  scrollback: number;
  term: string;
  jump: SshJumpConfig;
}

export const DEFAULT_JUMP: SshJumpConfig = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  authMode: 'password',
  keyPath: '',
  hasPassword: false,
};

export const DEFAULT_TERMINAL: SshTerminalConfig = {
  authMode: 'password',
  keyPath: '',
  hasKeyPassphrase: false,
  fontSize: 14,
  scrollback: 5000,
  term: 'xterm-256color',
  jump: { ...DEFAULT_JUMP },
};

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  keyPath: string;
  authMode?: 'key' | 'password';
  hasPassword?: boolean;
  password?: string;
  clearPassword?: boolean;
}

export interface MonitorConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  keyPath: string;
  authMode?: 'key' | 'password';
  hasPassword?: boolean;
  password?: string;
  clearPassword?: boolean;
}

export interface Connection {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  group: string;
  tags: string[];
  favorite: boolean;
  notes: string;
  color: string;
  viewOnly: boolean;
  shared: boolean;
  scaleMode: ViewMode;
  zoom: number;
  qualityLevel: number;
  compressionLevel: number;
  protocol: TransferProtocol;
  ssh: SshConfig;
  monitor: MonitorConfig;
  rdp: RdpConfig;
  terminal: SshTerminalConfig;
  securityMode: SecurityMode;
  caCertPath: string;
  agentSafetyMode: ConnectionAgentSafetyMode;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
  lastConnectedAt: number | null;
}

export interface ConnectionInput {
  id?: string;
  name: string;
  host: string;
  port: number;
  username: string;
  group: string;
  tags: string[];
  favorite: boolean;
  notes: string;
  color: string;
  viewOnly: boolean;
  shared: boolean;
  scaleMode: ViewMode;
  zoom: number;
  qualityLevel: number;
  compressionLevel: number;
  protocol?: TransferProtocol;
  ssh: SshConfig;
  monitor?: MonitorConfig;
  rdp?: RdpConfig;
  terminal?: SshTerminalConfig;
  securityMode: SecurityMode;
  caCertPath: string;
  agentSafetyMode?: ConnectionAgentSafetyMode;
  password?: string;
  clearPassword?: boolean;
}

export interface Settings {
  theme: ThemeMode;
  accent: AccentName;
  defaultViewMode: ViewMode;
  defaultZoom: number;
  defaultQuality: number;
  defaultCompression: number;
  defaultShared: boolean;
  defaultViewOnly: boolean;
  clipboardSync: boolean;
  bellSound: boolean;
  notifications: boolean;
  autoReconnect: boolean;
  autoReconnectAttempts: number;
  confirmCloseTabs: boolean;
  showRecent: boolean;
  showDemoCard: boolean;
  agentBaseUrl: string;
  agentModel: string;
  agentApiKey?: string;
  clearAgentApiKey?: boolean;
  hasAgentApiKey?: boolean;
  agentMaxSteps: number;
  agentTimeoutSec: number;
  agentStepTimeoutSec: number;
  agentModelTimeoutSec: number;
  agentSafetyMode: AgentSafetyMode;
  agentEnableOcr: boolean;
  agentEnableUia: boolean;
  agentVision: boolean;
  agentPlanMode: boolean;
  agentAutoCompact: boolean;
  agentFastDecider: boolean;
  agentMcpEnabled: boolean;
  agentPermissionRules: string;
}

export interface HistoryEntry {
  id: string;
  connectionId: string | null;
  name: string;
  host: string;
  port: number;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  status: 'connected' | 'error' | 'disconnected';
  error: string;
}

export type SessionStatus =
  | 'connecting'
  | 'auth'
  | 'auth-failed'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface Session {
  id: string;
  connectionId: string | null;
  name: string;
  host: string;
  port: number;
  username: string;
  protocol: TransferProtocol;
  ssh: SshConfig;
  rdp: RdpConfig;
  terminal: SshTerminalConfig;
  securityMode: SecurityMode;
  caCertPath: string;
  agentSafetyMode: ConnectionAgentSafetyMode;
  isDemo: boolean;
  hasPassword: boolean;
  shared: boolean;
  viewOnly: boolean;
  scaleMode: ViewMode;
  zoom: number;
  qualityLevel: number;
  compressionLevel: number;
  status: SessionStatus;
  error: string;
  desktopName: string;
  width: number;
  height: number;
  rfbVersion: string;
  rdpEngine?: 'guacd' | 'agent';
  startedAt: number | null;
}

export interface ProxyStats {
  proxyId: string;
  rxRate: number;
  txRate: number;
  totalRx: number;
  totalTx: number;
  elapsedMs: number;
}

export interface SftpEntry {
  name: string;
  path: string;
  type: 'dir' | 'file' | 'link' | 'other';
  size: number;
  mtime: number;
  mode: number;
}

export interface SftpOpenResult {
  sftpId: string;
  cwd: string;
  home: string;
}

export interface SftpListResult {
  path: string;
  entries: SftpEntry[];
}

export interface SftpDownloadResult {
  saved: boolean;
  canceled?: boolean;
  path?: string;
  size?: number;
  files?: number;
  bytes?: number;
  isDirectory?: boolean;
}

export interface SftpUploadResult {
  uploaded: number;
  canceled?: boolean;
  bytes?: number;
  folder?: string;
  isDirectory?: boolean;
}

export interface SftpProgress {
  sftpId: string;
  direction: 'upload' | 'download';
  name: string;
  transferred: number;
  total: number;
  done: boolean;
}

export interface SftpClosedEvent {
  sftpId: string;
  message: string;
}

export interface RemoteMonitorStats {
  monitorId: string;
  connectionId: string | null;
  status: 'ok' | 'error';
  at: number;
  error?: string;
  cpuPercent?: number;
  memTotal?: number;
  memUsed?: number;
  memPercent?: number;
  diskTotal?: number;
  diskUsed?: number;
  diskPercent?: number;
  load1?: number | null;
  load5?: number | null;
  load15?: number | null;
}

export interface ProbeSecurityType {
  id: number;
  name: string;
}

export interface ProbeResult {
  ok: boolean;
  rfb?: boolean;
  version?: { major: number; minor: number; text: string };
  tcpMs?: number;
  elapsedMs?: number;
  banner?: string;
  securityTypes?: ProbeSecurityType[];
  tls?: { protocol: string; cipher: string; subject: string };
  authRequired?: boolean;
  message?: string;
  code?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  dataDir: string;
  secretBackend: string;
  secretSecure: boolean;
  isDev: boolean;
}

export interface VncOpenResult {
  proxyId: string;
  wsUrl: string;
  isDemo: boolean;
  target: { host: string; port: number };
}

export interface ProxyClosedEvent {
  proxyId: string;
  reason: string;
  message: string;
  stats: { totalRx: number; totalTx: number; elapsedMs: number };
}

export interface HostKeyInfo {
  host: string;
  port: number;
  fingerprint: string;
  algorithm?: string;
  role?: 'target' | 'jump';
}

export interface SshTermInfo {
  host: string;
  port: number;
  user: string;
  banner?: string;
  kex?: string;
  cipher?: string;
  mac?: string;
  serverHostKey?: string;
  jumpHost?: string;
  cols?: number;
  rows?: number;
}

export interface SshTermOpenResult {
  ok: boolean;
  termId?: string;
  info?: SshTermInfo;
  code?: 'HOST_KEY_UNKNOWN' | 'HOST_KEY_CHANGED' | 'ERROR';
  message?: string;
  hostKey?: HostKeyInfo;
}

export interface SshTermDataEvent {
  termId: string;
  data: string;
}

export interface SshTermClosedEvent {
  termId: string;
  reason: string;
  message?: string;
  exitCode?: number | null;
}

export interface AgentRollbackRecord {
  taskId: string;
  sessionId?: string | null;
  connectionId?: string | null;
  hostname?: string;
  user?: string;
  home?: string;
  status: 'ready' | 'empty' | 'rolled_back' | 'rollback_partial' | string;
  createdAt?: string;
  updatedAt?: string;
  deletions: string[];
  restores: Array<{ path: string; backup: string; kind?: string }>;
  modified: string[];
  deleted: string[];
  processes: Array<{ pid: number; command?: string; firstSeenAt?: string }>;
  ignoredPaths?: string[];
  warnings?: string[];
  errors?: string[];
  rolledBackAt?: string | null;
}

export interface LuminaApi {
  app: {
    info: () => Promise<AppInfo>;
    openExternal: (url: string) => Promise<void>;
    onQuickTarget: (cb: (target: string) => void) => () => void;
  };
  window: {
    minimize: () => Promise<{ ok: boolean }>;
    toggleMaximize: () => Promise<{ maximized: boolean }>;
    close: () => Promise<{ ok: boolean }>;
    setFullscreen: (value?: boolean) => Promise<{ fullscreen: boolean }>;
    onMaximizedChange: (cb: (maximized: boolean) => void) => () => void;
    onFullscreenChange: (cb: (fullscreen: boolean) => void) => () => void;
  };
  connections: {
    list: () => Promise<Connection[]>;
    save: (connection: ConnectionInput) => Promise<Connection>;
    remove: (id: string) => Promise<{ removed: number }>;
    revealPassword: (id: string) => Promise<{ password: string; hasPassword: boolean }>;
    setPassword: (id: string, password: string) => Promise<Connection>;
    touch: (id: string) => Promise<Connection | null>;
  };
  settings: {
    get: () => Promise<Settings>;
    save: (patch: Partial<Settings>) => Promise<Settings>;
  };
  history: {
    list: () => Promise<HistoryEntry[]>;
    add: (entry: Partial<HistoryEntry>) => Promise<HistoryEntry | null>;
    clear: () => Promise<{ cleared: boolean }>;
  };
  data: {
    exportAll: () => Promise<{ saved: boolean; path?: string; count?: number }>;
    importAll: () => Promise<{
      imported: number;
      skipped: number;
      canceled?: boolean;
      settingsImported?: boolean;
      connections?: Connection[];
      path?: string;
    }>;
  };
  vnc: {
    open: (options: {
      demo?: boolean;
      host?: string;
      port?: number;
      ssh?: SshConfig;
      connectionId?: string;
      security?: { mode: SecurityMode; caCertPath?: string };
      timeoutMs?: number;
      label?: string;
    }) => Promise<VncOpenResult>;
    close: (proxyId: string) => Promise<{ closed: boolean }>;
    onStats: (cb: (stats: ProxyStats) => void) => () => void;
    onClosed: (cb: (event: ProxyClosedEvent) => void) => () => void;
    onTls: (cb: (event: { proxyId: string; protocol: string; cipher: string; subject: string }) => void) => () => void;
    onSshClosed: (cb: (event: { tunnelId: string; code: number | null; message: string }) => void) => () => void;
  };
  monitor: {
    start: (connectionId: string) => Promise<{ monitorId: string; intervalMs: number }>;
    stop: (monitorId: string) => Promise<{ stopped: boolean }>;
    onStats: (cb: (stats: RemoteMonitorStats) => void) => () => void;
  };
  rdp: {
    open: (options: { connectionId: string; width?: number; height?: number; enableAutomation?: boolean }) => Promise<{
      engine?: 'guacd' | 'agent';
      rdpId: string;
      wsUrl: string;
      target: { host: string; port: number };
      viewport?: { width: number; height: number };
    }>;
    close: (rdpId: string) => Promise<{ closed: boolean }>;
    agentCommand: (rdpId: string, args: string[]) => Promise<{ success: boolean; data?: any; error?: string }>;
    onClosed: (cb: (event: { rdpId: string; reason: string }) => void) => () => void;
  };
  agent: {
    start: (options: {
      sessionId: string;
      connectionId?: string | null;
      protocol: TransferProtocol;
      task: string;
      termId?: string | null;
      safetyMode?: AgentSafetyMode;
      planMode?: boolean;
      changePlan?: { name: string; content: string } | null;
      session?: { name?: string; host?: string; port?: number; width?: number; height?: number };
    }) => Promise<{ ok: boolean; taskId: string }>;
    cancel: (sessionId: string) => Promise<{ canceled: boolean }>;
    status: (sessionId: string) => Promise<{ running: boolean; taskId: string | null }>;
    respondConfirm: (confirmId: string, approved: boolean, actionHash?: string, feedback?: string) => Promise<{ ok: boolean; error?: string }>;
    respondUi: (requestId: string, result: any) => Promise<{ ok: boolean; error?: string }>;
    rollbackInfo: (taskId: string) => Promise<AgentRollbackRecord | null>;
    rollbackLatest: (sessionId: string) => Promise<AgentRollbackRecord | null>;
    rollbackApply: (taskId: string) => Promise<{ ok: boolean; taskId?: string; error?: string; record?: AgentRollbackRecord; result?: any }>;
    registerSession: (info: {
      id: string;
      connectionId?: string | null;
      protocol: TransferProtocol;
      host?: string;
      port?: number;
      name?: string;
      width?: number;
      height?: number;
    }) => Promise<{ ok: boolean; error?: string }>;
    unregisterSession: (sessionId: string) => Promise<{ ok: boolean }>;
    mcpInfo: () => Promise<{ enabled: boolean; url?: string; infoPath?: string | null }>;
    audit: (limit?: number) => Promise<any[]>;
    extractPlan: (data: Uint8Array, name?: string) => Promise<{ ok: boolean; text?: string; format?: string; error?: string }>;
    onEvent: (cb: (event: any) => void) => () => void;
    onUiRequest: (cb: (request: { requestId: string; sessionId: string; tool: string; args: any }) => void) => () => void;
    onUiCancel: (cb: (event: { requestId: string; sessionId: string }) => void) => () => void;
  };
  sshTerm: {
    open: (options: { connectionId: string; cols?: number; rows?: number }) => Promise<SshTermOpenResult>;
    write: (termId: string, data: string, broadcast?: boolean) => Promise<{ ok: boolean }>;
    resize: (termId: string, cols: number, rows: number) => Promise<{ ok: boolean }>;
    close: (termId: string) => Promise<{ closed: boolean }>;
    trustHostKey: (hostKey: HostKeyInfo) => Promise<{ ok: boolean }>;
    clearHostKey: (host: string, port: number) => Promise<{ cleared: boolean }>;
    onData: (cb: (event: SshTermDataEvent) => void) => () => void;
    onClosed: (cb: (event: SshTermClosedEvent) => void) => () => void;
  };
  sftp: {
    open: (connectionId: string) => Promise<SftpOpenResult>;
    list: (sftpId: string, path: string) => Promise<SftpListResult>;
    close: (sftpId: string) => Promise<{ closed: boolean }>;
    download: (sftpId: string, remotePath: string) => Promise<SftpDownloadResult>;
    upload: (sftpId: string, remoteDir: string, mode: 'files' | 'dir') => Promise<SftpUploadResult>;
    onProgress: (cb: (progress: SftpProgress) => void) => () => void;
    onClosed: (cb: (event: SftpClosedEvent) => void) => () => void;
  };
  diagnostics: {
    probe: (options: {
      host: string;
      port: number;
      timeoutMs?: number;
      securityMode?: SecurityMode;
      caCertPath?: string;
    }) => Promise<ProbeResult>;
  };
  clipboard: {
    readText: () => Promise<string>;
    writeText: (text: string) => Promise<{ ok: boolean }>;
  };
  files: {
    savePng: (dataUrl: string, suggestedName: string) => Promise<{ saved: boolean; path?: string }>;
    saveVideo: (bytes: Uint8Array, suggestedName: string) => Promise<{ saved: boolean; path?: string }>;
    startRecording: () => Promise<{ token: string }>;
    appendRecording: (token: string, bytes: Uint8Array) => Promise<{ ok: boolean }>;
    finishRecording: (token: string, suggestedName: string) => Promise<{ saved: boolean; path?: string }>;
    cancelRecording: (token: string) => Promise<{ canceled: boolean }>;
    saveText: (text: string, suggestedName: string, extension?: string) => Promise<{ saved: boolean; path?: string }>;
  };
  provision: {
    run: (options: ProvisionOptions) => Promise<ProvisionResult>;
    cancel: (jobId: string) => Promise<{ canceled: boolean }>;
    onEvent: (cb: (event: ProvisionEvent) => void) => () => void;
  };
}

export type ProvisionDesktopMode = 'auto' | 'xfce' | 'existing' | 'minimal';

export interface ProvisionOptions {
  jobId: string;
  host: string;
  port?: number;
  username: string;
  password: string;
  sudoPassword?: string;
  displayNumber?: number;
  resolution?: string;
  desktop?: ProvisionDesktopMode;
  connectionName?: string;
  group?: string;
}

export interface ProvisionStepEvent {
  jobId: string;
  type: 'step';
  step: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped';
  detail?: string;
}

export interface ProvisionLogEvent {
  jobId: string;
  type: 'log';
  line: string;
  stream?: 'stdout' | 'stderr' | 'info';
}

export type ProvisionEvent = ProvisionStepEvent | ProvisionLogEvent;

export interface ProvisionResult {
  connection: Connection;
  vncPassword: string;
  displayNumber: number;
  vncPort: number;
  resolution: string;
  desktopLabel: string;
  osName: string;
  systemd: boolean;
  sshForwardTested: boolean;
}

declare global {
  interface Window {
    lumina: LuminaApi;
  }
}

export const DEFAULT_SSH: SshConfig = {
  enabled: false,
  host: '',
  port: 22,
  user: '',
  keyPath: '',
  authMode: 'key',
  hasPassword: false,
};

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  accent: 'aurora',
  defaultViewMode: 'fit',
  defaultZoom: 100,
  defaultQuality: 6,
  defaultCompression: 2,
  defaultShared: true,
  defaultViewOnly: false,
  clipboardSync: true,
  bellSound: true,
  notifications: true,
  autoReconnect: true,
  autoReconnectAttempts: 3,
  confirmCloseTabs: true,
  showRecent: true,
  showDemoCard: true,
  agentBaseUrl: '',
  agentModel: '',
  hasAgentApiKey: false,
  agentMaxSteps: 30,
  agentTimeoutSec: 900,
  agentStepTimeoutSec: 180,
  agentModelTimeoutSec: 180,
  agentSafetyMode: 'always',
  agentEnableOcr: true,
  agentEnableUia: true,
  agentVision: true,
  agentPlanMode: false,
  agentAutoCompact: true,
  agentFastDecider: false,
  agentMcpEnabled: false,
  agentPermissionRules: '',
};
