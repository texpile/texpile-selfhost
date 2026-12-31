const EDITS_BY = 'Edits by ';

/** "Edits by Ana Lopez and Louis" */
export function commitMessage(editors: string[]): string {
	if (!editors.length) return 'Edits in Texpile';
	const names = [...editors].sort((a, b) => a.localeCompare(b));
	const last = names.pop()!;
	return `${EDITS_BY}${names.length ? `${names.join(', ')} and ${last}` : last}`;
}

export function asideMessage(editors: string[]): string {
	return `${commitMessage(editors)} (before merge)`;
}

/** null for a commit from outside */
export function editorsIn(message: string): string | null {
	return message.startsWith(EDITS_BY) ? message.slice(EDITS_BY.length) : null;
}
