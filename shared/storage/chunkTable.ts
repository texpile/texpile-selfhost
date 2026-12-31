import type { RoomSql } from './roomSql';

// SQLite rows hold at most 2 MB
const PART_BYTES = 1024 * 1024;

export class ChunkTable {
	constructor(
		readonly sql: RoomSql,
		private readonly table: string
	) {
		sql.exec(
			`CREATE TABLE IF NOT EXISTS ${table} (name TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (name, part))`
		);
	}

	put(name: string, bytes: Uint8Array): void {
		this.delete(name);
		for (let part = 0, at = 0; at < bytes.byteLength || part === 0; part++, at += PART_BYTES) {
			this.sql.exec(`INSERT INTO ${this.table} (name, part, bytes) VALUES (?, ?, ?)`, name, part, bytes.slice(at, at + PART_BYTES));
		}
	}

	get(name: string): Uint8Array | null {
		const parts = this.sql.exec<{ bytes: ArrayBuffer }>(`SELECT bytes FROM ${this.table} WHERE name = ? ORDER BY part`, name).toArray();
		if (!parts.length) return null;
		const out = new Uint8Array(parts.reduce((n, p) => n + p.bytes.byteLength, 0));
		let at = 0;
		for (const p of parts) {
			out.set(new Uint8Array(p.bytes), at);
			at += p.bytes.byteLength;
		}
		return out;
	}

	names(): string[] {
		return this.sql
			.exec<{ name: string }>(`SELECT DISTINCT name FROM ${this.table} ORDER BY name`)
			.toArray()
			.map((r) => r.name);
	}

	move(from: string, to: string): void {
		this.delete(to);
		this.sql.exec(`UPDATE ${this.table} SET name = ? WHERE name = ?`, to, from);
	}

	delete(name: string): void {
		this.sql.exec(`DELETE FROM ${this.table} WHERE name = ?`, name);
	}

	clear(): void {
		this.sql.exec(`DELETE FROM ${this.table}`);
	}
}
