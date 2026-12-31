import type { Db } from '$shared/db/db';
import { projectById, type SharedProject } from '$shared/db/projectDb';
import type { ProjectStore } from '$shared/repo/projectStore';
import { ProjectLinks } from '$shared/room/projectLinks';
import type { RoomSource } from '$shared/room/roomPlatform';
import type { LinkKeys } from '$shared/room/roomSockets';
import type { RoomSql } from '$shared/storage/roomSql';
import type { FolderStorage } from '../../template/storage.ts';
import { FolderStore } from '../folder/folderStore';

export class FolderProject implements RoomSource {
	private readonly links: ProjectLinks;
	private opened: ProjectStore | null = null;

	constructor(
		private readonly id: string,
		private readonly db: Db,
		codeKey: string,
		private readonly sql: RoomSql,
		private readonly openFolder: (project: SharedProject) => FolderStorage
	) {
		this.links = new ProjectLinks(db, codeKey, id);
	}

	state(): Promise<SharedProject | null> {
		return projectById<SharedProject>(this.db, this.id);
	}

	async store(): Promise<ProjectStore> {
		if (this.opened) return this.opened;
		const project = await this.state();
		if (!project) throw new Error('room has no project');
		return (this.opened ??= new FolderStore(this.sql, this.openFolder(project)));
	}

	async folderName(): Promise<string> {
		return (await this.state())?.full_name ?? '';
	}

	link(roomId: string): Promise<LinkKeys | null> {
		return this.links.link(roomId);
	}

	forget(roomId: string): void {
		this.links.forget(roomId);
	}
}
