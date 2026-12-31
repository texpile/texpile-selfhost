// The example storage: each project is a folder on this computer, at <root>/<owner>/<project>
import { watch } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { FolderStorage, Storage, StoredEntry } from './storage.ts';

const SETTLE_MS = 500;
const TEMPORARY = '.texpile-writing';

class DiskFolder implements FolderStorage {
	private readonly root: string;

	constructor(root: string) {
		this.root = root;
	}

	private at(path: string): string {
		const full = resolve(this.root, path);
		if (!full.startsWith(this.root + sep)) throw new Error(`outside the project: ${path}`);
		return full;
	}

	private async entryOf(path: string): Promise<StoredEntry | null> {
		try {
			const s = await stat(this.at(path), { bigint: true });
			return s.isFile() ? { path, version: `${s.mtimeNs}-${s.size}`, size: Number(s.size) } : null;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
			throw e;
		}
	}

	async list(): Promise<StoredEntry[]> {
		await mkdir(this.root, { recursive: true });
		const out: StoredEntry[] = [];
		const walk = async (dir: string): Promise<void> => {
			for (const e of await readdir(join(this.root, dir), { withFileTypes: true })) {
				const path = dir ? `${dir}/${e.name}` : e.name;
				if (e.isDirectory() && e.name !== '.git') await walk(path);
				else if (e.isFile() && !e.name.endsWith(TEMPORARY)) {
					const entry = await this.entryOf(path);
					if (entry) out.push(entry);
				}
			}
		};
		await walk('');
		return out;
	}

	async read(path: string): Promise<Uint8Array> {
		return readFile(this.at(path));
	}

	async write(path: string, bytes: Uint8Array, was: string | null): Promise<string | null> {
		const full = this.at(path);
		await mkdir(dirname(full), { recursive: true });
		// written beside the file and moved over it, so a crash never leaves half a file
		const temporary = `${full}${TEMPORARY}`;
		await writeFile(temporary, bytes);
		if (((await this.entryOf(path))?.version ?? null) !== was) {
			await rm(temporary);
			return null;
		}
		await rename(temporary, full);
		return (await this.entryOf(path))?.version ?? null;
	}

	async remove(path: string, was: string): Promise<boolean> {
		if ((await this.entryOf(path))?.version !== was) return false;
		await rm(this.at(path));
		// folders this leaves empty go too, as the app shows none
		for (let dir = dirname(this.at(path)); dir !== this.root; dir = dirname(dir)) {
			try {
				await rmdir(dir);
			} catch {
				break;
			}
		}
		return true;
	}

	watch(changed: () => void): () => void {
		let timer: NodeJS.Timeout | undefined;
		const watcher = watch(this.root, { recursive: true }, () => {
			clearTimeout(timer);
			timer = setTimeout(changed, SETTLE_MS);
		});
		watcher.on('error', (e) => console.log('watching stopped', this.root, String(e)));
		return () => {
			clearTimeout(timer);
			watcher.close();
		};
	}
}

// a name that is safe as one folder on any system
function folderName(name: string): string {
	return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'project';
}

export function folderStorage(root: string): Storage {
	return { open: ({ owner, name }) => new DiskFolder(resolve(root, folderName(owner), folderName(name))) };
}
