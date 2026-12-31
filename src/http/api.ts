import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError, apiError } from '$shared/api/apiReply';
import { routeProjects, type ApiHost } from '$shared/api/projectsApi';
import { projectsOf } from '$shared/db/projectDb';
import type { Storage } from '../../template/storage.ts';
import type { ServerData } from '../data/serverData';
import type { Rooms } from '../rooms/rooms';
import type { User, Users } from '../users/users';
import { Uploads } from './uploads';

/** grows only when an app of today could no longer talk to this server */
const PROTOCOL = 1;
const MAX_JSON_BYTES = 64 * 1024;

async function requestOf(req: IncomingMessage, url: URL): Promise<Request> {
	const headers = new Headers();
	for (const name of ['authorization', 'content-type']) if (req.headers[name]) headers.set(name, String(req.headers[name]));
	if (req.method === 'GET' || req.method === 'HEAD') return new Request(url, { method: req.method, headers });
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req as AsyncIterable<Buffer>) {
		size += chunk.byteLength;
		if (size > MAX_JSON_BYTES) throw new ApiError(413, 'too-large');
		chunks.push(chunk);
	}
	return new Request(url, { method: req.method, headers, body: size ? Buffer.concat(chunks) : undefined });
}

export class Api {
	private readonly host: ApiHost;
	private readonly uploads: Uploads;

	constructor(
		private readonly name: string,
		data: ServerData,
		private readonly users: Users,
		private readonly rooms: Rooms,
		storage: Storage
	) {
		this.host = {
			db: data.db,
			codeKey: data.codeKey,
			owner: async (request) => this.owner(request.headers.get('authorization')),
			projects: (ownerId) => projectsOf(data.db, ownerId),
			room: (id) => rooms.get(id)
		};
		this.uploads = new Uploads(data, users, storage, this.host);
	}

	start(): Promise<void> {
		return this.uploads.dropLeft();
	}

	private owner(authorization: string | null | undefined): User {
		const key = authorization?.match(/^Bearer (\S+)$/)?.[1];
		const user = key ? this.users.ofKey(key) : null;
		if (!user) throw new ApiError(401, 'signed-out');
		return user;
	}

	private async route(req: IncomingMessage): Promise<Response> {
		const url = new URL(req.url ?? '/', 'http://server');
		const route = `${req.method} ${url.pathname}`;
		if (route === 'GET /texpile.json') return Response.json({ protocol: PROTOCOL, name: this.name });
		const owner = this.owner(req.headers.authorization);
		const file = route.match(/^PUT \/uploads\/([0-9a-f-]{36})\/files\/(.+)$/);
		if (file) return this.uploads.put(owner, file[1], decodeURIComponent(file[2]), req);
		const request = await requestOf(req, url);
		if (route === 'GET /me') return Response.json({ login: owner.login });
		if (route === 'POST /uploads') return this.uploads.start(request);
		const upload = route.match(/^(POST|DELETE) \/uploads\/([0-9a-f-]{36})(\/done)?$/);
		if (upload && upload[1] === 'POST' && upload[3]) return this.uploads.done(owner, upload[2]);
		if (upload && upload[1] === 'DELETE' && !upload[3]) return this.uploads.cancel(owner, upload[2]);
		const reply = await routeProjects(request, this.host, url.pathname);
		const removed = route.match(/^DELETE \/projects\/([0-9a-f-]{36})$/);
		if (removed && reply?.status === 204) this.rooms.remove(removed[1]);
		return reply ?? Response.json({ error: 'no-route' }, { status: 404 });
	}

	async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const reply = await this.route(req).catch(apiError);
		res.writeHead(reply.status, Object.fromEntries(reply.headers));
		res.end(Buffer.from(await reply.arrayBuffer()));
		// discard what is left of a refused upload
		req.resume();
	}
}
