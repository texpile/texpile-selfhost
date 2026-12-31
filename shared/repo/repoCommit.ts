import type * as Y from 'yjs';
import { commentLogOf, manifestOf, textName, textOf } from '$lib/collab/session';
import { isSafeCommentEvent } from '$lib/collab/protocol';
import type { BaseFile, BaseTable } from '../storage/baseTable';
import type { ProjectStore, StoredChange } from './projectStore';
import { isRoomPath, liveAt } from '../room/roomFiles';
import { COMMENTS_FILE, lfHash, withLineEnding } from './repoText';

const NEW_FILE_MODE = '100644';

export type CommitOutcome = 'nothing' | 'committed' | 'moved';

// a text keeps the name it was first shared under, which finds a moved file's line ending
function firstPath(textName: string): string {
	return textName.slice(2).replace(/#\d+$/, '');
}

function commentLines(doc: Y.Doc): string {
	const lines = commentLogOf(doc)
		.toArray()
		.filter((line) => {
			try {
				return isSafeCommentEvent(JSON.parse(line));
			} catch {
				return false;
			}
		});
	return lines.length ? lines.join('\n') + '\n' : '';
}

type RoomChanges = { changes: StoredChange[]; changed: BaseFile[]; gone: string[] };

async function roomChanges(doc: Y.Doc, store: ProjectStore, base: BaseTable): Promise<RoomChanges> {
	const files = base.files();
	const changes: StoredChange[] = [];
	const changed: BaseFile[] = [];
	const live = new Set<string>();
	const manifest = manifestOf(doc);
	// a moved file keeps its line ending and mode
	const movedFrom = new Map<string, BaseFile>();
	for (const [path, row] of files) {
		const at = liveAt(manifest, path)?.[0];
		if (at && at !== path) movedFrom.set(at, row);
	}
	async function writeText(path: string, lfText: string, eol: '\r\n' | '\n' | null, mode: string): Promise<void> {
		const lf = await lfHash(lfText);
		if (files.get(path)?.lf === lf) return;
		const sha = await store.writeBlob(withLineEnding(lfText, eol));
		changes.push({ path, mode, sha });
		changed.push({ path, sha, mode, lf, eol });
	}
	for (const [path, entry] of [...manifest.entries()]) {
		if (entry.gone || !isRoomPath(path)) continue;
		live.add(path);
		const was = files.get(path);
		const like = was ?? movedFrom.get(path);
		const mode = like?.mode ?? NEW_FILE_MODE;
		if (entry.kind === 'text') {
			const eol = like?.eol ?? files.get(firstPath(entry.text ?? textName(path)))?.eol ?? '\n';
			await writeText(path, textOf(doc, path).toString(), eol, mode);
		} else if (entry.hash && entry.hash !== '-' && entry.hash !== was?.sha) {
			changes.push({ path, mode, sha: entry.hash });
			changed.push({ path, sha: entry.hash, mode, lf: null, eol: null });
		}
	}
	const comments = commentLines(doc);
	if (comments || files.has(COMMENTS_FILE)) await writeText(COMMENTS_FILE, comments, files.get(COMMENTS_FILE)?.eol ?? '\n', NEW_FILE_MODE);
	const gone = [...files.keys()].filter((path) => path !== COMMENTS_FILE && !live.has(path));
	for (const path of gone) changes.push({ path, mode: files.get(path)!.mode, sha: null });
	return { changes, changed, gone };
}

/** `merged` is the room's side of the merges since the last commit */
export async function commitRoom(
	doc: Y.Doc,
	store: ProjectStore,
	base: BaseTable,
	message: string,
	merged: string | null
): Promise<CommitOutcome> {
	const baseCommit = base.commit();
	if (!baseCommit) throw new Error('room has no base commit');
	const { changes, changed, gone } = await roomChanges(doc, store, base);
	if (!changes.length) return 'nothing';
	const refused = base.sending(changes);
	const next = await store.commit(baseCommit, changes, message, merged);
	if (!next) {
		refused();
		return 'moved';
	}
	base.move(next, changed, gone);
	return 'committed';
}

/** the room before a push merges into it, as a commit beside the branch */
export async function commitRoomAside(
	doc: Y.Doc,
	store: ProjectStore,
	base: BaseTable,
	message: string,
	merged: string | null
): Promise<string | null> {
	const { changes } = await roomChanges(doc, store, base);
	return changes.length ? store.commitAside(base.commit()!, changes, message, merged) : null;
}
