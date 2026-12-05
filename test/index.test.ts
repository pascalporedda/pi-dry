import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import dry from '../src/index.js';

const isRecord = `export function isRecord (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
`;

const copy = `export function isPlainObj (input) {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}
`;

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;
type Command = { handler: (args: string, ctx: ExtensionContext) => Promise<void> };

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'pi-dry-test-'));
	await mkdir(join(dir, 'src'));
	await writeFile(join(dir, 'src/utils.js'), isRecord);
	vi.stubEnv('PI_CODING_AGENT_DIR', join(dir, 'agent'));
});

afterEach(() => {
	vi.unstubAllEnvs();
});

function exec(command: string, args: string[], options?: { cwd?: string; timeout?: number }) {
	return new Promise<{ stdout: string; stderr: string; code: number; killed: boolean }>((done) => {
		execFile(command, args, options ?? {}, (error, stdout, stderr) => {
			const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
			done({ stdout, stderr, code, killed: Boolean(error?.killed) });
		});
	});
}

function setup() {
	const handlers = new Map<string, Handler>();
	const commands = new Map<string, Command>();
	const api = {
		exec,
		on: (event: string, handler: Handler) => handlers.set(event, handler),
		registerCommand: (name: string, command: Command) => commands.set(name, command),
	};
	// Only the API and context members this extension uses exist in these test doubles.
	dry(api as unknown as ExtensionAPI);
	const ctx = {
		cwd: dir,
		signal: undefined,
		ui: { notify: vi.fn(), setStatus: vi.fn() },
	} as unknown as ExtensionContext & {
		ui: { notify: ReturnType<typeof vi.fn>; setStatus: ReturnType<typeof vi.fn> };
	};
	const fire = (event: string, payload: object = {}) => {
		const handler = handlers.get(event);
		if (!handler) throw new Error(`No ${event} handler`);
		return handler({ type: event, ...payload }, ctx);
	};
	const command = (args: string) => commands.get('dry')?.handler(args, ctx);
	return { ctx, fire, command };
}

async function agentWrites(fire: ReturnType<typeof setup>['fire'], path: string, content: string) {
	const input = { path, content };
	await fire('tool_call', { toolName: 'write', toolCallId: path, input });
	await writeFile(join(dir, path), content);
	return fire('tool_result', {
		toolName: 'write',
		toolCallId: path,
		input,
		content: [{ type: 'text', text: `Wrote ${path}` }],
		isError: false,
		details: undefined,
	});
}

const settle = {
	entries: [],
	continue: false,
	context: { canContinue: true },
	outcome: 'completed',
};

describe('settle mode', () => {
	it('defaults to checking once when the run added a duplicate', async () => {
		const { fire } = setup();
		await fire('session_start');

		expect(await agentWrites(fire, 'src/parse.js', copy)).toBeUndefined();
		const result = (await fire('agent_before_settle', settle)) as {
			entries: { content: string }[];
			continue: boolean;
		};
		expect(result.continue).toBe(true);
		expect(result.entries[0]?.content).toContain('- src/parse.js:1-3 duplicates src/utils.js:1-3');

		expect(await fire('agent_before_settle', settle)).toBeUndefined();
	});

	it.each([1, 2])('reports an extra exact copy with %i existing copies', async (count) => {
		const original = Array.from({ length: count }, () => isRecord).join('\n');
		await writeFile(join(dir, 'src/utils.js'), original);
		const { fire, command } = setup();
		await fire('session_start');
		await command('on');
		await agentWrites(fire, 'src/utils.js', `${isRecord}\n${original}`);

		const result = (await fire('agent_before_settle', settle)) as {
			entries: { content: string }[];
			continue: boolean;
		};
		expect(result.continue).toBe(true);
		expect(result.entries[0]?.content).toContain(
			`- src/utils.js:5-${count * 4 + 3} duplicates src/utils.js:1-${count * 4 - 1}`,
		);
	});

	it('stays quiet when the run added no duplicate', async () => {
		const { fire, command } = setup();
		await fire('session_start');
		await command('on');
		await agentWrites(fire, 'src/sum.js', 'export const sum = (a, b) => a + b\n');
		expect(await fire('agent_before_settle', settle)).toBeUndefined();
	});
});

describe('edit mode', () => {
	it('appends a duplicate to the result of the edit that added it, once', async () => {
		const { fire, command } = setup();
		await fire('session_start');
		await command('edit');

		const result = (await agentWrites(fire, 'src/parse.js', copy)) as {
			content: { text: string }[];
		};
		expect(result.content.map((c) => c.text)).toEqual([
			'Wrote src/parse.js',
			expect.stringContaining('- src/parse.js:1-3 duplicates src/utils.js:1-3'),
		]);
		expect(await agentWrites(fire, 'src/parse.js', copy)).toBeUndefined();
	});
});

describe('/dry', () => {
	it('defaults to settle for a project not listed in existing settings', async () => {
		await mkdir(join(dir, 'agent'));
		await writeFile(
			join(dir, 'agent/pi-dry.json'),
			JSON.stringify({ projects: { '/another-project': 'off' } }),
		);
		const { fire, command, ctx } = setup();
		await fire('session_start');
		expect(ctx.ui.setStatus).toHaveBeenLastCalledWith('pi-dry', 'dry: settle');
		await command('');
		expect(ctx.ui.notify).toHaveBeenLastCalledWith(
			`pi-dry: settle mode for ${await realpath(dir)}`,
			'info',
		);
	});

	it('persists off across sessions and stops checking the project', async () => {
		const first = setup();
		await first.fire('session_start');
		await first.command('off');
		const root = await realpath(dir);
		const settings = JSON.parse(await readFile(join(dir, 'agent/pi-dry.json'), 'utf8'));
		expect(settings).toEqual({ projects: { [root]: 'off' } });

		const second = setup();
		await second.fire('session_start');
		expect(second.ctx.ui.setStatus).toHaveBeenLastCalledWith('pi-dry', undefined);
		await second.command('');
		expect(second.ctx.ui.notify).toHaveBeenLastCalledWith(`pi-dry: off for ${root}`, 'info');
		expect(await agentWrites(second.fire, 'src/parse.js', copy)).toBeUndefined();
		expect(await second.fire('agent_before_settle', settle)).toBeUndefined();
	});

	it.each(['on', 'settle', 'edit'])('re-enables and remembers %s mode after off', async (arg) => {
		const first = setup();
		await first.fire('session_start');
		await first.command('off');
		await first.command(arg);

		const mode = arg === 'edit' ? 'edit' : 'settle';
		const root = await realpath(dir);
		const settings = JSON.parse(await readFile(join(dir, 'agent/pi-dry.json'), 'utf8'));
		expect(settings).toEqual({ projects: { [root]: mode } });

		const second = setup();
		await second.fire('session_start');
		expect(second.ctx.ui.setStatus).toHaveBeenLastCalledWith('pi-dry', `dry: ${mode}`);
		await second.command('');
		expect(second.ctx.ui.notify).toHaveBeenLastCalledWith(
			`pi-dry: ${mode} mode for ${root}`,
			'info',
		);
		const editResult = await agentWrites(second.fire, 'src/parse.js', copy);
		if (mode === 'edit') {
			expect(editResult).toEqual({ content: expect.any(Array) });
		} else {
			expect(editResult).toBeUndefined();
			expect(await second.fire('agent_before_settle', settle)).toMatchObject({ continue: true });
		}
	});
});
