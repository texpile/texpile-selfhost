import type * as Y from 'yjs';
import { commentLogOf, freeTextName, manifestOf, metaOf, textEntry } from '$lib/collab/session';
import { SEED_ORIGIN } from '$lib/collab/sharedFiles';
import type { BaseTable } from '../storage/baseTable';
import type { ProjectStore } from './projectStore';
import { commandsOf, extraFiles, keptFiles, mainOf, readRepoFiles } from './repoRead';
import { COMMENTS_FILE, CONFIG_FILE, SNIPPETS_FILE } from './repoText';

export async function loadRepo(doc: Y.Doc, store: ProjectStore, base: BaseTable, folderName: string): Promise<void> {
	const head = await store.head();
	const all = await store.files(head);
	const files = await readRepoFiles(store, head, keptFiles(all));
	const extras = await readRepoFiles(store, head, extraFiles(all));
	doc.transact(() => {
		const manifest = manifestOf(doc);
		const taken = new Set<string>();
		const rev = Date.now();
		for (const [path, f] of files) {
			if (path === COMMENTS_FILE) continue;
			if (f.text === null) {
				manifest.set(path, { kind: 'binary', size: f.size, rev, hash: f.row.sha });
				continue;
			}
			const name = freeTextName(path, taken);
			taken.add(name);
			doc.getText(name).insert(0, f.text);
			manifest.set(path, textEntry(path, name, f.size));
		}
		const comments = files.get(COMMENTS_FILE)?.text;
		if (comments) commentLogOf(doc).push(comments.split('\n').filter((line) => line.trim()));
		const meta = metaOf(doc);
		meta.set('folderName', folderName);
		meta.set('hashes', 1);
		meta.set('cloud', 1);
		const main = mainOf(extras.get(CONFIG_FILE)?.text);
		if (main) meta.set('mainFile', main);
		const commands = commandsOf(extras.get(CONFIG_FILE)?.text);
		if (commands) meta.set('compileCommands', commands);
		const snippets = extras.get(SNIPPETS_FILE)?.text;
		if (snippets) meta.set('folderSnippets', snippets);
	}, SEED_ORIGIN);
	base.clear();
	base.move(
		head,
		[...files.values()].map((f) => f.row),
		[]
	);
}
