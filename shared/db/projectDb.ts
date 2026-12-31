import type { Db } from './db';

/** what every server lists; the rest of its row depends on the storage */
export type SharedProject = { id: string; owner_id: string; full_name: string; branch: string; paused: string | null };
export type LinkRow = { room_id: string; project_id: string; name: string; role: 'edit' | 'view'; code: string; own: 0 | 1 };

export async function projectsOf<P extends SharedProject>(db: Db, ownerId: string): Promise<P[]> {
	return (await db.prepare('SELECT * FROM projects WHERE owner_id = ? ORDER BY created_at').bind(ownerId).all<P>()).results;
}

export function projectById<P extends SharedProject>(db: Db, id: string) {
	return db.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<P>();
}

export async function removeProject(db: Db, id: string): Promise<void> {
	await db.batch([db.prepare('DELETE FROM links WHERE project_id = ?').bind(id), db.prepare('DELETE FROM projects WHERE id = ?').bind(id)]);
}

export async function linksOf(db: Db, projectId: string): Promise<LinkRow[]> {
	return (await db.prepare('SELECT * FROM links WHERE project_id = ? ORDER BY own DESC, created_at').bind(projectId).all<LinkRow>())
		.results;
}

export function linkByRoom(db: Db, roomId: string) {
	return db.prepare('SELECT * FROM links WHERE room_id = ?').bind(roomId).first<LinkRow>();
}

/** ignores a second own link, when two lists heal one project at once */
export async function addLink(db: Db, link: LinkRow): Promise<void> {
	await db
		.prepare('INSERT OR IGNORE INTO links (room_id, project_id, name, role, code, own, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
		.bind(link.room_id, link.project_id, link.name, link.role, link.code, link.own, Date.now())
		.run();
}

export async function removeLink(db: Db, projectId: string, roomId: string): Promise<boolean> {
	const res = await db.prepare('DELETE FROM links WHERE project_id = ? AND room_id = ? AND own = 0').bind(projectId, roomId).run();
	return res.meta.changes > 0;
}

export async function setLinkRole(db: Db, projectId: string, roomId: string, role: LinkRow['role']): Promise<boolean> {
	const res = await db
		.prepare('UPDATE links SET role = ? WHERE project_id = ? AND room_id = ? AND own = 0')
		.bind(role, projectId, roomId)
		.run();
	return res.meta.changes > 0;
}

/** before a new one takes its place */
export async function releaseOwnLink(db: Db, projectId: string): Promise<void> {
	await db.prepare('UPDATE links SET own = 0 WHERE project_id = ?').bind(projectId).run();
}
