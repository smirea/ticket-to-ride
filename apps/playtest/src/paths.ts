import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const PLAYTEST_ROOT = resolve(import.meta.dir, '..');
export const REPO_ROOT = resolve(PLAYTEST_ROOT, '../..');
export const RUNS_ROOT = join(PLAYTEST_ROOT, 'runs');
export const ACTIVE_RUN_FILE = join(PLAYTEST_ROOT, '.active-run.json');

export interface ActiveRun {
	pid: number;
	port: number;
	url: string;
	run: string;
	runDir: string;
	mapId: string;
	seed: string;
	startedAt: string;
}

export function runDirOf(run: string): string {
	if (!/^[\w.-]+$/.test(run)) throw new Error(`Run names may only use letters, digits, '.', '_' and '-': '${run}'.`);
	return join(RUNS_ROOT, run);
}

export function readActiveRun(): ActiveRun | undefined {
	if (!existsSync(ACTIVE_RUN_FILE)) return undefined;
	return JSON.parse(readFileSync(ACTIVE_RUN_FILE, 'utf8')) as ActiveRun;
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
