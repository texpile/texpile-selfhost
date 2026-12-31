import { deriveSessionKeys } from '$lib/collab/e2e/keys';
import { generateCloudCode } from '$lib/collab/e2e/shareCode';
import { sealCode, unsealCode } from '../db/codeSeal';
import type { Db } from '../db/db';
import {
	addLink,
	linksOf,
	releaseOwnLink,
	removeLink,
	removeProject,
	setLinkRole,
	type LinkRow,
	type SharedProject
} from '../db/projectDb';
import type { Room } from '../room/room';
import { ApiError, bodyOf } from './apiReply';

export const MAX_PROJECTS = 20;
const MAX_LINKS = 50;

export type ApiHost = {
	db: Db;
	/** base64 of 32 bytes; seals the link codes at rest */
	codeKey: string;
	/** who the request comes from; throws `signed-out` */
	owner(request: Request): Promise<{ id: string; login: string }>;
	projects(ownerId: string): Promise<SharedProject[]>;
	room(projectId: string): Pick<Room, 'retire' | 'dropLink' | 'changeRole'>;
};

async function shownLink(host: ApiHost, link: LinkRow) {
	const code = await unsealCode(host.codeKey, link.code);
	return { id: link.room_id, name: link.name, role: link.role, own: !!link.own, code };
}

export async function shownProject(host: ApiHost, p: SharedProject, login: string) {
	let rows = await linksOf(host.db, p.id);
	// heals a project whose own link was removed
	if (!rows.some((l) => l.own)) {
		await newLink(host, p.id, login, 'edit', 1);
		rows = await linksOf(host.db, p.id);
	}
	const links = await Promise.all(rows.map((l) => shownLink(host, l)));
	return { id: p.id, fullName: p.full_name, branch: p.branch, paused: p.paused, links };
}

async function ownProject(request: Request, host: ApiHost, id: string): Promise<SharedProject> {
	const owner = await host.owner(request);
	const project = (await host.projects(owner.id)).find((p) => p.id === id);
	if (!project) throw new ApiError(404, 'no-project');
	return project;
}

export async function newLink(host: ApiHost, projectId: string, name: string, role: LinkRow['role'], own: LinkRow['own'] = 0) {
	const code = generateCloudCode();
	const { roomId } = await deriveSessionKeys(code);
	const row: LinkRow = { room_id: roomId, project_id: projectId, name, role, own, code: await sealCode(host.codeKey, code) };
	await addLink(host.db, row);
	return shownLink(host, row);
}

function linkName(name: unknown): string {
	const trimmed = typeof name === 'string' ? name.trim().slice(0, 60) : '';
	if (!trimmed) throw new ApiError(400, 'bad-name');
	return trimmed;
}

function linkRole(role: unknown): LinkRow['role'] {
	if (role !== 'edit' && role !== 'view') throw new ApiError(400, 'bad-role');
	return role;
}

async function listProjects(request: Request, host: ApiHost): Promise<Response> {
	const owner = await host.owner(request);
	return Response.json({
		projects: await Promise.all((await host.projects(owner.id)).map((p) => shownProject(host, p, owner.login)))
	});
}

/** DELETE /projects/:id, refused while GitHub does not take the last commit, unless ?discard=1 */
async function deleteProject(request: Request, host: ApiHost, id: string): Promise<Response> {
	await ownProject(request, host, id);
	const discard = new URL(request.url).searchParams.get('discard') === '1';
	if (!(await host.room(id).retire(discard))) throw new ApiError(409, 'unsaved');
	await removeProject(host.db, id);
	return new Response(null, { status: 204 });
}

async function createLink(request: Request, host: ApiHost, id: string): Promise<Response> {
	await ownProject(request, host, id);
	const { name, role } = await bodyOf<{ name?: unknown; role?: unknown }>(request);
	if ((await linksOf(host.db, id)).length >= MAX_LINKS) throw new ApiError(409, 'too-many-links');
	return Response.json(await newLink(host, id, linkName(name), linkRole(role)), { status: 201 });
}

/** PATCH /projects/:id/links/:room {role} */
async function changeLink(request: Request, host: ApiHost, id: string, roomId: string): Promise<Response> {
	await ownProject(request, host, id);
	const role = linkRole((await bodyOf<{ role?: unknown }>(request)).role);
	if (!(await setLinkRole(host.db, id, roomId, role))) throw new ApiError(404, 'no-link');
	await host.room(id).changeRole(roomId, role);
	return new Response(null, { status: 204 });
}

/** POST /projects/:id/own-link: the old one works until it is removed, as the owner may be in on it */
async function replaceOwnLink(request: Request, host: ApiHost, id: string): Promise<Response> {
	await ownProject(request, host, id);
	const { login } = await host.owner(request);
	await releaseOwnLink(host.db, id);
	return Response.json(await newLink(host, id, login, 'edit', 1), { status: 201 });
}

/** DELETE /projects/:id/links/:room */
async function deleteLink(request: Request, host: ApiHost, id: string, roomId: string): Promise<Response> {
	await ownProject(request, host, id);
	if (!(await removeLink(host.db, id, roomId))) throw new ApiError(404, 'no-link');
	await host.room(id).dropLink(roomId);
	return new Response(null, { status: 204 });
}

/** null for a path that is not one of these */
export async function routeProjects(request: Request, host: ApiHost, path: string): Promise<Response | null> {
	const route = `${request.method} ${path}`;
	let m: RegExpMatchArray | null;
	if (route === 'GET /projects') return listProjects(request, host);
	if ((m = route.match(/^DELETE \/projects\/([0-9a-f-]{36})$/))) return deleteProject(request, host, m[1]);
	if ((m = route.match(/^POST \/projects\/([0-9a-f-]{36})\/links$/))) return createLink(request, host, m[1]);
	if ((m = route.match(/^POST \/projects\/([0-9a-f-]{36})\/own-link$/))) return replaceOwnLink(request, host, m[1]);
	if ((m = route.match(/^PATCH \/projects\/([0-9a-f-]{36})\/links\/([0-9a-f]{32})$/))) return changeLink(request, host, m[1], m[2]);
	if ((m = route.match(/^DELETE \/projects\/([0-9a-f-]{36})\/links\/([0-9a-f]{32})$/))) return deleteLink(request, host, m[1], m[2]);
	return null;
}
