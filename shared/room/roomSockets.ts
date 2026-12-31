import * as decoding from 'lib0/decoding';
import { PING, PONG } from '$lib/collab/connectionWatch';
import { seal, unseal } from '$lib/collab/e2e/seal';
import { gunzip } from '$lib/collab/compress';
import { FrameType, MAX_CLOUD_FRAME_BYTES, decodeFrame, type Frame } from '$lib/collab/protocol';

// the app reads these as final
export const CLOSE_NO_SESSION = 4003;
export const CLOSE_FULL = 4006;
export const CLOSE_HOST_ENDED = 4001;
export const CLOSE_PAUSED = 4011;
export const CLOSE_TOO_LARGE = 4012;

const LAST_EDITS_MS = 3000;

// y-protocols: 0 is a state vector, 1 and 2 carry changes
const SYNC_STEP_1 = 0;

export type LinkKeys = { roomId: string; name: string; role: 'edit' | 'view'; proofHash: string; key: CryptoKey };

export type RoomMember = LinkKeys & {
	client: 'app' | 'browser';
	/** after a change to Can view, edits typed before it still count */
	editsUntil?: number;
};

/** the part Cloudflare's and Node's WebSocket share */
export interface RoomSocket {
	send(data: string | Uint8Array<ArrayBuffer>): void;
	close(code: number, reason: string): void;
	addEventListener(type: 'message', listener: (ev: { data: string | ArrayBuffer }) => void): void;
	addEventListener(type: 'close' | 'error', listener: () => void): void;
}

function originMarked(origin: 0 | 1, frame: Uint8Array): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(frame.byteLength + 1);
	out[0] = origin;
	out.set(frame, 1);
	return out;
}

async function frameOf(packed: Uint8Array): Promise<Frame | null> {
	try {
		return decodeFrame(packed[0] === 1 ? await gunzip(packed.subarray(1)) : packed.subarray(1));
	} catch {
		return null;
	}
}

function editorsOnly(frame: Frame): boolean {
	if (frame.type === FrameType.UPLOAD) return true;
	if (frame.type === FrameType.CONTROL) return ['file-op', 'versions', 'version-text'].includes(frame.payload.kind);
	if (frame.type === FrameType.SYNC) return decoding.readVarUint(decoding.createDecoder(frame.payload)) !== SYNC_STEP_1;
	return false;
}

/** each link has its own code, so a frame is opened with the sender's key and sealed again for every other link */
export class RoomSockets {
	private readonly members = new Map<RoomSocket, RoomMember>();
	// keeps frames in order through the async crypto
	private pipe: Promise<void> = Promise.resolve();
	/** Yjs client id to link name, for the commit message */
	private readonly clientLinks = new Map<number, string>();
	readonly roomKey: Promise<CryptoKey> = crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

	constructor(private readonly toHost: (sealed: Uint8Array) => void) {}

	get size(): number {
		return this.members.size;
	}

	get people(): RoomMember[] {
		return [...this.members.values()];
	}

	add(ws: RoomSocket, link: LinkKeys, client: RoomMember['client']): void {
		this.members.set(ws, { ...link, client });
		ws.addEventListener('message', (ev) => {
			if (ev.data === PING) ws.send(PONG);
			if (typeof ev.data === 'string' || ev.data.byteLength > MAX_CLOUD_FRAME_BYTES) return;
			this.fromGuest(ws, new Uint8Array(ev.data));
		});
		if (link.role === 'view') ws.send(JSON.stringify({ t: 'role', role: 'view' }));
	}

	remove(ws: RoomSocket): boolean {
		return this.members.delete(ws);
	}

	nameOf(clientId: number): string | null {
		return this.clientLinks.get(clientId) ?? null;
	}

	notice(n: { t: string; count?: number }): void {
		const text = JSON.stringify(n);
		for (const ws of this.members.keys()) ws.send(text);
	}

	changeRole(roomId: string, role: LinkKeys['role']): void {
		for (const [ws, link] of this.members) {
			if (link.roomId !== roomId || link.role === role) continue;
			this.members.set(ws, { ...link, role, editsUntil: role === 'view' ? Date.now() + LAST_EDITS_MS : undefined });
			ws.send(JSON.stringify({ t: 'role', role }));
		}
	}

	close(code: number, reason: string, roomId?: string): void {
		for (const [ws, link] of [...this.members]) {
			if (roomId && link.roomId !== roomId) continue;
			this.members.delete(ws);
			ws.close(code, reason);
		}
	}

	private run(work: () => Promise<void>): void {
		this.pipe = this.pipe.then(work).catch((e) => console.log('frame dropped', e instanceof Error ? e.message : String(e)));
	}

	private async sendAll(origin: 0 | 1, packed: Uint8Array, except?: RoomSocket): Promise<void> {
		const sealed = new Map<CryptoKey, Uint8Array<ArrayBuffer>>();
		for (const [ws, link] of this.members) {
			if (ws === except) continue;
			let out = sealed.get(link.key);
			if (!out) sealed.set(link.key, (out = originMarked(origin, await seal(link.key, packed))));
			ws.send(out);
		}
	}

	private fromGuest(ws: RoomSocket, sealedFrame: Uint8Array): void {
		this.run(async () => {
			const link = this.members.get(ws);
			if (!link) return;
			const packed = await unseal(link.key, sealedFrame).catch(() => null);
			if (!packed) return;
			const frame = await frameOf(packed);
			const edits = link.role === 'edit' || Date.now() < (link.editsUntil ?? 0);
			if (!frame || (!edits && editorsOnly(frame))) return;
			if (edits && frame.type === FrameType.SYNC) this.clientLinks.set(frame.from, link.name);
			// people ask for an uploaded file when they need it
			if (frame.type !== FrameType.UPLOAD) await this.sendAll(0, packed, ws);
			this.toHost(await seal(await this.roomKey, packed));
		});
	}

	fromHost(sealedFrame: Uint8Array): void {
		this.run(async () => {
			const packed = await unseal(await this.roomKey, sealedFrame);
			await this.sendAll(1, packed);
		});
	}
}
