import { likeness } from './textMerge';

/** null text for a binary */
export type NamedFile = { path: string; sha: string; text: string | null };

// comparing more files than this takes too long
const MAX_PAIRS = 1000;

const extension = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

/** new path to old; git records only an added and a removed file */
export function renamesIn(added: NamedFile[], removed: NamedFile[]): Map<string, string> {
	const renames = new Map<string, string>();
	const left = new Set(removed);
	const pair = (a: NamedFile, r: NamedFile) => {
		renames.set(a.path, r.path);
		left.delete(r);
	};
	for (const a of added) {
		const same = [...left].find((r) => a.sha === r.sha);
		if (same) pair(a, same);
	}
	if ((added.length - renames.size) * left.size > MAX_PAIRS) return renames;
	// the closest pair first, so a file that is a little like many finds its own
	const alike = added
		.filter((a) => a.text && !renames.has(a.path))
		.flatMap((a) =>
			[...left]
				.filter((r) => r.text && extension(a.path) === extension(r.path))
				.map((r) => ({ a, r, likeness: likeness(r.text!, a.text!) }))
		)
		.filter((p) => p.likeness > 0)
		.toSorted((x, y) => y.likeness - x.likeness);
	for (const { a, r } of alike) if (!renames.has(a.path) && left.has(r)) pair(a, r);
	return renames;
}
