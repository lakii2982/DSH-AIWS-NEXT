# DSH-AIWS-NEXT（DSH 版 Orca）

只与 DSH 一个主会话交互，统一分析目标、拆解任务并调度本机 **Codex、Claude Code、Antigravity (`agy`)、OpenCode** 完成执行，全程实时查看每个 CLI 的进度，直接交付验证后的结果。

设计基线见 [docs/DESIGN.md](docs/DESIGN.md)。

## 快速开始

### 1. 检查本机 AI 工具与代理环境

```bash
pnpm doctor
```

自检会核对 Node 版本、login-shell PATH、macOS 存活代理以及 4 个本机 CLI 的安装路径、版本、参数兼容与登录状态（不消耗 Token）。

### 2. 开发校验与打包

```bash
pnpm check        # typecheck + unit tests + tsdown build
pnpm pack         # 生成 dsh-aiws-next-0.1.0.tgz 安装包
```

### 3. 安装到 DSH

先在隔离 profile 中试用（或直接安装到你的日常桌面配置）：

```bash
# 隔离试装（推荐先验）
dsh plugin --profile dsh-orca-test add /Users/lakii2982/项目/DSH-AIWS-NEXT/dsh-aiws-next-0.1.0.tgz

# 正式安装到 DSH Desktop
dsh plugin --profile desktop add /Users/lakii2982/项目/DSH-AIWS-NEXT/dsh-aiws-next-0.1.0.tgz
```

启动 DSH 后：
1. 新建对话，选择预设 **「Orca 本机总管」**，直接交代你的任务。
2. 点击对话顶部 **「Orca 进度」** 页签，实时查看任务拆解与每个本机 CLI 的流式执行进度（支持直接点按取消或重试）。
3. 在 **设置 → 「本机 AI 工具」** 查看 4 个 CLI 状态、切换启停或运行一键环境自检。

### 4. 真实本机 CLI 并行冒烟测试

```bash
pnpm smoke codex antigravity
```
