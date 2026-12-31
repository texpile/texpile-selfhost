import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { MAX_BINARY_BYTES } from '$lib/collab/sharedFiles';
import { ApiError, bodyOf } from '$shared/api/apiReply';
import { MAX_PROJECTS, newLink, shownProject, type ApiHost } from '$shared/api/projectsApi';
import { projectById, type SharedProject } from '$shared/db/projectDb';
import type { FolderStorage, Storage } from '../../template/storage.ts';
import type { ServerData } from '../data/serverData';
import type { User, Users } from '../users/users';

type Upload = { id: string; owner_id: string; name: string };

function safePath(path: string): string {
	const parts = path.split('/');
	// eslint-disable-next-line no-control-regex
	if (/[\\\u0000-\u001f]/.test(path) || parts.some((p) => !p || p === '.' || p === '..' || p.toLowerCase() === '.git'))
		throw new ApiError(400, 'bad-path');
	return path;
}

async function bytesOf(request: IncomingMessage): Promise<Uint8Array> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request as AsyncIterable<Buffer>) {
		size += chunk.byteLength;
		if (size > MAX_BINARY_BYTES) throw new ApiError(413, 'too-large');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, size);
}

/** becomes a project once all of its files are here */
export class Uploads {
	private readonly folders = new Map<string, FolderStorage>();

	constructor(
		private readonly data: ServerData,
		private readonly users: Users,
		private readonly storage: Storage,
		private readonly host: ApiHost
	) {}

	private folder(u: Upload): FolderStorage {
		let folder = this.folders.get(u.id);
		if (!folder) this.folders.set(u.id, (folder = this.storage.open({ id: u.id, name: u.name, owner: this.users.nameOf(u.owner_id) })));
		return folder;
	}

	private async drop(u: Upload): Promise<void> {
		const folder = this.folder(u);
		for (const f of await folder.list()) await folder.remove(f.path, f.version);
		this.forget(u.id);
	}

	private forget(id: string): void {
		this.folders.delete(id);
		this.data.sqlite.prepare('DELETE FROM uploads WHERE id = ?').run(id);
	}

	/** left by a server that stopped halfway */
	async dropLeft(): Promise<void> {
		for (const u of this.data.sqlite.prepare('SELECT * FROM uploads').all() as Upload[])
			await this.drop(u).catch((e) => console.log('an unfinished upload stays', u.name, String(e)));
	}

	private find(owner: User, id: string): Upload {
		const u = this.data.sqlite.prepare('SELECT * FROM uploads WHERE id = ? AND owner_id = ?').get(id, owner.id) as Upload | undefined;
		if (!u) throw new ApiError(404, 'no-upload');
		return u;
	}

	/** POST /uploads {name} */
	async start(request: Request): Promise<Response> {
		const owner = await this.host.owner(request);
		const { name: asked } = await bodyOf<{ name?: unknown }>(request);
		const name = typeof asked === 'string' ? asked.trim() : '';
		// eslint-disable-next-line no-control-regex
		if (!name || name.length > 100 || /[/\\\u0000-\u001f]/.test(name)) throw new ApiError(400, 'bad-name');
		const same = (n: string) => n.toLowerCase() === name.toLowerCase();
		const projects = await this.host.projects(owner.id);
		if (projects.length >= MAX_PROJECTS) throw new ApiError(409, 'too-many-projects');
		const left = this.data.sqlite.prepare('SELECT * FROM uploads WHERE owner_id = ?').all(owner.id) as Upload[];
		for (const u of left) if (same(u.name)) await this.drop(u);
		const upload: Upload = { id: randomUUID(), owner_id: owner.id, name };
		if (projects.some((p) => same(p.full_name)) || (await this.folder(upload).list()).length) {
			this.folders.delete(upload.id);
			throw new ApiError(409, 'name-taken');
		}
		this.data.sqlite.prepare('INSERT INTO uploads (id, owner_id, name) VALUES (?, ?, ?)').run(upload.id, upload.owner_id, upload.name);
		return Response.json({ id: upload.id }, { status: 201 });
	}

	/** PUT /uploads/:id/files/:path */
	async put(owner: User, id: string, path: string, body: IncomingMessage): Promise<Response> {
		const folder = this.folder(this.find(owner, id));
		if ((await folder.write(safePath(path), await bytesOf(body), null)) === null) throw new ApiError(409, 'file-exists');
		return new Response(null, { status: 204 });
	}

	/** POST /uploads/:id/done */
	async done(owner: User, id: string): Promise<Response> {
		const u = this.find(owner, id);
		this.data.sqlite
			.prepare('INSERT INTO projects (id, owner_id, full_name, created_at) VALUES (?, ?, ?, ?)')
			.run(u.id, u.owner_id, u.name, Date.now());
		this.forget(id);
		await newLink(this.host, u.id, owner.login, 'edit', 1);
		return Response.json(await shownProject(this.host, (await projectById<SharedProject>(this.data.db, u.id))!, owner.login), {
			status: 201
		});
	}

	/** DELETE /uploads/:id */
	async cancel(owner: User, id: string): Promise<Response> {
		await this.drop(this.find(owner, id));
		return new Response(null, { status: 204 });
	}
}
