import { error } from '@sveltejs/kit';
import { InvalidJsonError, readJsonObject, type JsonObject } from '$lib/parse';

/** Parse a JSON object body; malformed JSON is 400, not 500. */
export async function readJsonBody(request: Request): Promise<JsonObject | null> {
	try {
		return await readJsonObject(request);
	} catch (err) {
		if (err instanceof InvalidJsonError) throw error(400, 'Invalid JSON');
		throw err;
	}
}
