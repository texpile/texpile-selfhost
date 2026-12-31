import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { NodeDb, openDatabase } from './nodeSql';

const TABLES = `
	CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL COLLATE NOCASE, key_hash TEXT UNIQUE, created_at INTEGER NOT NULL);
	CREATE TABLE IF NOT EXISTS projects (
		id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, full_name TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', paused TEXT, created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS projects_by_owner ON projects (owner_id);
	CREATE TABLE IF NOT EXISTS links (
		room_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('edit', 'view')),
		code TEXT NOT NULL, own INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS links_by_project ON links (project_id);
	CREATE UNIQUE INDEX IF NOT EXISTS own_link ON links (project_id) WHERE own = 1;
	CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS wakes (project_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
`;

export class ServerData {
	readonly sqlite: DatabaseSync;
	readonly db: NodeDb;

	constructor(private readonly dir: string) {
		mkdirSync(join(dir, 'projects'), { recursive: true, mode: 0o700 });
		this.sqlite = openDatabase(join(dir, 'server.sqlite'));
		this.sqlite.exec(TABLES);
		this.db = new NodeDb(this.sqlite);
	}

	/** seals the link codes, so a copy of the database alone opens no project */
	get codeKey(): string {
		const file = join(this.dir, 'code.key');
		if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
		return readFileSync(file, 'utf8').trim();
	}

	projectFile(id: string): string {
		return join(this.dir, 'projects', `${id}.sqlite`);
	}

	/** grows when another process, such as `remove-user`, changes the database */
	get outsideChanges(): number {
		return this.sqlite.prepare('PRAGMA data_version').get()!.data_version as number;
	}

	close(): void {
		this.sqlite.close();
	}
}
