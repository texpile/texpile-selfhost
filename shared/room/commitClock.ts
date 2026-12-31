const QUIET_MS = 2 * 60_000;
const NONSTOP_MS = 10 * 60_000;

export class CommitClock {
	private dirtySince: number | null = null;
	private lastEdit = 0;

	/** kept in storage, so a restart does not reset the 10 minutes */
	get since(): number | null {
		return this.dirtySince;
	}

	restore(since: number): void {
		this.dirtySince = since;
		this.lastEdit = Math.max(this.lastEdit, since);
	}

	edited(now = Date.now()): void {
		this.dirtySince ??= now;
		this.lastEdit = now;
	}

	get dirty(): boolean {
		return this.dirtySince !== null;
	}

	due(): number | null {
		return this.dirtySince === null ? null : Math.min(this.lastEdit + QUIET_MS, this.dirtySince + NONSTOP_MS);
	}

	/** an edit after `at` waits for the next commit */
	committed(at: number): void {
		this.dirtySince = this.lastEdit > at ? at : null;
	}
}
