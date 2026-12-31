import type * as Y from 'yjs';
import { CollabSession } from '$lib/collab/session';
import { MAX_CLOUD_FRAME_BYTES, type ControlPayload, type RelayNotice } from '$lib/collab/protocol';
import type { Transport, TransportStatus } from '$lib/collab/transport';
import type { ProjectStore } from '../repo/projectStore';
import { deleteRoomPath, moveRoomPath, readRoomFile, writeRoomFile } from './roomFiles';
import type { RoomVersions } from './roomVersions';

class RoomTransport implements Transport {
	onMessage: ((frame: Uint8Array, fromHost: boolean) => void) | null = null;
	onNotice: ((n: RelayNotice) => void) | null = null;
	onStatus: ((s: TransportStatus, detail?: string) => void) | null = null;

	constructor(readonly send: (frame: Uint8Array<ArrayBuffer>) => void) {}

	close(): void {}
}

/** the app's own session host, run by the room */
export class RoomHost {
	private readonly transport: RoomTransport;
	private readonly session: CollabSession;
	// files a push was partly left out of, until someone is here to hear it
	private readonly kept = new Set<string>();

	constructor(
		private readonly doc: Y.Doc,
		key: CryptoKey,
		store: ProjectStore,
		private readonly versions: RoomVersions,
		send: (frame: Uint8Array<ArrayBuffer>) => void,
		private readonly onEditor: (clientId: number) => void
	) {
		this.transport = new RoomTransport(send);
		const session = new CollabSession({
			doc,
			transport: this.transport,
			key,
			role: 'host',
			user: { name: 'Texpile', color: '#808080' },
			maxFrameBytes: MAX_CLOUD_FRAME_BYTES,
			events: {
				onPeersChange: () => this.tellKept(),
				onBlobRequest: (name, from) => {
					if (!name.startsWith('f:')) return;
					void readRoomFile(doc, store, name.slice(2))
						.then((file) => file && session.sendBlob(name, file.rev, file.bytes, from))
						.catch(() => {});
				},
				onUpload: (path, bytes) => {
					void writeRoomFile(doc, store, path, bytes).catch(() => {});
				},
				onControl: (payload, from) => {
					if (payload.kind !== 'file-op') return void this.answerVersions(payload, from);
					if (payload.op === 'delete') deleteRoomPath(doc, payload.from);
					else if (payload.to) moveRoomPath(doc, payload.from, payload.to);
				}
			}
		});
		// keeps the room itself out of the faces in the title bar
		session.awareness.setLocalState({ role: 'host' });
		this.session = session;
		doc.on('update', this.noteEditor);
		this.transport.onStatus?.('connected');
	}

	private async answerVersions(ask: ControlPayload, from: number): Promise<void> {
		const failed = (e: unknown) => {
			console.log('versions failed', String(e));
			return null;
		};
		if (ask.kind === 'versions') {
			const versions = await this.versions.list(ask.file).catch(failed);
			this.session.sendControl({ kind: 'versions-result', reqId: ask.reqId, versions }, from);
		} else if (ask.kind === 'version-text') {
			const text = await this.versions.text(ask.file, ask.id).catch(failed);
			this.session.sendControl({ kind: 'version-text-result', reqId: ask.reqId, text }, from);
		}
	}

	pushKept(files: string[]): void {
		for (const f of files) this.kept.add(f);
		this.tellKept();
	}

	private tellKept(): void {
		if (!this.kept.size || !this.session?.peers.size) return;
		this.session.sendControl({ kind: 'push-kept', files: [...this.kept] });
		this.kept.clear();
	}

	private noteEditor = (_update: Uint8Array, origin: unknown) => {
		const from = this.session.senderOf(origin);
		if (from !== null) this.onEditor(from);
	};

	receive(frame: Uint8Array): void {
		this.transport.onMessage?.(frame, false);
	}

	destroy(): void {
		this.doc.off('update', this.noteEditor);
		this.session.destroy();
	}
}
