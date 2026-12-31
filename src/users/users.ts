import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type User = { id: string; login: string };

const NAME = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u;

function hashOf(key: string): string {
	return createHash('sha256').update(key).digest('hex');
}

/** a key is shown once and kept as a hash */
export class Users {
	constructor(private readonly db: DatabaseSync) {}

	/** an earlier key of theirs stops working */
	add(name: string): string {
		if (!NAME.test(name)) throw new Error('A name has letters, digits, dots, dashes and underscores, at most 40.');
		const key = `texpile_${randomBytes(32).toString('base64url')}`;
		this.db
			.prepare(
				'INSERT INTO users (id, name, key_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET key_hash = excluded.key_hash'
			)
			.run(randomUUID(), name, hashOf(key), Date.now());
		return key;
	}

	/** the projects and the links they shared keep working */
	remove(name: string): boolean {
		const user = this.db.prepare('SELECT id FROM users WHERE name = ? AND key_hash IS NOT NULL').get(name) as { id: string } | undefined;
		if (!user) return false;
		this.db.prepare('UPDATE users SET key_hash = NULL WHERE id = ?').run(user.id);
		this.db.prepare('DELETE FROM links WHERE own = 1 AND project_id IN (SELECT id FROM projects WHERE owner_id = ?)').run(user.id);
		return true;
	}

	list(): { name: string; projects: number }[] {
		return this.db
			.prepare(
				'SELECT name, (SELECT COUNT(*) FROM projects WHERE owner_id = users.id) AS projects FROM users WHERE key_hash IS NOT NULL ORDER BY name'
			)
			.all() as { name: string; projects: number }[];
	}

	ofKey(key: string): User | null {
		return (this.db.prepare('SELECT id, name AS login FROM users WHERE key_hash = ?').get(hashOf(key)) as User | undefined) ?? null;
	}

	nameOf(id: string): string {
		return (this.db.prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '';
	}
}
