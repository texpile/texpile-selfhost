/** a file in the storage. `version` is any text that changes whenever the file does, such as an ETag */
export type StoredEntry = { path: string; version: string; size: number };

/** one project's files. Paths use forward slashes and start at the project's folder */
export interface FolderStorage {
	list(): Promise<StoredEntry[]>;
	read(path: string): Promise<Uint8Array>;
	/** write the file if it is still at version `was`, where null means there is no such file yet. Returns the new
	 *  version, or null when somebody else changed the file */
	write(path: string, bytes: Uint8Array, was: string | null): Promise<string | null>;
	/** delete the file if it is still at version `was`. Returns false when somebody else changed it */
	remove(path: string, was: string): Promise<boolean>;
	/** optional: call `changed` when a file may have changed outside Texpile. Returns a function that stops it */
	watch?(changed: () => void): () => void;
}

export type StoredProject = { id: string; name: string; owner: string };

/** where a server keeps its projects. Write one of these for your own storage */
export interface Storage {
	open(project: StoredProject): FolderStorage;
}
