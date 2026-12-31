import { mergeOntoKeepingRight, resolveMergeOnto, type MergeEdit } from '$lib/diff/comparison/mergeResolve';
import { DiffTooBigError } from '$lib/diff/iterables/diffTooBigError';
import { diffInts } from '$lib/diff/iterables/diffIterableUtil';
import { spliceDiff } from '$lib/collab/spliceDiff';

/** `keptRoom`: some of the push was left out for words the room changed too */
export type TextMerge = { edits: MergeEdit[]; keptRoom: boolean };

// a word merge of more than this takes too long
const MAX_WORD_MERGE = 20_000;
// below this a passage was rewritten, and a word merge would jumble the two
const SAME_PASSAGE = 0.5;

/** lines [from, to) of the base became lines [at, end) of the other text */
type Hunk = { from: number; to: number; at: number; end: number };

class Lines {
	readonly ids: Int32Array;
	private readonly starts: number[] = [0];

	constructor(
		private readonly text: string,
		known: Map<string, number>
	) {
		const ids: number[] = [];
		for (let at = 0; at < text.length;) {
			const nl = text.indexOf('\n', at);
			const end = nl < 0 ? text.length : nl + 1;
			const line = text.slice(at, end);
			let id = known.get(line);
			if (id === undefined) known.set(line, (id = known.size));
			ids.push(id);
			this.starts.push(end);
			at = end;
		}
		this.ids = Int32Array.from(ids);
	}

	offset(line: number): number {
		return this.starts[line];
	}

	slice(from: number, to: number): string {
		return this.text.slice(this.starts[from], this.starts[to]);
	}
}

function hunksOf(base: Lines, other: Lines): Hunk[] {
	try {
		return [...diffInts(base.ids, other.ids).changes()].map((r) => ({ from: r.start1, to: r.end1, at: r.start2, end: r.end2 }));
	} catch (e) {
		if (!(e instanceof DiffTooBigError)) throw e;
		return [{ from: 0, to: base.ids.length, at: 0, end: other.ids.length }];
	}
}

// at one place an insertion comes before the lines the other side changed
function startsBefore(a: Hunk, b: Hunk): boolean {
	return a.from !== b.from ? a.from < b.from : a.to <= b.to;
}

function wordCounts(text: string): Map<string, number> {
	const counts = new Map<string, number>();
	for (const w of text.match(/[\p{L}\p{N}]+/gu) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1);
	return counts;
}

/** 0 to 1, by words */
function sharedPart(a: string, b: string): number {
	const [inA, inB] = [wordCounts(a), wordCounts(b)];
	let shared = 0;
	let total = 0;
	for (const [w, n] of inA) {
		shared += Math.min(n, inB.get(w) ?? 0);
		total += n;
	}
	let other = 0;
	for (const n of inB.values()) other += n;
	return shared / Math.max(total, other, 1);
}

/** 0 when neither text is an edit of the other */
export function likeness(a: string, b: string): number {
	const part = sharedPart(a, b);
	return part >= SAME_PASSAGE ? part : 0;
}

function wordMergeable(base: string, pushed: string, room: string): boolean {
	return Math.max(base.length, pushed.length, room.length) <= MAX_WORD_MERGE && likeness(base, pushed) > 0;
}

// word by word where it can be, so carets and comments stay put
function pushedEdits(base: string, pushed: string): MergeEdit[] {
	const words = wordMergeable(base, pushed, base) ? mergeOntoKeepingRight(pushed, base, base) : null;
	if (words) return words;
	const splice = spliceDiff(base, pushed);
	return splice ? [{ from: splice.index, to: splice.index + splice.remove, insert: splice.insert }] : [];
}

function bothChanged(base: string, pushed: string, room: string): TextMerge {
	if (pushed === room) return { edits: [], keptRoom: false };
	if (!base) return { edits: [{ from: room.length, to: room.length, insert: pushed }], keptRoom: false };
	if (!wordMergeable(base, pushed, room)) return { edits: [], keptRoom: true };
	const clean = resolveMergeOnto(pushed, base, room);
	return clean ? { edits: clean, keptRoom: false } : { edits: mergeOntoKeepingRight(pushed, base, room) ?? [], keptRoom: true };
}

/** where both changed the same words, the room's stay */
export function mergePushedText(base: string, pushed: string, room: string): TextMerge {
	const known = new Map<string, number>();
	const b = new Lines(base, known);
	const p = new Lines(pushed, known);
	const r = new Lines(room, known);
	const theirs = hunksOf(b, p);
	const ours = hunksOf(b, r);
	const edits: MergeEdit[] = [];
	let keptRoom = false;
	// line offsets from the base
	let shiftP = 0;
	let shiftR = 0;
	let i = 0;
	let j = 0;
	while (i < theirs.length) {
		const theirsFirst = j >= ours.length || startsBefore(theirs[i], ours[j]);
		const { from } = theirsFirst ? theirs[i] : ours[j];
		let { to } = theirsFirst ? theirs[i] : ours[j];
		const meets = (h: Hunk | undefined) => h && (h.from < to || (h.from === from && h.to === from && to === from));
		const pushedFrom = from + shiftP;
		const roomFrom = from + shiftR;
		const [firstI, firstJ] = [i, j];
		if (theirsFirst) shiftP = theirs[i].end - theirs[i++].to;
		else shiftR = ours[j].end - ours[j++].to;
		for (;;) {
			if (meets(theirs[i])) {
				to = Math.max(to, theirs[i].to);
				shiftP = theirs[i].end - theirs[i++].to;
			} else if (meets(ours[j])) {
				to = Math.max(to, ours[j].to);
				shiftR = ours[j].end - ours[j++].to;
			} else break;
		}
		if (i === firstI) continue;
		const was = b.slice(from, to);
		const now = p.slice(pushedFrom, to + shiftP);
		const merged = j === firstJ ? { edits: pushedEdits(was, now), keptRoom: false } : bothChanged(was, now, r.slice(roomFrom, to + shiftR));
		const at = r.offset(roomFrom);
		for (const e of merged.edits) edits.push({ from: at + e.from, to: at + e.to, insert: e.insert });
		keptRoom ||= merged.keptRoom;
	}
	return { edits, keptRoom };
}
