import { gitBlobHash } from '$lib/overleaf/mirror/gitBlobHash';
import { MixedEol, detectEol, toLf } from '$lib/workspace/edits/lineEndings';

export const CONFIG_FILE = '.texpile/config.json';
export const SNIPPETS_FILE = '.texpile/snippets.json';
export const COMMENTS_FILE = '.texpile/comments.jsonl';

const utf8 = new TextEncoder();

/** the git hash of the LF form */
export function lfHash(lfText: string): Promise<string> {
	return gitBlobHash(utf8.encode(lfText));
}

/** a file that mixes them takes its more common one */
export function lineEnding(raw: string): '\r\n' | '\n' {
	const eol = detectEol(raw);
	return eol instanceof MixedEol ? eol.dominant : eol;
}

export function withLineEnding(lfText: string, eol: '\r\n' | '\n' | null): Uint8Array {
	return utf8.encode(eol === '\r\n' ? lfText.replace(/\n/g, '\r\n') : lfText);
}

export { toLf };
