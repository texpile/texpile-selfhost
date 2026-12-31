import type { Storage } from './storage.ts';

export type ServerOptions = {
	storage: Storage;
	/** what people see in Texpile */
	name?: string;
	port?: number;
	/** the address to listen on; the default answers this computer only, for a proxy that adds HTTPS */
	host?: string;
	/** the server's own folder: users, links and the edits not saved yet */
	data?: string;
};

/** start the server, or run the command given to it, such as `add-user maya` */
export function run(options: ServerOptions): Promise<void>;
