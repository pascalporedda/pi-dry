import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseReport, type Clone } from './findings.js';

export type RunCommand = (
	command: string,
	args: string[],
	options: { cwd: string; timeout: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr: string; code: number; killed: boolean }>;

type PlatformMap = {
	getPlatformKey: () => string | undefined;
	PLATFORM_MAP: Record<string, { packageName: string }>;
};

const scanTimeoutMs = 30_000;

/** Path of the native jscpd binary, without the Node launcher of the `jscpd` package. */
export function jscpdBinary(): string {
	const require = createRequire(import.meta.url);
	const jscpdDir = dirname(require.resolve('jscpd/package.json'));
	const { getPlatformKey, PLATFORM_MAP } = require('jscpd/platform-map.js') as PlatformMap;
	const entry = PLATFORM_MAP[getPlatformKey() ?? ''];
	if (!entry)
		throw new Error(`jscpd has no prebuilt binary for ${process.platform}-${process.arch}`);
	const pkg = require.resolve(`${entry.packageName}/package.json`, { paths: [jscpdDir] });
	return join(dirname(pkg), 'bin', process.platform === 'win32' ? 'jscpd.exe' : 'jscpd');
}

/** Scans `root` with the options of its `.jscpd.json`, plus function similarity and one-line clones. */
export async function scan(run: RunCommand, root: string, signal?: AbortSignal): Promise<Clone[]> {
	const output = await mkdtemp(join(tmpdir(), 'pi-dry-'));
	try {
		const result = await run(
			jscpdBinary(),
			[
				root,
				'--similarity',
				'--min-lines',
				'1',
				'--absolute',
				'--silent',
				'--no-colors',
				'--reporters',
				'json',
				'--report-name',
				'jscpd-report',
				'--output',
				output,
			],
			{ cwd: root, timeout: scanTimeoutMs, signal },
		);
		const report = await readFile(join(output, 'jscpd-report.json'), 'utf8').catch(() => {
			const reason = result.killed ? 'timed out' : result.stderr.trim() || `exit ${result.code}`;
			throw new Error(`jscpd failed: ${reason}`);
		});
		return parseReport(report);
	} finally {
		await rm(output, { recursive: true, force: true });
	}
}
