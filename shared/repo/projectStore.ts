export type StoredFile = { path: string; sha: string; size: number; mode: string };

/** a null sha deletes the path */
export type StoredChange = { path: string; mode: string; sha: string | null };

/** `path` is the one it had then */
export type StoredVersion = { commit: string; path: string; at: number; message: string; author: string | null };

/** such as a commit a force push left behind */
export class StoreMissing extends Error {}

export class StoreTooLarge extends Error {}

/** where a project lives: a GitHub repo, or a self-hosted server's storage */
export interface ProjectStore {
	head(): Promise<string>;
	files(commit: string): Promise<StoredFile[]>;
	readBlob(sha: string): Promise<Uint8Array>;
	/** a few files at a time, so they are never all in memory */
	readFiles(commit: string, files: StoredFile[], take: (file: StoredFile, bytes: Uint8Array) => Promise<void>): Promise<void>;
	/** newest first, followed through renames */
	versions(path: string): Promise<StoredVersion[]>;
	/** null when the commit does not have it */
	fileAt(commit: string, path: string): Promise<Uint8Array | null>;
	writeBlob(bytes: Uint8Array): Promise<string>;
	/** moves the branch to the new commit. Null when it moved on since `base` and nothing was written; anything less certain throws */
	commit(base: string, changes: StoredChange[], message: string, merged: string | null): Promise<string | null>;
	/** a commit the branch does not move to, for `commit` to name as `merged`. Null when `base` is gone */
	commitAside(base: string, changes: StoredChange[], message: string, merged: string | null): Promise<string | null>;
}
