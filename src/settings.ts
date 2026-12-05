import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type Mode = 'settle' | 'edit' | 'off';

type Settings = { projects: Record<string, Mode> };

async function load(file: string): Promise<Settings> {
	try {
		return JSON.parse(await readFile(file, 'utf8')) as Settings;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { projects: {} };
		throw error;
	}
}

export async function readMode(file: string, root: string): Promise<Mode> {
	return (await load(file)).projects[root] ?? 'settle';
}

export async function writeMode(file: string, root: string, mode: Mode): Promise<void> {
	const settings = await load(file);
	settings.projects[root] = mode;
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, `${JSON.stringify(settings, null, '\t')}\n`);
}
