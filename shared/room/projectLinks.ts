import { deriveSessionKeys, sha256Hex } from '$lib/collab/e2e/keys';
import { unsealCode } from '../db/codeSeal';
import type { Db } from '../db/db';
import { linkByRoom } from '../db/projectDb';
import type { LinkKeys } from './roomSockets';

/** the keys of each code are derived once */
export class ProjectLinks {
	private readonly known = new Map<string, LinkKeys>();

	constructor(
		private readonly db: Db,
		private readonly codeKey: string,
		private readonly projectId: string
	) {}

	async link(roomId: string): Promise<LinkKeys | null> {
		const known = this.known.get(roomId);
		if (known) return known;
		const row = await linkByRoom(this.db, roomId);
		if (!row || row.project_id !== this.projectId) return null;
		const keys = await deriveSessionKeys(await unsealCode(this.codeKey, row.code));
		const link: LinkKeys = { roomId, name: row.name, role: row.role, proofHash: await sha256Hex(keys.joinProof), key: keys.contentKey };
		this.known.set(roomId, link);
		return link;
	}

	forget(roomId: string): void {
		this.known.delete(roomId);
	}
}
