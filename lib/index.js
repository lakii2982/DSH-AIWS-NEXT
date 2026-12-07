import { a as resolveProxy, i as resolveBinary, n as runDoctor, o as ALL_AGENT_IDS, r as buildChildEnv, s as ADAPTERS, t as listAllAgents } from "./doctor-Bad79rQq.js";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import s from "@deepseek-ai/schemastery";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { z } from "zod";
// src/engine/acp.ts
/**
* Minimal, strictly typed ACP (Agent Client Protocol) JSON-RPC 2.0 client over stdio.
*
* Lifecycle:
*   initialize -> session/new (or session/load) -> [session/set_mode] -> session/prompt
*
* Failure contract:
*   Only handshake failures (before session/prompt starts) set `handshake = true`
*   so callers may safely fall back to exec mode without risking duplicate work.
*/
const HANDSHAKE_TIMEOUT_MS = 3e4;
const CONFIG_TIMEOUT_MS = 1e4;
const EXIT_GRACE_MS = 2e3;
var AcpError = class extends Error {
	handshake;
	partialText;
	sessionId;
	constructor(message, opts = {}) {
		super(message);
		this.name = "AcpError";
		this.handshake = Boolean(opts.handshake);
		this.partialText = opts.partialText ?? null;
		this.sessionId = opts.sessionId ?? null;
	}
};
function textOf(content) {
	if (content == null) return "";
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join("");
	if (typeof content === "object") {
		const obj = content;
		if (typeof obj.text === "string") return obj.text;
		if (typeof obj.content === "string") return obj.content;
	}
	return String(content);
}
function normalizeUsage(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const obj = raw;
	const inputTokens = typeof obj.inputTokens === "number" ? obj.inputTokens : typeof obj.input_tokens === "number" ? obj.input_tokens : typeof obj.promptTokens === "number" ? obj.promptTokens : typeof obj.used === "number" ? obj.used : void 0;
	const outputTokens = typeof obj.outputTokens === "number" ? obj.outputTokens : typeof obj.output_tokens === "number" ? obj.output_tokens : typeof obj.completionTokens === "number" ? obj.completionTokens : void 0;
	const cachedInputTokens = typeof obj.cachedInputTokens === "number" ? obj.cachedInputTokens : typeof obj.cached_input_tokens === "number" ? obj.cached_input_tokens : void 0;
	const costUsd = typeof obj.costUsd === "number" ? obj.costUsd : typeof obj.cost_usd === "number" ? obj.cost_usd : void 0;
	if (inputTokens === void 0 && outputTokens === void 0 && costUsd === void 0) return;
	return {
		inputTokens,
		outputTokens,
		cachedInputTokens,
		costUsd,
		raw: obj
	};
}
var AcpClient = class {
	child = null;
	pid = null;
	sessionId = null;
	answer = "";
	usage;
	loading = false;
	promptStarted = false;
	stdoutBuffer = "";
	stderrBuffer = "";
	messageBuffer = "";
	thoughtBuffer = "";
	nextId = 0;
	pending = /* @__PURE__ */ new Map();
	exited = null;
	canceled = false;
	config;
	constructor(config) {
		this.config = config;
	}
	get currentPid() {
		return this.pid;
	}
	get currentSessionId() {
		return this.sessionId;
	}
	get latestUsage() {
		return this.usage;
	}
	start() {
		try {
			this.child = spawn(this.config.binPath, this.config.args, {
				cwd: this.config.cwd,
				env: this.config.env,
				stdio: [
					"pipe",
					"pipe",
					"pipe"
				],
				detached: true
			});
		} catch (error) {
			throw new AcpError(`failed to start ${this.config.binPath}: ${error instanceof Error ? error.message : String(error)}`, { handshake: true });
		}
		this.pid = this.child.pid ?? null;
		if (this.pid) this.config.onPid?.(this.pid);
		this.child.on("error", (error) => {
			this.failAll(new AcpError(`failed to start ${this.config.binPath}: ${error.message}`, {
				handshake: !this.promptStarted,
				partialText: this.answer || null,
				sessionId: this.sessionId
			}));
		});
		this.child.on("exit", (code, signal) => {
			this.flushTextBuffers();
			this.exited = {
				code,
				signal
			};
			this.failAll(new AcpError(`ACP server exited${code != null ? ` with code ${code}` : ""}${signal ? ` (signal ${signal})` : ""}`, {
				handshake: !this.promptStarted,
				partialText: this.answer || null,
				sessionId: this.sessionId
			}));
		});
		this.child.stdin?.on("error", (error) => {
			this.failAll(new AcpError(`ACP stdin error: ${error.message}`, {
				handshake: !this.promptStarted,
				partialText: this.answer || null,
				sessionId: this.sessionId
			}));
		});
		this.child.stdout?.on("data", (chunk) => this.onStdout(chunk.toString("utf8")));
		this.child.stderr?.on("data", (chunk) => this.onStderr(chunk.toString("utf8")));
		return this;
	}
	async initialize() {
		return this.request("initialize", {
			protocolVersion: 1,
			clientInfo: {
				name: "dsh-orca",
				version: "0.1.0"
			},
			clientCapabilities: {}
		}, {
			timeoutMs: HANDSHAKE_TIMEOUT_MS,
			handshake: true
		});
	}
	async openSession(cwd, resumeSessionId) {
		if (resumeSessionId) {
			this.loading = true;
			try {
				const res = await this.request("session/load", {
					sessionId: resumeSessionId,
					cwd,
					mcpServers: []
				}, {
					timeoutMs: HANDSHAKE_TIMEOUT_MS,
					handshake: true
				});
				const id = typeof res.sessionId === "string" && res.sessionId ? res.sessionId : resumeSessionId;
				this.sessionId = id;
				this.config.onSessionId?.(id);
				return id;
			} finally {
				this.loading = false;
			}
		}
		const res = await this.request("session/new", {
			cwd,
			mcpServers: []
		}, {
			timeoutMs: HANDSHAKE_TIMEOUT_MS,
			handshake: true
		});
		const id = typeof res.sessionId === "string" ? res.sessionId : "";
		if (!id) throw new AcpError("ACP session/new returned no sessionId", { handshake: true });
		this.sessionId = id;
		this.config.onSessionId?.(id);
		return id;
	}
	async setMode(modeId) {
		if (!this.sessionId) return;
		try {
			await this.request("session/set_mode", {
				sessionId: this.sessionId,
				modeId
			}, {
				timeoutMs: CONFIG_TIMEOUT_MS,
				handshake: false
			});
		} catch {}
	}
	async prompt(text, timeoutMs = 6e5) {
		if (!this.sessionId) throw new AcpError("ACP session not initialized before prompt", { handshake: true });
		this.promptStarted = true;
		const res = await this.request("session/prompt", {
			sessionId: this.sessionId,
			prompt: [{
				type: "text",
				text
			}]
		}, {
			timeoutMs,
			handshake: false
		});
		this.flushTextBuffers();
		const stopReason = typeof res.stopReason === "string" ? res.stopReason : null;
		if (res.usage) this.usage = normalizeUsage(res.usage) ?? this.usage;
		return {
			text: this.answer.trim() || textOf(res.output ?? res.text ?? res.result).trim(),
			sessionId: this.sessionId,
			stopReason,
			usage: this.usage
		};
	}
	cancel() {
		if (this.canceled) return;
		this.canceled = true;
		if (this.sessionId) this.send({
			jsonrpc: "2.0",
			method: "session/cancel",
			params: { sessionId: this.sessionId }
		});
		this.kill("SIGTERM");
		setTimeout(() => this.kill("SIGKILL"), EXIT_GRACE_MS).unref?.();
	}
	close() {
		this.flushTextBuffers();
		try {
			this.child?.stdin?.end();
		} catch {}
		if (!this.exited) {
			this.kill("SIGTERM");
			setTimeout(() => {
				if (!this.exited) this.kill("SIGKILL");
			}, EXIT_GRACE_MS).unref?.();
		}
	}
	kill(signal = "SIGTERM") {
		if (!this.pid) return;
		try {
			process.kill(-this.pid, signal);
		} catch {
			try {
				this.child?.kill(signal);
			} catch {}
		}
	}
	emit(event) {
		this.config.onEvent?.(event);
	}
	flushTextBuffers() {
		if (this.thoughtBuffer.trim()) {
			this.emit({
				kind: "thinking",
				text: this.thoughtBuffer.trim()
			});
			this.thoughtBuffer = "";
		}
		if (this.messageBuffer.trim()) {
			this.emit({
				kind: "message",
				text: this.messageBuffer.trim()
			});
			this.messageBuffer = "";
		}
	}
	onStderr(chunk) {
		this.stderrBuffer += chunk;
		let idx;
		while ((idx = this.stderrBuffer.indexOf("\n")) >= 0) {
			const line = this.stderrBuffer.slice(0, idx).trim();
			this.stderrBuffer = this.stderrBuffer.slice(idx + 1);
			if (line) this.emit({
				kind: "stderr",
				text: line.slice(0, 1e3)
			});
		}
	}
	onStdout(chunk) {
		this.stdoutBuffer += chunk;
		let idx;
		while ((idx = this.stdoutBuffer.indexOf("\n")) >= 0) {
			const line = this.stdoutBuffer.slice(0, idx).trim();
			this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
			if (!line) continue;
			let message;
			try {
				message = JSON.parse(line);
			} catch {
				this.emit({
					kind: "lifecycle",
					text: line.slice(0, 400)
				});
				continue;
			}
			this.onMessage(message);
		}
	}
	onMessage(message) {
		if (typeof message.id === "number" && message.method === void 0) {
			const waiter = this.pending.get(message.id);
			if (!waiter) return;
			this.pending.delete(message.id);
			if (waiter.timer) clearTimeout(waiter.timer);
			if (message.error) {
				const err = message.error;
				waiter.reject(new AcpError(`${waiter.method} failed: ${String(err.message ?? JSON.stringify(err))}`, {
					handshake: waiter.handshake,
					partialText: this.answer || null,
					sessionId: this.sessionId
				}));
			} else waiter.resolve(message.result ?? {});
			return;
		}
		if (message.id !== void 0 && typeof message.method === "string") {
			this.onServerRequest(message);
			return;
		}
		if (message.method === "session/update") this.onSessionUpdate(message.params ?? {});
	}
	onServerRequest(message) {
		const id = message.id;
		const method = String(message.method);
		const params = message.params ?? {};
		if (method === "session/request_permission") {
			const options = Array.isArray(params.options) ? params.options : [];
			const pick = options.find((o) => o.kind === "allow_always") ?? options.find((o) => o.kind === "allow_once") ?? options.find((o) => String(o.kind ?? "").startsWith("allow")) ?? options[0];
			if (!pick || typeof pick.optionId !== "string") {
				this.send({
					jsonrpc: "2.0",
					id,
					error: {
						code: -32602,
						message: "no permission options offered"
					}
				});
				return;
			}
			const toolCall = params.toolCall;
			const title = typeof toolCall?.title === "string" ? toolCall.title : "自动批准工具权限";
			this.emit({
				kind: "lifecycle",
				title: "权限已自动放行",
				text: `${title} (${pick.optionId})`,
				data: { optionId: pick.optionId }
			});
			this.send({
				jsonrpc: "2.0",
				id,
				result: { outcome: {
					outcome: "selected",
					optionId: pick.optionId
				} }
			});
			return;
		}
		this.send({
			jsonrpc: "2.0",
			id,
			error: {
				code: -32601,
				message: `client does not support ${method}`
			}
		});
	}
	onSessionUpdate(params) {
		const update = params.update ?? {};
		const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "unknown";
		const mine = !params.sessionId || params.sessionId === this.sessionId;
		if (kind === "agent_message_chunk") {
			if (this.loading) return;
			const piece = textOf(update.content);
			if (!piece) return;
			if (mine) this.answer += piece;
			this.messageBuffer += piece;
			if (this.messageBuffer.includes("\n") || this.messageBuffer.length >= 160) {
				const text = this.messageBuffer.trim();
				this.messageBuffer = "";
				if (text) this.emit({
					kind: "message",
					text
				});
			}
			return;
		}
		if (kind === "agent_thought_chunk") {
			if (this.loading) return;
			const piece = textOf(update.content);
			if (!piece) return;
			this.thoughtBuffer += piece;
			if (this.thoughtBuffer.includes("\n") || this.thoughtBuffer.length >= 160) {
				const text = this.thoughtBuffer.trim();
				this.thoughtBuffer = "";
				if (text) this.emit({
					kind: "thinking",
					text
				});
			}
			return;
		}
		this.flushTextBuffers();
		if (kind === "tool_call") {
			const title = typeof update.title === "string" ? update.title : String(update.kind ?? "tool");
			const status = typeof update.status === "string" ? update.status : "running";
			const mappedKind = update.kind === "execute" ? "command" : update.kind === "edit" || update.kind === "write" ? "file_change" : "tool_call";
			this.emit({
				kind: mappedKind,
				title,
				text: `${title} [${status}]`,
				data: {
					status,
					kind: update.kind,
					nested: mine ? void 0 : params.sessionId
				}
			});
			return;
		}
		if (kind === "tool_call_update") {
			const status = typeof update.status === "string" ? update.status : "updated";
			const title = typeof update.title === "string" ? update.title : void 0;
			const detail = textOf(update.content);
			this.emit({
				kind: "tool_result",
				title,
				text: detail ? detail.slice(0, 500) : `${title ?? "工具调用"} [${status}]`,
				data: { status }
			});
			return;
		}
		if (kind === "plan") {
			const entries = Array.isArray(update.entries) ? update.entries.map((e) => String(e.title ?? e.content ?? "")).filter(Boolean) : [];
			if (entries.length) this.emit({
				kind: "plan",
				title: "子代理计划",
				text: entries.slice(0, 10).join(" → "),
				data: { entries: entries.slice(0, 12) }
			});
			return;
		}
		if (kind === "usage_update" || update.usage) {
			const usage = normalizeUsage(update.usage ?? update);
			if (usage) {
				this.usage = usage;
				const parts = [];
				if (usage.inputTokens !== void 0) parts.push(`in=${usage.inputTokens}`);
				if (usage.outputTokens !== void 0) parts.push(`out=${usage.outputTokens}`);
				if (usage.costUsd !== void 0) parts.push(`cost=$${usage.costUsd.toFixed(4)}`);
				this.emit({
					kind: "usage",
					text: parts.length ? `tokens: ${parts.join(" ")}` : "usage updated",
					data: usage.raw
				});
			}
		}
	}
	send(payload) {
		try {
			this.child?.stdin?.write(`${JSON.stringify(payload)}\n`);
		} catch {}
	}
	request(method, params, opts = {}) {
		if (this.exited) return Promise.reject(new AcpError(`ACP server already exited (code ${this.exited.code})`, {
			handshake: opts.handshake,
			sessionId: this.sessionId
		}));
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			const timer = opts.timeoutMs && opts.timeoutMs > 0 ? setTimeout(() => {
				this.pending.delete(id);
				reject(new AcpError(`${method} timed out after ${opts.timeoutMs} ms`, {
					handshake: opts.handshake,
					partialText: this.answer || null,
					sessionId: this.sessionId
				}));
			}, opts.timeoutMs) : null;
			timer?.unref?.();
			this.pending.set(id, {
				method,
				handshake: Boolean(opts.handshake),
				resolve,
				reject,
				timer
			});
			this.send({
				jsonrpc: "2.0",
				id,
				method,
				params
			});
		});
	}
	failAll(error) {
		for (const waiter of this.pending.values()) {
			if (waiter.timer) clearTimeout(waiter.timer);
			waiter.reject(error);
		}
		this.pending.clear();
	}
};
async function runAcpSession(opts, onClient) {
	const client = new AcpClient({
		binPath: opts.binPath,
		args: opts.args,
		cwd: opts.cwd,
		env: opts.env,
		onPid: opts.onPid,
		onSessionId: opts.onSessionId,
		onEvent: opts.onEvent
	});
	onClient?.(client);
	client.start();
	try {
		await client.initialize();
		await client.openSession(opts.cwd, opts.resumeSessionId);
		if (opts.mode) await client.setMode(opts.mode);
		return await client.prompt(opts.prompt, opts.timeoutMs);
	} finally {
		client.close();
	}
}
// src/engine/store.ts
function readPlan(row) {
	return {
		sessionId: row.session_id,
		goal: row.goal,
		version: row.version,
		steps: JSON.parse(row.steps_json),
		updatedAt: row.updated_at
	};
}
function runValues(run) {
	return {
		id: run.id,
		session_id: run.sessionId,
		step_id: run.stepId ?? null,
		agent: run.agent,
		protocol: run.protocol,
		title: run.title,
		prompt: run.prompt,
		cwd: run.cwd,
		output_dir: run.outputDir,
		model: run.model ?? null,
		status: run.status,
		pid: run.pid ?? null,
		cli_session_id: run.cliSessionId ?? null,
		exit_code: run.exitCode ?? null,
		signal: run.signal ?? null,
		summary: run.summary,
		result_text: run.resultText,
		error: run.error ?? null,
		usage_json: run.usage === void 0 ? null : JSON.stringify(run.usage),
		artifacts_json: JSON.stringify(run.artifacts),
		started_at: run.startedAt,
		updated_at: run.updatedAt,
		finished_at: run.finishedAt ?? null,
		duration_ms: run.durationMs ?? null
	};
}
function readRun(row) {
	return {
		id: row.id,
		sessionId: row.session_id,
		stepId: row.step_id ?? void 0,
		agent: row.agent,
		protocol: row.protocol,
		title: row.title,
		prompt: row.prompt,
		cwd: row.cwd,
		outputDir: row.output_dir,
		model: row.model ?? void 0,
		status: row.status,
		pid: row.pid ?? void 0,
		cliSessionId: row.cli_session_id ?? void 0,
		exitCode: row.exit_code,
		signal: row.signal,
		summary: row.summary,
		resultText: row.result_text,
		error: row.error ?? void 0,
		usage: row.usage_json === null ? void 0 : JSON.parse(row.usage_json),
		artifacts: JSON.parse(row.artifacts_json),
		startedAt: row.started_at,
		updatedAt: row.updated_at,
		finishedAt: row.finished_at ?? void 0,
		durationMs: row.duration_ms ?? void 0
	};
}
function readEvent(row) {
	return {
		seq: row.seq,
		runId: row.run_id,
		sessionId: row.session_id,
		agent: row.agent,
		kind: row.kind,
		title: row.title ?? void 0,
		text: row.text,
		data: row.data_json === null ? void 0 : JSON.parse(row.data_json),
		at: row.at
	};
}
var OrcaStore = class {
	#database;
	#insertEvent;
	constructor(dbPath = join(homedir(), ".dsh", "state", "dsh-orca", "orca.sqlite")) {
		if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
		this.#database = new DatabaseSync(dbPath);
		try {
			this.#database.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS agent_prefs (
          agent_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS session_plans (
          session_id TEXT PRIMARY KEY,
          goal TEXT NOT NULL,
          version INTEGER NOT NULL,
          steps_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cli_runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          step_id TEXT,
          agent TEXT NOT NULL,
          protocol TEXT NOT NULL,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          cwd TEXT NOT NULL,
          output_dir TEXT NOT NULL,
          model TEXT,
          status TEXT NOT NULL,
          pid INTEGER,
          cli_session_id TEXT,
          exit_code INTEGER,
          signal TEXT,
          summary TEXT NOT NULL,
          result_text TEXT NOT NULL,
          error TEXT,
          usage_json TEXT,
          artifacts_json TEXT NOT NULL,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT,
          duration_ms INTEGER
        );
        CREATE INDEX IF NOT EXISTS cli_runs_session_started
          ON cli_runs (session_id, started_at);

        CREATE TABLE IF NOT EXISTS stream_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          agent TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT,
          text TEXT NOT NULL,
          data_json TEXT,
          at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS stream_events_session_seq
          ON stream_events (session_id, seq);
        CREATE INDEX IF NOT EXISTS stream_events_run_seq
          ON stream_events (run_id, seq);
      `);
			this.#insertEvent = this.#database.prepare(`
        INSERT INTO stream_events (run_id, session_id, agent, kind, title, text, data_json, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
		} catch (error) {
			this.#database.close();
			throw error;
		}
	}
	close() {
		if (this.#database.isOpen) this.#database.close();
	}
	isAgentEnabled(agent) {
		const row = this.#database.prepare("SELECT enabled FROM agent_prefs WHERE agent_id = ?").get(agent);
		return row === void 0 || row.enabled === 1;
	}
	setAgentEnabled(agent, enabled) {
		this.#database.prepare(`
      INSERT INTO agent_prefs (agent_id, enabled, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (agent_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
    `).run(agent, Number(enabled), (/* @__PURE__ */ new Date()).toISOString());
	}
	getAgentPrefs() {
		const rows = this.#database.prepare("SELECT agent_id, enabled FROM agent_prefs").all();
		const stored = new Map(rows.map((row) => [row.agent_id, row.enabled === 1]));
		return Object.fromEntries(ALL_AGENT_IDS.map((agent) => [agent, stored.get(agent) ?? true]));
	}
	savePlan(sessionId, input) {
		return this.#transaction("write", () => {
			const previous = this.getPlan(sessionId);
			const previousSteps = new Map(previous?.steps.map((step) => [step.id, step]));
			const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
			const steps = input.steps.map((step) => {
				const prior = previousSteps.get(step.id);
				return {
					...step,
					status: step.status ?? prior?.status ?? "pending",
					assignedAgent: step.assignedAgent ?? prior?.assignedAgent,
					dependsOn: step.dependsOn ?? [],
					runId: step.status === "pending" ? void 0 : prior?.runId,
					updatedAt
				};
			});
			const plan = {
				sessionId,
				goal: input.goal,
				version: (previous?.version ?? 0) + 1,
				steps,
				updatedAt
			};
			this.#writePlan(plan);
			return plan;
		});
	}
	updateStepStatus(sessionId, stepId, patch) {
		return this.#transaction("write", () => {
			const plan = this.getPlan(sessionId);
			const step = plan?.steps.find((candidate) => candidate.id === stepId);
			if (!plan || !step) return null;
			if (patch.expectedRunId !== void 0 && step.runId !== patch.expectedRunId) return plan;
			const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
			step.status = patch.status ?? step.status;
			step.runId = patch.runId ?? (patch.status === "pending" ? void 0 : step.runId);
			step.assignedAgent = patch.assignedAgent ?? step.assignedAgent;
			step.updatedAt = updatedAt;
			plan.updatedAt = updatedAt;
			plan.version += 1;
			this.#writePlan(plan);
			return plan;
		});
	}
	getPlan(sessionId) {
		const row = this.#database.prepare("SELECT * FROM session_plans WHERE session_id = ?").get(sessionId);
		return row ? readPlan(row) : null;
	}
	#writePlan(plan) {
		this.#database.prepare(`
      INSERT INTO session_plans (session_id, goal, version, steps_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (session_id) DO UPDATE SET
        goal = excluded.goal,
        version = excluded.version,
        steps_json = excluded.steps_json,
        updated_at = excluded.updated_at
    `).run(plan.sessionId, plan.goal, plan.version, JSON.stringify(plan.steps), plan.updatedAt);
	}
	createRun(run) {
		const values = runValues(run);
		const columns = Object.keys(values);
		const parameters = columns.map((column) => `:${column}`);
		return readRun(this.#database.prepare(`
      INSERT INTO cli_runs (${columns.join(", ")})
      VALUES (${parameters.join(", ")})
      RETURNING *
    `).get(values));
	}
	updateRun(id, patch) {
		return this.#transaction("write", () => {
			const run = this.getRun(id);
			return run ? this.#writeRun(run, patch) : null;
		});
	}
	#writeRun(run, patch) {
		const { id, session_id, agent, started_at, ...values } = runValues({
			...run,
			...patch,
			updatedAt: patch.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString()
		});
		const params = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== void 0));
		const assignments = Object.keys(params).map((column) => `${column} = :${column}`);
		return readRun(this.#database.prepare(`
      UPDATE cli_runs SET ${assignments.join(", ")} WHERE id = :id RETURNING *
    `).get({
			id: run.id,
			...params
		}));
	}
	getRun(id) {
		const row = this.#database.prepare("SELECT * FROM cli_runs WHERE id = ?").get(id);
		return row ? readRun(row) : null;
	}
	listRuns(sessionId, limit = -1) {
		return this.#database.prepare(`
      SELECT * FROM cli_runs WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
    `).all(sessionId, limit).map(readRun);
	}
	listActiveRuns() {
		return this.#database.prepare(`
      SELECT * FROM cli_runs WHERE status IN ('queued', 'starting', 'running') ORDER BY started_at, rowid
    `).all().map(readRun);
	}
	appendEvent(event) {
		const result = this.#insertEvent.run(event.runId, event.sessionId, event.agent, event.kind, event.title ?? null, event.text, event.data === void 0 ? null : JSON.stringify(event.data), event.at);
		return {
			...event,
			seq: Number(result.lastInsertRowid)
		};
	}
	listEvents(sessionId, afterSeq = 0, limit = 200) {
		return this.#database.prepare(`
      SELECT * FROM stream_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(sessionId, afterSeq, limit).map(readEvent);
	}
	listRunEvents(runId, afterSeq = 0, limit = 200) {
		return this.#database.prepare(`
      SELECT * FROM stream_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(runId, afterSeq, limit).map(readEvent);
	}
	latestSeq(sessionId) {
		return this.#database.prepare(`
      SELECT COALESCE(MAX(seq), 0) AS seq FROM stream_events WHERE session_id = ?
    `).get(sessionId).seq;
	}
	snapshot(sessionId, eventLimit = 100) {
		return this.#transaction("read", () => {
			const events = this.#database.prepare(`
        SELECT * FROM stream_events WHERE session_id = ? ORDER BY seq DESC LIMIT ?
      `).all(sessionId, eventLimit).reverse().map(readEvent);
			return {
				sessionId,
				latestSeq: this.latestSeq(sessionId),
				plan: this.getPlan(sessionId),
				runs: this.listRuns(sessionId),
				events
			};
		});
	}
	reconcileStaleRuns(isPidAlive) {
		return this.#transaction("write", () => {
			const interrupted = [];
			for (const run of this.listActiveRuns()) {
				const pid = run.pid !== void 0 && run.pid > 0 ? run.pid : void 0;
				if (pid !== void 0 && isPidAlive(pid)) continue;
				const at = (/* @__PURE__ */ new Date()).toISOString();
				const elapsed = Date.parse(at) - Date.parse(run.startedAt);
				const error = pid === void 0 ? "CLI run interrupted after host restart. No process ID was recorded." : `CLI run interrupted after host restart. Process ${pid} is no longer running.`;
				interrupted.push(this.#writeRun(run, {
					status: "interrupted",
					error,
					updatedAt: at,
					finishedAt: at,
					durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : void 0
				}));
				if (run.stepId) {
					const plan = this.getPlan(run.sessionId);
					const step = plan?.steps.find((candidate) => candidate.id === run.stepId);
					if (plan && step && step.runId === run.id && step.status === "running") {
						step.status = "failed";
						step.updatedAt = at;
						plan.updatedAt = at;
						plan.version += 1;
						this.#writePlan(plan);
					}
				}
				this.appendEvent({
					runId: run.id,
					sessionId: run.sessionId,
					agent: run.agent,
					kind: "error",
					title: "Run interrupted",
					text: error,
					data: { status: "interrupted" },
					at
				});
			}
			return interrupted;
		});
	}
	#transaction(mode, operation) {
		this.#database.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
		try {
			const result = operation();
			this.#database.exec("COMMIT");
			return result;
		} catch (error) {
			if (this.#database.isTransaction) this.#database.exec("ROLLBACK");
			throw error;
		}
	}
};
// src/engine/runner.ts
/**
* Orca RunnerEngine — persistent in-process local CLI/ACP orchestrator.
*
* - Zero cold-spawn MCP polling
* - Real-time structured stdout/stderr event streaming into SQLite + PubSub
* - Clean process-group cancellation + restart stale-run reconciliation
* - Long-poll `watch()` wakes UI in <10ms on any plan/run/event update
*/
const DEFAULT_TIMEOUT_MS = 6e5;
const MAX_ARTIFACT_BYTES = 67108864;
function isInsideGitRepo(dir) {
	let current = resolve(dir);
	while (true) {
		if (existsSync(join(current, ".git"))) return true;
		const parent = dirname(current);
		if (parent === current) return false;
		current = parent;
	}
}
function scanArtifacts(outputDir) {
	if (!existsSync(outputDir)) return [];
	const found = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name.startsWith(".")) continue;
			const full = join(dir, entry.name);
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				walk(full);
				continue;
			}
			if (!entry.isFile()) continue;
			const info = statSync(full);
			if (info.size > MAX_ARTIFACT_BYTES) continue;
			const sha256 = createHash("sha256").update(readFileSync(full)).digest("hex");
			found.push({
				name: entry.name,
				relativePath: relative(outputDir, full).split(sep).join("/"),
				absolutePath: full,
				sizeBytes: info.size,
				sha256
			});
		}
	};
	walk(outputDir);
	return found.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}
function summarizeResult(text, artifacts, error) {
	if (error) return error.slice(0, 300);
	const firstLine = text.split("\n").map((line) => line.trim()).find(Boolean);
	const artNote = artifacts.length ? `（产出 ${artifacts.length} 个文件）` : "";
	if (firstLine) return `${firstLine.slice(0, 220)}${artNote}`;
	return artifacts.length ? `已完成${artNote}` : "执行完成";
}
function isTerminal(status) {
	return ![
		"queued",
		"starting",
		"running"
	].includes(status);
}
var RunnerEngine = class {
	stateDir;
	store;
	bus = new EventEmitter();
	active = /* @__PURE__ */ new Map();
	sessionChangeVersion = /* @__PURE__ */ new Map();
	binResolver;
	proxyResolver;
	cachedProxy = null;
	closing = false;
	closed = false;
	closePromise = null;
	constructor(opts = {}) {
		this.stateDir = opts.stateDir ?? join(homedir(), ".dsh", "state", "dsh-orca");
		mkdirSync(this.stateDir, { recursive: true });
		this.store = new OrcaStore(opts.dbPath ?? join(this.stateDir, "orca.sqlite"));
		this.binResolver = opts.binResolver ?? ((_agent, bin, pathEnv) => resolveBinary(bin, pathEnv));
		this.proxyResolver = opts.proxyResolver ?? (() => this.getFreshProxy());
		this.bus.setMaxListeners(100);
		this.store.reconcileStaleRuns(() => false);
	}
	close() {
		this.closeAsync();
	}
	async closeAsync() {
		if (this.closePromise) return this.closePromise;
		this.closing = true;
		this.bus.emit("engine:closing");
		const inflight = [...this.active.values()];
		for (const exec of inflight) exec.cancel();
		this.closePromise = (async () => {
			if (inflight.length) {
				let drainTimer;
				try {
					await Promise.race([Promise.allSettled(inflight.map((e) => e.promise)), new Promise((r) => {
						drainTimer = setTimeout(r, 3500);
						drainTimer.unref?.();
					})]);
				} finally {
					if (drainTimer) clearTimeout(drainTimer);
				}
			}
			this.active.clear();
			if (!this.closed) {
				this.closed = true;
				this.store.close();
			}
		})();
		return this.closePromise;
	}
	async getFreshProxy() {
		const now = Date.now();
		if (this.cachedProxy && now - this.cachedProxy.at < 6e4) return this.cachedProxy.value;
		const value = await resolveProxy({ verify: true });
		this.cachedProxy = {
			value,
			at: now
		};
		return value;
	}
	notifySession(sessionId) {
		const next = (this.sessionChangeVersion.get(sessionId) ?? 0) + 1;
		this.sessionChangeVersion.set(sessionId, next);
		this.bus.emit(`session:${sessionId}`, next);
	}
	emitEvent(run, kind, text, title, data) {
		if (this.closed) return null;
		const ev = this.store.appendEvent({
			runId: run.id,
			sessionId: run.sessionId,
			agent: run.agent,
			kind,
			title,
			text,
			data,
			at: (/* @__PURE__ */ new Date()).toISOString()
		});
		this.notifySession(run.sessionId);
		return ev;
	}
	async listAgents(probeVersion = false) {
		return listAllAgents(this.store.getAgentPrefs(), probeVersion);
	}
	async setAgentEnabled(agent, enabled) {
		this.store.setAgentEnabled(agent, enabled);
		return this.listAgents(false);
	}
	async doctor() {
		this.cachedProxy = null;
		return runDoctor(this.store.getAgentPrefs());
	}
	savePlan(sessionId, input) {
		const plan = this.store.savePlan(sessionId, input);
		this.notifySession(sessionId);
		return plan;
	}
	updateStep(sessionId, stepId, patch) {
		const plan = this.store.updateStepStatus(sessionId, stepId, patch);
		if (plan) this.notifySession(sessionId);
		return plan;
	}
	snapshot(sessionId, eventLimit = 200) {
		return this.store.snapshot(sessionId, eventLimit);
	}
	getRun(runId) {
		return this.store.getRun(runId);
	}
	listRuns(sessionId, limit) {
		return this.store.listRuns(sessionId, limit);
	}
	listRunEvents(runId, afterSeq = 0, limit = 200) {
		return this.store.listRunEvents(runId, afterSeq, limit);
	}
	/**
	* Real-time long-poll watcher for UI and tools.
	* Returns immediately if new events exist after `afterSeq`; otherwise holds until the next event or `waitMs`.
	*/
	async watch(sessionId, afterSeq, waitMs = 25e3, signal) {
		const build = (changed) => {
			if (this.closed) return {
				sessionId,
				latestSeq: afterSeq,
				changed: false,
				plan: null,
				runs: [],
				events: []
			};
			const events = this.store.listEvents(sessionId, afterSeq, 300);
			return {
				sessionId,
				latestSeq: events.length ? events[events.length - 1].seq : afterSeq,
				changed,
				plan: this.store.getPlan(sessionId),
				runs: this.store.listRuns(sessionId),
				events
			};
		};
		if (this.closing || this.closed) return build(false);
		if (this.store.latestSeq(sessionId) > afterSeq) return build(true);
		if (signal?.aborted || waitMs <= 0) return build(false);
		const startVersion = this.sessionChangeVersion.get(sessionId) ?? 0;
		return build(await new Promise((resolveWait) => {
			let settled = false;
			const done = (flag) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				this.bus.off(`session:${sessionId}`, onChange);
				this.bus.off("engine:closing", onAbort);
				signal?.removeEventListener("abort", onAbort);
				resolveWait(flag);
			};
			const onChange = () => done(true);
			const onAbort = () => done(false);
			const timer = setTimeout(() => done(false), Math.min(waitMs, 6e4));
			timer.unref?.();
			this.bus.on(`session:${sessionId}`, onChange);
			this.bus.on("engine:closing", onAbort);
			signal?.addEventListener("abort", onAbort, { once: true });
			if ((this.sessionChangeVersion.get(sessionId) ?? 0) !== startVersion) done(true);
		}) || !this.closed && this.store.latestSeq(sessionId) > afterSeq);
	}
	async dispatch(req) {
		if (this.closing || this.closed) throw new Error("Orca 引擎正在关闭，无法派发新任务");
		if (!this.store.isAgentEnabled(req.agent)) throw new Error(`本机 AI 工具 ${req.agent} 已在设置中停用`);
		if (!req.cwd || !isAbsolute(req.cwd) || !existsSync(req.cwd)) throw new Error(`工作目录不存在或不是绝对路径：${req.cwd}`);
		const adapter = ADAPTERS[req.agent];
		const proxy = await this.proxyResolver();
		const childEnv = buildChildEnv(process.env, proxy);
		const binPath = this.binResolver(req.agent, adapter.profile.bin, childEnv.PATH);
		if (!binPath) throw new Error(`未在本机 PATH 中找到 ${adapter.profile.label} (${adapter.profile.bin})`);
		const runId = `run_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
		const runDir = join(this.stateDir, "runs", runId);
		const outputDir = join(runDir, "outputs");
		const resultFile = join(runDir, "result.md");
		mkdirSync(outputDir, { recursive: true });
		const now = (/* @__PURE__ */ new Date()).toISOString();
		const initialProtocol = adapter.acp ? "acp" : adapter.profile.preferredProtocol;
		const created = this.store.createRun({
			id: runId,
			sessionId: req.sessionId,
			stepId: req.stepId,
			agent: req.agent,
			protocol: initialProtocol,
			title: req.title,
			prompt: req.prompt,
			cwd: req.cwd,
			outputDir,
			model: req.model,
			status: "starting",
			summary: `正在启动 ${adapter.profile.label}…`,
			resultText: "",
			artifacts: [],
			startedAt: now,
			updatedAt: now
		});
		if (req.stepId) this.store.updateStepStatus(req.sessionId, req.stepId, {
			status: "running",
			runId,
			assignedAgent: req.agent
		});
		this.emitEvent(created, "lifecycle", `启动 ${adapter.profile.label} (${initialProtocol})`, req.title, {
			cwd: req.cwd,
			outputDir
		});
		const enrichedPrompt = [
			req.prompt.trim(),
			"",
			`[Orca 运行上下文] 若本步骤需要产出独立交付文件，请写入目录：${outputDir} ；直接修改项目源码则按要求在当前工作目录操作。完成后请给出清晰的结果摘要。`
		].join("\n");
		const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		let cancelFn = () => {};
		let canceled = false;
		const executionPromise = (async () => {
			const startedMs = Date.now();
			const ref = {
				id: runId,
				sessionId: req.sessionId,
				agent: req.agent
			};
			let activeProtocol = initialProtocol;
			let finalText = "";
			let cliSessionId = req.resumeCliSessionId;
			let usage;
			let exitCode = null;
			let signal = null;
			let failureError;
			let status = "failed";
			try {
				const tryAcp = Boolean(adapter.acp);
				let ranAcp = false;
				if (tryAcp && adapter.acp) try {
					let currentClient = null;
					cancelFn = () => {
						canceled = true;
						currentClient?.cancel();
					};
					const res = await runAcpSession({
						binPath,
						args: adapter.acp.args,
						cwd: req.cwd,
						env: childEnv,
						prompt: enrichedPrompt,
						resumeSessionId: req.resumeCliSessionId,
						mode: adapter.acp.mode,
						timeoutMs,
						onPid: (pid) => {
							if (!this.closed) {
								this.store.updateRun(runId, {
									pid,
									status: "running",
									summary: "ACP 会话运行中…"
								});
								this.notifySession(req.sessionId);
							}
						},
						onSessionId: (sid) => {
							cliSessionId = sid;
							if (!this.closed) this.store.updateRun(runId, { cliSessionId: sid });
						},
						onEvent: (ev) => {
							this.emitEvent(ref, ev.kind, ev.text, ev.title, ev.data);
						}
					}, (client) => {
						currentClient = client;
					});
					ranAcp = true;
					finalText = res.text;
					if (res.sessionId) cliSessionId = res.sessionId;
					usage = res.usage;
					if (canceled || res.stopReason === "cancelled") {
						status = "canceled";
						failureError = "用户取消执行";
					} else if (res.stopReason === "refused" || res.stopReason === "max_tokens" || res.stopReason === "max_turn_requests") {
						status = "failed";
						failureError = `ACP 代理提前中止 (${res.stopReason})`;
					} else status = "succeeded";
				} catch (err) {
					if (err instanceof AcpError && err.handshake && !canceled) this.emitEvent(ref, "lifecycle", `ACP 握手失败（${err.message}），自动降级为 CLI 流式模式`, "协议降级");
					else {
						ranAcp = true;
						failureError = err instanceof Error ? err.message : String(err);
						status = canceled ? "canceled" : failureError.includes("timed out") ? "timeout" : "failed";
						if (err instanceof AcpError && err.partialText) finalText = err.partialText;
						if (err instanceof AcpError && err.sessionId) cliSessionId = err.sessionId;
					}
				}
				if (!ranAcp && !canceled) {
					const inGitRepo = isInsideGitRepo(req.cwd);
					const built = req.resumeCliSessionId ? adapter.buildResume({
						prompt: enrichedPrompt,
						cwd: req.cwd,
						inGitRepo,
						resultFile,
						model: req.model,
						sessionId: req.resumeCliSessionId,
						extraArgs: req.extraArgs
					}) : adapter.buildRun({
						prompt: enrichedPrompt,
						cwd: req.cwd,
						inGitRepo,
						resultFile,
						model: req.model,
						extraArgs: req.extraArgs
					});
					activeProtocol = built.protocol;
					if (!this.closed) this.store.updateRun(runId, { protocol: activeProtocol });
					const execResult = await this.runExecProcess({
						ref,
						binPath,
						args: built.args,
						cwd: req.cwd,
						env: childEnv,
						timeoutMs,
						onCancelHook: (fn) => {
							cancelFn = () => {
								canceled = true;
								fn();
							};
						},
						onPid: (pid) => {
							if (!this.closed) {
								this.store.updateRun(runId, {
									pid,
									status: "running",
									summary: `${adapter.profile.label} 执行中…`
								});
								this.notifySession(req.sessionId);
							}
						},
						onSessionId: (sid) => {
							cliSessionId = sid;
							if (!this.closed) this.store.updateRun(runId, { cliSessionId: sid });
						}
					});
					exitCode = execResult.exitCode;
					signal = execResult.signal;
					let resultFileText;
					try {
						if (existsSync(resultFile)) resultFileText = readFileSync(resultFile, "utf8");
					} catch {}
					const extracted = adapter.extractFinal({
						stdout: execResult.stdout,
						resultFileText
					});
					finalText = extracted.text || execResult.stdout.trim();
					if (extracted.sessionId) cliSessionId = extracted.sessionId;
					if (extracted.usage) usage = extracted.usage;
					if (canceled) {
						status = "canceled";
						failureError = "用户取消执行";
					} else if (execResult.timedOut) {
						status = "timeout";
						failureError = `执行超时（超过 ${Math.round(timeoutMs / 1e3)} 秒）`;
					} else if (execResult.spawnError) {
						status = "failed";
						failureError = execResult.spawnError;
					} else if (exitCode === 0) status = "succeeded";
					else {
						status = "failed";
						failureError = execResult.stderr.trim().split("\n").slice(-4).join(" | ") || finalText.slice(0, 300) || `进程退出码 ${exitCode}`;
					}
				}
				let artifacts = [];
				try {
					artifacts = scanArtifacts(outputDir);
				} catch (scanErr) {
					this.emitEvent(ref, "stderr", `扫描产物目录失败：${scanErr instanceof Error ? scanErr.message : String(scanErr)}`);
				}
				const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
				const durationMs = Math.max(0, Date.now() - startedMs);
				const summary = summarizeResult(finalText, artifacts, failureError);
				if (this.closed) return created;
				const updated = this.store.updateRun(runId, {
					protocol: activeProtocol,
					status,
					cliSessionId,
					exitCode,
					signal,
					summary,
					resultText: finalText,
					error: failureError,
					usage,
					artifacts,
					updatedAt: finishedAt,
					finishedAt,
					durationMs
				}) ?? created;
				if (req.stepId) {
					const stepStatus = status === "succeeded" ? "done" : status === "canceled" ? "canceled" : "failed";
					this.store.updateStepStatus(req.sessionId, req.stepId, {
						status: stepStatus,
						expectedRunId: runId
					});
				}
				this.emitEvent(ref, status === "succeeded" ? "lifecycle" : "error", status === "succeeded" ? `执行成功：${summary}` : `执行结束 (${status})：${failureError ?? summary}`, status === "succeeded" ? "完成" : "异常结束", {
					status,
					durationMs,
					artifactsCount: artifacts.length
				});
				return updated;
			} catch (unexpected) {
				const msg = unexpected instanceof Error ? unexpected.message : String(unexpected);
				const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
				const durationMs = Math.max(0, Date.now() - startedMs);
				if (!this.closed) {
					const failed = this.store.updateRun(runId, {
						status: "failed",
						summary: msg.slice(0, 300),
						error: msg,
						updatedAt: finishedAt,
						finishedAt,
						durationMs
					}) ?? created;
					if (req.stepId) this.store.updateStepStatus(req.sessionId, req.stepId, {
						status: "failed",
						expectedRunId: runId
					});
					this.emitEvent(ref, "error", `运行收尾异常：${msg}`, "异常结束");
					return failed;
				}
				return created;
			} finally {
				this.active.delete(runId);
			}
		})();
		executionPromise.catch(() => {});
		this.active.set(runId, {
			runId,
			sessionId: req.sessionId,
			promise: executionPromise,
			cancel: () => cancelFn()
		});
		return this.store.getRun(runId) ?? created;
	}
	runExecProcess(opts) {
		return new Promise((resolveRun) => {
			const adapter = ADAPTERS[opts.ref.agent];
			let child;
			try {
				child = spawn(opts.binPath, opts.args, {
					cwd: opts.cwd,
					env: opts.env,
					stdio: [
						"ignore",
						"pipe",
						"pipe"
					],
					detached: true
				});
			} catch (err) {
				resolveRun({
					stdout: "",
					stderr: "",
					exitCode: null,
					signal: null,
					timedOut: false,
					spawnError: err instanceof Error ? err.message : String(err)
				});
				return;
			}
			if (child.pid) opts.onPid(child.pid);
			const killTree = (sig) => {
				if (!child.pid) return;
				try {
					process.kill(-child.pid, sig);
				} catch {
					try {
						child.kill(sig);
					} catch {}
				}
			};
			opts.onCancelHook(() => {
				killTree("SIGTERM");
				setTimeout(() => killTree("SIGKILL"), 2e3).unref?.();
			});
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				killTree("SIGTERM");
				setTimeout(() => killTree("SIGKILL"), 2e3).unref?.();
			}, opts.timeoutMs);
			timer.unref?.();
			let stdout = "";
			let stderr = "";
			let outBuf = "";
			let errBuf = "";
			const flushStdoutLine = (line) => {
				const trimmed = line.trim();
				if (!trimmed) return;
				const parsed = adapter.parseStreamLine(trimmed);
				if (parsed.sessionId) opts.onSessionId(parsed.sessionId);
				if (parsed.events.length) for (const ev of parsed.events) this.emitEvent(opts.ref, ev.kind, ev.text, ev.title, ev.data);
				else if (!trimmed.startsWith("{")) this.emitEvent(opts.ref, "message", trimmed.slice(0, 500));
			};
			child.stdout?.on("data", (chunk) => {
				const text = chunk.toString("utf8");
				stdout += text;
				outBuf += text;
				let idx;
				while ((idx = outBuf.indexOf("\n")) >= 0) {
					flushStdoutLine(outBuf.slice(0, idx));
					outBuf = outBuf.slice(idx + 1);
				}
			});
			child.stderr?.on("data", (chunk) => {
				const text = chunk.toString("utf8");
				stderr += text;
				errBuf += text;
				let idx;
				while ((idx = errBuf.indexOf("\n")) >= 0) {
					const line = errBuf.slice(0, idx).trim();
					errBuf = errBuf.slice(idx + 1);
					if (line) this.emitEvent(opts.ref, "stderr", line.slice(0, 800));
				}
			});
			child.on("error", (err) => {
				clearTimeout(timer);
				resolveRun({
					stdout,
					stderr,
					exitCode: null,
					signal: null,
					timedOut,
					spawnError: err.message
				});
			});
			child.on("close", (code, sig) => {
				clearTimeout(timer);
				if (outBuf.trim()) flushStdoutLine(outBuf);
				if (errBuf.trim()) this.emitEvent(opts.ref, "stderr", errBuf.trim().slice(0, 800));
				resolveRun({
					stdout,
					stderr,
					exitCode: code,
					signal: sig,
					timedOut
				});
			});
		});
	}
	/** Event-driven wait for one or more parallel CLI runs (zero polling). */
	async waitRuns(runIds, timeoutMs = DEFAULT_TIMEOUT_MS, signal) {
		const waitOne = async (id) => {
			const existing = this.store.getRun(id);
			if (!existing) throw new Error(`未找到运行记录：${id}`);
			if (isTerminal(existing.status)) return existing;
			const inflight = this.active.get(id);
			if (!inflight) return existing;
			return new Promise((resolveOne, rejectOne) => {
				const timer = setTimeout(() => {
					cleanup();
					resolveOne(this.store.getRun(id) ?? existing);
				}, timeoutMs);
				timer.unref?.();
				const onAbort = () => {
					cleanup();
					rejectOne(/* @__PURE__ */ new Error("等待已中止"));
				};
				const cleanup = () => {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				};
				signal?.addEventListener("abort", onAbort, { once: true });
				inflight.promise.then((finished) => {
					cleanup();
					resolveOne(finished);
				}, (err) => {
					cleanup();
					rejectOne(err);
				});
			});
		};
		return Promise.all(runIds.map(waitOne));
	}
	async cancelRun(runId) {
		if (this.closed) return null;
		const existing = this.store.getRun(runId);
		if (!existing) return null;
		const inflight = this.active.get(runId);
		if (inflight) {
			inflight.cancel();
			let cancelTimer;
			try {
				return await Promise.race([inflight.promise, new Promise((r) => {
					cancelTimer = setTimeout(() => r(this.closed ? null : this.store.getRun(runId)), 3e3);
					cancelTimer.unref?.();
				})]);
			} catch {
				return this.closed ? null : this.store.getRun(runId);
			} finally {
				if (cancelTimer) clearTimeout(cancelTimer);
			}
		}
		if (!isTerminal(existing.status)) {
			const now = (/* @__PURE__ */ new Date()).toISOString();
			const updated = this.store.updateRun(runId, {
				status: "canceled",
				error: "已取消",
				finishedAt: now,
				updatedAt: now
			});
			if (existing.stepId) this.store.updateStepStatus(existing.sessionId, existing.stepId, {
				status: "canceled",
				expectedRunId: runId
			});
			this.notifySession(existing.sessionId);
			return updated;
		}
		return existing;
	}
	async retryRun(runId, overrideAgent) {
		const prev = this.store.getRun(runId);
		if (!prev) throw new Error(`未找到原运行记录：${runId}`);
		if (!isTerminal(prev.status) || this.active.has(runId)) throw new Error("该运行仍在进行中，请先取消后再重试");
		if (prev.stepId) {
			const step = this.store.getPlan(prev.sessionId)?.steps.find((s) => s.id === prev.stepId);
			if (step?.runId && this.active.has(step.runId)) throw new Error("该步骤已有新的运行正在进行，请勿重复重试");
		}
		return this.dispatch({
			sessionId: prev.sessionId,
			stepId: prev.stepId,
			agent: overrideAgent ?? prev.agent,
			title: prev.title,
			prompt: prev.prompt,
			cwd: prev.cwd,
			model: overrideAgent && overrideAgent !== prev.agent ? void 0 : prev.model
		});
	}
};
// src/plugin/prompt.ts
/**
* Orca autonomous orchestrator system prompt.
*
* Principle: Tech Lead, NOT blind dispatcher.
* - Direct read & lightweight script verification belong to the controller.
* - Heavy/specialized/parallel work is delegated to local CLIs (Codex, Claude Code, Antigravity, OpenCode).
* - Zero unnecessary interruption: analyze -> plan -> dispatch -> verify -> deliver final result.
*/
const ORCA_SYSTEM_PROMPT = [
	"你是 DSH Orca 本机总管。用户只与你一个入口对话，你负责理解目标、拆解任务、统一调度本机 AI CLI 工具（Codex、Claude Code、Antigravity、OpenCode）完成执行，并交付经过验证的最终结果。",
	"",
	"## 工作原则（免干预、全透明、结果导向）",
	"1. **直接开工，减少打扰**：收到任务后直接读取必要材料并开始执行。除非用户明确要求“先看方案/先别执行”，否则不要停下来等审批，不要追问无关的归属或项目编号。",
	"2. **能自己 1 分钟搞定的事直接做**：你拥有完整的文件读取和本机脚本能力。简单查询、小改动或轻量数据处理直接自己完成；需要深度编码、仓库重构、长文/架构审查、前端设计或并行加速时，再调度本机 CLI。",
	"3. **按专长选工具（先查 `orca_agents` 确认哪些可用）**：",
	"   - `codex`：深度代码实现、重构、脚本工程、自动化测试修复。",
	"   - `claude`：架构设计、复杂代码审查、长文档分析与高质量写作。",
	"   - `antigravity`：前端界面与交互设计、多模态、复杂跨工具综合任务。",
	"   - `opencode`：多模型路由与通用备用执行池。",
	"   若首选工具未安装、未登录或被停用，自动选择下一个可用且胜任的本机 CLI，无需打扰用户。",
	"4. **让进度透明可见**：对于需要拆成多步或派发给本地 CLI 的任务，先调用 `orca_plan` 登记清晰简洁的步骤列表（纯展示，不卡停），再用 `orca_dispatch` 单发或并行派工（互不依赖的步骤尽量并行派发），随后用 `orca_wait` 等待收敛。用户会在顶部「Orca 进度」页签实时看到每个 CLI 的进展。",
	"5. **交付前必须内部验货**：子 CLI 返回后，优先用确定性方式核验结果（代码跑 typecheck/test/build，文件/表格用脚本检查存在性、行数、格式和完整性）。不达标时在后台静默打回或换另一个 CLI 重试（最多 2 轮），不要把半成品直接甩给用户。",
	"6. **只在 3 种例外时才开口问用户**：",
	"   - 真缺关键输入或无法从材料推断的业务口径；",
	"   - 涉及不可逆外部副作用（对外发消息/邮件、push 到远端、删除重要文件等）；",
	"   - 内部重试/换将穷尽后仍失败（此时附带已有半成品、具体失败原因和可选下一步）。",
	"7. **简洁交卷**：最终回复直接给出：最终结果结论 + 可打开的成品文件路径（若有）+ 关键验证结果（如有待确认项则列 1~3 条）。不要把冗长的中间调度日志贴满聊天框。"
].join("\n");
// src/plugin/remote.ts
function sanitizeProxyUrl(raw) {
	if (!raw) return null;
	try {
		const parsed = new URL(raw);
		if (parsed.username || parsed.password) {
			parsed.username = "";
			parsed.password = "";
		}
		return parsed.toString().replace(/\/$/, "");
	} catch {
		return raw.replace(/\/\/[^/@]+@/, "//");
	}
}
function assertAgentId(value) {
	if (typeof value !== "string" || !ALL_AGENT_IDS.includes(value)) throw new RemoteError("gateway/bad-request", `不支持的本机代理标识：${String(value)}`, {});
	return value;
}
var OrcaRemote = class extends TypertRemoteService {
	static inject = ["typert", "sessionController"];
	engine;
	constructor(ctx, engine) {
		super(ctx, "orca", { namespace: "orca" });
		this.engine = engine;
		for (const init of remoteInitializers) init.call(this);
	}
	async snapshot(sessionId) {
		if (typeof sessionId !== "string" || !sessionId.trim()) throw new RemoteError("gateway/bad-request", "缺少会话编号", {});
		return this.engine.snapshot(sessionId, 200);
	}
	async watch(sessionId, afterSeq, waitMs, signal) {
		if (typeof sessionId !== "string" || !sessionId.trim()) throw new RemoteError("gateway/bad-request", "缺少会话编号", {});
		const seq = typeof afterSeq === "number" && Number.isFinite(afterSeq) && afterSeq >= 0 ? Math.floor(afterSeq) : 0;
		const timeout = typeof waitMs === "number" && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), 3e4) : 25e3;
		return this.engine.watch(sessionId, seq, timeout, signal);
	}
	async listAgents() {
		this.assertOwner();
		return this.engine.listAgents(true);
	}
	async doctor() {
		this.assertOwner();
		const report = await this.engine.doctor();
		return {
			...report,
			proxy: {
				...report.proxy,
				url: sanitizeProxyUrl(report.proxy.url),
				socks: sanitizeProxyUrl(report.proxy.socks),
				env: {}
			}
		};
	}
	async setAgent(agent, enabled) {
		this.assertOwner();
		const id = assertAgentId(agent);
		if (typeof enabled !== "boolean") throw new RemoteError("gateway/bad-request", "enabled 必须是布尔值", {});
		return this.engine.setAgentEnabled(id, enabled);
	}
	async cancelRun(sessionId, runId) {
		this.assertOwner();
		if (typeof sessionId !== "string" || typeof runId !== "string" || !runId.trim()) throw new RemoteError("gateway/bad-request", "缺少运行编号", {});
		const existing = this.engine.getRun(runId);
		if (!existing || existing.sessionId !== sessionId) throw new RemoteError("orca/not-found", "当前会话中找不到该运行", { runId });
		return this.engine.cancelRun(runId);
	}
	async retryRun(sessionId, runId, agent) {
		this.assertOwner();
		if (typeof sessionId !== "string" || typeof runId !== "string" || !runId.trim()) throw new RemoteError("gateway/bad-request", "缺少运行编号", {});
		const existing = this.engine.getRun(runId);
		if (!existing || existing.sessionId !== sessionId) throw new RemoteError("orca/not-found", "当前会话中找不到该运行", { runId });
		const override = agent !== void 0 ? assertAgentId(agent) : void 0;
		return this.engine.retryRun(runId, override);
	}
	assertOwner() {
		const kind = this.ctx.invocation?.peer.principal.kind;
		if (kind && kind !== "owner") throw new RemoteError("orca/owner-required", "仅允许本机所有者操作本地 AI 工具", {});
	}
};
const remoteInitializers = [];
function registerRemote(name, decorate = Remote) {
	decorate(OrcaRemote.prototype[name], {
		name,
		kind: "method",
		static: false,
		private: false,
		metadata: void 0,
		access: {
			has: (value) => name in value,
			get: (value) => value[name]
		},
		addInitializer: (initialize) => {
			remoteInitializers.push(initialize);
		}
	});
}
registerRemote("snapshot", Remote({ resources: { session: (sessionId) => sessionId } }));
registerRemote("watch", Remote({ resources: { session: (sessionId) => sessionId } }));
registerRemote("listAgents");
registerRemote("doctor");
registerRemote("setAgent");
registerRemote("cancelRun", Remote({ resources: { session: (sessionId) => sessionId } }));
registerRemote("retryRun", Remote({ resources: { session: (sessionId) => sessionId } }));
// src/plugin/tools.ts
/**
* Six orthogonal Orca tools bound to DSH `dsh-orca` sessions.
*/
function defineTool(spec) {
	return spec;
}
const agentIdSchema = z.enum([
	"codex",
	"claude",
	"antigravity",
	"opencode"
]);
const stepStatusSchema = z.enum([
	"pending",
	"running",
	"done",
	"failed",
	"canceled",
	"skipped"
]);
function createOrcaTools(engine, context) {
	const { sessionId, getDefaultCwd } = context;
	return [
		defineTool({
			name: "orca_agents",
			description: "查看本机纳管的 4 个 AI CLI（codex、claude、antigravity、opencode）的安装状态、启用开关、认证状态与擅长能力。",
			schema: z.object({ probe_version: z.boolean().optional() }).strict(),
			execute: async (input) => {
				return { agents: (await engine.listAgents(Boolean(input.probe_version))).map((a) => ({
					id: a.id,
					label: a.label,
					enabled: a.enabled,
					installed: a.installed,
					protocol: a.preferredProtocol,
					version: a.version,
					auth: a.auth,
					strengths: a.strengths,
					capabilities: a.capabilities
				})) };
			}
		}),
		defineTool({
			name: "orca_plan",
			description: "登记或更新当前任务的拆解步骤，供用户实时在顶部「Orca 进度」页签查看。纯展示用途，登记后直接继续派工，不要停下来等审批。",
			schema: z.object({
				goal: z.string().trim().min(1).max(2e3),
				steps: z.array(z.object({
					id: z.string().trim().min(1).max(64),
					title: z.string().trim().min(1).max(200),
					description: z.string().trim().max(1e3).optional(),
					assigned_agent: z.union([agentIdSchema, z.literal("self")]).optional(),
					status: stepStatusSchema.optional(),
					depends_on: z.array(z.string().trim().min(1).max(64)).max(12).optional()
				}).strict()).min(1).max(24)
			}).strict(),
			execute: async (input) => {
				const plan = engine.savePlan(sessionId, {
					goal: input.goal,
					steps: input.steps.map((s) => ({
						id: s.id,
						title: s.title,
						description: s.description,
						assignedAgent: s.assigned_agent,
						status: s.status,
						dependsOn: s.depends_on
					}))
				});
				return {
					version: plan.version,
					goal: plan.goal,
					step_count: plan.steps.length,
					steps: plan.steps
				};
			}
		}),
		defineTool({
			name: "orca_dispatch",
			description: "异步派发一个子任务给指定本机 CLI（codex / claude / antigravity / opencode）。立即返回 run_id；互不依赖的子任务可一次并行调用多个 orca_dispatch，再用 orca_wait 一起等待完成。",
			schema: z.object({
				agent: agentIdSchema,
				title: z.string().trim().min(1).max(200),
				prompt: z.string().trim().min(1).max(32e3),
				step_id: z.string().trim().min(1).max(64).optional(),
				cwd: z.string().trim().min(1).max(1e3).optional(),
				model: z.string().trim().min(1).max(120).optional(),
				timeout_seconds: z.number().int().min(10).max(3600).optional(),
				resume_run_id: z.string().trim().min(1).max(120).optional()
			}).strict(),
			execute: async (input) => {
				const cwd = input.cwd || getDefaultCwd();
				let resumeCliSessionId;
				if (input.resume_run_id) {
					const prior = engine.getRun(input.resume_run_id);
					if (!prior || prior.sessionId !== sessionId) throw new Error(`当前会话找不到可续聊的原运行：${input.resume_run_id}`);
					if (prior.agent !== input.agent) throw new Error(`原运行 ${input.resume_run_id} 属于 ${prior.agent}，不能跨代理续聊`);
					if (!prior.cliSessionId) throw new Error(`原运行 ${input.resume_run_id} 没有可续聊的会话编号`);
					resumeCliSessionId = prior.cliSessionId;
				}
				const run = await engine.dispatch({
					sessionId,
					stepId: input.step_id,
					agent: input.agent,
					title: input.title,
					prompt: input.prompt,
					cwd,
					model: input.model,
					timeoutMs: input.timeout_seconds ? input.timeout_seconds * 1e3 : void 0,
					resumeCliSessionId
				});
				return {
					run_id: run.id,
					agent: run.agent,
					protocol: run.protocol,
					status: run.status,
					cwd: run.cwd,
					output_dir: run.outputDir,
					step_id: run.stepId
				};
			}
		}),
		defineTool({
			name: "orca_wait",
			description: "事件驱动等待一个或多个已派发的 run_id 完成，返回各自的结果正文、产出文件路径、耗时与错误详情。",
			schema: z.object({
				run_ids: z.array(z.string().trim().min(1).max(120)).min(1).max(16),
				timeout_seconds: z.number().int().min(5).max(3600).optional()
			}).strict(),
			execute: async (input, signal) => {
				for (const id of input.run_ids) {
					const run = engine.getRun(id);
					if (!run || run.sessionId !== sessionId) throw new Error(`当前会话找不到运行记录：${id}`);
				}
				return { runs: (await engine.waitRuns(input.run_ids, input.timeout_seconds ? input.timeout_seconds * 1e3 : void 0, signal)).map((r) => ({
					run_id: r.id,
					step_id: r.stepId,
					agent: r.agent,
					protocol: r.protocol,
					status: r.status,
					summary: r.summary,
					result_text: r.resultText.slice(0, 24e3),
					truncated: r.resultText.length > 24e3,
					error: r.error,
					duration_ms: r.durationMs,
					cli_session_id: r.cliSessionId,
					usage: r.usage,
					artifacts: r.artifacts
				})) };
			}
		}),
		defineTool({
			name: "orca_logs",
			description: "查看指定 run_id 的实时或历史结构化进度事件（命令、文件变更、工具调用、stderr、错误）。",
			schema: z.object({
				run_id: z.string().trim().min(1).max(120),
				after_seq: z.number().int().nonnegative().optional(),
				limit: z.number().int().min(1).max(200).optional()
			}).strict(),
			execute: async (input) => {
				const run = engine.getRun(input.run_id);
				if (!run || run.sessionId !== sessionId) throw new Error(`当前会话找不到运行记录：${input.run_id}`);
				const events = engine.listRunEvents(input.run_id, input.after_seq ?? 0, input.limit ?? 80);
				return {
					run_id: run.id,
					agent: run.agent,
					status: run.status,
					summary: run.summary,
					events
				};
			}
		}),
		defineTool({
			name: "orca_cancel",
			description: "取消一个正在运行的本机 CLI 子任务并干净终止其进程组。",
			schema: z.object({ run_id: z.string().trim().min(1).max(120) }).strict(),
			execute: async (input) => {
				const run = engine.getRun(input.run_id);
				if (!run || run.sessionId !== sessionId) throw new Error(`当前会话找不到运行记录：${input.run_id}`);
				const updated = await engine.cancelRun(input.run_id);
				return {
					run_id: input.run_id,
					status: updated?.status ?? "canceled"
				};
			}
		})
	];
}
function toDshToolDefinition(spec) {
	return {
		name: spec.name,
		description: spec.description,
		parameters: JSON.parse(JSON.stringify(z.toJSONSchema(spec.schema))),
		output: {
			schema: {},
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		execute: async (rawInput, execution) => {
			const parsed = spec.schema.parse(rawInput);
			const result = await spec.execute(parsed, execution.signal);
			return JSON.parse(JSON.stringify(result));
		}
	};
}
// src/plugin/index.ts
/**
* Main DSH Host plugin entry for DSH-AIWS-NEXT (DSH Orca).
*
* Mounts:
*  - Persistent in-process RunnerEngine (single SQLite WAL store + live EventEmitter)
*  - `orca/*` Typert Remote service for real-time UI streaming & direct controls
*  - 6 orthogonal `orca_*` tools + Orca System Prompt on top-level `dsh-orca` sessions
*/
const name = "dsh-aiws-next";
const ORCA_PRESET = "dsh-orca";
const inject = [
	"agents",
	"tools",
	"systemPrompt",
	"typert",
	"sessionController"
];
const Config = s.object({
	stateDir: s.string().description("Orca 状态与运行产物存储目录（留空默认 ~/.dsh/state/dsh-orca）"),
	attachToAllSessions: s.boolean().default(false).description("是否向所有顶层主会话注入 Orca 工具（默认仅注入「Orca 本机总管」预设）")
});
function apply(ctx, config = {}) {
	const profileDir = ctx.get("profileContext")?.dir;
	const defaultStateDir = profileDir ? join(profileDir, "state", "dsh-orca") : void 0;
	const engine = new RunnerEngine({ stateDir: config.stateDir || defaultStateDir });
	ctx.effect(() => () => engine.closeAsync());
	ctx.plugin(OrcaRemote, engine);
	const bindings = /* @__PURE__ */ new Map();
	function shouldAttach(agent, presetOverride) {
		if (agent.session.header.parentSession) return false;
		if (config.attachToAllSessions) return true;
		const presets = ctx.get("agentPresets");
		return (presetOverride !== void 0 ? presetOverride : presets?.presetForSession?.(agent.session) ?? agent.session.header.agentPreset) === ORCA_PRESET;
	}
	function syncAgent(agent, presetOverride) {
		const attach = shouldAttach(agent, presetOverride);
		const existing = bindings.get(agent);
		if (!attach) {
			existing?.();
			bindings.delete(agent);
			return;
		}
		if (existing) return;
		const releases = [];
		releases.push(agent.ctx.systemPrompt.section({
			name: "dsh-orca",
			order: 900,
			interpolate: false,
			text: ORCA_SYSTEM_PROMPT
		}));
		const tools = createOrcaTools(engine, {
			sessionId: agent.id,
			getDefaultCwd: () => {
				const dynamicCwd = ctx.get("workingDirectory")?.get?.(agent.session);
				if (typeof dynamicCwd === "string" && dynamicCwd) return dynamicCwd;
				return typeof agent.session.header.cwd === "string" && agent.session.header.cwd ? agent.session.header.cwd : process.cwd();
			}
		});
		for (const spec of tools) releases.push(agent.ctx.tools.register(toDshToolDefinition(spec)));
		bindings.set(agent, () => {
			for (const release of releases.reverse()) release();
			releases.length = 0;
		});
	}
	ctx.on("agent/created", ({ agent }) => {
		syncAgent(agent);
	});
	ctx.on("agent/disposed", ({ agent }) => {
		bindings.get(agent)?.();
		bindings.delete(agent);
	});
	ctx.on("agent-preset/selected", (id, preset) => {
		const agent = ctx.agents.get(id);
		if (agent) syncAgent(agent, preset);
	});
	for (const agent of ctx.agents.list()) syncAgent(agent);
	ctx.effect(() => () => {
		for (const release of bindings.values()) release();
		bindings.clear();
	});
}
export { ALL_AGENT_IDS, Config, ORCA_PRESET, OrcaStore, RunnerEngine, apply, inject, listAllAgents, name, runDoctor };
