import type { ProjectStore } from '../repo/projectStore';
import type { RoomSql } from '../storage/roomSql';
import type { LinkKeys, RoomMember } from './roomSockets';

export interface RoomValues {
	get<T>(name: string): T | undefined;
	put<T>(name: string, value: T): void;
	delete(name: string): void;
}

export interface RoomSource {
	/** null when the project is gone */
	state(): Promise<{ paused: string | null } | null>;
	store(): Promise<ProjectStore>;
	folderName(): Promise<string>;
	link(roomId: string): Promise<LinkKeys | null>;
	forget(roomId: string): void;
}

/** usage stats; a self-hosted server has none */
export interface RoomCounter {
	count(people: RoomMember[]): void;
	forgetLink(roomId: string): void;
	clear(): void;
}

/** a Durable Object, or a self-hosted server's process */
export interface RoomPlatform {
	sql: RoomSql;
	values: RoomValues;
	/** also after a restart; null calls it off */
	wakeAt(at: number | null): void;
	source: RoomSource;
	usage: RoomCounter | null;
}
