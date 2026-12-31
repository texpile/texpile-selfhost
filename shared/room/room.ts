import * as Y from 'yjs';
import { sha256Hex } from '$lib/collab/e2e/keys';
import { BaseTable } from '../storage/baseTable';
import { ChunkTable } from '../storage/chunkTable';
import { DocLog } from '../storage/docLog';
import { loadRepo } from '../repo/repoLoad';
import { StoreTooLarge } from '../repo/projectStore';
import { commitRoom, commitRoomAside } from '../repo/repoCommit';
import { OUTSIDE_ORIGIN, mergeOutside } from '../repo/repoMerge';
import { asideMessage, commitMessage } from '../repo/commitMessage';
import { CommitClock } from './commitClock';
import { RoomHost } from './roomHost';
import type { RoomPlatform } from './roomPlatform';
import { RoomVersions } from './roomVersions';
import {
	CLOSE_FULL,
	CLOSE_HOST_ENDED,
	CLOSE_NO_SESSION,
	CLOSE_PAUSED,
	CLOSE_TOO_LARGE,
	RoomSockets,
	type LinkKeys,
	type RoomMember,
	type RoomSocket
} from './roomSockets';

const MAX_GUESTS = 8;
const RETRY_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000];

export type Refusal = { code: number; reason: string };

/** one project: the relay its people connect to and the session host that keeps its folder */
export class Room {
	private readonly sockets: RoomSockets;
	private readonly log: DocLog;
	private readonly base: BaseTable;
	private readonly clock = new CommitClock();
	// links that edited since the last commit, for its message
	private readonly editors = new Set<string>();
	private doc: Y.Doc | null = null;
	private opening: Promise<Y.Doc> | null = null;
	private host: RoomHost | null = null;
	private committing: Promise<void> | null = null;
	// commits and merges both move the base, so one runs after the other
	private queue: Promise<unknown> = Promise.resolve();
	// files a push was partly left out of, before there was a session to tell
	private untold: string[] = [];
	private failures = 0;
	private alarmAt: number | null = null;
	private retired = false;

	constructor(private readonly on: RoomPlatform) {
		this.log = new DocLog(new ChunkTable(on.sql, 'doc_updates'));
		this.base = new BaseTable(on.sql);
		this.sockets = new RoomSockets((sealed) => this.host?.receive(sealed));
	}

	private openDoc(): Promise<Y.Doc> {
		if (this.doc) return Promise.resolve(this.doc);
		this.opening ??= (async () => {
			const doc = new Y.Doc();
			const stored = this.base.commit() !== null;
			if (stored) {
				const since = this.on.values.get<number>('dirtySince');
				if (since) this.clock.restore(since);
				if (this.log.load(doc)) this.edited();
			} else {
				await loadRepo(doc, await this.on.source.store(), this.base, await this.on.source.folderName());
				this.log.compact(doc);
			}
			doc.on('update', (update: Uint8Array, origin: unknown) => {
				this.log.record(update);
				if (origin !== OUTSIDE_ORIGIN) this.edited();
			});
			// catches up on a push; with GitHub down it waits for the next commit
			if (stored) await this.takePush(doc).catch((e) => console.log('merge failed', String(e)));
			this.doc = doc;
			return doc;
		})().finally(() => (this.opening = null));
		return this.opening;
	}

	private edited(): void {
		const clean = !this.clock.dirty;
		this.clock.edited();
		if (clean) {
			this.keepDirtySince();
			// a window open past midnight counts for the new day once somebody edits
			this.on.usage?.count(this.sockets.people);
		}
		this.schedule(this.clock.due());
	}

	private keepDirtySince(): void {
		const since = this.clock.since;
		if (since === null) this.on.values.delete('dirtySince');
		else this.on.values.put('dirtySince', since);
	}

	private schedule(at: number | null): void {
		if (at === null || (this.alarmAt !== null && this.alarmAt <= at)) return;
		this.alarmAt = at;
		this.on.wakeAt(at);
	}

	async wake(): Promise<void> {
		this.alarmAt = null;
		if (!this.doc && !this.base.commit()) return;
		await this.openDoc();
		const due = this.clock.due();
		if (this.failures === 0 && this.sockets.size > 0 && due !== null && due > Date.now()) this.schedule(due);
		else await this.commit();
	}

	private serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private commit(): Promise<void> {
		this.committing ??= this.serial(() => this.commitOnce()).finally(() => (this.committing = null));
		return this.committing;
	}

	async pushed(head: string): Promise<void> {
		if (!this.doc || head === this.base.commit()) return;
		const doc = this.doc;
		await this.serial(() => this.takePush(doc)).catch((e) => console.log('merge failed', String(e)));
	}

	// the room's side of the merges, which the next commit names as its other parent
	private get merged(): string | null {
		return this.on.values.get<string>('merged') ?? null;
	}

	private async takePush(doc: Y.Doc, editors: Iterable<string> = this.editors): Promise<void> {
		const store = await this.on.source.store();
		const kept = await mergeOutside(doc, store, this.base, async () => {
			const aside = await commitRoomAside(doc, store, this.base, asideMessage([...editors]), this.merged);
			if (aside) this.on.values.put('merged', aside);
		});
		if (this.host) this.host.pushKept(kept);
		else this.untold.push(...kept);
	}

	private async commitOnce(): Promise<void> {
		const doc = this.doc;
		if (!doc) return;
		const at = Date.now();
		this.log.flush();
		const editors = [...this.editors];
		this.editors.clear();
		try {
			const store = await this.on.source.store();
			let outcome = await commitRoom(doc, store, this.base, commitMessage(editors), this.merged);
			for (let tries = 0; outcome === 'moved' && tries < 3; tries++) {
				await this.takePush(doc, editors);
				outcome = await commitRoom(doc, store, this.base, commitMessage(editors), this.merged);
			}
			if (outcome === 'moved') throw new Error('the branch keeps moving');
			this.on.values.delete('merged');
			this.clock.committed(at);
			this.keepDirtySince();
			this.failures = 0;
			if (outcome === 'committed' && !this.clock.dirty) this.log.compact(doc);
		} catch (e) {
			console.log('commit failed', e instanceof Error ? e.message : String(e));
			for (const name of editors) this.editors.add(name);
			this.schedule(Date.now() + RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]);
			return;
		}
		if (this.clock.dirty) this.schedule(this.clock.due());
		else if (this.sockets.size === 0) this.unload();
	}

	// kept as one snapshot: a fresh read gives the text new ids, and a returning guest would see every file twice
	private unload(): void {
		if (this.doc) this.log.compact(this.doc);
		this.drop();
	}

	private drop(): void {
		this.host?.destroy();
		this.host = null;
		this.doc?.destroy();
		this.doc = null;
		this.editors.clear();
		this.alarmAt = null;
		this.on.wakeAt(null);
	}

	/** `open` is called once the project is ready, as anything the guest sends earlier would be lost */
	async join(roomId: string, proof: string, client: RoomMember['client'], open: () => RoomSocket): Promise<Refusal | null> {
		const link = await this.on.source.link(roomId);
		if (!link || !proof || (await sha256Hex(proof)) !== link.proofHash) return { code: CLOSE_NO_SESSION, reason: 'refused' };
		const project = await this.on.source.state();
		if (!project || this.retired) return { code: CLOSE_NO_SESSION, reason: 'refused' };
		if (project.paused) return { code: CLOSE_PAUSED, reason: project.paused };
		if (this.sockets.size >= MAX_GUESTS) return { code: CLOSE_FULL, reason: 'refused' };
		try {
			await this.admit(open, link, client);
		} catch (e) {
			if (e instanceof StoreTooLarge) return { code: CLOSE_TOO_LARGE, reason: 'refused' };
			throw e;
		}
		return null;
	}

	private async admit(open: () => RoomSocket, link: LinkKeys, client: RoomMember['client']): Promise<void> {
		const doc = await this.openDoc();
		const store = await this.on.source.store();
		const roomKey = await this.sockets.roomKey;
		const ws = open();
		if (!this.host)
			this.host = new RoomHost(
				doc,
				roomKey,
				store,
				new RoomVersions(store, async () => {
					if (this.clock.dirty) await this.commit();
				}),
				(frame) => this.sockets.fromHost(frame),
				(clientId) => {
					const name = this.sockets.nameOf(clientId);
					if (name) this.editors.add(name);
				}
			);
		this.host.pushKept(this.untold.splice(0));
		this.sockets.add(ws, link, client);
		this.on.usage?.count(this.sockets.people);
		this.sockets.notice({ t: 'peers', count: this.sockets.size + 1 });
		const leave = () => {
			if (!this.sockets.remove(ws)) return;
			this.left();
		};
		ws.addEventListener('close', leave);
		ws.addEventListener('error', leave);
	}

	private left(): void {
		this.sockets.notice({ t: 'peer-left', count: this.sockets.size + 1 });
		if (this.sockets.size > 0) return;
		this.host?.destroy();
		this.host = null;
		void this.commit();
	}

	get linksInUse(): string[] {
		return [...new Set(this.sockets.people.map((p) => p.roomId))];
	}

	get idle(): boolean {
		return !this.doc && !this.opening && !this.committing && this.sockets.size === 0;
	}

	/** the app reconnects by itself */
	async stop(): Promise<void> {
		this.sockets.close(1001, 'restart');
		await this.save();
	}

	async dropLink(roomId: string): Promise<void> {
		this.on.source.forget(roomId);
		this.on.usage?.forgetLink(roomId);
		const before = this.sockets.size;
		this.sockets.close(CLOSE_NO_SESSION, 'removed', roomId);
		if (this.sockets.size < before) this.left();
	}

	async changeRole(roomId: string, role: LinkKeys['role']): Promise<void> {
		this.on.source.forget(roomId);
		this.sockets.changeRole(roomId, role);
	}

	/** edits wait in storage for the project to come back */
	async pause(reason: string): Promise<void> {
		this.sockets.close(CLOSE_PAUSED, reason);
		this.host?.destroy();
		this.host = null;
		if (this.doc) this.log.compact(this.doc);
		this.drop();
	}

	/** true once GitHub has every edit made before this call */
	private async save(): Promise<boolean> {
		if (!this.doc && !this.base.commit()) return true;
		const paused = !!(await this.on.source.state())?.paused;
		await this.openDoc();
		if (this.clock.dirty) await this.commit();
		// that one may have begun before the last edits
		if (this.clock.dirty && this.failures === 0) await this.commit();
		const saved = this.failures === 0;
		if (!saved && paused) this.unload();
		return saved;
	}

	/** false when the last edits could not be saved, unless `discard` */
	async retire(discard: boolean): Promise<boolean> {
		// with everyone still in, so a refusal sends nobody away
		if (!discard && !(await this.save())) return false;
		this.retired = true;
		this.sockets.close(CLOSE_HOST_ENDED, 'removed');
		this.host?.destroy();
		this.host = null;
		if (!discard && !(await this.save())) {
			this.retired = false;
			return false;
		}
		this.drop();
		this.log.clear();
		this.base.clear();
		this.on.values.delete('dirtySince');
		this.on.values.delete('merged');
		this.on.usage?.clear();
		this.clock.committed(Date.now());
		this.failures = 0;
		return true;
	}
}
