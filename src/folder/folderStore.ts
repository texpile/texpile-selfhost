import { MAX_BINARY_BYTES, MAX_SHARED_TEXT_BYTES, decodeIfText } from '$lib/collab/sharedFiles';
import { gitBlobHash } from '$lib/overleaf/mirror/gitBlobHash';
import { StoreMissing, type ProjectStore, type StoredChange, type StoredFile, type StoredVersion } from '$shared/repo/projectStore';
import { renamesIn, type NamedFile } from '$shared/repo/repoRenames';
import type { RoomSql } from '$shared/storage/roomSql';
import type { FolderStorage, StoredEntry } from '../../template/storage.ts';
import { FolderHistory, type FolderChange, type SeenFile } from './folderHistory';

const FILE_MODE = '100644';
const VERSIONS = 100;
const MAX_RENAMES = 5;
// a program that saves by replacing its file leaves it missing for a moment
const LOOK_AGAIN_MS = 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function textOf(bytes: Uint8Array): string | null {
	return bytes.byteLength <= MAX_SHARED_TEXT_BYTES ? decodeIfText(bytes) : null;
}

export class FolderStore implements ProjectStore {
	private readonly history: FolderHistory;
	// looking and writing both move what was last seen, so one runs after the other
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		sql: RoomSql,
		private readonly folder: FolderStorage,
		private readonly lookAgainMs = LOOK_AGAIN_MS
	) {
		this.history = new FolderHistory(sql);
	}

	private serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private async listed(): Promise<Map<string, StoredEntry>> {
		return new Map((await this.folder.list()).filter((f) => f.size <= MAX_BINARY_BYTES).map((f) => [f.path, f]));
	}

	private async look(): Promise<string> {
		const seen = this.history.seen();
		let now = await this.listed();
		if ([...seen.keys()].some((path) => !now.has(path))) {
			await sleep(this.lookAgainMs);
			now = await this.listed();
		}
		// more likely an unplugged disk than an emptied project
		if (seen.size && !now.size) throw new Error('the storage lists no files');
		const changes: FolderChange[] = [];
		for (const f of now.values()) {
			const was = seen.get(f.path);
			if (was?.version === f.version) continue;
			const bytes = await this.folder.read(f.path);
			const sha = await gitBlobHash(bytes);
			const found = { path: f.path, version: f.version, sha, size: bytes.byteLength };
			seen.set(f.path, found);
			// touched, with the same content
			if (sha === was?.sha) this.history.see(found);
			else {
				if (textOf(bytes) !== null) this.history.keep(sha, bytes, false);
				changes.push({ path: f.path, sha, size: bytes.byteLength });
			}
		}
		const gone = [...seen.keys()].filter((path) => !now.has(path));
		for (const path of gone) changes.push({ path, sha: null, size: 0 });
		const head = this.history.head();
		if (!changes.length && head) return head;
		let next = '';
		this.history.atomic(() => {
			next = this.history.commit(changes, head ? 'Changed outside Texpile' : 'Uploaded');
			for (const c of changes) if (c.sha !== null) this.history.see(seen.get(c.path)!);
			for (const path of gone) this.history.unsee(path);
		});
		return next;
	}

	head(): Promise<string> {
		return this.serial(() => this.look());
	}

	private seqOf(commit: string): number {
		const seq = this.history.seqOf(commit);
		if (seq === null) throw new StoreMissing(`no commit ${commit}`);
		return seq;
	}

	async files(commit: string): Promise<StoredFile[]> {
		return this.history.files(this.seqOf(commit)).map((f) => ({ ...f, mode: FILE_MODE }));
	}

	async readBlob(sha: string): Promise<Uint8Array> {
		const kept = this.history.kept(sha);
		if (kept) return kept;
		for (const f of this.history.seen().values()) {
			if (f.sha !== sha) continue;
			const bytes = new Uint8Array(await this.folder.read(f.path));
			if ((await gitBlobHash(bytes)) === sha) return bytes;
		}
		throw new StoreMissing(`no file ${sha}`);
	}

	async readFiles(_commit: string, files: StoredFile[], take: (file: StoredFile, bytes: Uint8Array) => Promise<void>): Promise<void> {
		for (const f of files) await take(f, await this.readBlob(f.sha));
	}

	private named(path: string, seq: number): NamedFile[] {
		const f = this.history.fileAt(path, seq);
		const bytes = f && this.history.kept(f.sha);
		return f ? [{ path, sha: f.sha, text: bytes ? textOf(bytes) : null }] : [];
	}

	async versions(path: string): Promise<StoredVersion[]> {
		const out: StoredVersion[] = [];
		let seq = this.seqOf(this.history.head() ?? '');
		for (let renames = 0; renames <= MAX_RENAMES; renames++) {
			const found = this.history.versions(path, seq, VERSIONS - out.length);
			for (const v of found) out.push({ commit: v.commit, path, at: v.at, message: v.message, author: null });
			const first = found.at(-1);
			if (!first || out.length >= VERSIONS) break;
			const removed = this.history.removedIn(first.seq).flatMap((p) => this.named(p, first.seq - 1));
			const before = renamesIn(this.named(path, first.seq), removed).get(path);
			if (!before) break;
			[path, seq] = [before, first.seq - 1];
		}
		return out;
	}

	async fileAt(commit: string, path: string): Promise<Uint8Array | null> {
		const f = this.history.fileAt(path, this.seqOf(commit));
		return f && this.readBlob(f.sha);
	}

	async writeBlob(bytes: Uint8Array): Promise<string> {
		const sha = await gitBlobHash(bytes);
		this.history.keep(sha, bytes, textOf(bytes) === null);
		return sha;
	}

	// a moved binary is read before its old place is written over; one that is gone must not hold up the rest
	private async withBytes(changes: StoredChange[]): Promise<StoredChange[]> {
		const out: StoredChange[] = [];
		for (const c of changes) {
			try {
				if (c.sha && !this.history.kept(c.sha)) this.history.keep(c.sha, await this.readBlob(c.sha), true);
				out.push(c);
			} catch (e) {
				if (!(e instanceof StoreMissing)) throw e;
				console.log('left out of a save, as its bytes are gone', c.path);
			}
		}
		return out;
	}

	async commitAside(base: string, changes: StoredChange[], message: string): Promise<string | null> {
		if (this.history.seqOf(base) === null) return null;
		const texts = changes.filter((c) => c.sha !== null && this.history.kept(c.sha));
		return this.history.commitAside(
			texts.map((c) => ({ path: c.path, sha: c.sha, size: this.history.kept(c.sha!)!.byteLength })),
			message
		);
	}

	/** a file changed outside stops the save halfway; the next try knows the written half as its own */
	commit(base: string, asked: StoredChange[], message: string): Promise<string | null> {
		return this.serial(async () => {
			if ((await this.look()) !== base) return null;
			const changes = await this.withBytes(asked);
			const seen = this.history.seen();
			const written: SeenFile[] = [];
			const removed: string[] = [];
			for (const c of changes) {
				if (c.sha === null) continue;
				const bytes = this.history.kept(c.sha)!;
				const version = await this.folder.write(c.path, bytes, seen.get(c.path)?.version ?? null);
				if (version === null) throw new Error(`${c.path} changed during the save`);
				written.push({ path: c.path, version, sha: c.sha, size: bytes.byteLength });
			}
			for (const c of changes) {
				if (c.sha !== null) continue;
				const was = seen.get(c.path);
				if (was && !(await this.folder.remove(c.path, was.version))) throw new Error(`${c.path} changed during the save`);
				removed.push(c.path);
			}
			let next = '';
			this.history.atomic(() => {
				next = this.history.commit([...written, ...removed.map((path) => ({ path, sha: null, size: 0 }))], message);
				for (const f of written) this.history.see(f);
				for (const path of removed) this.history.unsee(path);
				this.history.dropWaiting(written.map((f) => f.sha));
			});
			return next;
		});
	}
}
