export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string
	) {
		super(code);
	}
}

export function apiError(e: unknown): Response {
	if (e instanceof ApiError) return Response.json({ error: e.code }, { status: e.status });
	console.log('api failed', e instanceof Error ? e.message : String(e));
	return Response.json({ error: 'server' }, { status: 500 });
}

export async function bodyOf<T>(request: Request): Promise<T> {
	try {
		return (await request.json()) as T;
	} catch {
		throw new ApiError(400, 'bad-body');
	}
}
