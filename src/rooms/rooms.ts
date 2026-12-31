import { rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { linkByRoom } from '$shared/db/projectDb';
import { Room } from '$shared/room/room';
import type { Storage } from '../../template/storage.ts';
import { NodeSql, NodeValues, openDatabase } from '../data/nodeSql';
import type { ServerData } from '../data/serverData';
import type { Users } from '../users/users';
import { FolderProject } from './folderProject';
import { WakeTimer } from './wakeTimer';

const SWEEP_MS = 60_000;
const IDLE_MS = 5 * 60_000;
const LOOK_FOR_REMOVED_MS = 2000;

type OpenRoom = { room: Room; file: DatabaseSync; timer: WakeTimer; usedAt: number; stopWatching: (() => void) | null };

export class Rooms {
	private readonly open = new Map<string, OpenRoom>();
	private readonly codeKey: string;
	private readonly timers: NodeJS.Timeout[];
	private seenChanges: number;

	constructor(
		private readonly data: ServerData,
		private readonly users: Users,
		private readonly storage: Storage
	) {
		this.codeKey = data.codeKey;
		this.seenChanges = data.outsideChanges;
		this.timers = [setInterval(() => this.sweep(), SWEEP_MS), setInterval(() => void this.dropRemoved(), LOOK_FOR_REMOVED_MS)];
		// edits a stopped server had not saved
		for (const id of WakeTimer.waiting(data.sqlite)) this.get(id);
	}

	get(id: string): Room {
		const known = this.open.get(id);
		if (known) {
			known.usedAt = Date.now();
			return known.room;
		}
		const file = openDatabase(this.data.projectFile(id));
		const sql = new NodeSql(file);
		const timer = new WakeTimer(this.data.sqlite, id, () => room.wake());
		const source = new FolderProject(id, this.data.db, this.codeKey, sql, (project) => {
			const folder = this.storage.open({ id, name: project.full_name, owner: this.users.nameOf(project.owner_id) });
			opened.stopWatching = folder.watch?.(() => void room.pushed('')) ?? null;
			return folder;
		});
		const room = new Room({ sql, values: new NodeValues(sql), wakeAt: (at) => timer.set(at), source, usage: null });
		const opened: OpenRoom = { room, file, timer, usedAt: Date.now(), stopWatching: null };
		this.open.set(id, opened);
		timer.resume();
		return room;
	}

	private sweep(): void {
		for (const [id, o] of this.open) {
			if (o.room.idle && Date.now() - o.usedAt > IDLE_MS) this.close(id);
			// a storage without `watch`
			else if (!o.stopWatching) void o.room.pushed('');
		}
	}

	private close(id: string): void {
		const o = this.open.get(id);
		if (!o) return;
		this.open.delete(id);
		o.timer.stop();
		o.stopWatching?.();
		o.file.close();
	}

	remove(id: string): void {
		this.close(id);
		this.data.sqlite.prepare('DELETE FROM wakes WHERE project_id = ?').run(id);
		for (const end of ['', '-wal', '-shm']) rmSync(this.data.projectFile(id) + end, { force: true });
	}

	// `remove-user` runs beside this server and takes links away
	private async dropRemoved(): Promise<void> {
		const changes = this.data.outsideChanges;
		if (changes === this.seenChanges) return;
		this.seenChanges = changes;
		for (const { room } of [...this.open.values()])
			for (const roomId of room.linksInUse) if (!(await linkByRoom(this.data.db, roomId))) await room.dropLink(roomId);
	}

	async stop(): Promise<void> {
		for (const t of this.timers) clearInterval(t);
		await Promise.all([...this.open.values()].map(({ room }) => room.stop().catch((e) => console.log('stop failed', String(e)))));
		for (const id of [...this.open.keys()]) this.close(id);
	}
}
