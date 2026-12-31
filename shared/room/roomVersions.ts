import { decodeIfText } from '$lib/collab/sharedFiles';
import type { FileVersion } from '$lib/collab/protocol';
import { editorsIn } from '../repo/commitMessage';
import type { ProjectStore, StoredVersion } from '../repo/projectStore';
import { toLf } from '../repo/repoText';
import { isRoomPath } from './roomFiles';

function shown({ commit, at, message, author }: StoredVersion): FileVersion {
	const by = editorsIn(message);
	return by ? { id: commit, at, by, title: null } : { id: commit, at, by: author, title: message.split('\n', 1)[0] };
}

/** for guests, who cannot ask GitHub themselves */
export class RoomVersions {
	// a version is read under the path the file had then
	private readonly listed = new Map<string, StoredVersion[]>();

	constructor(
		private readonly store: ProjectStore,
		/** so the list holds what was typed since the last commit */
		private readonly commitNow: () => Promise<void>
	) {}

	private async read(file: string): Promise<StoredVersion[]> {
		const versions = (await this.store.versions(file)).sort((a, b) => b.at - a.at);
		this.listed.set(file, versions);
		return versions;
	}

	async list(file: string): Promise<FileVersion[] | null> {
		if (!isRoomPath(file)) return null;
		await this.commitNow();
		return (await this.read(file)).map(shown);
	}

	async text(file: string, id: string): Promise<string | null> {
		if (!isRoomPath(file)) return null;
		// only commits of this file's list, so a guest cannot read other branches
		const version = (this.listed.get(file) ?? (await this.read(file))).find((v) => v.commit === id);
		const bytes = version && (await this.store.fileAt(id, version.path));
		const text = bytes ? decodeIfText(bytes) : null;
		return text === null ? null : toLf(text);
	}
}
