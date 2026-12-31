import { seal, unseal } from '$lib/collab/e2e/seal';

const keys = new Map<string, Promise<CryptoKey>>();

function keyOf(secret: string): Promise<CryptoKey> {
	let key = keys.get(secret);
	if (!key) {
		key = crypto.subtle.importKey(
			'raw',
			Uint8Array.from(atob(secret), (c) => c.charCodeAt(0)),
			'AES-GCM',
			false,
			['encrypt', 'decrypt']
		);
		keys.set(secret, key);
	}
	return key;
}

function b64(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

export async function sealCode(secret: string, code: string): Promise<string> {
	return b64(await seal(await keyOf(secret), new TextEncoder().encode(code)));
}

export async function unsealCode(secret: string, sealed: string): Promise<string> {
	return new TextDecoder().decode(
		await unseal(
			await keyOf(secret),
			Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0))
		)
	);
}
