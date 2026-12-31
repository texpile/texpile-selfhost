import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_CLOUD_FRAME_BYTES } from '$lib/collab/protocol';
import type { Db } from '$shared/db/db';
import { linkByRoom } from '$shared/db/projectDb';
import { CLOSE_NO_SESSION, type RoomSocket } from '$shared/room/roomSockets';
import type { Rooms } from '../rooms/rooms';

/** /session/<room id>, with the link's proof as the subprotocol */
export class Sessions {
	private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 2 * MAX_CLOUD_FRAME_BYTES });

	constructor(
		private readonly db: Db,
		private readonly rooms: Rooms
	) {}

	private accept(req: IncomingMessage, socket: Duplex, head: Buffer): WebSocket {
		let ws: WebSocket | null = null;
		this.sockets.handleUpgrade(req, socket, head, (opened) => (ws = opened));
		if (!ws) throw new Error('they left before the project was open');
		return ws;
	}

	async join(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
		const gone = () => socket.destroy();
		socket.on('error', gone);
		const roomId = req.url?.match(/^\/session\/([0-9a-f]{32})$/)?.[1];
		if (!roomId) return void socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
		const open = (): RoomSocket => {
			const ws = this.accept(req, socket, head);
			ws.binaryType = 'arraybuffer';
			return ws as unknown as RoomSocket;
		};
		const refuse = (code: number, reason: string) => {
			const ws = this.accept(req, socket, head);
			ws.on('error', gone);
			ws.close(code, reason);
		};
		try {
			const link = await linkByRoom(this.db, roomId);
			if (!link) return refuse(CLOSE_NO_SESSION, 'refused');
			const proof = (req.headers['sec-websocket-protocol'] ?? '').split(',')[0].trim();
			const refused = await this.rooms.get(link.project_id).join(roomId, proof, 'app', open);
			if (refused) refuse(refused.code, refused.reason);
		} catch (e) {
			console.log('open failed', e instanceof Error ? e.message : String(e));
			if (socket.writable) socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
		}
	}
}
