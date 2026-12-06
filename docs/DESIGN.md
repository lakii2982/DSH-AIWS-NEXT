# DSH-AIWS-NEXT（DSH 版 Orca）设计文档

> **唯一设计真理**。所有实现与迭代以此文档为准；任何新特性必须回答：“它让结果更稳更快，还是在把繁琐过程重新推给用户？”如果是后者，直接拒绝。

---

## 1. 产品定位

**只和 DSH 一个入口交互，统一调度本机所有 AI CLI，过程免干预但全程透明，直接交付验证后的结果。**

- **唯一主入口**：DSH（Desktop / Web）主会话，仅注册 1 个预设 `dsh-orca`（**Orca 本机总管**）。
- **纳管本机工具**：`codex`、`claude`（Claude Code）、`antigravity`（`agy`）、`opencode`。
- **首版范围**：专注把「DSH + 4 个本机 CLI 的 Orca 调度与实时进度流闭环」打磨到稳定丝滑；不强绑 AI Workspace Core、不引入 GitHub/飞书监听、不做多仓库守护进程。

### 核心体验闭环（Glass-Box 免干预交付）

1. **一句话交办，零审讯直跑**：用户发任务（可附文件或目录），主控直接读取材料、分析目标并开始执行，**不强制选项目，不强制先审批计划**（除非用户主动说“先给方案”）。
2. **全能 Tech Lead 主控**：保留主控的文件读取、轻量脚本执行和校验能力。简单小任务主控 10 秒直接干完交货；需要专业分工、重型编码、长链路分析或并行执行时，按能力画像自动拆解并派给本机 CLI。
3. **Orca 式实时进度流**：在 DSH 对话顶部「Orca 进度」页签实时呈现任务拆解步骤与每个 CLI 的实时结构化进度（思考、命令、工具调用、改动文件、耗时、输出产物），用户扫一眼就知道进展，并可直接点按取消或重试。
4. **内部验货，例外才问人**：子 CLI 完成后，主控优先运行确定性校验（编译/测试/脚本核对），不达标静默打回或自动换 CLI 重试（默认最多 2 轮）。只在 **缺关键业务口径 / 不可逆高风险外部操作 / 重试穷尽仍失败** 时才向用户请示。

---

## 2. 总体架构

```text
DSH 主会话 (Preset: dsh-orca)
  ├── 6 个正交工具: orca_agents / orca_plan / orca_dispatch / orca_wait / orca_logs / orca_cancel
  └── Orca 系统指令: 分析 → 拆解 → 派工(可并行) → 验货/自愈 → 直接交卷
          │
          ▼
RunnerEngine (进程内常驻引擎，零冷启动)
  ├── OrcaStore (单一 SQLite WAL: plans / runs / stream_events / agent_prefs)
  ├── EnvResolver (login-shell PATH + macOS 5 层代理探活 + NO_PROXY loopback 保护)
  ├── AcpClient (标准 JSON-RPC 2.0 ACP: antigravity / opencode，失败自动降级 exec)
  └── Native Streaming Adapters
        ├── codex       → codex exec --json --sandbox danger-full-access
        ├── claude      → claude -p --output-format stream-json --verbose --dangerously-skip-permissions
        ├── antigravity → agy acp --dangerously-skip-permissions --process-per-session (fallback: agy -p --output-format stream-json)
        └── opencode    → opencode acp (fallback: opencode run --auto --format json)
          │
          ▼
OrcaRemote (TypertRemoteService `orca/*`)
  ├── orca/snapshot      → 首屏完整快照
  ├── orca/watch         → 长轮询实时推送 (afterSeq, waitMs)，<10ms 事件到达，零轮询风暴
  ├── orca/listAgents    → 4 个本机 CLI 能力与开关状态
  ├── orca/doctor        → 一键环境/代理/CLI/登录自检
  ├── orca/setAgent      → 启用/停用某个 CLI
  ├── orca/cancelRun     → 直接从 UI 取消在途 CLI
  └── orca/retryRun      → 直接从 UI 重试或换 CLI 重跑
          │
          ▼
DSH 原生前端（仅 2 个插槽，无独立 HTTP 网页套娃）
  ├── conversation.view  → 「Orca 进度」实时任务拆解 + CLI 流式日志终端 + 点控按钮
  └── settings.section   → 「本机 AI 工具」4 个 CLI 状态、协议、代理与一键自检
```

---

## 3. 关键架构约束（反膨胀红线）

1. **单一真相源**：所有计划、运行记录、实时进度事件与启用偏好落在单个 SQLite WAL 库（默认 `~/.dsh/state/dsh-orca/orca.sqlite`，可配置覆盖），禁用 JSON 文件自旋锁与双版本号。
2. **绝不冷启动子进程轮询**：CLI 直接由 `RunnerEngine` 以独立进程组（`detached: true`）拉起，stdout/stderr 实时逐行解析写入内存 PubSub + SQLite 事件表；前端通过 `orca/watch` 长轮询增量接收，无事件时不空转。
3. **进程组干净退出与重启自愈**：取消时先走协议内取消（ACP `session/cancel`），再 `process.kill(-pid, 'SIGTERM')` + 2s `SIGKILL` 兜底；宿主重启时对数据库中遗留的 `running` 记录探测 PID 存活，已退出进程自动标记 `interrupted` 并保留已有日志。
4. **4 个 CLI 能力路由默认值**：
   - `codex`：深度代码修改、重构、脚本工程、测试修复（`coding`, `refactor`, `testing`）
   - `claude`：架构设计、复杂代码审查、长文档分析与总结（`architecture`, `review`, `writing`, `analysis`）
   - `antigravity`：前端界面/交互设计、多模态、复杂跨工具任务（`ui`, `multimodal`, `general`）
   - `opencode`：多模型/BYOK 灵活路由、备用执行池（`multi-model`, `general`, `coding`）
5. **最小宿主耦合**：只依赖 DSH 官方插件入口（`agents`, `tools`, `systemPrompt`, `typert`, `sessionController`）与 2 个前端插槽（`conversation.view`, `settings.section`）。
