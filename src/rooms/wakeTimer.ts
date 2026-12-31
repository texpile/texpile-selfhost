import type { DatabaseSync } from 'node:sqlite';

const AGAIN_MS = 60_000;

/** the time is kept on disk, so a restarted server still calls */
export class WakeTimer {
	private timer: NodeJS.Timeout | undefined;

	constructor(
		private readonly db: DatabaseSync,
		private readonly id: string,
		private readonly wake: () => Promise<void>
	) {}

	static waiting(db: DatabaseSync): string[] {
		return db
			.prepare('SELECT project_id AS id FROM wakes')
			.all()
			.map((r) => r.id as string);
	}

	private get at(): number | null {
		return (this.db.prepare('SELECT at FROM wakes WHERE project_id = ?').get(this.id)?.at as number | undefined) ?? null;
	}

	resume(): void {
		const at = this.at;
		if (at !== null) this.start(at);
	}

	set(at: number | null): void {
		this.stop();
		if (at === null) this.db.prepare('DELETE FROM wakes WHERE project_id = ?').run(this.id);
		else {
			this.db.prepare('INSERT OR REPLACE INTO wakes (project_id, at) VALUES (?, ?)').run(this.id, at);
			this.start(at);
		}
	}

	private start(at: number): void {
		this.timer = setTimeout(() => void this.ring(at), Math.max(0, at - Date.now()));
	}

	// cleared only once the room is done, as the server can stop in between
	private async ring(at: number): Promise<void> {
		try {
			await this.wake();
			if (this.at === at) this.set(null);
		} catch (e) {
			console.log('waking a room failed', this.id, String(e));
			this.set(Date.now() + AGAIN_MS);
		}
	}

	stop(): void {
		clearTimeout(this.timer);
	}
}
