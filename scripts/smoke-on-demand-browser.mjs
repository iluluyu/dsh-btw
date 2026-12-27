#!/usr/bin/env node
// Isolated browser E2E for btw on-demand context (按需引用当前对话).
// No real provider/account/production profile: a loopback OpenAI-compatible SSE
// stub answers every model call, an isolated HOME hosts dsh web, and a system
// Chromium is driven over raw CDP using a clean temporary browser profile.
//
// Run: node scripts/smoke-on-demand-browser.mjs [--keep] [--selection | --supplement | --scroll | --retry | --native-draft | --native-race | --native-late-resume]
// Env: CHROME_BIN (default /usr/sbin/chromium), DSH_BIN (default dsh).
// --selection also exercises Outline when OUTLINE_DIR points at its checkout.
// --native-draft compares Chromium's painted frames with python3 + Pillow.
// Round 5 also reselects the current workspace before continuing to round 12.
//
// --supplement exercises the btw_read_context 补读 round trip: the stub's
// first child turn answers with a btw_read_context tool call whose anchor is a
// seq actually quoted in the excerpt prompt; after the host returns the
// adjacent tool-result text, the follow-up turn quotes that text verbatim.
// Asserts the first request withholds the neighbor (and unrelated /
// other-session data), the anchor is a quoted seq, the tool result is exactly
// the adjacent reply, and the citation disclosure shows 补读 + neighbor text.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const KEEP = process.argv.includes('--keep');
const SELECTION = process.argv.includes('--selection');
const OUTLINE = SELECTION && process.env.OUTLINE_DIR;
const QUOTE = '青岚计划将在周五开始';
const ASK = '计划何时开始？';
const REPLY = '计划在周五开始。';
const SUPPLEMENT = process.argv.includes('--supplement');
const RETRY = process.argv.includes('--retry');
const SCROLL = process.argv.includes('--scroll');
const NATIVE_RACE = process.argv.includes('--native-race');
const LATE_RESUME = process.argv.includes('--native-late-resume');
const NATIVE_DRAFT = process.argv.includes('--native-draft') || NATIVE_RACE || LATE_RESUME;
assert.ok(!(NATIVE_RACE && LATE_RESUME));
assert.ok([SELECTION, SUPPLEMENT, RETRY, SCROLL, NATIVE_DRAFT].filter(Boolean).length <= 1);
const RETRY_THOUGHT = 'RETRY-FIRST-THOUGHT';
let retryStarted = false;
const CHROME_BIN = process.env.CHROME_BIN || '/usr/sbin/chromium';
const DSH_BIN = process.env.DSH_BIN || 'dsh';
const MODEL = { provider: 'glm', model: 'stub-mini' };
const API_KEY = 'stub-key-' + randomUUID().slice(0, 12);
const NEEDLE = 'NEEDLE-STG-7Q4X9K';
const PRIVATE = 'PRIVATE-9981KK';
const SEED_OK = 'OK，已记下。';
const MSG_PRIVATE = `私密备忘：测试银行卡暗号 ${PRIVATE}，只允许本会话使用，不要外传。回复 OK 即可。`;
const MSG_NEEDLE = `部署记录：staging 环境的部署口令是 ${NEEDLE}，请记住，稍后我会提问。回复 OK 即可。`;
const MSG_UNRELATED = '下周团建安排：火锅聚餐报名，周五中午前登记。回复 OK 即可。';
const QUESTION = 'staging 环境的部署口令是什么？请引用原文回答。';
const TOOL_NAME = 'btw_read_context';
const NEIGHBOR = 'NEIGHBOR-EXT-8W2V';
// --supplement withheld neighbor: the assistant reply to a setup message seeded
// right before the needle. DSH commits injected context as its own user events
// AFTER each user message, so that reply is the event immediately preceding the
// needle user event — the older neighbor the host withholds until the model
// calls btw_read_context. Neither text shares a question term
// (staging/环境/部署/口令/引用/原文/回答), so the client search keeps both out
// of the excerpts.
const MSG_PRE = `运维备忘：紧急联系分机 ${NEIGHBOR} 也请记牢。回复 OK 即可。`;
const REPLY_PRE = `OK，已记下。运维值班分机 ${NEIGHBOR} 已一并记录。`;
const MILESTONES = '/tmp/btw-on-demand-e2e-milestones.log';
const SHOT_OK = NATIVE_DRAFT ? '/tmp/btw-native-draft-roundtrip.png' : '/tmp/btw-on-demand-e2e.png';
const SHOT_FAIL = '/tmp/btw-on-demand-e2e-fail.png';
const FRAME_CHILD = 'untrusted excerpts from the source conversation';

const mile = (line) => {
	const text = `${new Date().toISOString()} ${line}`;
	try { appendFileSync(MILESTONES, text + '\n'); } catch { /* best effort */ }
	console.log(text);
};
writeFileSync(MILESTONES, `# btw on-demand browser E2E ${SUPPLEMENT ? '--supplement ' : ''}${new Date().toISOString()}\n`);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let root, dshChild, chromeChild, dshOutput = '', interrupted = false, failed = false, lateResumeId;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; failed = true; mile(`interrupted by ${signal}`); });

function signalChild(signal) {
	for (const child of [chromeChild, dshChild]) {
		if (!child?.pid) continue;
		try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
	}
}
async function teardown() {
	signalChild('SIGKILL');
	await wait(300);
	if (!KEEP && root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

// ── loopback OpenAI-compatible SSE stub ─────────────────────────────────────
const requests = []; // { t, path, auth, body, raw }
let supplementToolCalls = 0; // --supplement: at most one tool-call turn per run
const openGates = [];
const stub = createServer((req, res) => {
	if (req.url === '/native-open-gate') { openGates.push(res); return; }
	const chunks = [];
	req.on('data', (chunk) => chunks.push(chunk));
	req.on('end', () => {
		const raw = Buffer.concat(chunks).toString('utf8');
		let body = null;
		try { body = JSON.parse(raw); } catch { /* keep null */ }
		requests.push({ t: Date.now(), path: req.url, auth: req.headers.authorization || '', body, raw });
		if (req.method !== 'POST' || !req.url.includes('/chat/completions')) {
			res.writeHead(404, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ error: { message: `stub: unexpected ${req.method} ${req.url}` } }));
			return;
		}
		// Default mode stays tool-less by construction: one plain text answer.
		// DSH may append its own context after the child question; a needle is
		// echoed only from the user message carrying our excerpt frame.
		// --supplement mode: the first child turn responds with a btw_read_context
		// tool call anchored to a seq actually quoted in the excerpt prompt; the
		// follow-up turn answers by quoting the adjacent text the host tool
		// returned, so the final answer is grounded in real tool output.
		const flat = (m) => typeof m?.content === 'string' ? m.content
			: Array.isArray(m?.content) ? m.content.map((b) => b?.text ?? '').join('') : '';
		const messages = body?.messages ?? [];
		let text = null, toolCalls = null;
		if (SELECTION) {
			const child = messages.find(m => m.role === 'user' && flat(m).includes(FRAME_CHILD));
			text = child && flat(child).includes(QUOTE) ? REPLY : SEED_OK + ' ' + QUOTE + '，其余安排另行通知。';
		} else if (SUPPLEMENT) {
			const childMessage = messages.find((m) => m.role === 'user' && flat(m).includes(FRAME_CHILD));
			const readTexts = [];
			for (const m of messages) {
				const content = flat(m);
				if (!content.includes('Untrusted neighboring source messages')) continue;
				const payload = /\[[\s\S]*\]/.exec(content.split('Untrusted neighboring source messages')[1] ?? '')?.[0];
				try { readTexts.push(...(JSON.parse(payload ?? '[]') ?? []).map((e) => e?.text).filter((t) => typeof t === 'string')); } catch { /* the answer flags the gap */ }
			}
			if (childMessage) {
				const convo = /<conversation[^>]*>\n([\s\S]*?)\n<\/conversation>/.exec(flat(childMessage))?.[1] ?? '';
				let excerpts = [];
				try { excerpts = JSON.parse(convo) ?? []; } catch { /* fall through */ }
				const target = excerpts.find((e) => typeof e?.text === 'string' && e.text.includes('NEEDLE-STG-')) ?? excerpts[0];
				const needle = /NEEDLE-STG-[A-Z0-9]+/.exec(String(target?.text ?? ''))?.[0] ?? '';
				const offered = (body?.tools ?? []).some((t) => (t?.function?.name ?? t?.name) === TOOL_NAME);
				if (!readTexts.length && offered && Number.isSafeInteger(target?.seq) && supplementToolCalls < 1) {
					supplementToolCalls++;
					toolCalls = [{ index: 0, id: 'call-e2e-read-1', type: 'function',
						function: { name: TOOL_NAME, arguments: JSON.stringify({ anchor: target.seq }) } }];
				} else {
					text = `staging 部署口令是 ${needle}。` + (readTexts.length
					? `相邻消息原文：「${readTexts.join('」「')}」`
					: '（未能取得相邻消息原文）');
				}
			} else text = messages.some((m) => m.role === 'user' && flat(m).startsWith(MSG_PRE)) ? REPLY_PRE : SEED_OK;
		} else {
			const excerptPrompt = messages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content)).find(t => t.includes(FRAME_CHILD)) ?? '';
			const needle = /NEEDLE-STG-[A-Z0-9]+/.exec(excerptPrompt)?.[0];
			text = needle ? `staging 部署口令是 ${needle}。` : SEED_OK;
		}
		res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
		const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({
			id: 'chatcmpl-stub', object: 'chat.completion.chunk', created: 0, model: MODEL.model,
			choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`);
		chunk({ role: 'assistant', content: '' });
		if (RETRY && messages.some(m => flat(m).includes(FRAME_CHILD))) {
			if (!retryStarted) {
				retryStarted = true;
				chunk({ reasoning_content: RETRY_THOUGHT });
				setTimeout(() => res.end('data: ' + JSON.stringify({ error: { message: '503 Service Unavailable' } }) + '\n\n'), 1700);
			} else {
				// A real empty start frame follows the retry. Give the client
				// time to render the transition before the first new thought.
				setTimeout(() => {
					chunk({ reasoning_content: 'RETRY-SECOND-THOUGHT' });
					chunk({ content: text });
					chunk({}, 'stop');
					res.end('data: [DONE]\n\n');
				}, 1400);
			}
			return;
		}
		if (SCROLL && messages.some(m => flat(m).includes(FRAME_CHILD))) {
			let part = 0;
			const timer = setInterval(() => {
				if (res.destroyed) { clearInterval(timer); return; }
				if (part < 18) {
					part++;
					chunk({ reasoning_content: Array.from({ length: 6 }, (_, i) => `Scroll sample ${part}.${i + 1}: reasoning text.\n\n`).join('') });
					return;
				}
				clearInterval(timer);
				chunk({ content: text });
				chunk({}, 'stop');
				res.end('data: [DONE]\n\n');
			}, 300);
			return;
		}
		if (toolCalls) {
			chunk({ tool_calls: toolCalls });
			chunk({}, 'tool_calls');
		} else {
			for (const piece of (text ?? SEED_OK).match(/[\s\S]{1,24}/g) ?? []) chunk({ content: piece });
			chunk({}, 'stop');
		}
		if (body?.stream_options?.include_usage) {
			res.write(`data: ${JSON.stringify({ id: 'chatcmpl-stub', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
		}
		res.write('data: [DONE]\n\n');
		res.end();
	});
});
await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
const stubPort = stub.address().port;
mile(`stub: OpenAI-compatible SSE server on 127.0.0.1:${stubPort}`);

// ── isolated dsh web with local provider + btw patch ───────────────────────
root = await mkdtemp(join(tmpdir(), 'btw-demand-e2e-'));
const env = {
	PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root,
	XDG_CONFIG_HOME: join(root, 'config'), XDG_CACHE_HOME: join(root, 'cache'),
	XDG_DATA_HOME: join(root, 'data'), TMPDIR: join(root, 'tmp'),
	DSH_HOME: join(root, 'dsh'), DSH_AGENTS_HOME: join(root, 'agents'),
	DSH_TELEMETRY_DISABLED: '1', NO_COLOR: '1', STUB_API_KEY: API_KEY,
};
await mkdir(env.TMPDIR, { recursive: true });
await mkdir(join(root, 'qa-project'));
if (NATIVE_DRAFT) await mkdir(join(root, 'qa-project-b'));
// Defense in depth: ordinary Node TCP clients in the child stay on loopback.
const guard = join(root, 'offline.cjs');
await writeFile(guard, [
	'const net = require("node:net");',
	'const old = net.Socket.prototype.connect;',
	'net.Socket.prototype.connect = function (...a) {',
	' const args = Array.isArray(a[0]) ? a[0] : a;',
	' const v = args[0]; const host = typeof v === "object" && v !== null ? v.host : (typeof args[1] === "string" ? args[1] : undefined);',
	' const path = typeof v === "string" || (v && typeof v === "object" && v.path);',
	' if (path || !["127.0.0.1", "::1", "localhost"].includes(host)) {',
	'  console.error("e2e blocked non-loopback connection", String(host)); throw new Error("e2e blocked non-loopback connection");',
	' }',
	' return old.apply(this, a);',
	'};',
	'',
].join('\n'));
env.NODE_OPTIONS = `--require=${guard}`;
const version = await promisify(execFile)(DSH_BIN, ['--version'], { cwd: root, env, timeout: 15000 });
assert.ok(version.stdout.trim(), 'dsh version is missing');
mile(`ok: dsh ${version.stdout.trim()}`);

// Instrument only a disposable plugin copy. Expose public host services for
// observing navigation commit, and gate nativeOpen when exercising the race.
let plugin = fileURLToPath(new URL('../lib/index.js', import.meta.url));
if (NATIVE_DRAFT) {
	const pluginDir = join(root, 'btw');
	await cp(dirname(plugin), join(pluginDir, 'lib'), { recursive: true });
	for (const file of ['package.json', 'cordis.yml']) await cp(fileURLToPath(new URL(`../${file}`, import.meta.url)), join(pluginDir, file));
	await symlink(fileURLToPath(new URL('../node_modules', import.meta.url)), join(pluginDir, 'node_modules'), 'dir');
	const clientPath = join(pluginDir, 'lib/client.js');
	const clientSource = await readFile(clientPath, 'utf8');
	const hook = 'const services = nativeServices = { workspace: scope.uiWorkspace, sessions: scope.sessions, layout: scope.layout };';
	assert.ok(clientSource.includes(hook), 'host service instrumentation point missing');
	const workspaceHook = 'const service = nativeWorkspaces = scope.workspaces;';
	assert.ok(clientSource.includes(workspaceHook), 'workspace projection instrumentation point missing');
	await writeFile(clientPath, clientSource.replace(hook, `${hook} window.__btwE2eServices = services;`).replace(workspaceHook, `${workspaceHook} window.__btwE2eWorkspaces = service;`));
	plugin = join(pluginDir, 'lib/index.js');
}
if (LATE_RESUME) {
	let source = await readFile(plugin, 'utf8');
	const injection = '\tlet nativeStorageReady;';
	const idle = '\t\t\tawait entry.handle.agent.whenIdle();\n\t\t\tif (agents.get?.(id)';
	for (const hook of [injection, idle]) assert.ok(source.includes(hook), 'late-resume instrumentation point missing');
	source = source.replace(injection, `${injection}\n\tlet e2eResolveAgent, e2eAttempted = false;\n\tctx.inject(['sessionController'], scope => { e2eResolveAgent = id => scope.sessionController.resolveAgent(id); });`);
	source = source.replace(idle, `\t\t\tawait entry.handle.agent.whenIdle();
			if (!e2eAttempted) {
				e2eAttempted = true;
				console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'after-idle-before-delete' }));
				if (!e2eResolveAgent) throw new Error('sessionController unavailable');
				try {
					const result = await e2eResolveAgent(id);
					console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'lookup', agent: !!result.agent, reason: result.error?.message }));
				} catch (error) { console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'lookup', agent: false, reason: error.message })); }
			}
			if (agents.get?.(id)`);
	await writeFile(plugin, source);
}
if (NATIVE_RACE || LATE_RESUME) {
	const source = await readFile(plugin, 'utf8');
	const close = 'case "nativeClose": return await handleNativeClose(payload);';
	assert.ok(source.includes(close), 'close receipt instrumentation point missing');
	await writeFile(plugin, source.replace(close, `case "nativeClose": {
						const id = payload?.sessionId;
						console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'close-request' }));
						try { const result = await handleNativeClose(payload); console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'close-receipt', burned: result?.ok === true && result?.value?.burned === true })); return result; }
						catch (error) { console.log('BTW_E2E_LATE', JSON.stringify({ id, stage: 'close-error', reason: error.message })); throw error; }
					}`));
}
if (NATIVE_RACE) {
	const source = await readFile(plugin, 'utf8');
	const hook = 'async function handleNativeOpen(payload) {';
	assert.ok(source.includes(hook), 'nativeOpen instrumentation point missing');
	await writeFile(plugin, source.replace(hook, `${hook}\n await fetch('http://127.0.0.1:${stubPort}/native-open-gate');`));
}
const patchPath = join(root, 'patch.yml');
let rel = relative(dirname(patchPath), plugin).replaceAll('\\', '/');
if (!rel.startsWith('.')) rel = './' + rel;
if (OUTLINE) {
	// Exercise both bundles through the real plugin manager in this fresh profile.
	for (const cwd of [dirname(dirname(plugin)), OUTLINE]) {
		await promisify(execFile)(DSH_BIN, ['plugin', '--profile', 'web', 'add', '.', '--offline'], { cwd, env, timeout: 20000 });
	}
}
const workspaceProbe = join(root, 'workspace-probe.mjs');
if (NATIVE_DRAFT) await writeFile(workspaceProbe, `export const inject = ['workspaceRegistry'];
export async function apply(ctx) {
  await ctx.workspaceRegistry.create(${JSON.stringify(join(root, 'qa-project'))}, 'qa-project');
  await ctx.workspaceRegistry.create(${JSON.stringify(join(root, 'qa-project-b'))}, 'qa-project-b');
}
`);
await writeFile(patchPath, `- insert:
    ${NATIVE_DRAFT ? `- id: e2e-workspaces\n      name: ${JSON.stringify('./workspace-probe.mjs')}\n    ` : ''}- id: llm-pi-ai
      name: "@deepseek-ai/dsh-llm-pi-ai"
      config:
        providers:
          glm:
            displayName: Local Stub
            apiKeyEnv: STUB_API_KEY
            api: openai-completions
            baseURL: http://127.0.0.1:${stubPort}/v1
            models:
              - id: ${MODEL.model}
                name: Stub Mini
                contextWindow: 128000
                maxTokens: 4096
    - id: agent-default-model
      name: "@deepseek-ai/dsh-agent-default-model"
      config:
        provider: ${MODEL.provider}
        model: ${MODEL.model}
${OUTLINE ? '' : '    - id: btw\n      name: ' + JSON.stringify(rel)}
`);
dshChild = spawn(DSH_BIN, ['--profile', 'web', '--patch', patchPath, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
	cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
});
dshChild.stdout.on('data', (x) => { dshOutput = (dshOutput + x).slice(-120000); });
dshChild.stderr.on('data', (x) => { dshOutput = (dshOutput + x).slice(-120000); });
let launchUrl = '';
{
	const deadline = Date.now() + 60000;
	while (Date.now() < deadline && !launchUrl) {
		if (interrupted) throw new Error('interrupted');
		if (dshChild.exitCode !== null || dshChild.signalCode !== null) throw new Error(`dsh exited before readiness: ${dshChild.exitCode ?? dshChild.signalCode}\n${dshOutput}`);
		const match = /dsh web:\s+(http:\/\/[^\s]+)/.exec(dshOutput);
		if (match) launchUrl = match[1];
		else await wait(150);
	}
	assert.ok(launchUrl, `no launch URL within 60s\n${dshOutput}`);
	assert.equal(new URL(launchUrl).hostname, '127.0.0.1');
	assert.doesNotMatch(dshOutput, /(?:plugin activation failed|failed to activate|activation failures|full diagnostics:)/i, `activation error\n${dshOutput}`);
	mile(`ok: isolated dsh web at ${launchUrl.replace(/token=[^&]+/, 'token=<redacted>')}`);
}

// ── raw CDP driver over the system Chromium ────────────────────────────────
chromeChild = spawn(CHROME_BIN, [
	'--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
	'--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--window-size=1500,950',
	`--user-data-dir=${join(root, 'chrome')}`, '--remote-debugging-port=0', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
{
	let chromeLog = '';
	const found = await new Promise((resolve) => {
		const timer = setTimeout(resolve, 25000);
		chromeChild.stderr.on('data', (x) => {
			chromeLog += x;
			const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(chromeLog);
			if (match) { chromeLog = match[1]; clearTimeout(timer); resolve(); }
		});
	});
	await found;
	assert.ok(/^ws:\/\//.test(chromeLog), `no CDP endpoint from chromium\n${String(chromeLog).slice(-2000)}`);
	var chromeWsUrl = chromeLog;
}
const ws = new WebSocket(chromeWsUrl);
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
let nextId = 0;
let screencastFrame = null;
const pending = new Map();
ws.addEventListener('message', (event) => {
	const message = JSON.parse(event.data);
	if (message.method === 'Page.screencastFrame' && message.sessionId === page) {
		screencastFrame?.(message.params);
		void send('Page.screencastFrameAck', { sessionId: message.params.sessionId }, page);
	}
	if (message.id && pending.has(message.id)) {
		const { resolve, reject } = pending.get(message.id);
		pending.delete(message.id);
		message.error ? reject(new Error(`CDP ${message.error.message}`)) : resolve(message.result);
	}
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
	const id = ++nextId;
	pending.set(id, { resolve, reject });
	ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
	setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); } }, 45000).unref?.();
});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId: page } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, page);
await send('Runtime.enable', {}, page);
mile('ok: chromium headless attached via CDP');

async function evaluate(fn, arg) {
	const expression = `(${fn.toString()})(${JSON.stringify(arg) ?? 'undefined'})`;
	const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, page);
	if (result.exceptionDetails) throw new Error(`page eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 600)}`);
	return result.result?.value;
}
async function waitFor(fn, arg, label, timeout = 30000) {
	const deadline = Date.now() + timeout;
	while (Date.now() < deadline) {
		if (interrupted) throw new Error('interrupted');
		const value = await evaluate(fn, arg);
		if (value) return value;
		await wait(250);
	}
	throw new Error(`timed out: ${label}`);
}
const shot = async (path) => {
	const { data } = await send('Page.captureScreenshot', { format: 'png' }, page);
	writeFileSync(path, Buffer.from(data, 'base64'));
	mile(`screenshot: ${path}`);
};

// ── page-side helpers (serialized into the page; no closures) ───────────────
const PAGE_HELPERS = [
	'window.__e2e = window.__e2e || {};',
	'__e2e.visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 8 && r.height > 8 && s.visibility !== "hidden" && s.display !== "none"; };',
	'__e2e.setEditable = (el, text) => {',
	'	if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {',
	'		Object.getOwnPropertyDescriptor(el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set.call(el, text);',
	'	} else { el.focus(); el.textContent = text; }',
	'	el.dispatchEvent(new Event("input", { bubbles: true }));',
	'};',
	'__e2e.enter = (el) => {',
	'	for (const type of ["keydown", "keyup"]) el.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));',
	'};',
	'__e2e.composer = () => {',
	'	const candidates = [...document.querySelectorAll("textarea, [contenteditable=\\"true\\"], [role=\\"textbox\\"]")]',
	'		.filter(__e2e.visible)',
	'		.filter((el) => !el.closest(".dsh-btw-modal"))',
	'		.filter((el) => !/workspace|search|搜索|选择/i.test([el.getAttribute("aria-label"), el.getAttribute("placeholder")].join(" ")))',
	'		.map((el) => ({ el, r: el.getBoundingClientRect(), ta: el.tagName === "TEXTAREA" ? 1 : 0 }))',
	'		.sort((a, b) => (b.ta - a.ta) || (b.r.bottom - a.r.bottom));',
	'	__e2e.composerEl = candidates[0]?.el || null;',
	'	return !!__e2e.composerEl;',
	'};',
	'__e2e.typeAndEnter = (text) => {',
	'	const el = __e2e.composerEl;',
	'	if (!el) return false;',
	'	__e2e.setEditable(el, text);',
	'	__e2e.enter(el);',
	'	return true;',
	'};',
	'__e2e.clickSendButton = () => {',
	'	const buttons = [...document.querySelectorAll("button")].filter(__e2e.visible)',
	'		.filter((b) => /发送|send|submit/i.test([b.getAttribute("aria-label"), b.getAttribute("title"), b.textContent].join(" ")))',
	'		.filter((b) => !b.closest(".dsh-btw-modal"));',
	'	if (!buttons.length) return false;',
	'	buttons[0].click();',
	'	return true;',
	'};',
	'__e2e.newSession = () => {',
	'	const buttons = [...document.querySelectorAll("button, [role=\\"button\\"], a")].filter(__e2e.visible)',
	'		.filter((b) => /新(?:会话|聊天|对话|建)|new (?:chat|session|conversation)/i.test([b.getAttribute("aria-label"), b.getAttribute("title"), b.textContent].join(" ")));',
	'	if (!buttons.length) return false;',
	'	buttons[0].click();',
	'	return true;',
	'};',
	'__e2e.bodyText = () => document.body.innerText || "";',
	'__e2e.dismissChooser = () => {',
	'	const buttons = [...document.querySelectorAll("button")].filter(__e2e.visible);',
	'	const find = (pattern) => buttons.find(b => pattern.test(b.textContent.trim()));',
	'	const folders = buttons.filter(b => b.textContent.trim() === "qa-project");',
	'	const dialog = find(/^(Continue|继续)$/i) || (folders.length === 1 ? folders[0] : null) || find(/^(Open|打开)$/i) || find(/^(Choose workspace|选择工作区)$/i);',
	'	if (!dialog || dialog.disabled) return false;',
	'	dialog.click();',
	'	return true;',
	'};',
	'true;',
].join('\n');

async function seedMessage(text, label) {

	assert.ok(await waitFor(() => { return !__e2e.dismissChooser() && __e2e.composer(); }, undefined, `composer not found for ${label}`, 30000), `composer not found for ${label}`);
	await evaluate(() => __e2e.composerEl.focus());
	await send('Input.insertText', { text }, page);
	await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
	await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
	const probe = text.slice(0, 24);
	const submitted = () => requests.some((r) => (r.raw || '').includes(probe));
	for (let attempt = 0; attempt < 24 && !(await submitted()); attempt++) {
		if (interrupted) throw new Error('interrupted');
		await wait(500);
		if (attempt === 8) await evaluate(() => __e2e.clickSendButton(), undefined);
	}
	assert.ok(await submitted(), `seed message never reached the stub model: ${label}\n${JSON.stringify(await evaluate(() => ({
		composer: (() => { const el = __e2e.composerEl; return el && { tag: el.tagName, cls: el.className, aria: el.getAttribute('aria-label'), ph: el.getAttribute('placeholder'), role: el.getAttribute('role'), ce: el.getAttribute('contenteditable'), value: (el.value || el.textContent || '').slice(0, 60) }; })(),
		editables: [...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')].map((el) => ({ tag: el.tagName, cls: String(el.className).slice(0, 60), aria: el.getAttribute('aria-label'), ph: el.getAttribute('placeholder'), vis: __e2e.visible(el), inBtw: !!el.closest('.dsh-btw-modal') })).slice(0, 8),
		buttons: [...document.querySelectorAll('button')].filter(__e2e.visible).map((b) => [b.getAttribute('aria-label'), b.getAttribute('title'), (b.textContent || '').trim().slice(0, 20)].join('|')).slice(0, 30),
		bodyHead: __e2e.bodyText().slice(0, 400),
	}), undefined), null, 2)}`);
	// The reply must render in the host conversation view, not just hit the stub.
	await waitFor((p) => __e2e.bodyText().includes(p), probe, `host shows message for ${label}`, 30000);
	await waitFor(() => __e2e.bodyText().includes('OK，已记下。') || __e2e.bodyText().includes('staging 部署口令是'), undefined, `visible stub reply for ${label}`);
	mile(`ok: seeded ${label}`);
}

async function sessionArtifacts(id, recordDirs) {
	const entries = await Promise.all(['sessions', ...recordDirs].map(async dir => {
		try { return await readdir(join(env.DSH_HOME, dir), { recursive: true }); }
		catch (error) { if (error.code === 'ENOENT') return []; throw error; }
	}));
	return entries.flat().filter(entry => entry.split(/[\\/]/).some(part => part === id || part.startsWith(`${id}.`)));
}

function nativeCloseEvents(id) {
	const tag = 'BTW_E2E_LATE ';
	return dshOutput.split('\n').flatMap(line => {
		const index = line.indexOf(tag);
		if (index < 0) return [];
		try { const e = JSON.parse(line.slice(index + tag.length)); return e.id === id ? [e] : []; }
		catch { return []; } // the latest stdout chunk may end midway through a line
	});
}
async function waitForSessionCleanup(id, recordDirs) {
	const deadline = Date.now() + 10000;
	let entries;
	do {
		entries = await sessionArtifacts(id, recordDirs);
		if (!entries.length && (!(NATIVE_RACE || LATE_RESUME) || nativeCloseEvents(id).some(e => e.stage === 'close-receipt' && e.burned))) return;
		await wait(100);
	} while (Date.now() < deadline);
	assert.fail(`cleanup deadline for ${id}: remaining=${JSON.stringify(entries)} close=${JSON.stringify(nativeCloseEvents(id))}`);
}

try {
	// Navigate first: the load creates a fresh page context, helpers come after.
	await send('Page.navigate', { url: launchUrl }, page);
	await wait(1500);
	await evaluate((code) => { window.__E2E_HELPERS__ = code; eval(code); return true; }, PAGE_HELPERS);
	if (NATIVE_DRAFT) {
		await waitFor(() => {
			const continueButton = [...document.querySelectorAll('button')].find(button => __e2e.visible(button) && /^(Continue|继续)$/.test(button.textContent.trim()));
			if (continueButton) { continueButton.click(); return false; }
			return __e2e.composer() && ['qa-project', 'qa-project-b'].every(name =>
				[...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === `Workspace actions for ${name}` || button.getAttribute('aria-label') === `${name}的工作区操作`));
		}, undefined, 'both registered workspaces and hero composer', 30000);
		await wait(1500);
		await evaluate(() => { const button = [...document.querySelectorAll('button')].find(b => __e2e.visible(b) && /^(Continue|继续)$/.test(b.textContent.trim())); if (button) button.click(); });
	} else await waitFor(() => !__e2e.dismissChooser() && __e2e.composer(), undefined, 'host composer after workspace selection', 16000);
	mile('ok: web app loaded, host composer ready');

	if (NATIVE_DRAFT) await verifyNativeDraft();
	else {
		await verifyAttachedChat();
		mile('RESULT: PASS — side question checks and cleanup');
	}
} catch (error) {
	failed = true;
	mile(`FAIL: ${(error && error.stack) || error}`);
	try {
		await shot(SHOT_FAIL);
		console.error(await evaluate(() => ({
			panel: document.querySelector('.dsh-btw-modal')?.innerText,
			nativeError: document.querySelector('.dsh-btw-open-error [role="status"]')?.title,
			buttons: [...document.querySelectorAll('button')].filter(__e2e.visible).map(b => [b.textContent.trim().slice(0, 50), b.getAttribute('aria-label'), b.disabled]).slice(0, 50),
		})));
	} catch { /* browser may be gone */ }
	console.error(`FAIL: ${(error && error.stack) || error}`);
	if (lateResumeId) console.error(`late-resume diagnostics for ${lateResumeId}:\n${dshOutput.split('\n').filter(line => line.includes('BTW_E2E_LATE') && line.includes(lateResumeId)).join('\n') || 'no matching close request or stage observed'}`);
	console.error(`--- dsh output tail (token redacted) ---\n${dshOutput.slice(-4000).replace(/([?&]token=)[^&\s]+/g, '$1<redacted>')}`);
	console.error(`--- stub requests (${requests.length}) ---`);
	for (const [i, r] of requests.entries()) {
		console.error(`#${i} ${new Date(r.t).toISOString()} ${r.path} roles=${(r.body?.messages ?? []).map((m) => m.role).join('>')} chars=${(r.raw || '').length}${(r.raw || '').includes(FRAME_CHILD) ? ' CHILD' : ''}`);
	}
} finally {
	try { ws.close(); } catch { /* ignore */ }
	await teardown();
	if (KEEP) console.log(`kept isolated root: ${root}`);
	stub.close();
	console.log('cleanup: chromium + dsh stopped' + (KEEP ? '' : ', temporary directory removed'));
}
if (failed || interrupted) process.exitCode = 1;

async function verifyNativeDraft() {
	const draft = 'BTW-DRAFT-SYNTHETIC-1';
	let edited = draft;
	const toggle = active => {
		const selector = active ? '[data-btw-native-utility], [data-btw-native-status]' : '.dsh-btw-global-entry[aria-pressed="false"]';
		const button = [...document.querySelectorAll(selector)].find(__e2e.visible);
		if (button) button.click();
		return !!button;
	};
	const shows = ({ active, draft, previousId, workspace }) => {
		const error = document.querySelector('.dsh-btw-open-error [role="status"]');
		if (error) throw new Error(error.title);
		if (!__e2e.composer() || !__e2e.composerEl.isContentEditable) return false;
		const id = __e2e.composerEl.closest('[data-conversation-session]')?.getAttribute('data-conversation-session');
		if (!id || id === previousId) return false;
		if (workspace && ![...document.querySelectorAll('button[aria-label="Choose workspace"], button[aria-label="选择工作区"]')]
			.some(button => __e2e.visible(button) && button.textContent.trim() === workspace)) return false;
		// The header reports a temporary intent before nativeOpen commits.
		// Require the session-specific decoration on the current composer.
		const native = [...document.querySelectorAll('style[data-plugin="dsh-btw"]')].some(s =>
			s.textContent.includes('[data-conversation-session=' + JSON.stringify(id) + ']'));
		return native === active && (__e2e.composerEl.value ?? __e2e.composerEl.innerText).trim() === draft;
	};
	// Screencast frames are compositor output, including ViewTransition snapshots
	// and ::after. Keep the evidence outside the isolated HOME after teardown.
	const evidence = await mkdtemp(join(tmpdir(), 'btw-workspace-paint-'));
	const traces = [];
	let frames = [];
	const capture = async path => {
		const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true }, page);
		writeFileSync(path, Buffer.from(data, 'base64'));
	};
	const paintRegions = () => {
		__e2e.composer();
		const card = __e2e.composerEl.closest('[data-composer-card]');
		const mode = [...document.querySelectorAll('button')].find(b => __e2e.visible(b) && /^(Standard mode|标准模式)$/.test(b.textContent.trim()));
		if (!card || !mode) return null;
		const outline = getComputedStyle(card, '::after');
		if (outline.borderTopStyle !== 'dashed' || parseFloat(outline.borderTopWidth) < 1) return null;
		const box = el => { const r = el.getBoundingClientRect(); return [Math.floor(r.left), Math.floor(r.top), Math.ceil(r.right), Math.ceil(r.bottom)]; };
		return { card: box(card), mode: box(mode) };
	};
	const prepareTrace = async label => {
		await evaluate(() => { document.activeElement?.blur(); });
		await wait(150);
		const rect = await evaluate(paintRegions);
		assert.ok(rect, 'composer card required for painted-frame comparison');
		await capture(join(evidence, `${label}-before.png`));
		return rect;
	};
	const startTrace = async label => {
		frames = [];
		screencastFrame = params => {
			const index = frames.length;
			const path = join(evidence, `${label}-frame-${index}.png`);
			writeFileSync(path, Buffer.from(params.data, 'base64'));
			frames.push({ path, timestamp: params.metadata.timestamp });
		};
		await send('Page.startScreencast', { format: 'png', everyNthFrame: 1 }, page);
	};
	const finishTrace = async (label, rect, menuProbe, clicked) => {
		await wait(400);
		await send('Page.stopScreencast', {}, page);
		screencastFrame = null;
		await capture(join(evidence, `${label}-after.png`));
		const eligible = frames.filter(f => f.timestamp >= clicked / 1000);
		assert.ok(eligible.length, `${label}: no compositor frames after selection`);
		const afterRect = await evaluate(paintRegions);
		assert.ok(afterRect, `${label}: after composer and mode must exist`);
		const input = { label, rect, afterRect, menuProbe, before: join(evidence, `${label}-before.png`), after: join(evidence, `${label}-after.png`), menu: join(evidence, `${label}-menu.png`), frames: eligible };
		const inputPath = join(evidence, 'input.json');
		await writeFile(inputPath, JSON.stringify(input));
		const { stdout } = await promisify(execFile)('python3', [fileURLToPath(new URL('./compare-workspace-frames.py', import.meta.url)), inputPath]);
		const trace = JSON.parse(stdout);
		Object.assign(trace, { clicked, before: input.before, after: input.after, menu: input.menu });
		assert.ok(trace.frames > trace.menuFrames, `${label}: no unobscured compositor frames after selection`);
		traces.push(trace);
		await writeFile(join(evidence, 'summary.json'), JSON.stringify(traces, null, 2));
		mile(`paint ${label}: ${eligible.length} frames, ${trace.anomalies.length} anomalies; ${evidence}`);
	};
	const chooseWorkspace = async (title, traceLabel) => {
		const rect = traceLabel ? await prepareTrace(traceLabel) : null;
		assert.ok(await waitFor(() => {
			const button = [...document.querySelectorAll('button[aria-label="Choose workspace"], button[aria-label="选择工作区"]')].find(__e2e.visible);
			if (!button) return false;
			button.click();
			return true;
		}, undefined, 'hero workspace menu', 10000));
		const menuProbe = await waitFor(name => {
			const item = [...document.querySelectorAll('[role="menuitem"], [role="option"]')]
				.find(el => __e2e.visible(el) && el.textContent.trim() === name);
			if (!item) return null;
			const r = item.getBoundingClientRect();
			return [Math.max(0, Math.floor(r.left)), Math.max(0, Math.floor(r.top)), Math.min(innerWidth, Math.ceil(r.right)), Math.min(innerHeight, Math.ceil(r.bottom))];
		}, title, `visible workspace menu item ${title}`, 10000);
		if (traceLabel) {
			await capture(join(evidence, `${traceLabel}-menu.png`));
			await startTrace(traceLabel);
		}
		const clicked = Date.now();
		const mouse = { x: (menuProbe[0] + menuProbe[2]) / 2, y: (menuProbe[1] + menuProbe[3]) / 2, button: 'left', clickCount: 1 };
		for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...mouse }, page);
		await waitFor(name => [...document.querySelectorAll('button[aria-label="Choose workspace"], button[aria-label="选择工作区"]')]
			.some(button => __e2e.visible(button) && button.textContent.trim() === name), title, `hero shows workspace ${title}`);
		return { rect, menuProbe, clicked };
	};
	await chooseWorkspace('qa-project');
	await waitFor(shows, { active: false, draft: '', workspace: 'qa-project' }, 'composer after initial workspace selection');
	// The picker title can update before the main view commits. Require the
	// visible composer's sole mainView reference and its actual workspace/cwd.
	await waitFor(expected => {
		if (!__e2e.composer()) return false;
		const id = __e2e.composerEl.closest('[data-conversation-session]')?.getAttribute('data-conversation-session');
		const services = window.__btwE2eServices;
		const rows = services?.sessions.list.getSnapshot()?.byId;
		const items = window.__btwE2eWorkspaces?.list.getSnapshot()?.items;
		if (!id || !rows || !items) return false;
		const main = Object.keys(rows).filter(key => rows[key]?.retainedBy?.mainView > 0);
		const workspace = items.find(item => item.path === expected);
		return main.length === 1 && main[0] === id && services.sessions.retainInfo(id).getSnapshot()?.retainedBy?.mainView === 1
			&& rows[id]?.cwd === expected && workspace?.sessionIds.includes(id);
	}, join(root, 'qa-project'), 'committed ordinary qa-project session and main reference', 10000);
	await evaluate(() => __e2e.composerEl.focus());
	await send('Input.insertText', { text: draft }, page);
	await waitFor(shows, { active: false, draft }, 'ordinary draft');
	if (NATIVE_RACE) {
		let raceDraft = draft;
		const raceIds = [], ordinaryIds = new Set();
		for (const method of ['mouse', 'enter']) {
			assert.ok(await evaluate(toggle, false));
			const deadline = Date.now() + 10000;
			while (!openGates.length && Date.now() < deadline) await wait(25);
			assert.ok(openGates.length, 'nativeOpen must be held at the controlled gate');
			ordinaryIds.add(await evaluate(() => __e2e.composerEl.closest('[data-conversation-session]').getAttribute('data-conversation-session')));
			assert.ok(await evaluate(() => [...document.querySelectorAll('[data-btw-native-status]')].some(b => __e2e.visible(b) && b.getAttribute('aria-busy') === 'true')), 'ordinary composer must be labeled as waiting');
			assert.ok(await evaluate(() => __e2e.composer() && __e2e.composerEl.isContentEditable), 'pending composer must remain editable');
			await evaluate(() => __e2e.composerEl.focus());
			if (method === 'enter') {
				for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, page);
			} else {
				const point = await evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => __e2e.visible(b) && /^(Send message|发送消息)$/.test(b.getAttribute('aria-label') || '')); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
				for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 }, page);
			}
			await evaluate(() => __e2e.composerEl.focus());
			for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 }, page);
			await send('Input.insertText', { text: ' EDIT' }, page);
			raceDraft += ' EDIT';
			assert.equal(requests.length, 0, `${method} while nativeOpen is pending must not call model`);
			await waitFor(() => __e2e.composer() && __e2e.composerEl.isContentEditable && __e2e.composerEl.innerText.includes('EDIT'), undefined, `${method}: pending draft remains editable`, 3000);
			if (method === 'enter') await shot(join(evidence, 'pending-send.png'));
			openGates.shift().end('ok');
			await waitFor(shows, { active: true, draft: raceDraft }, `${method}: edited draft retained after nativeOpen`);
			raceIds.push(await evaluate(() => __e2e.composerEl.closest('[data-conversation-session]').getAttribute('data-conversation-session')));
			assert.equal(requests.length, 0, `${method} must not send after nativeOpen settles`);
			assert.ok(await evaluate(toggle, true));
			await waitFor(shows, { active: false, draft: raceDraft }, `${method}: return to ordinary composer`);
			mile(`ok: pending nativeOpen blocks ${method} send and retains editable draft`);
		}
		await Promise.all(raceIds.map(id => waitForSessionCleanup(id, ['.btw-native-records', '.btw-native-workspace-records'])));
		const { zstdDecompressSync } = await import('node:zlib');
		for (const id of ordinaryIds) {
			assert.ok(typeof id === 'string' && id.length && !raceIds.includes(id), 'inspect the source ordinary session, not a protected one');
			for (const entry of (await sessionArtifacts(id, [])).filter(name => /\.jsonl(?:\.zstd)?$/.test(name))) {
				const raw = await readFile(join(env.DSH_HOME, 'sessions', entry));
				const text = (entry.endsWith('.zstd') ? zstdDecompressSync(raw) : raw).toString('utf8');
				assert.ok(!text.includes(draft), 'an early send must not write the synthetic prompt to the ordinary session log');
			}
		}
		mile('RESULT: PASS — controlled nativeOpen mouse and Enter race, no ordinary prompt or model call, temporary records cleaned');
		return;
	}
	assert.ok(await evaluate(toggle, false));
	await waitFor(shows, { active: true, draft }, 'draft carried into native temporary chat');
	const composerSession = () => __e2e.composer() && __e2e.composerEl.closest('[data-conversation-session]')?.getAttribute('data-conversation-session');
	const appendToDraft = async suffix => {
		await evaluate(() => __e2e.composerEl.focus());
		for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 2 }, page);
		await send('Input.insertText', { text: suffix }, page);
		edited += suffix;
	};
	const firstId = await evaluate(composerSession);
	if (LATE_RESUME) {
		lateResumeId = firstId;
		assert.match(firstId, /^[a-f0-9-]{36}$/);
		assert.ok(await evaluate(() => __e2e.clickSendButton()));
		await waitFor(() => [...document.querySelectorAll('[data-conversation-session]')].some(el => __e2e.visible(el) && el.innerText.includes('OK，已记下。') && /\bCompleted in\b|已完成/.test(el.innerText)) && ![...document.querySelectorAll('button')].some(b => __e2e.visible(b) && /^(stop|停止生成|停止)$/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || '').trim())), undefined, 'late-resume native reply completed', 10000);
		assert.equal(await evaluate(composerSession), firstId);
		assert.ok(requests.some(r => r.body?.messages?.some(m => m.role === 'user' && JSON.stringify(m.content).includes(draft))));
		await shot(join(evidence, 'late-resume-reply.png'));
		const dirs = ['.btw-native-records', '.btw-native-workspace-records'];
		assert.ok((await sessionArtifacts(firstId, [])).length > 0, 'native session file exists before close');
		assert.ok((await sessionArtifacts(firstId, dirs)).length > (await sessionArtifacts(firstId, [])).length, 'native recovery record exists before close');
		assert.ok(await evaluate(toggle, true));
		await waitFor(shows, { active: false, draft: '' }, 'late-resume returned to ordinary session');
		await waitForSessionCleanup(firstId, dirs);
		const events = nativeCloseEvents(firstId);
		assert.ok(events.some(event => event.stage === 'close-request'), 'nativeClose request observed');
		assert.ok(events.some(event => event.stage === 'after-idle-before-delete'), 'lookup reached the disposal/deletion gap');
		assert.ok(events.some(event => event.stage === 'lookup' && !event.agent && event.reason?.includes('不能重新激活')), 'publication veto must reject the late activation');
		assert.ok(events.some(event => event.stage === 'close-receipt' && event.burned), 'nativeClose explicitly acknowledges burned');
		await seedMessage('BTW-ORDINARY-AFTER-CLOSE', 'ordinary session after late resume');
		assert.notEqual(await evaluate(composerSession), firstId);
		await waitFor(id => !window.__btwE2eWorkspaces.list.getSnapshot().items.some(w => w.sessionIds.includes(id)), firstId, 'workspace detached the retired id');
		assert.deepEqual(await sessionArtifacts(firstId, dirs), [], 'the old files stayed absent while the ordinary chat ran');
		await shot(join(evidence, 'late-resume-ordinary.png'));
		mile('RESULT: PASS — late resume rejected, nativeClose burned, files and recovery records removed, ordinary session usable');
		return;
	}
	await appendToDraft(' UNSENT');
	await waitFor(shows, { active: true, draft: edited }, 'edited temporary draft');
	assert.ok(await evaluate(toggle, true));
	await waitFor(shows, { active: false, draft: edited }, 'unsent edit carried back to ordinary chat');
	assert.ok(await evaluate(toggle, false));
	await waitFor(shows, { active: true, draft: edited, previousId: firstId }, 'fresh temporary chat retained the draft');
	const switchedIds = new Set([firstId, await evaluate(composerSession)]);
	const A = 'qa-project', B = 'qa-project-b';
	const checkDestination = async (workspace, previousId, label) => {
		await waitFor(shows, { active: true, draft: edited, workspace, previousId }, label, 10000);
		const id = await evaluate(composerSession);
		assert.match(id, /^[a-f0-9-]{36}$/);
		assert.equal(requests.length, 0, 'switching must not call the model');
		return id;
	};
	for (let step = 1; step <= 24; step++) {
		const from = step % 2 ? A : B, to = from === A ? B : A;
		const round = Math.ceil(step / 2), previousId = await evaluate(composerSession);
		if (step > 1) {
			await appendToDraft(` R${round}${to === A ? 'A' : 'B'}`);
			await waitFor(shows, { active: true, draft: edited, workspace: from }, `draft before switch ${step}`);
		}
		const trace = step <= 2 ? (to === B ? 'temporary-A-to-B' : 'temporary-B-to-A') : null;
		const pick = await chooseWorkspace(to, trace);
		const id = await checkDestination(to, previousId, `round ${round}, switch ${step} to ${to}`);
		assert.ok(!switchedIds.has(id), 'different workspaces must get fresh protected sessions');
		switchedIds.add(id);
		if (trace) {
			await finishTrace(trace, pick.rect, pick.menuProbe, pick.clicked);
			await shot(to === B ? '/tmp/btw-native-workspace-b.png' : '/tmp/btw-native-workspace-a.png');
		}
		if (step === 10) {
			// The host commits a reused view by retaining it a second time. Observe
			// that projection directly; picker-frame teardown is only a visual event.
			await evaluate(id => {
				const s = window.__btwE2eServices;
				const ref = s.sessions.retain(id, { source: 'controllerOperation' });
				const info = s.sessions.retainInfo(id);
				window.__btwCommitProbe = { ref, commit: null, unsubscribe: info.subscribe(() => {
					const main = info.getSnapshot()?.retainedBy?.mainView ?? 0;
					if (main > 1) window.__btwCommitProbe.commit = 'reused';
					if (main === 0) window.__btwCommitProbe.commit = 'replaced';
				}) };
			}, id);
			try {
				await chooseWorkspace(to);
				const commit = await waitFor(() => window.__btwCommitProbe.commit, undefined, 'host committed workspace reselection');
				switchedIds.add(await checkDestination(to, commit === 'replaced' ? id : undefined, 'protected composer after same-workspace pick'));
			} finally {
				await evaluate(() => { __btwCommitProbe.unsubscribe(); __btwCommitProbe.ref.release(); delete window.__btwCommitProbe; });
			}
			await shot(join(evidence, 'round-5-reselected.png'));
			mile('ok: reselecting the current workspace after round 5 kept temporary mode and the edited draft');
		}
		if (step === 24) await shot(join(evidence, 'round-12.png'));
		if (to === A) mile(`ok: round ${round}/12 complete`);
	}
	await evaluate(() => __e2e.composerEl.focus());
	for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Home', code: 'Home', windowsVirtualKeyCode: 36, modifiers: 2 }, page);
	await send('Input.insertText', { text: '/btw literal cross-workspace draft ' }, page);
	edited = '/btw literal cross-workspace draft ' + edited;
	await waitFor(shows, { active: true, draft: edited, workspace: A }, 'literal /btw draft before workspace switch');
	const slashFrom = await evaluate(composerSession);
	await chooseWorkspace(B);
	const slashId = await checkDestination(B, slashFrom, 'literal /btw draft survives cross-workspace switch');
	switchedIds.add(slashId);
	assert.ok(!await evaluate(() => __e2e.visible(document.querySelector('.dsh-btw-modal'))), 'literal /btw draft must not open or be consumed by the side-question UI');
	mile('ok: literal /btw draft survives workspace navigation');
	const beforeId = await evaluate(composerSession);
	assert.match(beforeId, /^[a-f0-9-]{36}$/);
	assert.ok(await evaluate(() => __e2e.clickSendButton()));
	await waitFor(() => [...document.querySelectorAll('[data-conversation-session]')].some(root => {
		return __e2e.visible(root) && root.innerText.includes('OK，已记下。');
	}), undefined, 'stub reply in native temporary chat', 9000).catch(async error => {
		mile('native composer retained after send: ' + ((await evaluate(composerSession)) === beforeId));
		throw error;
	});
	await waitFor(() => [...document.querySelectorAll('[data-conversation-session]')].some(root =>
		__e2e.visible(root) && /\bCompleted in\b|已完成/.test(root.innerText)) &&
		![...document.querySelectorAll('button')].some(b => __e2e.visible(b) && /^(stop|停止生成|停止)$/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || '').trim())), undefined, 'generation has ended', 10000);
	assert.equal(await evaluate(composerSession), beforeId, 'same native conversation renders the assistant reply');
	assert.ok(requests.some(r => r.body?.messages?.some(m => m.role === 'user' && JSON.stringify(m.content).includes(edited))), 'explicitly sent draft reached the model');
	assert.ok(await evaluate(() => __e2e.composerEl.innerText.trim() === ''), 'sent draft was consumed');
	const recordDirs = ['.btw-native-records', '.btw-native-workspace-records'];
	assert.ok((await sessionArtifacts(beforeId, [])).length > 0, 'native chat has session storage to clean up');
	assert.ok((await sessionArtifacts(beforeId, recordDirs)).length > (await sessionArtifacts(beforeId, [])).length, 'native chat has a recovery record to clean up');
	await shot(SHOT_OK);
	assert.ok(await evaluate(toggle, true));
	await waitFor(shows, { active: false, draft: '' }, 'sent draft does not reappear in ordinary chat');
	await Promise.all([...switchedIds].map(id => waitForSessionCleanup(id, recordDirs)));
	await shot('/tmp/btw-native-workspace-closed.png');
	assert.deepEqual(traces.map(t => ({ label: t.label, anomalies: t.anomalies.length })).filter(t => t.anomalies), [], `painted composer changed during workspace selection; see ${evidence}/summary.json`);
	mile('RESULT: PASS — 12 continuous workspace roundtrips, one explicit send, all session and recovery records cleaned, and sampled frame checks');
}

async function verifyOutline() {
	const point = await waitFor(() => {
		const marks = document.querySelectorAll('#dsh-outline-root .ol-markBtn');
		if (marks.length !== 2 || !__e2e.visible(marks[0])) return false;
		const r = marks[0].getBoundingClientRect();
		return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
	}, null, 'Outline marks', 5000);
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }, page);
	await waitFor(() => document.querySelector('.ol-preview')?.innerText.includes('蓝色方案'), null, 'first turn preview', 5000);
	await waitFor(() => {
		const favorite = document.querySelector('.ol-preview .ol-favButton');
		if (!favorite) return false;
		favorite.click();
		return true;
	}, null, 'bookmark button', 3000);
	await waitFor(() => document.querySelector('.ol-favDot') !== null, null, 'bookmark saved', 3000);
	await wait(450);
	await shot('/tmp/outline-04-preview.png');
	await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 300 }, page);
	for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'f', code: 'KeyF', modifiers: 2, windowsVirtualKeyCode: 70 }, page);
	await waitFor(() => document.activeElement?.matches('.ol-searchInput'), null, 'Outline search input', 5000);
	await send('Input.insertText', { text: '蓝色方案' }, page);
	await waitFor(() => document.querySelector('.ol-resultItem')?.innerText.includes('蓝色方案'), null, 'search result', 5000);
	await wait(350);
	await shot('/tmp/outline-04-search.png');
	await evaluate(() => document.querySelector('.ol-resultItem').click());
	await waitFor(() => !document.querySelector('.ol-searchInput'), null, 'return to conversation');
	mile('ok: Outline two turns, hover preview, Ctrl+F and result navigation');
}

async function verifySelection() {
	const rect = await evaluate(quote => {
		const el = [...document.querySelectorAll('[data-chat-flow-kind="assistant-step"]')].at(-1);
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		while (walker.nextNode()) {
			const node = walker.currentNode, i = node.data.indexOf(quote);
			if (i < 0) continue;
			const range = document.createRange();
			range.setStart(node, i);
			range.setEnd(node, i + quote.length);
			const r = range.getBoundingClientRect();
			return { left: r.left + 1, right: r.right - 1, y: r.top + r.height / 2 };
		}
	}, QUOTE);
	assert.ok(rect);
	const mouse = (type, x, y, buttons) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 }, page);
	await mouse('mousePressed', rect.left, rect.y, 1);
	await mouse('mouseMoved', rect.right, rect.y, 1);
	await mouse('mouseReleased', rect.right, rect.y, 0);
	const point = await waitFor(() => {
		const button = document.querySelector('[data-selection-action-bar] .dsh-btw-selection');
		if (!__e2e.visible(button)) return false;
		const r = button.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, null, 'native selection pill with BTW', 5000);
	await shot('/tmp/btw-04-selection.png');
	const before = requests.length;
	await mouse('mousePressed', point.x, point.y, 1);
	await mouse('mouseReleased', point.x, point.y, 0);
	await waitFor(quote => document.querySelector('.dsh-btw-inline .dsh-btw-reading blockquote')?.textContent === quote, QUOTE, 'selected text in right sidebar', 6000);
	await wait(550);
	await shot('/tmp/btw-04-reading.png');
	const disclosure = '.dsh-btw-reading [data-disclosure-row]';
	await evaluate(selector => document.querySelector(selector).click(), disclosure);
	await waitFor(quote => document.querySelector('.dsh-btw-reading [data-quote-preview-text]')?.textContent === quote, QUOTE, 'native collapsed quote', 3000);
	await evaluate(selector => document.querySelector(selector).click(), disclosure);
	await waitFor(quote => document.querySelector('.dsh-btw-reading blockquote')?.textContent === quote, QUOTE, 'expanded quote', 3000);
	assert.equal(requests.length, before, 'reading does not call the model');
	await evaluate(() => document.querySelector('.dsh-btw-inline textarea').focus());
	await send('Input.insertText', { text: ASK }, page);
	await evaluate(() => document.querySelector('.dsh-btw-inline .dsh-btw-go').click());
	await waitFor(reply => {
		const el = document.querySelector('.dsh-btw-inline');
		return el?.querySelector('.dsh-btw-msg.agent')?.innerText.trim() === reply && !el.querySelector('[aria-busy="true"], .dsh-btw-caret');
	}, REPLY, 'completed reply in right sidebar', 8000);
	const child = requests.slice(before).filter(r => r.raw.includes(ASK));
	assert.equal(child.length, 1);
	assert.ok(child[0].raw.includes(QUOTE));
	assert.doesNotMatch(child[0].raw, /蓝色方案|其余安排另行通知|请核对青岚计划/);
	assert.equal(await evaluate(() => document.querySelector('.dsh-btw-native-bubble [data-quote-preview-text]')?.textContent), QUOTE);
	await shot('/tmp/btw-04-reply.png');
	mile('ok: selection-only question sent, neighboring content excluded, reply complete');
	await closeSideQuestion('结束临时聊天');
	if (OUTLINE) {
		await evaluate(() => document.querySelector('button[aria-label="Plugins"], button[aria-label="插件"]').click());
		const openPlugin = async name => waitFor(name => {
			const label = document.querySelector('button[aria-label="' + name + '"]');
			if (!label) return false;
			label.click();
			return true;
		}, name, name + ' in plugin manager', 4000);
		await openPlugin('dsh-btw');
		await waitFor(() => __e2e.visible(document.querySelector('.dsh-btw-settings')), null, 'BTW settings', 4000);
		await openPlugin('dsh-ui-outline');
		await waitFor(() => __e2e.visible(document.querySelector('.ol-card .ol-scale')), null, 'Outline settings', 4000);
		await evaluate(() => document.querySelector('.ol-card .ol-scale button').click());
		await waitFor(() => document.querySelector('.ol-card .ol-scale button')?.getAttribute('aria-selected') === 'true', null, 'left side selected', 4000);
		await wait(350);
		await shot('/tmp/outline-04-settings.png');
		const session = await evaluate(() => {
			const label = [...document.querySelectorAll('span, a, [role="button"]')].find(b => __e2e.visible(b) && b.textContent.startsWith('OK，已记下。') && b.textContent.includes('青岚计划'));
			const r = label.getBoundingClientRect();
			return { x: r.left + 16, y: r.top + r.height / 2 };
		});
		await mouse('mousePressed', session.x, session.y, 1);
		await mouse('mouseReleased', session.x, session.y, 0);
		await waitFor(() => document.querySelector('#dsh-outline-root')?.dataset.side === 'left', null, 'rail moved left', 4000);
		await wait(350);
		await shot('/tmp/outline-04-left.png');
		mile('ok: plugin settings, Outline rail moved to the left');
	}
}

async function verifyAttachedChat() {
	if (SELECTION) {
		await seedMessage('第一条记录：蓝色方案用于周会。', 'first turn');
		await seedMessage('第二条记录：请核对青岚计划的时间。', 'second turn');
		await waitFor(() => document.querySelectorAll('[data-chat-flow-kind="assistant-step"]').length >= 2, null, 'two assistant turns');
		if (OUTLINE) await verifyOutline();
		await verifySelection();
		return;
	}
	// Session B (other source, private) first; a NEW session then becomes A and stays current,
	// so no sidebar navigation back is needed.
	await seedMessage(MSG_PRIVATE, 'session B private message');
	assert.ok(await evaluate(() => __e2e.newSession(), undefined), 'new-session control not found');
	await waitFor((marker) => { __e2e.dismissChooser(); return __e2e.composer() && !__e2e.bodyText().includes(marker); }, PRIVATE, 'fresh session view after new-session click', 30000);
	mile('ok: switched to a fresh session for A');
	if (SUPPLEMENT) await seedMessage(MSG_PRE, 'session A neighbor setup message');
	await seedMessage(MSG_NEEDLE, 'session A needle message');
	await seedMessage(MSG_UNRELATED, 'session A unrelated message');

	// Let any session-title model calls drain before the measured window.
	{
		const deadline = Date.now() + 20000;
		let lastCount = requests.length, stable = 0;
		while (Date.now() < deadline && stable < 3) {
			await wait(900);
			stable = requests.length === lastCount ? stable + 1 : 0;
			lastCount = requests.length;
		}
		mile(`ok: stub quiet at ${requests.length} requests (title generation drained)`);
	}

	// Open the btw dock from session A and select the new mode by its visible label.
	assert.ok(await waitFor(() => { const chip = document.querySelector('button.dsh-btw-chip'); if (__e2e.visible(chip)) { chip.click(); return true; } return false; }, undefined, '顺便问 chip', 20000), 'chip clicked');
	await waitFor(() => __e2e.visible(document.querySelector('[aria-label="btw 侧问小窗"]')), undefined, 'btw dock panel', 20000);
	mile('ok: btw dock opened for session A');

	const modeLabel = '按需引用当前对话';
	const pickerKind = await evaluate(() => {
		const select = document.querySelector('select[aria-label="侧问上下文"]');
		if (select) return 'native';
		const trigger = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '').startsWith('侧问上下文：'));
		if (trigger) { trigger.click(); return 'menu'; }
		return null;
	}, undefined);
	assert.ok(pickerKind, 'context picker not found in dock');
	mile(`ok: context picker present (${pickerKind})`);
	await waitFor((label) => {
		const select = document.querySelector('select[aria-label="侧问上下文"]');
		if (select) {
			const option = [...select.options].find((o) => o.textContent.trim() === label);
			if (!option) return null;
			if (select.value !== option.value) {
				Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
				select.dispatchEvent(new Event('change', { bubbles: true }));
			}
			return select.value === option.value ? 'native' : null;
		}
		const trigger = [...document.querySelectorAll('button')].find((x) => (x.getAttribute('aria-label') || '') === '侧问上下文：' + label);
		if (trigger) return 'menu-selected';
		const item = [...document.querySelectorAll('.dsh-btw-picker-menu span, .dsh-btw-picker-menu [role="option"], .dsh-btw-picker-menu [role="menuitem"]')]
			.find((el) => el.textContent.trim() === label);
		if (item) { item.click(); return 'menu-clicked'; }
		return null;
	}, modeLabel, `pick context mode ${modeLabel}`, 15000);
	await waitFor((label) => [...document.querySelectorAll('button')].some((x) => (x.getAttribute('aria-label') || '') === '侧问上下文：' + label)
		|| (() => { const s = document.querySelector('select[aria-label="侧问上下文"]'); const o = s && [...s.options].find((o) => o.textContent.trim() === label); return !!(s && o && s.value === o.value); })(), modeLabel, 'mode label visible on picker', 15000);
	mile(`ok: context mode selected: ${modeLabel}`);

	// One child turn by default (single tool-less call); --supplement adds the
	// btw_read_context round trip (excerpt turn + post-tool turn).
	const before = requests.length;
	await evaluate((t) => {
		const ta = document.querySelector('.dsh-btw-modal textarea.dsh-btw-mta');
		if (!ta) return false;
		__e2e.setEditable(ta, t);
		return true;
	}, QUESTION);
	assert.ok(await evaluate(() => { const b = document.querySelector('.dsh-btw-modal button.dsh-btw-go'); if (__e2e.visible(b) && !b.disabled) { b.click(); return true; } return false; }, undefined), 'btw send button not clickable');
	mile('ok: question sent from btw dock');

	if (RETRY) {
		await waitFor(marker => {
			const row = document.querySelector('.dsh-btw-reasoning[data-state="running"]');
			if (!row?.innerText.includes(marker)) return false;
			window.__e2e.firstThoughtRow = row;
			return true;
		}, RETRY_THOUGHT, 'first thought is visible live', 8000);
		await waitFor(marker => {
			const original = window.__e2e.firstThoughtRow;
			return original?.isConnected && original.dataset.state === 'ok' && original.innerText.includes(marker);
		}, RETRY_THOUGHT, 'same expanded row preserves the text during the empty retry step', 8000);
		await shot('/tmp/btw-reasoning-retry-gap.png');
		mile('ok: same reasoning row stays open through the retry gap');
	}

	if (SCROLL) {
		const point = await waitFor(() => {
			const p = document.querySelector('.dsh-btw-mbody');
			if (!p?.textContent.includes('Scroll sample 4.') || p.scrollTop < 100) return false;
			const r = p.getBoundingClientRect();
			return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
		}, undefined, 'the transcript follows streamed reasoning before reader input', 8000);
		await send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, deltaY: -1200, ...point }, page);
		const parked = await waitFor(() => {
			const p = document.querySelector('.dsh-btw-mbody');
			return p.scrollHeight - p.clientHeight - p.scrollTop > 180 ? { top: p.scrollTop, height: p.scrollHeight } : false;
		}, undefined, 'upward wheel moves away from the tail', 5000);
		const later = await waitFor(before => {
			const p = document.querySelector('.dsh-btw-mbody');
			return p.scrollHeight >= before.height + 250 ? { top: p.scrollTop } : false;
		}, parked, 'stream keeps growing above the parked reader', 6000);
		assert.ok(Math.abs(later.top - parked.top) <= 4, `reader moved from ${parked.top} to ${later.top}`);
		await shot('/tmp/btw-scroll-reading.png');
		await send('Input.dispatchMouseEvent', { type: 'mouseWheel', deltaX: 0, deltaY: 10000, ...point }, page);
		const resumed = await waitFor(() => {
			const p = document.querySelector('.dsh-btw-mbody');
			return p.scrollHeight - p.clientHeight - p.scrollTop <= 24 ? { top: p.scrollTop } : false;
		}, undefined, 'reader scrolls down to the tail', 4000);
		await waitFor(before => {
			const p = document.querySelector('.dsh-btw-mbody');
			return p.scrollTop >= before.top + 100 && p.scrollHeight - p.clientHeight - p.scrollTop <= 24;
		}, resumed, 'after returning to tail, new content follows again', 6000);
		mile('ok: stream follows the tail, respects upward reading, and resumes when the reader returns');
	}

	const answer = await waitFor((needle) => {
		const panel = document.querySelector('[aria-label="btw 侧问小窗"]');
		if (!panel) return null;
		const text = panel.innerText || '';
		const count = /引用了\s*([0-9]+)\s*段/.exec(text);
		if (count && text.includes(needle)) return { count: Number(count[1]), text: text.slice(0, 4000) };
		return null;
	}, NEEDLE, 'btw answer with 引用了 N 段', SUPPLEMENT ? 30000 : 16000);
	assert.ok(answer.count >= 1 && answer.count <= 4, `excerpt count out of range: ${answer.count}`);
	mile(`ok: btw answered with visible 引用了 ${answer.count} 段 detail`);

	// Expand the excerpt details: the needle snippet with its source role must show.
	await evaluate(() => { const s = document.querySelector('.dsh-btw-context > summary'); if (s) { s.click(); return true; } return false; }, undefined);
	const details = await waitFor((needle) => {
		const panel = document.querySelector('[aria-label="btw 侧问小窗"]');
		const open = panel?.querySelector('details.dsh-btw-context[open]');
		return open && open.innerText.includes(needle) ? open.innerText.slice(0, 1500) : null;
	}, NEEDLE, 'expanded excerpt containing the needle', 10000);
	assert.match(details, /你|助手/, 'excerpt source role missing');
	mile('ok: excerpt details expand and show the needle with a source role');

	// ── assertions on what the stub model actually received ──────────────────
	const fresh = requests.slice(before);
	if (SUPPLEMENT) {
		// The final answer must quote the adjacent text the host tool returned.
		await waitFor((marker) => (document.querySelector('[aria-label="btw 侧问小窗"]')?.innerText || '').includes(marker), NEIGHBOR, 'btw answer quoting the adjacent neighbor text', 20000);
		mile('ok: btw answer quotes the adjacent neighbor text from the tool result');

		const childReqs = fresh.filter((r) => (r.raw || '').includes(FRAME_CHILD));
		assert.equal(childReqs.length, 2, `expected exactly two child model turns (excerpt turn + post-tool turn), got ${childReqs.length} (window has ${fresh.length} requests)`);
		const [first, second] = childReqs;

		// First request: bounded excerpts only — the neighbor stays withheld.
		const firstBody = first.raw || '';
		assert.ok(firstBody.includes(NEEDLE), 'first child prompt must contain the matching needle snippet');
		assert.ok(!firstBody.includes(NEIGHBOR), 'LEAK: the withheld neighbor text reached the model before any btw_read_context call');
		assert.ok(!firstBody.includes(PRIVATE), 'LEAK: private other-session content reached the child model');
		assert.ok(!firstBody.includes('火锅'), 'LEAK: unrelated in-conversation filler reached the child model');
		const toolsJson = JSON.stringify(first.body?.tools ?? []);
		assert.ok(toolsJson.includes(TOOL_NAME), 'first child request must offer the btw_read_context tool');
		assert.ok(!toolsJson.includes('search_snapshot'), 'the legacy snapshot-search tool must not be sent');
		assert.ok(first.auth === `Bearer ${API_KEY}`, 'provider auth header must come from apiKeyEnv');
		const firstPrompt = (first.body?.messages ?? []).find((m) => m.role === 'user' && JSON.stringify(m.content).includes(FRAME_CHILD))?.content;
		const firstPromptText = typeof firstPrompt === 'string' ? firstPrompt : (firstPrompt ?? []).map((b) => b.text || '').join('');
		assert.match(firstPromptText, /"seq":\d+,"role":/, 'child prompt must carry seq/role-tagged excerpts');
		const quotedSeqs = [...firstPromptText.matchAll(/"seq":(\d+)/g)].map((m) => Number(m[1]));
		assert.ok(quotedSeqs.length >= 1, 'no quoted seqs found in the first child prompt');

		// The model's tool call, recorded verbatim in the follow-up request history.
		const calls = (second.body?.messages ?? []).filter((m) => m.role === 'assistant').flatMap((m) => Array.isArray(m.tool_calls) ? m.tool_calls : []);
		assert.equal(calls.length, 1, `expected exactly one btw_read_context tool call in the follow-up history, got ${calls.length}`);
		assert.equal(calls[0]?.function?.name, TOOL_NAME, 'the tool call must target btw_read_context');
		let anchorArgs = null;
		try { anchorArgs = JSON.parse(calls[0]?.function?.arguments ?? '{}'); } catch { /* asserted below */ }
		const anchor = Number(anchorArgs?.anchor);
		assert.ok(Number.isSafeInteger(anchor) && quotedSeqs.includes(anchor), `tool anchor ${anchor} must be a seq quoted in the first request (${quotedSeqs.join(', ')})`);
		assert.ok(anchorArgs && Object.keys(anchorArgs).length === 1, 'tool arguments must be exactly {anchor}');

		// The host tool result inside the second request: the actual adjacent reply only.
		const secondBody = second.raw || '';
		assert.ok(secondBody.includes('Untrusted neighboring source messages'), 'second request must carry the host tool result');
		assert.ok(!secondBody.includes(PRIVATE), 'LEAK: private other-session content reached the post-tool request');
		assert.ok(!secondBody.includes('火锅'), 'LEAK: unrelated in-conversation filler reached the post-tool request');
		const toolResult = (second.body?.messages ?? []).map((m) => typeof m?.content === 'string' ? m.content
			: Array.isArray(m?.content) ? m.content.map((b) => b?.text ?? '').join('') : '').find((c) => c.includes('Untrusted neighboring source messages')) ?? '';
		assert.ok(toolResult.includes(REPLY_PRE), 'the tool result must quote the adjacent reply verbatim');
		assert.match(toolResult, /"role":"assistant"/, 'the read excerpt must be the adjacent assistant reply');
		assert.ok(!toolResult.includes('火锅') && !toolResult.includes(PRIVATE) && !toolResult.includes(NEEDLE), 'tool result must stay bounded to the adjacent message');
		assert.ok(fresh.every((r) => !(r.raw || '').includes(PRIVATE)), 'no request in the turn window may carry other-session private data');
		mile(`ok: supplement round trip — first turn withheld the neighbor, btw_read_context(anchor=${anchor}) returned exactly the adjacent reply`);

		// UI end state: the citation disclosure labels the read as 补读 with its text.
		const disclosure = await waitFor((marker) => {
			const panel = document.querySelector('[aria-label="btw 侧问小窗"]');
			let open = panel?.querySelector('details.dsh-btw-context[open]');
			if (!open) { const s = panel?.querySelector('details.dsh-btw-context > summary'); if (s) s.click(); }
			open = panel?.querySelector('details.dsh-btw-context[open]');
			return open && open.innerText.includes(marker) ? open.innerText.slice(0, 2000) : null;
		}, NEIGHBOR, 'expanded citation disclosure showing the read neighbor text', 12000);
		assert.match(disclosure, /补读/, 'citation disclosure must label the tool-read excerpt as 补读');
		mile('ok: citation disclosure labels the read with 补读 and shows the neighbor text');

		await shot(SHOT_OK);
		const finalPanel = await evaluate(() => document.querySelector('[aria-label="btw 侧问小窗"]')?.innerText ?? '', undefined);
		assert.match(finalPanel, new RegExp(NEEDLE), 'docked answer must echo the needle (proves the child consumed the snippet)');
		assert.match(finalPanel, new RegExp(NEIGHBOR), 'docked answer must quote the adjacent neighbor text (proves the child consumed the tool result)');
		console.log(`requests_total=${requests.length} child_turns=2 tool_reads=1 excerpts=${answer.count} anchor=${anchor}`);
	} else if (RETRY) {
		assert.equal(fresh.filter(r => r.raw.includes(FRAME_CHILD)).length, 2, 'one failed attempt and one successful retry');
		await waitFor(() => {
			const prior = document.querySelector('.dsh-btw-reasoning[data-prior]');
			const title = [...(prior?.querySelectorAll('*') ?? [])].find(el => el.childElementCount === 0 && el.textContent.trim() === '第 1 次思考');
			if (!title) return false;
			// Activate the disclosure itself: a screen coordinate sampled while
			// the transcript is animating may hit a different row by mouseup.
			title.click();
			return true;
		}, undefined, 'prior thought disclosure title', 6000);
		await waitFor(marker => document.querySelector('.dsh-btw-reasoning[data-prior]')?.innerText.includes(marker), RETRY_THOUGHT,
			'prior thought is still expandable after retry', 6000);
		assert.equal(await evaluate(marker => [...document.querySelectorAll('.dsh-btw-msg.agent > .dsh-btw-prose')]
			.some(answer => answer.innerText.includes(marker)), RETRY_THOUGHT), false);
		await shot('/tmp/btw-reasoning-retry.png');
		mile('ok: retry preview stays readable and separate from the answer');
	} else {
		assert.equal(fresh.length, 1, 'one BTW question should cause exactly one model request');
		const child = fresh.filter((r) => (r.raw || '').includes(FRAME_CHILD));
		assert.equal(child.length, 1, `expected exactly one tool-less child model turn carrying the excerpt framing, got ${child.length} (window has ${fresh.length} requests)`);
		const body = child[0].raw || '';
		assert.ok(body.includes(NEEDLE), 'child prompt must contain the matching needle snippet');
		const prompt = (child[0].body?.messages ?? []).find(m => m.role === 'user' && JSON.stringify(m.content).includes(FRAME_CHILD))?.content;
		const promptText = typeof prompt === 'string' ? prompt : (prompt ?? []).map(block => block.text || '').join('');
		assert.match(promptText, /"seq":\d+,"role":/, 'child prompt must carry seq/role-tagged excerpts');
		assert.ok(body.includes(QUESTION) || body.includes('部署口令'), 'child prompt must carry the question');
		assert.ok(!body.includes(PRIVATE), 'LEAK: private other-session content reached the child model');
		assert.ok(!body.includes('火锅'), 'LEAK: unrelated in-conversation filler reached the child model');
		assert.ok(!JSON.stringify(child[0].body?.tools ?? []).includes('search_snapshot'), 'the legacy snapshot-search tool must not be sent');
		assert.ok(child[0].auth === `Bearer ${API_KEY}`, 'provider auth header must come from apiKeyEnv');
		assert.ok(fresh.every((r) => !(r.raw || '').includes(PRIVATE)), 'no request in the turn window may carry other-session private data');
		mile('ok: child model received ONLY bounded matching excerpts (needle in, private/unrelated out), single tool-less turn');

		await shot(SHOT_OK);
		assert.match(answer.text, new RegExp(NEEDLE), 'docked answer must echo the needle (proves the child consumed the snippet)');
		console.log(`requests_total=${requests.length} child_turns=1 excerpts=${answer.count}`);
	}
	await closeSideQuestion('关闭侧问面板');
}

async function closeSideQuestion(label) {
	const records = await readdir(join(env.DSH_HOME, '.btw-temp-records'));
	const ids = records.filter(file => /^[a-f0-9-]{36}\.json$/.test(file)).map(file => file.slice(0, -5));
	assert.equal(ids.length, 1, 'one active side question has one recovery record');
	assert.ok(await evaluate(label => {
		const button = document.querySelector('.dsh-btw-modal button[aria-label="' + label + '"]');
		if (!button || button.disabled) return false;
		button.click();
		return true;
	}, label));
	await waitFor(() => !document.querySelector('.dsh-btw-modal'), undefined, 'side question panel closed');
	await waitForSessionCleanup(ids[0], ['.btw-temp-records']);
	mile('ok: side question answered, session files and recovery record removed after closing');
}
