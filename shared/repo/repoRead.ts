import { MAX_BINARY_BYTES, MAX_SHARED_TEXT_BYTES, decodeIfText, isGeneratedArtifact } from '$lib/collab/sharedFiles';
import type { BaseFile } from '../storage/baseTable';
import { isRoomPath } from '../room/roomFiles';
import { StoreTooLarge, type ProjectStore, type StoredFile } from './projectStore';
import { COMMENTS_FILE, CONFIG_FILE, SNIPPETS_FILE, lfHash, lineEnding, toLf } from './repoText';

export type RepoFile = { row: BaseFile; size: number; text: string | null };

// the first sync sends all of it in one frame, which holds 16 MB
const MAX_TEXT_BYTES = 12 * 1024 * 1024;
const EXTRAS = new Set([CONFIG_FILE, SNIPPETS_FILE, COMMENTS_FILE]);

export function keptFiles(files: StoredFile[]): StoredFile[] {
	return files.filter((f) => isRoomPath(f.path) || f.path === COMMENTS_FILE);
}

export function extraFiles(files: StoredFile[]): StoredFile[] {
	return files.filter((f) => EXTRAS.has(f.path) && f.path !== COMMENTS_FILE);
}

function mayBeText(f: StoredFile): boolean {
	return EXTRAS.has(f.path) || (!isGeneratedArtifact(f.path) && f.size <= MAX_SHARED_TEXT_BYTES);
}

/** leaves out a big binary */
export async function readRepoFiles(store: ProjectStore, commit: string, files: StoredFile[]): Promise<Map<string, RepoFile>> {
	const out = new Map<string, RepoFile>();
	let textBytes = 0;
	const binary = (f: StoredFile) => {
		if (f.size <= MAX_BINARY_BYTES)
			out.set(f.path, { row: { path: f.path, sha: f.sha, mode: f.mode, lf: null, eol: null }, size: f.size, text: null });
	};
	for (const f of files) if (!mayBeText(f)) binary(f);
	await store.readFiles(commit, files.filter(mayBeText), async (f, bytes) => {
		const raw = decodeIfText(bytes);
		if (raw === null) return binary(f);
		if ((textBytes += bytes.length) > MAX_TEXT_BYTES) throw new StoreTooLarge('repo-too-large');
		const text = toLf(raw);
		out.set(f.path, {
			row: { path: f.path, sha: f.sha, mode: f.mode, lf: await lfHash(text), eol: lineEnding(raw) },
			size: f.size,
			text
		});
	});
	return out;
}

export function mainOf(config: string | null | undefined): string | null {
	try {
		const main = config ? (JSON.parse(config) as { main?: unknown }).main : null;
		return typeof main === 'string' && isRoomPath(main) ? main : null;
	} catch {
		return null;
	}
}

/** '' for none */
export function commandsOf(config: string | null | undefined): string {
	try {
		const { latex, typst } = JSON.parse(config ?? '{}') as Record<'latex' | 'typst', { command?: unknown } | undefined>;
		const commands = Object.entries({ latex: latex?.command, typst: typst?.command }).filter(([, c]) => typeof c === 'string' && c.trim());
		return commands.length ? JSON.stringify(Object.fromEntries(commands)) : '';
	} catch {
		return '';
	}
}
