import type { RoomSql } from './roomSql';

/** `lf` is the hash of a text's LF form */
export type BaseFile = { path: string; sha: string; mode: string; lf: string | null; eol: '\r\n' | '\n' | null };

/** the commit the room's doc started from */
export class BaseTable {
	constructor(private readonly sql: RoomSql) {
		sql.exec('CREATE TABLE IF NOT EXISTS base_files (path TEXT PRIMARY KEY, sha TEXT NOT NULL, mode TEXT NOT NULL, lf TEXT, eol TEXT)');
		sql.exec('CREATE TABLE IF NOT EXISTS base_commit (id INTEGER PRIMARY KEY CHECK (id = 0), sha TEXT NOT NULL)');
		sql.exec('CREATE TABLE IF NOT EXISTS base_sent (path TEXT NOT NULL, sha TEXT NOT NULL, PRIMARY KEY (path, sha))');
	}

	commit(): string | null {
		return this.sql.exec<{ sha: string }>('SELECT sha FROM base_commit').toArray()[0]?.sha ?? null;
	}

	files(): Map<string, BaseFile> {
		const rows = this.sql.exec<BaseFile>('SELECT path, sha, mode, lf, eol FROM base_files').toArray();
		return new Map(rows.map((r) => [r.path, r]));
	}

	move(commit: string, changed: BaseFile[], gone: string[]): void {
		this.sql.atomic(() => {
			this.sql.exec('INSERT OR REPLACE INTO base_commit (id, sha) VALUES (0, ?)', commit);
			for (const f of changed)
				this.sql.exec(
					'INSERT OR REPLACE INTO base_files (path, sha, mode, lf, eol) VALUES (?, ?, ?, ?, ?)',
					f.path,
					f.sha,
					f.mode,
					f.lf,
					f.eol
				);
			for (const path of gone) this.sql.exec('DELETE FROM base_files WHERE path = ?', path);
			this.sql.exec('DELETE FROM base_sent');
		});
	}

	/** notes what a commit is about to change, as it can land unheard. Returns what forgets it again */
	sending(changes: { path: string; sha: string | null }[]): () => void {
		const fresh = changes.filter((c) => !this.wasSent(c.path, c.sha));
		this.sql.atomic(() => {
			for (const c of fresh) this.sql.exec('INSERT OR IGNORE INTO base_sent (path, sha) VALUES (?, ?)', c.path, c.sha ?? '');
		});
		return () =>
			this.sql.atomic(() => {
				for (const c of fresh) this.sql.exec('DELETE FROM base_sent WHERE path = ? AND sha = ?', c.path, c.sha ?? '');
			});
	}

	/** the room wrote this content itself since its base, or deleted the file */
	wasSent(path: string, sha: string | null): boolean {
		return this.sql.exec('SELECT 1 AS sent FROM base_sent WHERE path = ? AND sha = ?', path, sha ?? '').toArray().length > 0;
	}

	clear(): void {
		this.sql.exec('DELETE FROM base_files');
		this.sql.exec('DELETE FROM base_commit');
		this.sql.exec('DELETE FROM base_sent');
	}
}
