import type * as Y from 'yjs';
import { commentLogOf, freeTextName, manifestOf, metaOf, textEntry, textName, type ManifestEntry } from '$lib/collab/session';
import type { BaseFile, BaseTable } from '../storage/baseTable';
import { deleteRoomPath, liveAt, moveRoomPath } from '../room/roomFiles';
import { StoreMissing, type ProjectStore, type StoredFile } from './projectStore';
import { commandsOf, extraFiles, keptFiles, mainOf, readRepoFiles, type RepoFile } from './repoRead';
import { renamesIn } from './repoRenames';
import { COMMENTS_FILE, CONFIG_FILE, SNIPPETS_FILE, lfHash } from './repoText';
import { mergePushedText } from './textMerge';

/** a push merged into the room: no one's edit, and it starts no commit */
export const OUTSIDE_ORIGIN = 'outside-push';

function textAt(doc: Y.Doc, path: string, entry: ManifestEntry): Y.Text {
	return doc.getText(entry.text ?? textName(path));
}

/** true when the room's words stayed over some of the pushed ones */
function mergeText(t: Y.Text, base: string, pushed: string): boolean {
	const { edits, keptRoom } = mergePushedText(base, pushed, t.toString());
	// one delta, as thousands of single edits would each look their place up
	const delta: ({ retain: number } | { delete: number } | { insert: string })[] = [];
	let at = 0;
	for (const e of edits) {
		if (e.from > at) delta.push({ retain: e.from - at });
		if (e.insert) delta.push({ insert: e.insert });
		if (e.to > e.from) delta.push({ delete: e.to - e.from });
		at = e.to;
	}
	if (delta.length) t.applyDelta(delta, { sanitize: false });
	return keptRoom;
}

function takenNames(manifest: Y.Map<ManifestEntry>): Set<string> {
	const names = new Set<string>();
	for (const [path, e] of manifest.entries()) if (e.kind === 'text') names.add(e.text ?? textName(path));
	return names;
}

function setPushed(doc: Y.Doc, path: string, f: RepoFile): void {
	const manifest = manifestOf(doc);
	const old = manifest.get(path);
	if (old && !old.gone && old.kind === 'text') {
		const t = textAt(doc, path, old);
		if (t.length) t.delete(0, t.length);
	}
	if (f.text === null) {
		manifest.set(path, { kind: 'binary', size: f.size, rev: Math.max(Date.now(), (old?.rev ?? 0) + 1), hash: f.row.sha });
		return;
	}
	const name = old && !old.gone && old.kind === 'text' ? (old.text ?? textName(path)) : freeTextName(path, takenNames(manifest));
	const t = doc.getText(name);
	if (t.length) t.delete(0, t.length);
	t.insert(0, f.text);
	manifest.set(path, textEntry(path, name, f.size));
}

// a base lost to a force push reads as empty, so the room keeps its words
function orNothing<T>(empty: T): (e: unknown) => T {
	return (e) => {
		if (e instanceof StoreMissing) return empty;
		throw e;
	};
}

function asStored(row: BaseFile): StoredFile {
	return { path: row.path, sha: row.sha, mode: row.mode, size: 0 };
}

async function changedInRoom(doc: Y.Doc, was: Map<string, BaseFile>, paths: string[]): Promise<Set<string>> {
	const manifest = manifestOf(doc);
	const out = new Set<string>();
	for (const path of paths) {
		const row = was.get(path);
		const live = liveAt(manifest, path);
		if (!row || !live) {
			if (row || live) out.add(path);
			continue;
		}
		const [at, entry] = live;
		if (entry.kind === 'text' ? row.lf !== (await lfHash(textAt(doc, at, entry).toString())) : entry.hash !== row.sha) out.add(path);
	}
	return out;
}

/** returns the files where the room's side stayed. `bothChanged` runs first when a file changed on both sides */
export async function mergeOutside(doc: Y.Doc, store: ProjectStore, base: BaseTable, bothChanged: () => Promise<void>): Promise<string[]> {
	const from = base.commit();
	const head = await store.head();
	if (!from || head === from) return [];
	const all = await store.files(head);
	const pushed = new Map(keptFiles(all).map((f) => [f.path, f]));
	const was = base.files();
	const changed = [...pushed.values()].filter((f) => was.get(f.path)?.sha !== f.sha);
	const theirs = await readRepoFiles(store, head, changed);
	const removed = [...was.keys()].filter((path) => !pushed.has(path));
	const bases = await readRepoFiles(
		store,
		from,
		[...removed, ...changed.map((f) => f.path)].flatMap((path) => {
			const row = was.get(path);
			return row?.lf ? [asStored(row)] : [];
		})
	).catch(orNothing(new Map<string, RepoFile>()));
	// only when the push changed them, so it does not undo a choice made in the room
	const before = new Map(extraFiles(await store.files(from).catch(orNothing<StoredFile[]>([]))).map((f) => [f.path, f.sha]));
	const extras = await readRepoFiles(
		store,
		head,
		extraFiles(all).filter((f) => before.get(f.path) !== f.sha)
	);
	const renames = renamesIn(
		changed.flatMap((f) => (was.has(f.path) || !theirs.has(f.path) ? [] : [{ ...f, text: theirs.get(f.path)!.text }])),
		removed.map((path) => ({ path, sha: was.get(path)!.sha, text: bases.get(path)?.text ?? null }))
	);
	const manifest = manifestOf(doc);
	const others = [
		...removed.filter((path) => !base.wasSent(path, null)),
		...changed.filter((f) => f.path !== COMMENTS_FILE && !base.wasSent(f.path, f.sha)).map((f) => f.path)
	];
	if ((await changedInRoom(doc, was, others)).size) await bothChanged();
	// before the edits, as a hash needs an await
	const roomChanged = await changedInRoom(doc, was, [...removed, ...changed.map((f) => f.path)]);

	const kept = new Set<string>();
	doc.transact(() => {
		const moved = new Set<string>();
		for (const f of changed) {
			const t = theirs.get(f.path);
			if (!t || f.path === COMMENTS_FILE || base.wasSent(f.path, f.sha)) continue;
			let path = f.path;
			if (!was.has(path)) {
				const source = renames.get(path);
				const live = source ? liveAt(manifest, source) : null;
				if (!live || !moveRoomPath(doc, live[0], path)) {
					const mine = manifest.get(path);
					if (!mine || mine.gone) setPushed(doc, path, t);
					else if (mine.kind === 'text' ? textAt(doc, path, mine).toString() !== t.text : mine.hash !== f.sha) kept.add(path);
					continue;
				}
				moved.add(source!);
				path = source!;
				if (was.get(path)!.sha === f.sha) continue;
			}
			const live = liveAt(manifest, path);
			if (!live) {
				kept.add(path);
				continue;
			}
			const [at, entry] = live;
			const baseText = bases.get(path)?.text;
			if (entry.kind === 'text' && t.text !== null && baseText != null) {
				if (mergeText(textAt(doc, at, entry), baseText, t.text)) kept.add(at);
			} else if (!roomChanged.has(path)) setPushed(doc, at, t);
			else if (entry.kind === 'text' || entry.hash !== f.sha) kept.add(at);
		}
		for (const path of removed) {
			const live = moved.has(path) || base.wasSent(path, null) ? null : liveAt(manifest, path);
			if (!live) continue;
			if (!roomChanged.has(path)) deleteRoomPath(doc, live[0]);
			else kept.add(live[0]);
		}
		const comments = theirs.get(COMMENTS_FILE)?.text;
		if (comments) {
			const log = commentLogOf(doc);
			const have = new Set(log.toArray());
			const fresh = comments.split('\n').filter((line) => line.trim() && !have.has(line));
			if (fresh.length) log.push(fresh);
		}
		const meta = metaOf(doc);
		const main = mainOf(extras.get(CONFIG_FILE)?.text);
		if (main && meta.get('mainFile') !== main) meta.set('mainFile', main);
		if (extras.has(CONFIG_FILE)) {
			const commands = commandsOf(extras.get(CONFIG_FILE)?.text);
			if ((meta.get('compileCommands') ?? '') !== commands) meta.set('compileCommands', commands);
		}
		const snippets = extras.get(SNIPPETS_FILE)?.text;
		if (snippets && meta.get('folderSnippets') !== snippets) meta.set('folderSnippets', snippets);
	}, OUTSIDE_ORIGIN);

	base.move(
		head,
		[...theirs.values()].map((f) => f.row),
		[...removed, ...changed.filter((f) => !theirs.has(f.path) && was.has(f.path)).map((f) => f.path)]
	);
	return [...kept];
}
