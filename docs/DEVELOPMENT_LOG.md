# Lumina VNC 开发过程记录

本文档按时间顺序记录 Lumina 从初始版本到当前版本的关键需求、技术决策、问题根因、实现方案与验证结果，作为开发文档（[DEVELOPMENT.md](DEVELOPMENT.md)）的补充。记录以 Git 提交与发布 tag 为依据，日期为开发日期（Asia/Shanghai）。

> 记录时间范围：2026-12-19 ～ 2026-12-24。当前版本 v1.8.2。

## 版本里程碑总览

| 版本 | 日期 | 主题 | 代表提交 |
| --- | --- | --- | --- |
| v1.0.0 / v1.0.1 | 2026-12-19 | VNC 桌面客户端、一键初始化、资源监控、SFTP、性能优化 | `d204226` / `258b000` |
| v1.1.0 – v1.1.4 | 2026-12-20 | RDP 支持、自适应分辨率、滚动条与重连修复 | `1ac42e8` – `8eb1c2a` |
| v1.2.0 – v1.2.4 | 2026-12-21 ～ 22 | SSH 终端/跳板机/录制、Windows 安装包、Windows RDP（agent-rdp）、文案统一 | `22bd06e` – `1b64ed9` |
| v1.3.0 – v1.3.5 | 2026-12-22 ～ 23 | 远程会话 Agent、可见 SSH 控制台、三档权限、Harness 前置修复 | `9f71ea3` – `f0270eb` |
| v1.4.0 – v1.4.3 | 2026-12-23 | Harness 层、上下文压缩、并行只读、打开远程目录 | `4786eb4` – `43c31ab` |
| v1.5.0 | 2026-12-23 | 移植 XY Code 能力：LLM 上下文压缩、Plan 模式与 Todo、权限规则 | `c62adf2` |
| v1.6.0 – v1.6.3 | 2026-12-23 ～ 24 | Freefall 流式批量命令、帧差门控、快决策、语义安全分类、MCP、任务回退 | `90b9300` – `a3fc00e` |
| 文档整理 | 2026-12-24 | 迁移至 `/home/jerrylee/Project/Lumina`，完善开发文档与过程记录 | 本文档 |

---

## 2026-12-19：从 VNC 客户端到远程工作台（v1.0.x）

**初始需求**：本地只有命令行 VNC Viewer，操作不友好；需要一个功能完整、界面精美的 VNC 客户端，并支持用真实 X509Plain 服务器测试。

**完成内容**：
- Electron + React + Vite 基础框架，主进程 CommonJS + contextBridge 白名单；noVNC 1.7 通过本地回环 WebSocket 代理连接远端。
- 自研 VeNCrypt/X509Plain 桥接（TLS 卸载、SNI、CA 校验），支持 `-X509CA` 同款 CA 验证。
- 多标签会话、缩放/画质/压缩、剪贴板同步、全屏、截图、WebM 录制、命令面板、主题与 5 种强调色。
- 一键初始化远程桌面（检测系统、安装 TigerVNC/桌面、systemd 服务、保存连接）。
- 远程资源监控：独立只读 SSH 通道读取 `/proc`、`df`，右侧面板展示实时流量、CPU、内存、硬盘；侧栏折叠状态可自定义，连接后默认展开“连接信息/远程资源”。
- SFTP 侧栏（上传/下载/目录浏览），Debian `.deb` 打包与本地安装脚本。
- 性能优化（v1.0.1）：后台空闲会话降频、录制数据流式写主进程临时文件、监控自适应轮询。

**经验**：
- 代理流量统计最初未转发到渲染层，导致“实时流量无数据”；排查后补齐 `vnc:stats` 通道。
- UI 层级与默认折叠状态以用户使用习惯为准，避免二级项重复嵌套折叠按钮。
- 演示桌面入口可关闭并从设置重新打开，降低对正式使用界面的干扰。

## 2026-12-20：RDP 支持与稳定性打磨（v1.1.0 – v1.1.4）

**需求**：除 VNC 外支持 RDP 远程 Windows 桌面，要求屏幕自适应生效。

**完成内容**：
- Linux 端通过内置 `vendor/guacd`（Guacamole/FreeRDP 2）+ `guacamole-common-js` 渲染 RDP；实现连接表单、凭据加密保存、错误提示。
- 自适应分辨率：监听窗口尺寸变化并与远端协商 display resize。
- 连续修复：
  - 标签切换时重复触发 RDP 自适应 → 增加尺寸未变化判断；
  - 鼠标移至桌面边缘导致画面抖动与滚动条出现 → 裁剪光标溢出、阻止边缘滚动条反馈闭环；
  - 远端 display 尚未就绪导致 resize 丢失 → 重试自适应；
  - 握手超时与异常断开 → 补齐超时、重连与诊断日志。

**经验**：RDP 分辨率切换存在异步时序，窗口尺寸与远端尺寸需要双向防抖与状态记录，否则容易出现“切换标签就重适配”和边缘抖动。

## 2026-12-21 ～ 22：SSH 终端、Windows 构建与 RDP Windows 版（v1.2.x）

**需求**：支持 SSH 协议（终端交互、跳板机、录制等），构建 Windows exe 安装包，Windows 版也支持 RDP，文案统一为一体化终端工具并保持优雅。

**完成内容**：
- SSH 终端：`ssh2` 连接、跳板机、密码/私钥/agent 认证、主机指纹确认与持久化、xterm.js 渲染、PTY resize、断线重连、多会话广播输入、asciicast 录制、Agent 可见执行的基础通道。
- Windows x64 NSIS 安装包构建（Linux 交叉构建），`scripts/patch-builder-win.cjs` 修正打包资源。
- Windows RDP：改用内置 `agent-rdp`（IronRDP）引擎，JSON/WebSocket 流传输画面；修复 daemon 继承 stdio 导致命令退出码无法解析的问题（v1.2.4）。
- 文案统一（v1.2.2/v1.2.3）：从“VNC 客户端”升级为“一体化远程连接与终端工具”，统一优雅语汇。

**经验**：
- Windows RDP 引擎在启动子进程后需正确分离 stdio 与命令执行通道，否则退出事件会挂起或丢失退出码；最终采用 exit 事件 + 短延迟兜底兼容 daemon 继承场景。
- 跨平台打包需要同时确认 `vendor/agent-rdp` 与资源路径在 `app.asar.unpacked` 中存在。

## 2026-12-22 ～ 23：远程会话 Agent 上线与早期修复（v1.3.0 – v1.3.5）

**需求**：Agent 不只是在聊天框里回答，而是直接操作远程控制台/桌面；随后按真实日志持续迭代。

**完成内容**：
- 主进程 Agent Runtime + 工具层 + 协议适配器架构：SSH/SFTP/VNC/RDP 工具、安全策略、确认绑定、审计 JSONL、脱敏、Agent 面板与设置。
- 可见控制台：SSH 会话中命令直接输入到用户可见的交互终端并捕获输出（唯一标记；超时发 Ctrl+C）。
- v1.3.2：参考 XYCode 的三档权限模式（始终询问/必要时询问/完全自动）、日志导出、大文件分块写入、重设计对话式面板。
- v1.3.3：取消 Token 预算上限（用户要求不再限制 Token）。
- v1.3.4：修复 OpenAI 400 —— assistant 的 `tool_calls` 之后必须先连续追加所有 `tool` 消息，再追加截图视觉消息。
- v1.3.5：工具超时作为本步失败返回并恢复循环；`ssh_exec` 遵守 `timeout_ms`；后台下载命令导致超时时给出修正提示。

**日志驱动的排查案例**：
- 用户反馈“创建 500 首诗词一直失败”：定位到超长 heredoc 写文件不可靠 → 系统提示改为 `sftp_write` 分块写入 + `sftp_list` 验证。
- 日志显示 Agent 用 shell 探测 X11/display 陷入长循环 → 后续 v1.4.x/1.6.0 依次补充专用工具、主机一致性提示与进度检查。

## 2026-12-23：Harness、效率优化与打开远程目录（v1.4.0 – v1.4.3）

- **v1.4.0 Harness**：
  - Windows RDP 优先 UI Automation：`ui_snapshot` 分配 `@eN` 引用并返回标注截图，`locate_text` 本地 OCR 返回 `@tN`，`ui_click/ui_fill/ui_toggle/ui_select/ui_expand/ui_windows/ui_focus_window/ui_wait/gui_inspect` 结构化操作与等待。
  - 动作后自动截图验证并比较哈希输出 `changed`；连续 4 次无变化触发无进展停止。
- **v1.4.1 上下文与步数**：截断式上下文压缩（保留最近 18 条、最多 2 张截图、总约 4.8 万字符）、反循环提示、最大步数可自定义 1–2000；后续 v1.5 升级为模型摘要压缩。
- **v1.4.2 并行与失败判定**：同一步多个只读工具并行；普通非零退出码（如 grep 无匹配）不计入连续失败阈值；后台命令 `cd ... && nohup ... &` 导致子 shell 持有 SSH 通道超时的诊断提示。
- **v1.4.3 打开目录**：新增 `open_remote_directory`（从远程进程 environ 探测 DISPLAY/DBUS/XAUTHORITY，校验 X11 socket 后调用 nemo/nautilus/thunar 等或 `xdg-open`）；修复 `passwd` 规则误拦截 `getent passwd`；每 12 步进度检查；面板保留步数/日志提升到 300/500。

**日志分析发现**：即使工具成功打开目录，Agent 仍会因“VNC 画面与 SSH 主机不是同一桌面”持续截图验证 49 步。后续 v1.6.0 在提示词中注入 SSH 主机来源并要求先核对主机一致性、2 轮内汇报。

## 2026-12-23：移植 XY Code 的核心 Agent 能力（v1.5.0）

**需求**：Lumina 内置 Agent 能力偏弱；讨论后选择“借鉴移植”方案（不引入外部 ACP 进程），把 XY Code 的上下文压缩、Plan 模式、权限规则等移植进内置 Runtime。

**完成内容**：
- **LLM 上下文压缩**：超阈值时调用当前模型生成交接摘要，替换较早历史，保留最近消息与 tool 配对；失败回退确定性裁剪；`compaction` 事件与 `context_compaction` 审计。
- **Plan 模式与 Todo**：计划模式仅允许只读观察与白名单工具；`exit_plan_mode` 提交计划并弹出计划审阅（拒绝可带反馈修订）；`todo_write` 维护任务清单并在面板展示；进度提醒附带清单。
- **权限规则**：`allow|ask|deny 工具(参数通配符)` 按行配置，优先级 deny > ask > allow，高于三档权限模式但不可放行高危；设置面板可编辑/保存/清空。
- 测试从 226 项提升到 234 项（core 82 项），全量通过并发布 deb/exe。

## 2026-12-23 ～ 24：Freefall 流式交互与任务级回退（v1.6.0 – v1.6.3）

### v1.6.0 AI 交互效率与安全增强

- **流式批量行命令（`gui_commands`）**：模型一次输出多行 `click/double/move/scroll/type/press/inspect/screenshot/wait`，运行时逐行展开执行；支持 OpenAI 兼容 SSE 流式增量解析，模型写下一行时上一行已执行；每行仍走策略与确认，某行失败跳过后续，批次结束统一验证。
- **帧差门控（FrameRing）**：渲染层上传 96×60 灰度缩略图，主进程计算帧差分数并保留最近 8 帧；动作后验证支持 `wait_change_ms` 等待真实变化，减少固定延时与误判。
- **快决策器（decider）**：对非只读/低风险动作做 0–1 风险打分（默认 0.6 转确认），对 GUI 动作后截图做语义完成度判断；不可用时降级。
- **语义安全类别**：`credentials / send / delete / close / overwrite`；凭据类即使完全自动也强制确认，必要时询问模式下关闭类动作需确认。
- **主机对齐提示**：注入 SSH 通道来源/主机/用户，要求 GUI 操作前核对 SSH 主机与画面主机一致性；遇到“看不到/没打开”先做端到端检查并在 2 轮内汇报。
- **本地 MCP 服务**：可选 Streamable HTTP MCP（默认 `127.0.0.1:8766`，Bearer 令牌写入 `mcp.json` 0600），暴露 `lumina_sessions / lumina_run_task / lumina_task_status / lumina_observe / lumina_stop`，复用同一 Runtime、权限、确认与审计。

### v1.6.1 ～ v1.6.2 界面与终端修复

- v1.6.1：Agent 面板日志/结果卡片相互重叠 → 禁止时间线内分区收缩（`flex-shrink: 0` 与布局约束）。
- v1.6.2：SSH 终端底部被裁切、滚动条重叠 → 将内边距移到 xterm 内部，使 FitAddon 计算行列时正确处理 padding。

### v1.6.3 任务级远程变更追踪与回退

**需求**：Agent 在 SSH 会话中执行远程修改后，需要可预览、可回滚。

**实现**：
- `rollback.cjs`：`TaskChangeTracker` 在任务首次执行修改类工具前（非只读 `ssh_exec`、`sftp_write`、`sftp_upload`）于远端 `~/.lumina/agent-tasks/<taskId>` 创建基线快照，备份关键配置与将被覆盖的 SFTP 文件；任务结束计算新增/修改/删除文件与带 `PID=` 的后台进程；排除 `~/.cache`、`~/.npm`、回收站、snap 等易变路径。
- 回退记录持久化（`agent-rollbacks.json`，0600，保留最近 80 条）；`agent:rollback-info / rollback-latest / rollback-apply` 与 Agent 面板“任务回退”卡片提供预览与确认执行；审计写入 `task_changes`。
- 安全约束：回退脚本仅操作记录内且通过安全路径校验的文件，删除路径禁止 `/`、`~`、系统目录；无备份的修改/删除只列出供人工确认。

### v1.6.4 Agent 终端展示、回退可靠性与多会话修复

- **终端命令可读性**：SSH 交互终端执行 Agent 命令时，不再回显内部 token/printf 哨兵包装；改用单行安全编码 + 不可见 OSC 标记，终端展示替换为 Agent 真实执行的正常命令；多行命令不再出现 `>` 续行提示；状态/进程诊断去掉与终端包装重复的 `LC_ALL=C sh -c` 嵌套。
- **任务回退**：大回退脚本改经 SFTP 上传远端临时文件执行（解决 1500 条新增路径脚本超过 SSH exec 限制导致 `Unable to exec`）；`rollback_partial` 允许重试；未执行任何动作时不误标部分回退；回退时按远端快照完整删除超过 1500 条预览上限的新增文件。
- **小范围变化识别**：帧差除平均灰度差（阈值 1.5）外增加明显变化像素占比（单像素差 ≥10 且占比 ≥0.2%），并延长动作后验证等待到 2000ms，解决仅地址栏输入、焦点变化等小范围变化被误判为“画面未变化”；无进展停止阈值由连续 4 次调整为 6 次。
- **多会话切换**：隐藏会话改用保留布局的隐藏方式，避免画布尺寸归零影响后台会话验证；后台会话的验证截图不再计入“连续无变化”无进展保护，切走会话不会误停 Agent 任务。

### v1.6.5 RDP 小范围变化误判修复

- 修复帧差门控只看平均灰度差、忽略地址栏输入/焦点切换等小范围变化的问题：新增明显变化像素占比判定（单像素差 ≥10 且占比 ≥0.2%），动作后验证等待提升到 2000ms，无进展停止阈值调整为连续 6 次；`test-agent-core` 增至 101 项。

### v1.6.6 思考模式 reasoning_content 回传与按键别名修复

- 模型客户端在流式（SSE `delta.reasoning_content`）与非流式响应中保留思考内容，并在构造助手工具调用消息时回传 `reasoning_content`，修复 DeepSeek 思考模式后续请求返回 HTTP 400（"The `reasoning_content` in the thinking mode must be passed back to the API"）导致任务中止的问题。
- 补齐翻页键别名：`Next/PgDn` → PageDown、`Prior/PgUp` → PageUp，键名解析忽略空格/下划线/连字符；修复 `按下按键：Next` 报“无法识别按键”。
- `test-agent-core` 增至 102 项。

### v1.7.0 上传变更方案、批准后执行与高风险人工确认

**需求**：上传变更方案文档 → Agent 理解方案并给出实施命令 → 人工确认后执行；执行中涉及高风险命令必须人工确认，否则中断执行。

**实现**：
- Agent 面板新增「上传变更方案」：支持 Markdown/TXT/JSON/YAML 等文本文件（≤256 KB），显示已加载方案并可移除/更换；上传方案后自动启用并锁定计划模式，按钮变为「生成实施计划」。
- 运行时 `AgentRuntime` 接收 `changePlan`：把方案全文注入提示词，强制开启计划模式，要求 Agent 先做必要只读核查，再通过 `exit_plan_mode` 逐条列出实施命令、涉及路径、风险与验证方式；用户批准后才退出计划模式并执行。
- 高风险确认：`evaluatePolicy` 新增 `allowHighRiskConfirm`（仅在已批准变更方案流程生效），把原本硬拦截的 `ssh_exec` 高风险命令转为 `highRisk + requiresConfirm`；确认弹窗显示高风险提示，拒绝或未确认抛出 `high_risk_aborted` 立即中断任务；默认模式（未上传变更方案）仍保持原硬拦截策略。
- `test-agent-core` 增至 105 项；`e2e-agent` 17 项、`test-agent-ssh` 16 项回归通过。

### v1.8.0 变更方案支持 Word（.docx）格式

- 新增 `electron/agent/plan-doc.cjs`：纯 Node 解析 `.docx`（ZIP 目录定位 `word/document.xml`，支持 store/deflate 解压），把段落、制表符、换行、表格单元格与 XML 实体还原为可读纯文本；旧版 `.doc` 返回明确提示，文件上限 8 MB。
- 新增 IPC `agent:extract-plan`（main/preload/types），Agent 面板上传按钮支持 `.docx/.doc`，Word 方案解析后与文本方案走同一套变更方案确认流程。
- 生成 Linux Mint 22.3 演示方案 Word 版：`~/Desktop/lumina-change-plan-demo.docx`。
- `test-agent-core` 增至 106 项（含内存构造 docx 的解析回归）。

### v1.8.1 Agent 底栏按钮遮挡修复

- 移除 Agent 输入框底部“2000 步 · 15 分钟预算”文字，底栏改为可换行布局，修复窄面板下「更换方案 / 计划模式 / 重试 / 开始」按钮被遮挡的问题。
- 修复 `rollback.cjs` 中 `finalize()` 的 `adapter` 变量作用域错误（空变更任务时触发 `adapter is not defined`，导致“任务变更记录生成失败”日志）；补充无变更任务回归测试，`test-agent-core` 增至 107 项。

### v1.8.2 计划模式只读检查误拦截修复

- 只读命令分析器补充允许 `curl --version/-V/--help`、`command -v/-V <命令>`、`python3 --version/-V`（`curl` 其他用法与 `command` 其他用法仍非只读），修复上传变更方案后前置只读检查被计划模式拦截的问题。
- 计划模式拦截不再计入连续失败阈值，避免模型在计划阶段多次只读试探被错误停止任务。
- `test-agent-core` 只读/非只读用例补充上述场景，107 项全部通过。

### 测试与验证演进

- `test-agent-core.cjs` 覆盖到 99 项（新增流式解析、批量命令、帧差门控、快决策降级、语义类别、主机对齐、MCP 工具、回退脚本与安全路径）。
- 全量测试 251 项：26 + 32 + 7 + 15 + 9 + 6 + 8 + 14 + 99 + 14 + 17 + 4。
- 每个发布版本均构建 Linux `.deb` 与 Windows `Setup-x64.exe`，本机安装并通过打包版冒烟（3 项）；敏感信息扫描要求无命中。

## 2026-12-24：项目迁移与文档整理

- 项目开发路径由 `/home/jerrylee/日常维护/lumina-vnc` 迁移至 `/home/jerrylee/Project/Lumina`（同文件系统原子移动，保留 Git 与依赖；本机安装目录 `~/.local/opt/lumina-vnc-1.6.3` 不受影响）。
- 新增 `docs/DEVELOPMENT.md`（开发文档）与 `docs/DEVELOPMENT_LOG.md`（本记录），并更新根 README 的开发章节与测试数量（Agent 核心 99 项、全量 251 项）。

## 经验与工程约定

0. **版本号规则（A.B.C）**：A = 新增大功能；B = 现有功能增加新特性；C = 现有功能/特性修复 Bug。同一版本包含多类改动时取最高级别递增、低位清零。
1. **日志驱动排查**：Agent 类问题先读导出日志/审计 JSONL，区分工具能力缺失、策略误拦截、模型循环、上下文截断、时序/硬件环境等根因，再决定改工具、策略、提示词还是 UI。
2. **最小真实工具优于万能 shell**：专用工具（`open_remote_directory`、`sftp_*`、`gui_commands`、`todo_write`）能显著减少模型试错步数；提示词只补充无法靠工具消除的歧义。
3. **安全策略宁可精确不可宽松**：高危正则按命令位置匹配避免误伤只读命令；权限规则再宽也不能放行高危；计划模式与确认绑定在运行时强制执行，而非依赖提示词。
4. **消息协议严格**：assistant tool_calls 后必须连续 tool 消息；流式增量参数解析失败要能回退整批解析；超时作为工具结果返回而非直接终止。
5. **自动化测试优先使用 mock**：模拟 RFB/X509/SSH/agent-rdp 服务与 mock 模型，真实凭据只通过环境变量传入；每个修复补充对应断言与回归检查。
6. **发布节奏**：小版本聚焦单一主题，commit 与 tag 一一对应；发布前统一跑类型检查、全量测试、打包冒烟与敏感扫描；Release 附带 deb/exe 并更新说明。
7. **文档与代码同步**：新增设置、工具、IPC、测试数量或架构模块时，更新 README 对应章节与本文档/`DEVELOPMENT.md`。

## 后续可关注方向

- 将远程资源监控扩展到多磁盘/网络使用率，并支持非 Linux 目标（当前仅 Linux `/proc` 与根分区）。
- 任务回退目前主要用于 SSH 会话，可评估扩展到 RDP/VNC 的文件操作路径（依赖 SFTP 通道语义）。
- 继续完善 Agent 快决策器的本地模型适配与离线降级体验；评估 MCP 工具的更多组合能力与权限细分。
- 持续清理测试与文档中的季节性临时描述，保持 docs 与版本发布同步。
