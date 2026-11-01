import { describe, expect, it } from 'vite-plus/test';
import { findAdded, formatFindings, parseReport, type Clone } from '../src/findings.js';

const isRecord = `export function isRecord (value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
`;

const copy = `function isPlainObj (input) {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
}
`;

function clone(first: string, second: string, over: Partial<Clone> = {}): Clone {
	return {
		format: 'javascript',
		kind: 'similar',
		similarity: 1,
		first: { path: first, start: 1, end: 3 },
		second: { path: second, start: 1, end: 3 },
		...over,
	};
}

function reader(files: Record<string, string>) {
	return (path: string) => files[path];
}

describe('parseReport', () => {
	it('keeps code clones and drops markup and data formats', () => {
		const side = (name: string) => ({ name, start: 1, end: 3 });
		const report = JSON.stringify({
			duplicates: [
				{ format: 'javascript', firstFile: side('/a.js'), secondFile: side('/b.js') },
				{ format: 'markdown', firstFile: side('/a.md'), secondFile: side('/b.md') },
				{
					format: 'typescript',
					kind: 'similar',
					similarity: 0.85,
					firstFile: side('/a.ts'),
					secondFile: side('/b.ts'),
				},
			],
		});
		expect(parseReport(report)).toEqual([
			clone('/a.js', '/b.js', { kind: 'exact' }),
			clone('/a.ts', '/b.ts', { format: 'typescript', similarity: 0.85 }),
		]);
	});
});

describe('findAdded', () => {
	const files = { '/r/utils.js': isRecord, '/r/parse.js': copy };

	it('reports a copy in a file the agent created', () => {
		const originals = new Map([['/r/parse.js', null]]);
		const [finding, ...rest] = findAdded(
			[clone('/r/utils.js', '/r/parse.js')],
			originals,
			reader(files),
		);
		expect(rest).toEqual([]);
		expect(finding).toMatchObject({
			added: { path: '/r/parse.js' },
			existing: { path: '/r/utils.js' },
			bothAdded: false,
			existingLine: 'export function isRecord (value) {',
		});
	});

	it('ignores clones in files the agent did not touch', () => {
		expect(findAdded([clone('/r/utils.js', '/r/parse.js')], new Map(), reader(files))).toEqual([]);
	});

	it('ignores a duplicate that was already in a touched file before the run', () => {
		const originals = new Map([['/r/parse.js', `// header\n\n${copy}`]]);
		expect(findAdded([clone('/r/utils.js', '/r/parse.js')], originals, reader(files))).toEqual([]);
	});

	it('marks a pair where both sides are new', () => {
		const originals = new Map<string, string | null>([
			['/r/utils.js', null],
			['/r/parse.js', null],
		]);
		const findings = findAdded([clone('/r/utils.js', '/r/parse.js')], originals, reader(files));
		expect(findings.map((f) => f.bothAdded)).toEqual([true]);
	});

	it('reports one finding when jscpd lists the same copy twice', () => {
		const originals = new Map([['/r/parse.js', null]]);
		const clones = [clone('/r/utils.js', '/r/parse.js'), clone('/r/parse.js', '/r/utils.js')];
		expect(findAdded(clones, originals, reader(files))).toHaveLength(1);
	});
});

describe('formatFindings', () => {
	it('lists locations relative to the project root', () => {
		const originals = new Map([['/r/src/parse.js', null]]);
		const findings = findAdded(
			[clone('/r/src/utils.js', '/r/src/parse.js')],
			originals,
			reader({ '/r/src/utils.js': isRecord, '/r/src/parse.js': copy }),
		);
		expect(formatFindings(findings, '/r')).toBe(
			[
				'pi-dry: 1 duplicate in code added during this run:',
				'- src/parse.js:1-3 duplicates src/utils.js:1-3 `export function isRecord (value) {` (same structure)',
				'Reuse the existing code and remove the copy. Keep a duplicate only on purpose, and say why.',
			].join('\n'),
		);
	});
});
