import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { destroyProfileStorage, getProfileDb, newId } from '$lib/server/db';
import {
	NAME_CIPHER_PREFIX,
	UNREADABLE_NAME,
	resetNameCryptoKeyCache
} from '$lib/server/nameCrypto';
import { tags } from '$lib/server/schema';
import { insertMediaFromStream, listMedia } from '$lib/server/media';
import { tagFilterIds } from '$lib/media/libraryNav';
import {
	assignTags,
	createTag,
	deleteTag,
	listTags,
	renameTag,
	unassignTags
} from '$lib/server/tags';
import { Readable } from 'node:stream';

function streamOf(text: string): Readable {
	return Readable.from([Buffer.from(text)]);
}

describe('tags', () => {
	let profileId = '';

	beforeEach(() => {
		resetNameCryptoKeyCache();
		profileId = newId();
	});

	afterEach(() => {
		destroyProfileStorage(profileId);
	});

	test('create rename assign unassign delete', async () => {
		expect(() => createTag(profileId, '  ')).toThrow('Tag name is required');
		const tag = createTag(profileId, 'Beach', 'tag');
		expect(tag.name).toBe('Beach');
		expect(tag.kind).toBe('tag');
		expect(() => createTag(profileId, 'beach')).toThrow('already exists');
		const person = createTag(profileId, 'Ada', 'person');
		expect(person.kind).toBe('person');

		const renamed = renameTag(profileId, tag.id, 'Coast');
		expect(renamed.name).toBe('Coast');
		expect(() => renameTag(profileId, tag.id, '  ')).toThrow('required');
		expect(() => renameTag(profileId, 'missing', 'X')).toThrow('not found');

		const media = await insertMediaFromStream(profileId, {
			originalName: 'a.jpg',
			mimeType: 'image/jpeg',
			mediaType: 'image',
			albumId: null,
			width: 1,
			height: 1,
			body: streamOf('bytes')
		});
		assignTags(profileId, [media.id], tag.id);
		assignTags(profileId, [media.id], person.id);
		expect(listMedia(profileId, { albumId: 'untagged' }).total).toBe(0);
		expect(listTags(profileId).find((t) => t.id === tag.id)?.media_count).toBe(1);
		expect(
			listMedia(profileId, { albumId: tagFilterIds([tag.id]) }).items.map((m) => m.id)
		).toEqual([media.id]);
		expect(listMedia(profileId, { albumId: tagFilterIds([tag.id, person.id]) }).total).toBe(1);
		expect(listMedia(profileId, { albumId: `tag:${tag.id},missing` }).total).toBe(0);
		unassignTags(profileId, [media.id], tag.id);
		expect(listTags(profileId).find((t) => t.id === tag.id)?.media_count).toBe(0);
		expect(listMedia(profileId, { albumId: 'untagged' }).total).toBe(0);
		unassignTags(profileId, [media.id], person.id);
		expect(listMedia(profileId, { albumId: 'untagged' }).items.map((m) => m.id)).toEqual([
			media.id
		]);
		assignTags(profileId, [media.id], person.id);
		assignTags(profileId, [media.id], tag.id);
		expect(() => renameTag(profileId, person.id, 'Coast')).toThrow('already exists');
		expect(() => assignTags(profileId, [media.id], 'missing')).toThrow('not found');
		assignTags(profileId, [], tag.id);
		deleteTag(profileId, tag.id);
		expect(listTags(profileId).some((t) => t.id === tag.id)).toBe(false);
	});

	test('listTags survives corrupt encrypted names', () => {
		const tag = createTag(profileId, 'Keep');
		const db = getProfileDb(profileId);
		db.update(tags)
			.set({ name: `${NAME_CIPHER_PREFIX}not-valid` })
			.where(eq(tags.id, tag.id))
			.run();
		expect(listTags(profileId).find((row) => row.id === tag.id)?.name).toBe(UNREADABLE_NAME);
	});
});
