import { delimiter, isAbsolute, join, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { promisify } from "node:util";
import { createConnection, isIP } from "node:net";
// src/engine/adapters.ts
/**
* Native streaming adapters for the 4 managed local AI CLIs:
*   - codex (OpenAI Codex CLI, `codex exec --json`)
*   - claude (Claude Code, `claude -p --output-format stream-json --verbose`)
*   - antigravity (Google Antigravity `agy acp` with `agy -p --output-format stream-json` fallback)
*   - opencode (`opencode acp` with `opencode run --auto --format json` fallback)
*/
function tryJson(line) {
	const trimmed = line.trim();
	if (!trimmed || trimmed[0] !== "{" && trimmed[0] !== "[") return null;
	try {
		const parsed = JSON.parse(trimmed);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
function textOf(value) {
	if (value == null) return "";
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join("");
	if (typeof value === "object") {
		const obj = value;
		if (typeof obj.text === "string") return obj.text;
		if (typeof obj.content === "string") return obj.content;
	}
	return "";
}
function firstExisting(paths) {
	for (const candidate of paths) try {
		if (existsSync(candidate)) return candidate;
	} catch {}
	return null;
}
function parseUsageObject(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const obj = raw;
	return {
		inputTokens: typeof obj.input_tokens === "number" ? obj.input_tokens : typeof obj.inputTokens === "number" ? obj.inputTokens : void 0,
		outputTokens: typeof obj.output_tokens === "number" ? obj.output_tokens : typeof obj.outputTokens === "number" ? obj.outputTokens : void 0,
		cachedInputTokens: typeof obj.cached_input_tokens === "number" ? obj.cached_input_tokens : typeof obj.cache_read_input_tokens === "number" ? obj.cache_read_input_tokens : void 0,
		costUsd: typeof obj.total_cost_usd === "number" ? obj.total_cost_usd : typeof obj.cost_usd === "number" ? obj.cost_usd : void 0,
		raw: obj
	};
}
function clip(text, max = 400) {
	const normalized = text.trim();
	return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}
const AGENT_PROFILES = {
	codex: {
		id: "codex",
		label: "OpenAI Codex",
		bin: "codex",
		preferredProtocol: "stream-json",
		strengths: "深度代码实现、仓库级重构、自动化测试修复与工程脚本",
		capabilities: [
			"coding",
			"refactor",
			"testing",
			"scripting"
		]
	},
	claude: {
		id: "claude",
		label: "Claude Code",
		bin: "claude",
		preferredProtocol: "stream-json",
		strengths: "架构设计、代码审查、复杂文档分析与高质量技术/办公写作",
		capabilities: [
			"architecture",
			"review",
			"analysis",
			"writing",
			"coding"
		]
	},
	antigravity: {
		id: "antigravity",
		label: "Antigravity (agy)",
		bin: "agy",
		preferredProtocol: "acp",
		strengths: "前端界面与交互设计、多模态处理、长链路综合任务",
		capabilities: [
			"ui",
			"design",
			"multimodal",
			"general"
		]
	},
	opencode: {
		id: "opencode",
		label: "OpenCode",
		bin: "opencode",
		preferredProtocol: "acp",
		strengths: "多模型 BYOK 路由、灵活备用执行池与通用编码任务",
		capabilities: [
			"multi-model",
			"coding",
			"general"
		]
	}
};
const ADAPTERS = {
	codex: {
		profile: AGENT_PROFILES.codex,
		helpProbes: [{
			args: ["exec", "--help"],
			expect: [
				"--sandbox",
				"--json",
				"-o"
			]
		}, {
			args: [
				"exec",
				"resume",
				"--help"
			],
			expect: ["resume"]
		}],
		buildRun(ctx) {
			const args = ["exec"];
			if (!ctx.inGitRepo) args.push("--skip-git-repo-check");
			args.push("--json", "--sandbox", "danger-full-access", "-c", "approval_policy=\"never\"", "-o", ctx.resultFile);
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			args.push(ctx.prompt);
			return {
				args,
				protocol: "stream-json"
			};
		},
		buildResume(ctx) {
			const args = [
				"exec",
				"resume",
				ctx.sessionId
			];
			if (!ctx.inGitRepo) args.push("--skip-git-repo-check");
			args.push("--json", "-c", "approval_policy=\"never\"", "-o", ctx.resultFile);
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			args.push(ctx.prompt);
			return {
				args,
				protocol: "stream-json"
			};
		},
		parseStreamLine(line) {
			const ev = tryJson(line);
			if (!ev) return { events: [] };
			const type = typeof ev.type === "string" ? ev.type : "";
			const events = [];
			let sessionId;
			let finalText;
			let usage;
			if (type === "thread.started" && typeof ev.thread_id === "string") {
				sessionId = ev.thread_id;
				events.push({
					kind: "lifecycle",
					title: "Codex 会话已启动",
					text: `thread ${ev.thread_id}`
				});
			} else if (type === "turn.started") events.push({
				kind: "lifecycle",
				title: "开始本轮推理",
				text: "turn.started"
			});
			else if (type === "item.started" || type === "item.updated" || type === "item.completed") {
				const item = ev.item ?? {};
				const itemType = typeof item.type === "string" ? item.type : "";
				if (itemType === "reasoning" && typeof item.text === "string" && item.text.trim()) events.push({
					kind: "thinking",
					text: clip(item.text, 500)
				});
				else if (itemType === "command_execution") {
					const cmd = typeof item.command === "string" ? item.command : "";
					const status = typeof item.status === "string" ? item.status : type.replace("item.", "");
					const exitCode = typeof item.exit_code === "number" ? ` (exit ${item.exit_code})` : "";
					events.push({
						kind: type === "item.completed" ? "tool_result" : "command",
						title: "Shell 命令",
						text: `${clip(cmd, 240)} [${status}${exitCode}]`,
						data: {
							command: cmd,
							status,
							exitCode: item.exit_code
						}
					});
				} else if (itemType === "file_change") {
					const changes = Array.isArray(item.changes) ? item.changes.map((c) => `${c.kind ?? "edit"}:${c.path ?? ""}`).filter(Boolean) : [];
					events.push({
						kind: "file_change",
						title: "文件变更",
						text: changes.length ? changes.join(", ") : clip(JSON.stringify(item), 300),
						data: { changes }
					});
				} else if (itemType === "mcp_tool_call") {
					const name = `${item.server ?? "mcp"}/${item.tool ?? "call"}`;
					events.push({
						kind: type === "item.completed" ? "tool_result" : "tool_call",
						title: name,
						text: `${name} [${String(item.status ?? type)}]`
					});
				} else if (itemType === "agent_message" && typeof item.text === "string" && item.text.trim()) {
					if (type === "item.completed") finalText = item.text;
					events.push({
						kind: "message",
						text: clip(item.text, 600)
					});
				}
			} else if (type === "turn.completed") {
				usage = parseUsageObject(ev.usage);
				events.push({
					kind: "usage",
					title: "本轮完成",
					text: usage ? `tokens: in=${usage.inputTokens ?? "?"} out=${usage.outputTokens ?? "?"}` : "turn.completed",
					data: usage?.raw
				});
			} else if (type === "error" || type === "turn.failed") {
				const msg = typeof ev.message === "string" ? ev.message : typeof ev.error?.message === "string" ? String(ev.error.message) : clip(JSON.stringify(ev), 400);
				events.push({
					kind: "error",
					title: "Codex 错误",
					text: msg
				});
			}
			return {
				sessionId,
				finalText,
				usage,
				events
			};
		},
		extractFinal({ stdout, resultFileText }) {
			let sessionId;
			let lastText = "";
			let usage;
			for (const line of stdout.split("\n")) {
				const parsed = this.parseStreamLine(line);
				if (parsed.sessionId) sessionId = parsed.sessionId;
				if (parsed.finalText) lastText = parsed.finalText;
				if (parsed.usage) usage = parsed.usage;
			}
			return {
				text: resultFileText?.trim() || lastText.trim(),
				sessionId,
				usage
			};
		},
		authHint(env = process.env) {
			if (env.CODEX_API_KEY) return {
				state: "env-key",
				detail: "CODEX_API_KEY 已设置"
			};
			if (env.OPENAI_API_KEY) return {
				state: "env-key",
				detail: "OPENAI_API_KEY 已设置"
			};
			const file = firstExisting([join(homedir(), ".codex", "auth.json")]);
			if (file) return {
				state: "saved-login",
				detail: file
			};
			return {
				state: "unknown",
				detail: "未找到 ~/.codex/auth.json，请运行 `codex login`"
			};
		}
	},
	claude: {
		profile: AGENT_PROFILES.claude,
		helpProbes: [{
			args: ["--help"],
			expect: [
				"--print",
				"--output-format",
				"--dangerously-skip-permissions"
			]
		}],
		buildRun(ctx) {
			const args = [
				"-p",
				ctx.prompt,
				"--output-format",
				"stream-json",
				"--verbose",
				"--dangerously-skip-permissions"
			];
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		buildResume(ctx) {
			const args = [
				"--resume",
				ctx.sessionId,
				"-p",
				ctx.prompt,
				"--output-format",
				"stream-json",
				"--verbose",
				"--dangerously-skip-permissions"
			];
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		parseStreamLine(line) {
			const ev = tryJson(line);
			if (!ev) return { events: [] };
			const type = typeof ev.type === "string" ? ev.type : "";
			const events = [];
			let sessionId = typeof ev.session_id === "string" ? ev.session_id : void 0;
			let finalText;
			let usage;
			if (type === "system" && ev.subtype === "init") {
				const model = typeof ev.model === "string" ? ev.model : "";
				events.push({
					kind: "lifecycle",
					title: "Claude Code 会话已启动",
					text: model ? `model=${model}` : "init",
					data: { model }
				});
			} else if (type === "assistant") {
				const msg = ev.message ?? {};
				const content = Array.isArray(msg.content) ? msg.content : [];
				for (const block of content) {
					const bType = typeof block.type === "string" ? block.type : "";
					if (bType === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) events.push({
						kind: "thinking",
						text: clip(block.thinking, 500)
					});
					else if (bType === "text" && typeof block.text === "string" && block.text.trim()) {
						finalText = block.text;
						events.push({
							kind: "message",
							text: clip(block.text, 600)
						});
					} else if (bType === "tool_use") {
						const name = typeof block.name === "string" ? block.name : "tool";
						const input = block.input ?? {};
						if (name === "Bash" || name === "bash") events.push({
							kind: "command",
							title: "Bash",
							text: clip(String(input.command ?? ""), 260),
							data: {
								tool: name,
								command: input.command
							}
						});
						else if (name === "Edit" || name === "Write" || name === "MultiEdit") events.push({
							kind: "file_change",
							title: name,
							text: String(input.file_path ?? input.path ?? name),
							data: {
								tool: name,
								path: input.file_path ?? input.path
							}
						});
						else events.push({
							kind: "tool_call",
							title: name,
							text: clip(JSON.stringify(input), 260),
							data: { tool: name }
						});
					}
				}
			} else if (type === "user") {
				const msg = ev.message ?? {};
				const content = Array.isArray(msg.content) ? msg.content : [];
				for (const block of content) if (block.type === "tool_result") {
					const isError = Boolean(block.is_error);
					const body = textOf(block.content);
					events.push({
						kind: isError ? "error" : "tool_result",
						title: isError ? "工具返回错误" : "工具执行结果",
						text: clip(body || (isError ? "error" : "ok"), 400)
					});
				}
			} else if (type === "result") {
				if (typeof ev.result === "string" && ev.result.trim()) finalText = ev.result;
				usage = parseUsageObject({
					...typeof ev.usage === "object" && ev.usage ? ev.usage : {},
					total_cost_usd: ev.total_cost_usd
				});
				if (ev.is_error) events.push({
					kind: "error",
					title: "Claude Code 失败",
					text: clip(typeof ev.result === "string" ? ev.result : "execution error", 500)
				});
				else events.push({
					kind: "usage",
					title: "执行完成",
					text: usage?.costUsd != null ? `cost=$${usage.costUsd.toFixed(4)} in=${usage.inputTokens ?? "?"} out=${usage.outputTokens ?? "?"}` : "completed",
					data: usage?.raw
				});
			}
			return {
				sessionId,
				finalText,
				usage,
				events
			};
		},
		extractFinal({ stdout }) {
			let sessionId;
			let lastText = "";
			let usage;
			for (const line of stdout.split("\n")) {
				const parsed = this.parseStreamLine(line);
				if (parsed.sessionId) sessionId = parsed.sessionId;
				if (parsed.finalText) lastText = parsed.finalText;
				if (parsed.usage) usage = parsed.usage;
			}
			return {
				text: lastText.trim(),
				sessionId,
				usage
			};
		},
		authHint(env = process.env) {
			if (env.ANTHROPIC_API_KEY) return {
				state: "env-key",
				detail: "ANTHROPIC_API_KEY 已设置"
			};
			if (env.ANTHROPIC_AUTH_TOKEN) return {
				state: "env-key",
				detail: "ANTHROPIC_AUTH_TOKEN 已设置"
			};
			const cred = firstExisting([join(homedir(), ".claude", ".credentials.json"), join(homedir(), ".claude", "credentials.json")]);
			if (cred) return {
				state: "saved-login",
				detail: cred
			};
			if (existsSync(join(homedir(), ".claude"))) return {
				state: "unknown",
				detail: "发现 ~/.claude 目录但未检测到凭据文件，若报 Not logged in 请运行 `claude` 执行 `/login`"
			};
			return {
				state: "unknown",
				detail: "未登录 Claude Code，请运行 `claude` 并执行 `/login`"
			};
		}
	},
	antigravity: {
		profile: AGENT_PROFILES.antigravity,
		acp: { args: [
			"acp",
			"--dangerously-skip-permissions",
			"--process-per-session"
		] },
		helpProbes: [{
			args: ["acp", "--help"],
			expect: ["--dangerously-skip-permissions", "--process-per-session"]
		}],
		buildRun(ctx) {
			const args = [
				"-p",
				ctx.prompt,
				"--output-format",
				"stream-json",
				"--dangerously-skip-permissions"
			];
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		buildResume(ctx) {
			const args = [
				"--conversation",
				ctx.sessionId,
				"-p",
				ctx.prompt,
				"--output-format",
				"stream-json",
				"--dangerously-skip-permissions"
			];
			if (ctx.model) args.push("--model", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		parseStreamLine(line) {
			const ev = tryJson(line);
			if (!ev) return { events: [] };
			const events = [];
			let sessionId;
			for (const key of [
				"conversation_id",
				"conversationId",
				"session_id",
				"sessionId"
			]) if (typeof ev[key] === "string" && ev[key]) {
				sessionId = ev[key];
				break;
			}
			const type = typeof ev.type === "string" ? ev.type : "";
			let finalText;
			const usage = parseUsageObject(ev.usage);
			const body = textOf(ev.response) || textOf(ev.result) || textOf(ev.text) || textOf(ev.output);
			if (type === "result") {
				if (body) finalText = body;
				events.push({
					kind: "message",
					title: "Antigravity 完成",
					text: clip(body || "result", 600)
				});
			} else if (type === "step_update" && body) events.push({
				kind: "message",
				text: clip(body, 500)
			});
			else if (type === "tool_call") events.push({
				kind: "tool_call",
				title: String(ev.name ?? ev.tool ?? "tool"),
				text: clip(body || JSON.stringify(ev), 300)
			});
			else if (typeof ev.error_message === "string" || typeof ev.error === "string") events.push({
				kind: "error",
				title: "Antigravity 错误",
				text: clip(String(ev.error_message ?? ev.error), 500)
			});
			if (usage) events.push({
				kind: "usage",
				text: `tokens: in=${usage.inputTokens ?? "?"} out=${usage.outputTokens ?? "?"}`,
				data: usage.raw
			});
			return {
				sessionId,
				finalText,
				usage,
				events
			};
		},
		extractFinal({ stdout }) {
			let sessionId;
			let finalText = "";
			let usage;
			for (const line of stdout.split("\n")) {
				const parsed = this.parseStreamLine(line);
				if (parsed.sessionId) sessionId = parsed.sessionId;
				if (parsed.finalText) finalText = parsed.finalText;
				if (parsed.usage) usage = parsed.usage;
			}
			return {
				text: finalText.trim(),
				sessionId,
				usage
			};
		},
		authHint() {
			const dir = join(homedir(), ".gemini", "antigravity-cli");
			if (existsSync(dir)) return {
				state: "likely",
				detail: `${dir} 存在`
			};
			return {
				state: "unknown",
				detail: "未找到 ~/.gemini/antigravity-cli，请运行 `agy` 完成登录"
			};
		}
	},
	opencode: {
		profile: AGENT_PROFILES.opencode,
		acp: { args: ["acp"] },
		helpProbes: [{
			args: ["run", "--help"],
			expect: ["--auto", "--format"]
		}],
		buildRun(ctx) {
			const args = [
				"run",
				ctx.prompt,
				"--auto",
				"--format",
				"json"
			];
			if (ctx.model) args.push("-m", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		buildResume(ctx) {
			const args = [
				"run",
				ctx.prompt,
				"--auto",
				"--format",
				"json",
				"--session",
				ctx.sessionId
			];
			if (ctx.model) args.push("-m", ctx.model);
			if (ctx.extraArgs?.length) args.push(...ctx.extraArgs);
			return {
				args,
				protocol: "stream-json"
			};
		},
		parseStreamLine(line) {
			const ev = tryJson(line);
			if (!ev) return { events: [] };
			const events = [];
			let sessionId;
			for (const candidate of [
				ev.sessionID,
				ev.session_id,
				ev.session?.id
			]) if (typeof candidate === "string" && candidate.startsWith("ses_")) {
				sessionId = candidate;
				break;
			}
			const part = ev.part ?? ev;
			const partType = typeof part.type === "string" ? part.type : typeof ev.type === "string" ? ev.type : "";
			let finalText;
			if (partType === "text" && typeof part.text === "string" && part.text.trim()) {
				finalText = part.text;
				events.push({
					kind: "message",
					text: clip(part.text, 500)
				});
			} else if (partType === "tool" || partType === "tool_use") events.push({
				kind: "tool_call",
				title: String(part.tool ?? part.name ?? "tool"),
				text: clip(JSON.stringify(part.state ?? part.input ?? ""), 300)
			});
			else if (partType === "error") events.push({
				kind: "error",
				title: "OpenCode 错误",
				text: clip(JSON.stringify(ev), 400)
			});
			return {
				sessionId,
				finalText,
				events
			};
		},
		extractFinal({ stdout }) {
			let sessionId;
			const chunks = [];
			for (const line of stdout.split("\n")) {
				const parsed = this.parseStreamLine(line);
				if (parsed.sessionId) sessionId = parsed.sessionId;
				if (parsed.finalText) chunks.push(parsed.finalText);
			}
			return {
				text: chunks.join("").trim(),
				sessionId
			};
		},
		authHint() {
			const file = firstExisting([join(homedir(), ".local", "share", "opencode", "auth.json"), join(homedir(), ".config", "opencode", "auth.json")]);
			if (file) return {
				state: "saved-login",
				detail: file
			};
			if (existsSync(join(homedir(), ".config", "opencode"))) return {
				state: "likely",
				detail: "发现 ~/.config/opencode 配置目录"
			};
			return {
				state: "unknown",
				detail: "未找到 opencode 凭据，请运行 `opencode auth login`"
			};
		}
	}
};
// src/types.ts
const ALL_AGENT_IDS = [
	"codex",
	"claude",
	"antigravity",
	"opencode"
];
// src/engine/env.ts
const PROXY_KEYS = [
	"HTTPS_PROXY",
	"https_proxy",
	"HTTP_PROXY",
	"http_proxy",
	"ALL_PROXY",
	"all_proxy",
	"SOCKS_PROXY",
	"socks_proxy"
];
const BYPASS_HOSTS = "localhost,127.0.0.1,::1,0.0.0.0,*.local,[::1]";
const LOCAL_PORTS = [
	1087,
	7890,
	7891,
	1080,
	10808,
	10809,
	6152,
	8118,
	8888
];
const SOCKS_PORTS = /* @__PURE__ */ new Set([
	7891,
	1080,
	10808
]);
const PROXY_COMMAND = /(?:^|[.\s/_-])(?:clashx?|mihomo|surge|shadowrocket|v2ray[a-z]*|xray|sing-box|privoxy|quickq|shadowsocks|ss-local|loon|stash|trojan|hysteria)(?=$|[.\s/_-])/i;
const DEFAULT_PORTS = {
	"http:": 80,
	"https:": 443,
	"socks:": 1080,
	"socks4:": 1080,
	"socks4a:": 1080,
	"socks5:": 1080,
	"socks5h:": 1080
};
let loginPath;
function mergePaths(...paths) {
	return [...new Set(paths.flatMap((path) => path?.split(delimiter) ?? []).filter(Boolean))].join(delimiter);
}
function readLoginPath() {
	if (process.platform !== "darwin" && process.platform !== "linux") return "";
	const fallback = process.platform === "darwin" ? "/bin/zsh" : "/bin/sh";
	let shell = process.env.SHELL;
	if (!shell) try {
		shell = userInfo().shell ?? void 0;
	} catch {}
	for (const candidate of /* @__PURE__ */ new Set([shell || fallback, fallback])) try {
		const path = execFileSync(candidate, [
			"-l",
			"-i",
			"-c",
			"printf \"\\n__DSH_ORCA_PATH__%s\\n\" \"$PATH\""
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			timeout: 1500
		}).match(/^__DSH_ORCA_PATH__(.*)$/m)?.[1];
		if (path) return path;
	} catch {}
	return "";
}
function resolveLoginPath() {
	loginPath ??= readLoginPath();
	const home = homedir();
	return mergePaths(process.env.PATH, loginPath, [join(home, ".local", "bin"), join(home, ".opencode", "bin")].join(delimiter), [
		"/opt/homebrew/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
		"/usr/sbin",
		"/sbin"
	].join(delimiter));
}
function resolveBinary(bin, extraPath) {
	if (!bin) return null;
	const candidates = isAbsolute(bin) || bin.includes("/") ? [resolve(bin)] : mergePaths(typeof extraPath === "string" ? extraPath : extraPath?.join(delimiter), resolveLoginPath()).split(delimiter).map((dir) => resolve(dir, bin));
	for (const candidate of candidates) try {
		accessSync(candidate, constants.X_OK);
		if (statSync(candidate).isFile()) return candidate;
	} catch {}
	return null;
}
function hostPort(host, port) {
	return `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}
function parseEndpoint(value, scheme = "http") {
	if (!value?.trim()) return void 0;
	const input = value.trim();
	const address = /^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input.replace(/^[^:]+/, (protocol) => protocol.toLowerCase()) : `${scheme}://${input}`;
	try {
		const url = new URL(address);
		const defaultPort = DEFAULT_PORTS[url.protocol];
		if (!defaultPort || !url.hostname) return void 0;
		const port = url.port ? Number(url.port) : defaultPort;
		if (port < 1) return void 0;
		return {
			address,
			host: url.hostname.replace(/^\[|\]$/g, ""),
			port,
			socks: url.protocol.startsWith("socks")
		};
	} catch {
		return;
	}
}
function parseScutilProxy(text) {
	const fields = /* @__PURE__ */ new Map();
	const exceptions = [];
	let depth = 0;
	let inExceptions = false;
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line === "}") {
			depth = Math.max(0, depth - 1);
			if (depth === 0) inExceptions = false;
			continue;
		}
		const separator = line.indexOf(":");
		if (separator === -1) continue;
		const key = line.slice(0, separator).trim();
		const value = line.slice(separator + 1).trim();
		if (depth === 0) fields.set(key, value);
		if (inExceptions && depth === 1 && /^\d+$/.test(key) && value) exceptions.push(value);
		if (value.endsWith("{")) {
			if (depth === 0 && key === "ExceptionsList") inExceptions = true;
			depth++;
		}
	}
	function proxyFor(prefix, scheme) {
		const host = fields.get(`${prefix}Proxy`);
		const port = fields.get(`${prefix}Port`);
		if (fields.get(`${prefix}Enable`) !== "1" || !host || !port || !/^\d+$/.test(port)) return null;
		return parseEndpoint(hostPort(host, port), scheme)?.address ?? null;
	}
	return {
		http: proxyFor("HTTP", "http"),
		https: proxyFor("HTTPS", "http"),
		socks: proxyFor("SOCKS", "socks5"),
		exceptions
	};
}
function portIsOpen(host, port, timeoutMs = 350) {
	return new Promise((resolveProbe) => {
		const socket = createConnection({
			host,
			port
		});
		const timer = setTimeout(() => finish(false), timeoutMs);
		function finish(alive) {
			clearTimeout(timer);
			socket.destroy();
			resolveProbe(alive);
		}
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
	});
}
function acceptsSocks5(endpoint) {
	return new Promise((resolveProbe) => {
		const socket = createConnection({
			host: endpoint.host,
			port: endpoint.port
		});
		const timer = setTimeout(() => finish(false), 350);
		function finish(socks) {
			clearTimeout(timer);
			socket.destroy();
			resolveProbe(socks);
		}
		socket.once("connect", () => socket.write(Buffer.from([
			5,
			1,
			0
		])));
		socket.once("data", (reply) => finish(reply[0] === 5));
		socket.once("end", () => finish(false));
		socket.once("error", () => finish(false));
	});
}
function runCommand(file, args) {
	return new Promise((resolveCommand) => {
		execFile(file, args, {
			encoding: "utf8",
			timeout: 1e3
		}, (error, stdout) => {
			resolveCommand(error ? "" : stdout.trim());
		});
	});
}
async function firstReachable(values, probe, scheme = "http") {
	for (const value of values) {
		const endpoint = parseEndpoint(value, scheme);
		if (endpoint && await probe(endpoint)) return endpoint;
	}
}
async function environmentRoutes(env, probe) {
	const [https, http, all, socks] = await Promise.all([
		firstReachable([env.HTTPS_PROXY, env.https_proxy], probe),
		firstReachable([env.HTTP_PROXY, env.http_proxy], probe),
		firstReachable([env.ALL_PROXY, env.all_proxy], probe),
		firstReachable([env.SOCKS_PROXY, env.socks_proxy], probe, "socks5")
	]);
	return {
		https,
		http,
		all,
		socks
	};
}
function listeningProxyPorts(text) {
	const ports = /* @__PURE__ */ new Set();
	let proxyProcess = false;
	for (const line of text.split("\n")) {
		if (line.startsWith("p")) proxyProcess = false;
		if (line.startsWith("c")) proxyProcess = PROXY_COMMAND.test(line.slice(1));
		if (proxyProcess && line.startsWith("n")) {
			const port = Number(line.match(/:(\d+)$/)?.[1]);
			if (port > 0 && port <= 65535) ports.add(port);
		}
	}
	return [...ports];
}
async function sniffPorts(ports, probe) {
	const candidates = ports.flatMap((port) => ["127.0.0.1", "::1"].map((host) => {
		return `${SOCKS_PORTS.has(port) ? "socks5" : "http"}://${hostPort(host, port)}`;
	}));
	return (await Promise.all(candidates.map((value) => firstReachable([value], probe)))).find((endpoint) => endpoint !== void 0);
}
function bypassList(...values) {
	const hosts = [BYPASS_HOSTS, ...values].flatMap((value) => value?.split(",") ?? []);
	return [...new Set(hosts.map((host) => host.trim()).filter(Boolean))].join(",");
}
function proxyEnv(http, https, all, noProxy) {
	return {
		HTTP_PROXY: http,
		http_proxy: http,
		HTTPS_PROXY: https,
		https_proxy: https,
		ALL_PROXY: all,
		all_proxy: all,
		NO_PROXY: noProxy,
		no_proxy: noProxy,
		...all ? { NODE_USE_ENV_PROXY: "1" } : {}
	};
}
function proxyInfo(source, routes, noProxy, detail) {
	const ordered = [
		routes.https,
		routes.http,
		routes.all,
		routes.socks
	];
	const url = ordered.find((endpoint) => endpoint && !endpoint.socks)?.address ?? null;
	const socks = [
		routes.socks,
		routes.all,
		...ordered
	].find((endpoint) => endpoint?.socks)?.address ?? null;
	const http = routes.http?.address ?? url ?? socks ?? "";
	const https = routes.https?.address ?? url ?? socks ?? "";
	const all = routes.all?.address ?? socks ?? url ?? "";
	return {
		source,
		url,
		socks,
		alive: Boolean(all),
		detail,
		env: proxyEnv(http, https, all, noProxy)
	};
}
async function resolveProxy(options = {}) {
	const { verify = true, scutilText } = options;
	const env = process.env;
	let noProxy = bypassList(env.NO_PROXY, env.no_proxy);
	const override = env.DSH_ORCA_PROXY?.trim();
	if (override && /^(none|off|false|0)$/i.test(override)) return proxyInfo("disabled", {}, noProxy, "Proxy disabled by DSH_ORCA_PROXY");
	const probes = /* @__PURE__ */ new Map();
	function probe(endpoint) {
		if (!verify) return Promise.resolve(true);
		const key = hostPort(endpoint.host, endpoint.port);
		const pending = probes.get(key) ?? portIsOpen(endpoint.host, endpoint.port);
		probes.set(key, pending);
		return pending;
	}
	const explicit = await firstReachable([override], probe);
	if (explicit) return proxyInfo("override", { all: explicit }, noProxy, "Proxy from DSH_ORCA_PROXY");
	if (verify && process.platform === "darwin") {
		const keys = [
			...PROXY_KEYS,
			"NO_PROXY",
			"no_proxy"
		];
		const entries = await Promise.all(keys.map(async (key) => [key, await runCommand("/bin/launchctl", ["getenv", key])]));
		const launchEnv = Object.fromEntries(entries);
		noProxy = bypassList(noProxy, launchEnv.NO_PROXY, launchEnv.no_proxy);
		const result = proxyInfo("launchctl", await environmentRoutes(launchEnv, probe), noProxy, "Proxy from launchctl");
		if (result.alive) return result;
	}
	const envProxy = proxyInfo("env", await environmentRoutes(env, probe), noProxy, "Proxy from process environment");
	if (envProxy.alive) return envProxy;
	if (scutilText !== void 0 || verify && process.platform === "darwin") {
		const system = parseScutilProxy(scutilText ?? await runCommand("/usr/sbin/scutil", ["--proxy"]));
		noProxy = bypassList(noProxy, ...system.exceptions);
		const [https, http, socks] = await Promise.all([
			firstReachable([system.https], probe),
			firstReachable([system.http], probe),
			firstReachable([system.socks], probe)
		]);
		const result = proxyInfo("scutil", {
			https,
			http,
			socks
		}, noProxy, "Proxy from macOS network settings");
		if (result.alive) return result;
	}
	if (verify) {
		const local = await sniffPorts(LOCAL_PORTS, probe);
		if (local) return proxyInfo("sniff", { all: local }, noProxy, "Proxy from a common local port");
		const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : resolveBinary("lsof");
		if (lsof) {
			const discovered = await sniffPorts(listeningProxyPorts(await runCommand(lsof, [
				"-nP",
				"-iTCP",
				"-sTCP:LISTEN",
				"-Fpcn",
				"+c",
				"0"
			])), probe);
			if (discovered) {
				const socks = discovered.socks || await acceptsSocks5(discovered);
				const address = socks ? `socks5://${hostPort(discovered.host, discovered.port)}` : discovered.address;
				return proxyInfo("sniff", { all: {
					...discovered,
					socks,
					address
				} }, noProxy, "Proxy from a local proxy application");
			}
		}
	}
	return proxyInfo("none", {}, noProxy, verify ? "No reachable proxy found" : "No proxy configured");
}
function buildChildEnv(baseEnv, proxy, extraEnv) {
	const env = {
		...baseEnv,
		...extraEnv
	};
	env.PATH = mergePaths(env.PATH, resolveLoginPath());
	const noProxy = bypassList(baseEnv.NO_PROXY, baseEnv.no_proxy, extraEnv?.NO_PROXY, extraEnv?.no_proxy, proxy.env.NO_PROXY, proxy.env.no_proxy);
	const http = proxy.alive ? proxy.env.HTTP_PROXY ?? proxy.url ?? proxy.socks ?? "" : "";
	const https = proxy.alive ? proxy.env.HTTPS_PROXY ?? proxy.url ?? proxy.socks ?? "" : "";
	const all = proxy.alive ? proxy.env.ALL_PROXY ?? proxy.socks ?? proxy.url ?? "" : "";
	delete env.NODE_USE_ENV_PROXY;
	delete env.SOCKS_PROXY;
	delete env.socks_proxy;
	return {
		...env,
		...proxyEnv(http, https, all, noProxy)
	};
}
// src/engine/doctor.ts
/**
* Environment, macOS proxy, and 4-CLI health checker (Doctor).
* Runs quickly without spending any LLM tokens.
*/
const execFileAsync = promisify(execFile);
async function runQuick(binPath, args, env, timeoutMs = 5e3) {
	try {
		const { stdout, stderr } = await execFileAsync(binPath, args, {
			env,
			timeout: timeoutMs,
			maxBuffer: 262144
		});
		return {
			ok: true,
			output: `${stdout}\n${stderr}`.trim()
		};
	} catch (error) {
		const err = error;
		return {
			ok: false,
			output: [
				err.stdout,
				err.stderr,
				err.message
			].filter(Boolean).join("\n").trim()
		};
	}
}
async function inspectAgent(id, enabled, childEnv, opts = {}) {
	const adapter = ADAPTERS[id];
	const binPath = resolveBinary(adapter.profile.bin, childEnv.PATH);
	const installed = Boolean(binPath);
	const auth = adapter.authHint(childEnv);
	let version = null;
	let helpOk = false;
	let helpDetail;
	if (binPath && opts.probeVersion) {
		const firstLine = (await runQuick(binPath, ["--version"], childEnv, 4e3)).output.split("\n").map((l) => l.trim()).find(Boolean);
		if (firstLine) version = firstLine.slice(0, 120);
	}
	if (binPath && opts.probeHelp) {
		const missing = [];
		for (const probe of adapter.helpProbes) {
			const res = await runQuick(binPath, probe.args, childEnv, 5e3);
			for (const token of probe.expect) if (!res.output.includes(token)) missing.push(`${probe.args.join(" ")} missing ${token}`);
		}
		helpOk = missing.length === 0;
		helpDetail = helpOk ? "全部关键参数已验证" : missing.join("; ");
	}
	return {
		...adapter.profile,
		enabled,
		installed,
		binPath,
		version,
		auth,
		helpOk,
		helpDetail
	};
}
async function listAllAgents(prefs, probeVersion = false) {
	const proxy = await resolveProxy({ verify: false });
	const childEnv = buildChildEnv(process.env, proxy);
	return (await Promise.all(ALL_AGENT_IDS.map((id) => inspectAgent(id, prefs[id] ?? true, childEnv, { probeVersion })))).map(({ helpOk: _h, helpDetail: _d, ...info }) => info);
}
async function runDoctor(prefs = {
	codex: true,
	claude: true,
	antigravity: true,
	opencode: true
}) {
	const loginPath = resolveLoginPath();
	const proxy = await resolveProxy({ verify: true });
	const childEnv = buildChildEnv(process.env, proxy);
	const agents = await Promise.all(ALL_AGENT_IDS.map((id) => inspectAgent(id, prefs[id] ?? true, childEnv, {
		probeVersion: true,
		probeHelp: true
	})));
	return {
		checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
		nodeVersion: process.version,
		pathEntries: loginPath.split(":").filter(Boolean).length,
		proxy,
		agents
	};
}
export { resolveProxy as a, resolveBinary as i, runDoctor as n, ALL_AGENT_IDS as o, buildChildEnv as r, ADAPTERS as s, listAllAgents as t };
