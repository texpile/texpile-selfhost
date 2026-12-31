import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ServerOptions } from '../template/texpile-server.js';
import { ServerData } from './data/serverData';
import { Api } from './http/api';
import { Sessions } from './http/sessions';
import { Rooms } from './rooms/rooms';
import { runUserCommand } from './users/userCommands';
import { Users } from './users/users';

const UPLOAD_MS = 30 * 60_000;
const STOP_MS = 20_000;

export async function run({
	storage,
	name = 'Texpile server',
	port = 8799,
	host = '127.0.0.1',
	data: dir = 'data'
}: ServerOptions): Promise<void> {
	const data = new ServerData(dir);
	const users = new Users(data.sqlite);
	const command = process.argv.slice(2);
	if (command.length) {
		runUserCommand(users, command);
		return data.close();
	}
	const rooms = new Rooms(data, users, storage);
	const api = new Api(name, data, users, rooms, storage);
	await api.start();
	const sessions = new Sessions(data.db, rooms);
	const server = createServer((req, res) => void api.answer(req, res).catch(() => res.destroy()));
	server.requestTimeout = UPLOAD_MS;
	server.on('upgrade', (req, socket, head) => void sessions.join(req, socket, head));
	server.listen(port, host, () => console.log(`${name} is on http://${host}:${(server.address() as AddressInfo).port}`));
	let stopping = false;
	const stop = async () => {
		if (stopping) return;
		stopping = true;
		// what is not saved by then is kept for the next start
		setTimeout(() => process.exit(1), STOP_MS).unref();
		server.close();
		await rooms.stop();
		data.close();
		process.exit(0);
	};
	process.on('SIGINT', () => void stop());
	process.on('SIGTERM', () => void stop());
}
