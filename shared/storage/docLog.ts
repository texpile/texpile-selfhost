import * as Y from 'yjs';
import type { ChunkTable } from './chunkTable';

const FLUSH_MS = 1000;

/** updates are appended each second and folded into one snapshot after each commit */
export class DocLog {
	private pending: Uint8Array[] = [];
	private timer: ReturnType<typeof setTimeout> | null = null;
	private next = 0;

	constructor(private readonly table: ChunkTable) {}

	/** true when the log holds edits no commit has taken */
	load(doc: Y.Doc): boolean {
		const names = this.table.names();
		Y.transact(doc, () => {
			for (const name of names) {
				const update = this.table.get(name);
				if (update) Y.applyUpdate(doc, update);
			}
		});
		this.next = names.length;
		return names.length > 1;
	}

	record(update: Uint8Array): void {
		this.pending.push(update);
		this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
	}

	flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		if (!this.pending.length) return;
		const update = Y.mergeUpdates(this.pending);
		this.table.sql.atomic(() => this.table.put(String(this.next++).padStart(12, '0'), update));
		this.pending = [];
	}

	compact(doc: Y.Doc): void {
		const snapshot = Y.encodeStateAsUpdate(doc);
		this.table.sql.atomic(() => {
			this.clear();
			this.table.put(String(0).padStart(12, '0'), snapshot);
		});
		this.next = 1;
	}

	clear(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.pending = [];
		this.table.clear();
		this.next = 0;
	}
}
