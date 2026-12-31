import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { ChunkTable } from '$shared/storage/chunkTable';
import type { RoomSql } from '$shared/storage/roomSql';

export type FolderChange = { path: string; sha: string | null; size: number };
export type HistoryFile = { path: string; sha: string; size: number };
export type HistoryVersion = { commit: string; seq: number; at: number; message: string };
/** a file as the storage last had it */
export type SeenFile = { path: string; version: string; sha: string; size: number };

/** commits for a storage that keeps files only */
export class FolderHistory {
	private readonly blobs: ChunkTable;

	constructor(private readonly sql: RoomSql) {
		this.blobs = new ChunkTable(sql, 'history_blobs');
		sql.exec(
			'CREATE TABLE IF NOT EXISTS history_commits (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, at INTEGER NOT NULL, message TEXT NOT NULL)'
		);
		sql.exec(
			'CREATE TABLE IF NOT EXISTS history_changes (path TEXT NOT NULL, seq INTEGER NOT NULL, sha TEXT, size INTEGER NOT NULL, PRIMARY KEY (path, seq))'
		);
		// the room's side of a merge, shown in a file's versions only
		sql.exec('CREATE TABLE IF NOT EXISTS history_aside (seq INTEGER PRIMARY KEY)');
		sql.exec('CREATE INDEX IF NOT EXISTS history_changes_by_commit ON history_changes (seq)');
		// binaries, kept only until the storage has them
		sql.exec('CREATE TABLE IF NOT EXISTS history_waiting (sha TEXT PRIMARY KEY)');
		sql.exec(
			'CREATE TABLE IF NOT EXISTS folder_seen (path TEXT PRIMARY KEY, version TEXT NOT NULL, sha TEXT NOT NULL, size INTEGER NOT NULL)'
		);
	}

	atomic(work: () => void): void {
		this.sql.atomic(work);
	}

	seen(): Map<string, SeenFile> {
		return new Map(
			this.sql
				.exec<SeenFile>('SELECT path, version, sha, size FROM folder_seen')
				.toArray()
				.map((f) => [f.path, f])
		);
	}

	see(f: SeenFile): void {
		this.sql.exec('INSERT OR REPLACE INTO folder_seen (path, version, sha, size) VALUES (?, ?, ?, ?)', f.path, f.version, f.sha, f.size);
	}

	unsee(path: string): void {
		this.sql.exec('DELETE FROM folder_seen WHERE path = ?', path);
	}

	head(): string | null {
		return (
			this.sql
				.exec<{ id: string }>('SELECT id FROM history_commits WHERE seq NOT IN (SELECT seq FROM history_aside) ORDER BY seq DESC LIMIT 1')
				.toArray()[0]?.id ?? null
		);
	}

	commit(changes: FolderChange[], message: string): string {
		const id = randomBytes(20).toString('hex');
		this.sql.atomic(() => {
			this.sql.exec('INSERT INTO history_commits (id, at, message) VALUES (?, ?, ?)', id, Date.now(), message);
			const seq = this.seqOf(id)!;
			for (const c of changes)
				this.sql.exec('INSERT INTO history_changes (path, seq, sha, size) VALUES (?, ?, ?, ?)', c.path, seq, c.sha, c.size);
		});
		return id;
	}

	commitAside(changes: FolderChange[], message: string): string {
		let id = '';
		this.sql.atomic(() => {
			id = this.commit(changes, message);
			this.sql.exec('INSERT INTO history_aside (seq) VALUES (?)', this.seqOf(id));
		});
		return id;
	}

	seqOf(commit: string): number | null {
		return this.sql.exec<{ seq: number }>('SELECT seq FROM history_commits WHERE id = ?', commit).toArray()[0]?.seq ?? null;
	}

	files(seq: number): HistoryFile[] {
		return this.sql
			.exec<HistoryFile>(
				'SELECT c.path, c.sha, c.size FROM history_changes c JOIN (SELECT path, MAX(seq) AS seq FROM history_changes WHERE seq <= ? AND seq NOT IN (SELECT seq FROM history_aside) GROUP BY path) last ON last.path = c.path AND last.seq = c.seq WHERE c.sha IS NOT NULL',
				seq
			)
			.toArray();
	}

	fileAt(path: string, seq: number): HistoryFile | null {
		const row = this.sql
			.exec<{
				sha: string | null;
				size: number;
			}>(
				'SELECT sha, size FROM history_changes WHERE path = ? AND seq <= ? AND (seq = ? OR seq NOT IN (SELECT seq FROM history_aside)) ORDER BY seq DESC LIMIT 1',
				path,
				seq,
				seq
			)
			.toArray()[0];
		return row?.sha ? { path, sha: row.sha, size: row.size } : null;
	}

	versions(path: string, seq: number, limit: number): HistoryVersion[] {
		return this.sql
			.exec<HistoryVersion>(
				'SELECT h.id AS "commit", h.seq, h.at, h.message FROM history_changes c JOIN history_commits h ON h.seq = c.seq WHERE c.path = ? AND c.seq <= ? AND c.sha IS NOT NULL ORDER BY h.seq DESC LIMIT ?',
				path,
				seq,
				limit
			)
			.toArray();
	}

	removedIn(seq: number): string[] {
		return this.sql
			.exec<{ path: string }>('SELECT path FROM history_changes WHERE seq = ? AND sha IS NULL', seq)
			.toArray()
			.map((r) => r.path);
	}

	/** `waiting`: a binary the storage does not have yet */
	keep(sha: string, bytes: Uint8Array, waiting: boolean): void {
		this.sql.atomic(() => {
			this.blobs.put(sha, deflateRawSync(bytes));
			if (waiting) this.sql.exec('INSERT OR IGNORE INTO history_waiting (sha) VALUES (?)', sha);
		});
	}

	kept(sha: string): Uint8Array | null {
		const bytes = this.blobs.get(sha);
		return bytes && new Uint8Array(inflateRawSync(bytes));
	}

	dropWaiting(shas: string[]): void {
		this.sql.atomic(() => {
			for (const sha of shas) {
				if (!this.sql.exec('SELECT sha FROM history_waiting WHERE sha = ?', sha).toArray().length) continue;
				this.blobs.delete(sha);
				this.sql.exec('DELETE FROM history_waiting WHERE sha = ?', sha);
			}
		});
	}
}
