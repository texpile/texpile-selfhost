import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { Db, DbStatement } from '$shared/db/db';
import type { RoomValues } from '$shared/room/roomPlatform';
import type { RoomSql, SqlValue } from '$shared/storage/roomSql';

export function openDatabase(file: string): DatabaseSync {
	const db = new DatabaseSync(file);
	db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000');
	return db;
}

/** Durable Object storage over a SQLite file */
export class NodeSql implements RoomSql {
	private readonly prepared = new Map<string, StatementSync>();
	private inside = false;

	constructor(private readonly db: DatabaseSync) {}

	exec<T extends Record<string, SqlValue>>(query: string, ...values: (SqlValue | Uint8Array)[]): { toArray(): T[] } {
		let statement = this.prepared.get(query);
		if (!statement) this.prepared.set(query, (statement = this.db.prepare(query)));
		const bound = values.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v)) as SQLInputValue[];
		if (!/^\s*SELECT/i.test(query)) {
			statement.run(...bound);
			return { toArray: () => [] };
		}
		const rows = statement.all(...bound) as Record<string, unknown>[];
		for (const row of rows)
			for (const [name, value] of Object.entries(row)) if (value instanceof Uint8Array) row[name] = value.slice().buffer;
		return { toArray: () => rows as T[] };
	}

	atomic(work: () => void): void {
		if (this.inside) return work();
		this.db.exec('BEGIN IMMEDIATE');
		this.inside = true;
		try {
			work();
			this.db.exec('COMMIT');
		} catch (e) {
			this.db.exec('ROLLBACK');
			throw e;
		} finally {
			this.inside = false;
		}
	}
}

export class NodeValues implements RoomValues {
	constructor(private readonly sql: RoomSql) {
		sql.exec('CREATE TABLE IF NOT EXISTS room_values (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
	}

	get<T>(name: string): T | undefined {
		const row = this.sql.exec<{ value: string }>('SELECT value FROM room_values WHERE name = ?', name).toArray()[0];
		return row && (JSON.parse(row.value) as T);
	}

	put<T>(name: string, value: T): void {
		this.sql.exec('INSERT OR REPLACE INTO room_values (name, value) VALUES (?, ?)', name, JSON.stringify(value));
	}

	delete(name: string): void {
		this.sql.exec('DELETE FROM room_values WHERE name = ?', name);
	}
}

class NodeStatement implements DbStatement {
	constructor(
		private readonly db: DatabaseSync,
		private readonly query: string,
		private readonly values: SQLInputValue[] = []
	) {}

	bind(...values: unknown[]): NodeStatement {
		return new NodeStatement(this.db, this.query, values as SQLInputValue[]);
	}

	async first<T>(): Promise<T | null> {
		return (this.db.prepare(this.query).get(...this.values) as T | undefined) ?? null;
	}

	async all<T>(): Promise<{ results: T[] }> {
		return { results: this.db.prepare(this.query).all(...this.values) as T[] };
	}

	async run(): Promise<{ meta: { changes: number } }> {
		return { meta: { changes: this.runNow() } };
	}

	runNow(): number {
		return Number(this.db.prepare(this.query).run(...this.values).changes);
	}
}

/** Cloudflare D1 over a SQLite file */
export class NodeDb implements Db {
	constructor(private readonly db: DatabaseSync) {}

	prepare(query: string): NodeStatement {
		return new NodeStatement(this.db, query);
	}

	async batch(statements: DbStatement[]): Promise<void> {
		new NodeSql(this.db).atomic(() => {
			for (const s of statements) (s as NodeStatement).runNow();
		});
	}
}
