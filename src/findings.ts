import { relative } from 'node:path';

export type Side = { path: string; start: number; end: number };

export type Clone = {
	format: string;
	kind: string;
	similarity: number;
	first: Side;
	second: Side;
};

export type Finding = {
	key: string;
	added: Side;
	existing: Side;
	bothAdded: boolean;
	label: string;
	existingLine: string;
};

/** Original content of each file the agent touched in this run. `null`: the file did not exist. */
export type Originals = ReadonlyMap<string, string | null>;

type ReportFile = { name: string; start: number; end: number };

type Report = {
	duplicates: {
		format: string;
		kind?: string;
		similarity?: number;
		firstFile: ReportFile;
		secondFile: ReportFile;
	}[];
};

const codeFormats = new Set([
	'c',
	'clojure',
	'cpp',
	'csharp',
	'dart',
	'elixir',
	'go',
	'java',
	'javascript',
	'jsx',
	'kotlin',
	'php',
	'python',
	'ruby',
	'rust',
	'scala',
	'swift',
	'tsx',
	'typescript',
]);

const maxListed = 10;

/** Reads a jscpd 5 JSON report, run with `--absolute`. Keeps clones in programming languages only. */
export function parseReport(text: string): Clone[] {
	const report = JSON.parse(text) as Report;
	return report.duplicates
		.filter((d) => codeFormats.has(d.format))
		.map((d) => ({
			format: d.format,
			kind: d.kind ?? 'exact',
			similarity: d.similarity ?? 1,
			first: { path: d.firstFile.name, start: d.firstFile.start, end: d.firstFile.end },
			second: { path: d.secondFile.name, start: d.secondFile.start, end: d.secondFile.end },
		}));
}

function normalize(lines: string[]): string {
	return lines
		.map((line) => line.trim())
		.filter(Boolean)
		.join('\n');
}

function sliceLines(content: string, side: Side): string[] {
	return content.split('\n').slice(side.start - 1, side.end);
}

function countOccurrences(content: string, code: string): number {
	let count = 0;
	let offset = content.indexOf(code);
	while (offset !== -1) {
		count++;
		// jscpd can report overlapping blocks, such as two copies within three.
		offset = content.indexOf(code, offset + 1);
	}
	return count;
}

function isAdded(side: Side, originals: Originals, read: (path: string) => string | undefined) {
	const original = originals.get(side.path);
	if (original === undefined) return false;
	if (original === null) return true;
	const current = read(side.path);
	if (current === undefined) return false;
	const code = normalize(sliceLines(current, side));
	if (!code) return false;
	const originalCount = countOccurrences(normalize(original.split('\n')), code);
	// Reserve the first N occurrences for the original copies, even if they moved.
	const throughSide = normalize(current.split('\n').slice(0, side.end));
	return countOccurrences(throughSide, code) > originalCount;
}

function label(clone: Clone): string {
	if (clone.kind === 'exact') return 'exact copy';
	if (clone.similarity >= 1) return 'same structure';
	return `${Math.round(clone.similarity * 100)}% similar`;
}

/**
 * Returns the clones with at least one side the agent added in this run: a side in a touched file
 * whose occurrence exceeds the number of copies in that file before the run.
 */
export function findAdded(
	clones: Clone[],
	originals: Originals,
	read: (path: string) => string | undefined,
): Finding[] {
	const findings = new Map<string, Finding>();
	for (const clone of clones) {
		const firstAdded = isAdded(clone.first, originals, read);
		const secondAdded = isAdded(clone.second, originals, read);
		if (!firstAdded && !secondAdded) continue;
		const [added, existing] = firstAdded
			? [clone.first, clone.second]
			: [clone.second, clone.first];
		const addedCode = normalize(sliceLines(read(added.path) ?? '', added));
		const existingLines = sliceLines(read(existing.path) ?? '', existing);
		const key = `${added.path}\n${existing.path}\n${addedCode}`;
		if (findings.has(key)) continue;
		findings.set(key, {
			key,
			added,
			existing,
			bothAdded: firstAdded && secondAdded,
			label: label(clone),
			existingLine: existingLines.find((line) => line.trim())?.trim() ?? '',
		});
	}
	return [...findings.values()];
}

function location(side: Side, root: string): string {
	return `${relative(root, side.path)}:${side.start}-${side.end}`;
}

function truncate(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatFindings(findings: Finding[], root: string): string {
	const lines = findings.slice(0, maxListed).map((f) => {
		if (f.bothAdded) {
			return `- ${location(f.added, root)} and ${location(f.existing, root)} are both new and duplicate each other (${f.label})`;
		}
		const hint = f.existingLine ? ` \`${truncate(f.existingLine, 80)}\`` : '';
		return `- ${location(f.added, root)} duplicates ${location(f.existing, root)}${hint} (${f.label})`;
	});
	if (findings.length > maxListed) lines.push(`- … and ${findings.length - maxListed} more`);
	const count = findings.length === 1 ? '1 duplicate' : `${findings.length} duplicates`;
	return [
		`pi-dry: ${count} in code added during this run:`,
		...lines,
		'Reuse the existing code and remove the copy. Keep a duplicate only on purpose, and say why.',
	].join('\n');
}
