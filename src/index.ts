import { readFileSync, realpathSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
	getAgentDir,
	isEditToolResult,
	isToolCallEventType,
	isWriteToolResult,
	type ExtensionAPI,
	type ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { findAdded, formatFindings, type Finding } from './findings.js';
import { scan, type RunCommand } from './jscpd.js';
import { readMode, writeMode, type Mode } from './settings.js';

type Project = { root: string; cwd: string };

const commandArgs = ['on', 'settle', 'edit', 'off'];

function canonical(path: string): string {
	try {
		return join(realpathSync(dirname(path)), basename(path));
	} catch {
		return path;
	}
}

function toolPath(input: string, cwd: string): string {
	const path = input.replace(/^@/, '').replace(/^~(?=$|\/)/, homedir());
	return canonical(resolve(cwd, path));
}

function readCurrent(path: string): string | undefined {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return undefined;
	}
}

export default function dry(pi: ExtensionAPI) {
	const settingsFile = join(getAgentDir(), 'pi-dry.json');
	const run: RunCommand = (command, args, options) => pi.exec(command, args, options);
	let project: Project | undefined;
	let mode: Mode = 'settle';
	let originals = new Map<string, Promise<string | null>>();
	let reported = new Set<string>();
	let settleChecked = false;
	let warned = false;

	async function projectOf(cwd: string): Promise<Project> {
		const realCwd = await realpath(cwd);
		const git = await pi.exec('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 5000 });
		const root = git.code === 0 ? await realpath(git.stdout.trim()) : realCwd;
		return { root, cwd: realCwd };
	}

	function showStatus(ctx: ExtensionContext) {
		ctx.ui.setStatus('pi-dry', mode === 'off' ? undefined : `dry: ${mode}`);
	}

	async function unreported(root: string, signal: AbortSignal | undefined): Promise<Finding[]> {
		const snapshot = new Map<string, string | null>();
		for (const [path, original] of originals) snapshot.set(path, await original);
		const clones = await scan(run, root, signal);
		return findAdded(clones, snapshot, readCurrent).filter((f) => !reported.has(f.key));
	}

	async function check(
		ctx: ExtensionContext,
		pick: (f: Finding) => boolean = () => true,
	): Promise<string | undefined> {
		if (!project) return;
		try {
			const findings = (await unreported(project.root, ctx.signal)).filter(pick);
			if (!findings.length) return;
			for (const f of findings) reported.add(f.key);
			return formatFindings(findings, project.root);
		} catch (error) {
			if (!warned) {
				warned = true;
				const message = error instanceof Error ? error.message : String(error);
				ctx.ui.notify(`pi-dry: check skipped. ${message}`, 'warning');
			}
		}
	}

	pi.on('session_start', async (_event, ctx) => {
		project = await projectOf(ctx.cwd);
		mode = await readMode(settingsFile, project.root);
		showStatus(ctx);
	});

	pi.on('tool_call', async (event) => {
		if (mode === 'off' || !project) return;
		if (!isToolCallEventType('edit', event) && !isToolCallEventType('write', event)) return;
		const path = toolPath(event.input.path, project.cwd);
		const original = originals.get(path) ?? readFile(path, 'utf8').catch(() => null);
		originals.set(path, original);
		// Parallel calls on one file must not run before its original content is read.
		await original;
	});

	pi.on('tool_result', async (event, ctx) => {
		if (mode !== 'edit' || !project || event.isError) return;
		if (!isEditToolResult(event) && !isWriteToolResult(event)) return;
		const path = toolPath(String(event.input.path), project.cwd);
		const text = await check(
			ctx,
			(f) => f.added.path === path || (f.bothAdded && f.existing.path === path),
		);
		if (!text) return;
		return { content: [...event.content, { type: 'text', text }] };
	});

	pi.on('agent_before_settle', async (event, ctx) => {
		if (mode !== 'settle' || settleChecked || !originals.size || event.outcome !== 'completed') {
			return;
		}
		settleChecked = true;
		const text = await check(ctx);
		if (!text) return;
		return {
			entries: [
				...event.entries,
				{ type: 'custom_message', customType: 'pi-dry', content: text, display: true },
			],
			continue: true,
		};
	});

	pi.on('agent_settled', async () => {
		originals = new Map();
		reported = new Set();
		settleChecked = false;
	});

	pi.registerCommand('dry', {
		description:
			"Duplicate check: '/dry on' or '/dry settle' checks once the agent is done, '/dry edit' after every edit, '/dry off'. Bare '/dry' shows the status",
		getArgumentCompletions: (prefix) =>
			commandArgs.filter((a) => a.startsWith(prefix)).map((a) => ({ value: a, label: a })),
		handler: async (args, ctx) => {
			project ??= await projectOf(ctx.cwd);
			const root = project.root;
			const status = () => `pi-dry: ${mode === 'off' ? 'off' : `${mode} mode`} for ${root}`;
			const arg = args.trim().toLowerCase();
			if (!arg) {
				ctx.ui.notify(status(), 'info');
				return;
			}
			if (!commandArgs.includes(arg)) {
				ctx.ui.notify(
					`pi-dry: unknown argument '${arg}'. Use ${commandArgs.join(', ')}`,
					'warning',
				);
				return;
			}
			mode = arg === 'off' ? 'off' : arg === 'edit' ? 'edit' : 'settle';
			await writeMode(settingsFile, root, mode);
			showStatus(ctx);
			ctx.ui.notify(status(), 'info');
		},
	});
}
