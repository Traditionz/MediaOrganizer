import {
	createReadStream,
	createWriteStream,
	existsSync,
	unlinkSync,
	copyFileSync,
	statSync,
	renameSync,
	openSync,
	readSync,
	closeSync
} from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { and, count, eq, exists, inArray, isNotNull, isNull, notExists, sql } from 'drizzle-orm';
import type { MediaItem, MediaTag, MediaType } from '$lib/types';
import { MEDIA_PAGE_SIZE, mediaListPageFromItems, type MediaListPage } from '$lib/media/page';
import { mediaMatchesSearch } from '$lib/media/searchMatch';
import type { MediaSortBy, MediaSortDir } from '$lib/media/sort';
import { sortMediaItems } from '$lib/media/sort';
import {
	isDuplicateFilter,
	isLibraryRuleViewId,
	parseTagFilterIds,
	RECENT_DAYS
} from '$lib/media/libraryNav';
import { chunked, filePathForKey, getProfileDb, newId, tmpPathForKey } from './db';
import { albumMedia, albums, media, mediaTags } from './schema';
import type { MediaRow } from './schema';
import { probeMediaFile } from './mediaProbe';
import { loadTagsForMedia } from './tags';
import { writeStoreZip } from './zipExport';
import {
	isImagePreviewByteSizeOk,
	isThumbnailByteSizeOk,
	previewThumbKey,
	previewThumbTmpName,
	thumbEdgeForSource,
	thumbnailSeekCandidates
} from '$lib/media/thumbnail';
import {
	copyFileName,
	formatMediaBytes,
	normalizeCreated,
	normalizeDuration,
	normalizeViewCount,
	parseContentLength
} from './mediaUtil';
import { decryptName, decryptStoredName, encryptName, nameLookupKey } from './nameCrypto';
import {
	dimensionsToStore,
	isMeasuredPixelSize,
	isVideoProbeFallback
} from '$lib/media/videoDimensions';
import { scanVideoContainer, videoContainerProblem } from '$lib/media/videoContainer';
import { parseStoredStoryboard } from '$lib/media/storyboard';
import { clearDerivedVideo, readPlaybackPath } from './videoDerived';

export {
	copyFileName,
	formatMediaBytes,
	normalizeCreated,
	normalizeDuration,
	normalizeViewCount,
	parseContentLength
} from './mediaUtil';

/** Soft-deleted items older than this are purged on page load. */
export const TRASH_RETENTION_DAYS = 30;

export class DuplicateContentError extends Error {
	readonly existingId: string;

	constructor(existingId: string, name: string) {
		super(`Duplicate content: ${name}`);
		this.existingId = existingId;
	}
}

export interface MediaQuery {
	albumId?: string | null | 'all';
	mediaType?: 'all' | MediaType;
	dateFrom?: string;
	dateTo?: string;
	/** When true, only trashed items; when false/omitted, only active. */
	trash?: boolean;
	/** Substring match on decrypted original name (local scan). */
	search?: string;
	sortBy?: MediaSortBy;
	sortDir?: MediaSortDir;
	limit?: number;
	offset?: number;
}

function loadAlbumMembership(
	profileId: string,
	mediaIds: string[]
): Map<string, { ids: string[]; names: string[] }> {
	const db = getProfileDb(profileId);
	const map = new Map<string, { ids: string[]; names: string[] }>();
	for (const id of mediaIds) map.set(id, { ids: [], names: [] });
	if (!mediaIds.length) return map;

	const rows = chunked(mediaIds).flatMap((part) =>
		db
			.select({
				mediaId: albumMedia.mediaId,
				albumId: albumMedia.albumId,
				albumName: albums.name
			})
			.from(albumMedia)
			.innerJoin(albums, eq(albums.id, albumMedia.albumId))
			.where(inArray(albumMedia.mediaId, part))
			.all()
	);

	for (const row of rows) {
		const entry = map.get(row.mediaId);
		if (!entry) continue;
		entry.ids.push(row.albumId);
		entry.names.push(decryptStoredName(row.albumName));
	}

	for (const entry of map.values()) {
		const paired = entry.ids.map((id, i) => ({ id, name: entry.names[i] ?? id }));
		paired.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
		entry.ids = paired.map((p) => p.id);
		entry.names = paired.map((p) => p.name);
	}
	return map;
}

function clearInvalidThumbnail(profileId: string, id: string, thumbnailKey: string | null) {
	const db = getProfileDb(profileId);
	if (!thumbnailKey) return;
	const path = filePathForKey(profileId, thumbnailKey);
	try {
		if (existsSync(path)) unlinkSync(path);
	} catch {
		/* ignore */
	}
	db.update(media).set({ thumbnailKey: null }).where(eq(media.id, id)).run();
}

function isValidThumbnail(profileId: string, thumbnailKey: string | null | undefined): boolean {
	if (!thumbnailKey) return false;
	const path = filePathForKey(profileId, thumbnailKey);
	if (!existsSync(path)) return false;
	try {
		return isImagePreviewByteSizeOk(statSync(path).size);
	} catch {
		return false;
	}
}

function mapRow(
	profileId: string,
	row: MediaRow,
	albumIds: string[],
	albumNames: string[],
	itemTags: MediaTag[]
): MediaItem {
	return {
		id: row.id,
		original_name: decryptStoredName(row.originalName),
		mime_type: row.mimeType,
		media_type: row.mediaType,
		album_ids: albumIds,
		album_names: albumNames,
		size: row.size,
		width: row.width,
		height: row.height,
		duration: normalizeDuration(row.duration),
		view_count: normalizeViewCount(row.viewCount),
		created_at: normalizeCreated(row.createdAt),
		deleted_at: row.deletedAt ? normalizeCreated(row.deletedAt) : null,
		// Trust DB key on list paths; repair happens on thumbnail GET/serve.
		has_thumbnail: Boolean(row.thumbnailKey),
		captured_at: row.capturedAt ? normalizeCreated(row.capturedAt) : null,
		content_hash: row.contentHash ?? null,
		camera_make: row.cameraMake ?? null,
		camera_model: row.cameraModel ?? null,
		gps_lat: row.gpsLat ?? null,
		gps_lng: row.gpsLng ?? null,
		favorite: row.favorite === 1,
		source_path: row.sourcePath ?? null,
		has_playback: Boolean(row.playbackKey),
		tags: itemTags
	};
}

function attachAlbums(profileId: string, rows: MediaRow[]): MediaItem[] {
	const ids = rows.map((r) => r.id);
	const membership = loadAlbumMembership(profileId, ids);
	const tagMap = loadTagsForMedia(profileId, ids);
	return rows.map((row) => {
		const entry = membership.get(row.id) ?? { ids: [], names: [] };
		return mapRow(profileId, row, entry.ids, entry.names, tagMap.get(row.id) ?? []);
	});
}

function getMediaRow(profileId: string, id: string): MediaRow | undefined {
	const db = getProfileDb(profileId);
	return db.select().from(media).where(eq(media.id, id)).get();
}

function buildMediaWhere(profileId: string, query: MediaQuery) {
	const db = getProfileDb(profileId);
	const clauses = [];

	if (query.trash) {
		clauses.push(isNotNull(media.deletedAt));
	} else {
		clauses.push(isNull(media.deletedAt));
	}

	if (!query.trash && query.albumId !== undefined && query.albumId !== 'all') {
		if (query.albumId === null) {
			clauses.push(notExists(db.select().from(albumMedia).where(eq(albumMedia.mediaId, media.id))));
		} else if (isLibraryRuleViewId(query.albumId)) {
			if (query.albumId === 'favorites') {
				clauses.push(eq(media.favorite, 1));
			} else if (query.albumId === 'untagged') {
				// media_tags holds both kind=tag and kind=person assignments.
				clauses.push(notExists(db.select().from(mediaTags).where(eq(mediaTags.mediaId, media.id))));
			} else if (query.albumId === 'map') {
				clauses.push(and(isNotNull(media.gpsLat), isNotNull(media.gpsLng)));
			} else if (query.albumId === 'recent') {
				clauses.push(
					sql`datetime(COALESCE(${media.capturedAt}, ${media.createdAt})) >= datetime('now', ${`-${RECENT_DAYS} days`})`
				);
			}
		} else if (isDuplicateFilter(query.albumId)) {
			clauses.push(isNotNull(media.contentHash));
			clauses.push(sql`${media.contentHash} != ''`);
			clauses.push(
				sql`EXISTS (
					SELECT 1 FROM media AS other
					WHERE other.content_hash = ${media.contentHash}
						AND other.id != ${media.id}
						AND other.deleted_at IS NULL
				)`
			);
		} else {
			const tagIds = parseTagFilterIds(query.albumId);
			if (tagIds.length) {
				for (const tagId of tagIds) {
					clauses.push(
						exists(
							db
								.select()
								.from(mediaTags)
								.where(and(eq(mediaTags.mediaId, media.id), eq(mediaTags.tagId, tagId)))
						)
					);
				}
			} else {
				clauses.push(
					exists(
						db
							.select()
							.from(albumMedia)
							.where(and(eq(albumMedia.mediaId, media.id), eq(albumMedia.albumId, query.albumId)))
					)
				);
			}
		}
	}

	if (query.mediaType && query.mediaType !== 'all') {
		clauses.push(eq(media.mediaType, query.mediaType));
	}

	if (query.dateFrom) {
		clauses.push(
			sql`date(COALESCE(${media.capturedAt}, ${media.createdAt})) >= date(${query.dateFrom})`
		);
	}
	if (query.dateTo) {
		clauses.push(
			sql`date(COALESCE(${media.capturedAt}, ${media.createdAt})) <= date(${query.dateTo})`
		);
	}

	return and(...clauses);
}

function sqlOrderFor(query: MediaQuery) {
	const sortBy = query.sortBy ?? 'date';
	const sortDir = query.sortDir ?? 'desc';
	const asc = sortDir === 'asc';

	if (query.trash) {
		return asc
			? sql`${media.deletedAt} ASC, ${media.id} ASC`
			: sql`${media.deletedAt} DESC, ${media.id} DESC`;
	}

	switch (sortBy) {
		case 'size':
			return asc
				? sql`${media.size} ASC, ${media.createdAt} DESC, ${media.id} DESC`
				: sql`${media.size} DESC, ${media.createdAt} DESC, ${media.id} DESC`;
		case 'duration':
			return asc
				? sql`CASE WHEN ${media.duration} IS NULL OR ${media.duration} <= 0 THEN 1 ELSE 0 END ASC, ${media.duration} ASC, ${media.createdAt} DESC, ${media.id} DESC`
				: sql`CASE WHEN ${media.duration} IS NULL OR ${media.duration} <= 0 THEN 1 ELSE 0 END ASC, ${media.duration} DESC, ${media.createdAt} DESC, ${media.id} DESC`;
		case 'name':
			// Ciphertext order is meaningless — caller sorts in memory.
			return sql`${media.createdAt} DESC, ${media.id} DESC`;
		case 'date':
		default:
			return asc
				? sql`COALESCE(${media.capturedAt}, ${media.createdAt}) ASC, ${media.id} ASC`
				: sql`COALESCE(${media.capturedAt}, ${media.createdAt}) DESC, ${media.id} DESC`;
	}
}

function sortDecryptedItems(
	items: MediaItem[],
	sortBy: MediaSortBy,
	sortDir: MediaSortDir
): MediaItem[] {
	return sortMediaItems(items, sortBy, sortDir);
}

export function listMedia(profileId: string, query: MediaQuery = {}): MediaListPage {
	const db = getProfileDb(profileId);
	const where = buildMediaWhere(profileId, query);
	const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? MEDIA_PAGE_SIZE)));
	const offset = Math.max(0, Math.floor(query.offset ?? 0));
	const sortBy = query.sortBy ?? 'date';
	const sortDir = query.sortDir ?? 'desc';
	const search = query.search ?? '';
	const needsMemoryPass = Boolean(search.trim()) || sortBy === 'name';

	if (needsMemoryPass) {
		const rows = db.select().from(media).where(where).orderBy(sqlOrderFor(query)).all();
		let items = attachAlbums(profileId, rows);
		if (search.trim()) {
			items = items.filter((item) => mediaMatchesSearch(item, search));
		}
		items = sortDecryptedItems(items, sortBy, sortDir);
		const total = items.length;
		const page = items.slice(offset, offset + limit);
		return mediaListPageFromItems(page, total, offset, limit);
	}

	const total = db.select({ c: count() }).from(media).where(where).get()?.c ?? 0;
	const rows = db
		.select()
		.from(media)
		.where(where)
		.orderBy(sqlOrderFor(query))
		.limit(limit)
		.offset(offset)
		.all();

	return mediaListPageFromItems(attachAlbums(profileId, rows), total, offset, limit);
}

/** All matching rows (no pagination) — for export / internal callers that need the full set. */
export function listAllMedia(profileId: string, query: MediaQuery = {}): MediaItem[] {
	const out: MediaItem[] = [];
	for (;;) {
		const page = listMedia(profileId, { ...query, limit: 500, offset: out.length });
		out.push(...page.items);
		if (!page.hasMore || !page.items.length) return out;
	}
}

export function getMediaMeta(profileId: string, id: string): MediaItem | undefined {
	const row = getMediaRow(profileId, id);
	if (!row) return undefined;
	return attachAlbums(profileId, [row])[0];
}

export function getMediaByIds(profileId: string, ids: string[]): MediaItem[] {
	if (!ids.length) return [];
	const db = getProfileDb(profileId);
	const rows = chunked(ids).flatMap((part) =>
		db.select().from(media).where(inArray(media.id, part)).all()
	);
	const byId = new Map(attachAlbums(profileId, rows).map((item) => [item.id, item]));
	return ids.map((id) => byId.get(id)).filter((item): item is MediaItem => Boolean(item));
}

/** Case-insensitive exact name lookup via HMAC name_key. */
export function lookupMediaByNames(profileId: string, names: string[]) {
	const db = getProfileDb(profileId);
	const out: { [lowerName: string]: MediaItem[] } = {};
	const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
	for (const name of unique) {
		const key = nameLookupKey(name);
		const rows = db
			.select()
			.from(media)
			.where(and(eq(media.nameKey, key), isNull(media.deletedAt)))
			.all();
		out[name.toLowerCase()] = attachAlbums(profileId, rows);
	}
	return out;
}

export function getMediaForServe(
	profileId: string,
	id: string,
	options: { playback?: boolean } = {}
): {
	meta: MediaItem;
	path: string;
	size: number;
	mimeType: string;
	originalName: string;
} | null {
	const row = getMediaRow(profileId, id);
	if (!row) return null;
	// Byte ranges fire on every seek. Skip album and tag joins; the player only needs the file.
	const meta = mapRow(profileId, row, [], [], []);
	const playbackPath = options.playback && row.playbackKey ? readPlaybackPath(profileId, id) : null;
	if (playbackPath) {
		return {
			meta,
			path: playbackPath,
			size: statSync(playbackPath).size,
			mimeType: 'video/mp4',
			originalName: meta.original_name
		};
	}
	const path = filePathForKey(profileId, row.storageKey);
	if (!existsSync(path)) return null;
	return {
		meta,
		path,
		size: row.size,
		mimeType: row.mimeType,
		originalName: meta.original_name
	};
}

function assertAlbum(profileId: string, albumId: string): void {
	const db = getProfileDb(profileId);
	const album = db.select({ id: albums.id }).from(albums).where(eq(albums.id, albumId)).get();
	if (!album) throw new Error('Album not found');
}

async function fillImageDimensions(profileId: string, id: string, path: string): Promise<void> {
	const db = getProfileDb(profileId);
	try {
		const { probeImageSize } = await import('./compress');
		const dims = await probeImageSize(path);
		if (!dims) return;
		db.update(media).set({ width: dims.width, height: dims.height }).where(eq(media.id, id)).run();
	} catch {
		/* dims are optional for layout */
	}
}

async function fillImagePreview(profileId: string, id: string, path: string): Promise<void> {
	await fillImageDimensions(profileId, id, path);
	await ensurePreviewThumbnail(profileId, id);
}

/** Throttled per-file lines for the Vite / Node terminal. */
function createVideoUploadProgress(name: string, totalBytes: number | null) {
	let loaded = 0;
	let lastPctLogged = -1;
	let lastAt = 0;
	const total = parseContentLength(totalBytes);

	const emit = (done = false) => {
		const now = Date.now();
		const pct = total != null ? Math.min(100, Math.round((loaded / total) * 100)) : null;
		if (!done) {
			const elapsed = now - lastAt;
			if (elapsed < 250) return;
			if (pct != null) {
				if (pct < lastPctLogged + 5 && elapsed < 2000) return;
			} else if (elapsed < 2000) {
				return;
			}
		}
		lastAt = now;
		if (pct != null) lastPctLogged = pct;
		const sizePart =
			total != null
				? `${formatMediaBytes(loaded)} / ${formatMediaBytes(total)}`
				: formatMediaBytes(loaded);
		const pctPart = pct != null ? `${String(pct).padStart(3, ' ')}%` : '  ?%';
		console.info(
			`[media-organizer] video upload "${name}" ${pctPart}  ${sizePart}${done ? '  done' : ''}`
		);
	};

	emit();
	return {
		onChunk(bytes: number) {
			loaded += bytes;
			emit();
		},
		finish() {
			emit(true);
		}
	};
}

export async function insertMediaFromStream(
	profileId: string,
	input: {
		originalName: string;
		mimeType: string;
		mediaType: MediaType;
		albumId: string | null;
		width: number | null;
		height: number | null;
		duration?: number | null;
		contentLength?: number | null;
		sourcePath?: string | null;
		skipDuplicateHash?: boolean;
		body: ReadableStream<Uint8Array> | Readable;
	}
): Promise<MediaItem> {
	const db = getProfileDb(profileId);
	if (input.albumId) assertAlbum(profileId, input.albumId);

	const id = newId();
	const storageKey = id;
	const dest = filePathForKey(profileId, storageKey);
	const tmp = tmpPathForKey(profileId, `${id}.upload.tmp`);
	const duration = normalizeDuration(input.duration);
	let size = 0;
	let width = input.width ?? null;
	let height = input.height ?? null;

	const nodeReadable =
		input.body instanceof Readable
			? input.body
			: // SAFETY: Request/File body is a WHATWG ReadableStream; Node fromWeb accepts that contract.
				Readable.fromWeb(input.body as import('node:stream/web').ReadableStream);

	const progress =
		input.mediaType === 'video'
			? createVideoUploadProgress(input.originalName, input.contentLength ?? null)
			: null;
	const counter = progress
		? new Transform({
				highWaterMark: 4 * 1024 * 1024,
				transform(chunk, _enc, cb) {
					progress.onChunk(chunk.length);
					cb(null, chunk);
				}
			})
		: null;

	try {
		const destStream = createWriteStream(tmp, { highWaterMark: 4 * 1024 * 1024 });
		if (counter) await pipeline(nodeReadable, counter, destStream);
		else await pipeline(nodeReadable, destStream);
		progress?.finish();
		size = statSync(tmp).size;
		renameSync(tmp, dest);

		let capturedAt: string | null = null;
		let contentHash: string | null = null;
		let cameraMake: string | null = null;
		let cameraModel: string | null = null;
		let gpsLat: number | null = null;
		let gpsLng: number | null = null;
		let probedDuration = duration;
		try {
			const probe = await probeMediaFile(dest, input.mediaType, new Date().toISOString());
			contentHash = probe.hash || null;
			capturedAt = probe.capturedAt;
			cameraMake = probe.cameraMake;
			cameraModel = probe.cameraModel;
			gpsLat = probe.gpsLat;
			gpsLng = probe.gpsLng;
			if (input.mediaType === 'video') {
				const stored = dimensionsToStore(width, height, probe.width, probe.height);
				width = stored.width;
				height = stored.height;
			} else {
				if (width == null) width = probe.width;
				if (height == null) height = probe.height;
			}
			if (probedDuration == null) probedDuration = probe.duration;
		} catch (err) {
			if (input.mediaType === 'video') {
				throw err instanceof InvalidVideoError ? err : new InvalidVideoError('invalid container');
			}
			capturedAt = new Date().toISOString();
		}

		if (input.mediaType === 'video') {
			assertPlayableVideo(dest, width, height);
		}

		if (input.skipDuplicateHash && contentHash) {
			const existing = findActiveByHash(profileId, contentHash);
			if (existing) {
				try {
					if (existsSync(dest)) unlinkSync(dest);
				} catch {
					/* ignore */
				}
				throw new DuplicateContentError(existing.id, existing.original_name);
			}
		}

		db.transaction((tx) => {
			tx.insert(media)
				.values({
					id,
					originalName: encryptName(input.originalName),
					nameKey: nameLookupKey(input.originalName),
					mimeType: input.mimeType,
					mediaType: input.mediaType,
					size,
					width,
					height,
					storageKey,
					duration: probedDuration,
					capturedAt,
					contentHash,
					cameraMake,
					cameraModel,
					gpsLat,
					gpsLng,
					favorite: 0,
					sourcePath: input.sourcePath ?? null
				})
				.run();
			if (input.albumId) {
				tx.insert(albumMedia).values({ albumId: input.albumId, mediaId: id }).run();
			}
		});
	} catch (err) {
		try {
			if (existsSync(tmp)) unlinkSync(tmp);
			if (existsSync(dest)) unlinkSync(dest);
		} catch {
			/* ignore */
		}
		throw err;
	}

	if (input.mediaType === 'image') {
		if (input.width == null || input.height == null) {
			await fillImagePreview(profileId, id, dest);
		} else {
			// Deduped with gallery thumbnail GETs, which share the same tmp file name.
			await ensurePreviewThumbnail(profileId, id);
		}
	}
	const meta = getMediaMeta(profileId, id);
	if (input.mediaType === 'video' && meta?.duration == null) {
		enqueueDurationBackfill(profileId);
	}

	return (
		meta ?? {
			id,
			original_name: input.originalName,
			mime_type: input.mimeType,
			media_type: input.mediaType,
			album_ids: input.albumId ? [input.albumId] : [],
			album_names: [],
			size,
			width,
			height,
			duration,
			view_count: 0,
			created_at: new Date().toISOString(),
			has_thumbnail: false,
			captured_at: null,
			content_hash: null,
			camera_make: null,
			camera_model: null,
			gps_lat: null,
			gps_lng: null,
			favorite: false,
			source_path: input.sourcePath ?? null,
			tags: []
		}
	);
}

/** Persist probed video duration (seconds) when finite and > 0. */
export function updateMediaDuration(
	profileId: string,
	id: string,
	durationSeconds: number
): MediaItem {
	const db = getProfileDb(profileId);
	const duration = normalizeDuration(durationSeconds);
	if (duration == null) throw new Error('Duration must be a finite number greater than 0');

	const result = db.update(media).set({ duration }).where(eq(media.id, id)).run();
	if (result.changes === 0) throw new Error('Media not found');

	const meta = getMediaMeta(profileId, id);
	if (!meta) throw new Error('Media not found');
	return meta;
}

/** Count a lightbox open for this media row. Returns the updated item. */
export function recordMediaView(profileId: string, id: string): MediaItem {
	const db = getProfileDb(profileId);
	const result = db
		.update(media)
		.set({ viewCount: sql`${media.viewCount} + 1` })
		.where(eq(media.id, id))
		.run();
	if (result.changes === 0) throw new Error('Media not found');

	const meta = getMediaMeta(profileId, id);
	if (!meta) throw new Error('Media not found');
	return meta;
}

/** Fill missing video durations via ffmpeg (fast header probe). */
export async function backfillMissingDurations(
	profileId: string
): Promise<{ updated: number; failed: number; remaining: number }> {
	const db = getProfileDb(profileId);
	const rows = db
		.select({ id: media.id, storageKey: media.storageKey })
		.from(media)
		.where(
			and(eq(media.mediaType, 'video'), sql`(${media.duration} IS NULL OR ${media.duration} <= 0)`)
		)
		.orderBy(sql`${media.createdAt} ASC`)
		.all();

	if (!rows.length) return { updated: 0, failed: 0, remaining: 0 };

	const { probeVideoDuration } = await import('./compress');
	let updated = 0;
	let failed = 0;

	for (const row of rows) {
		const path = filePathForKey(profileId, row.storageKey);
		if (!existsSync(path)) {
			failed += 1;
			continue;
		}
		try {
			const duration = await probeVideoDuration(path);
			if (duration == null) {
				failed += 1;
				continue;
			}
			db.update(media).set({ duration }).where(eq(media.id, row.id)).run();
			updated += 1;
		} catch {
			failed += 1;
		}
	}

	const remaining =
		db
			.select({ c: count() })
			.from(media)
			.where(
				and(
					eq(media.mediaType, 'video'),
					sql`(${media.duration} IS NULL OR ${media.duration} <= 0)`
				)
			)
			.get()?.c ?? 0;

	return { updated, failed, remaining };
}

export class InvalidVideoError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'InvalidVideoError';
	}
}

const CONTAINER_REASON = {
	'no-moov': 'no moov atom',
	invalid: 'invalid container',
	truncated: 'media data truncated',
	matroska: 'Matroska container'
} as const;

function scanStoredVideo(path: string, fileSize: number) {
	const fd = openSync(path, 'r');
	try {
		return scanVideoContainer(fileSize, (position, length) => {
			const buf = Buffer.alloc(length);
			const got = readSync(fd, buf, 0, length, position);
			return new Uint8Array(buf.buffer, buf.byteOffset, got);
		});
	} finally {
		closeSync(fd);
	}
}

/** Reject a video that will not play or has no real pixel size. */
function assertPlayableVideo(path: string, width: number | null, height: number | null): void {
	const problem = videoContainerProblem(scanStoredVideo(path, statSync(path).size));
	if (problem) throw new InvalidVideoError(CONTAINER_REASON[problem]);
	if (!isMeasuredPixelSize(width, height) || isVideoProbeFallback(width, height)) {
		throw new InvalidVideoError('Video has no picture size');
	}
}

let durationBackfillRunning = false;
const durationBackfillQueue = new Set<string>();

/** Fire-and-forget duration probe for a profile. */
export function enqueueDurationBackfill(profileId: string): void {
	durationBackfillQueue.add(profileId);
	void pumpDurationBackfill();
}

async function pumpDurationBackfill() {
	if (durationBackfillRunning) return;
	durationBackfillRunning = true;
	try {
		while (durationBackfillQueue.size > 0) {
			const next = durationBackfillQueue.values().next();
			if (next.done) break;
			const profileId = next.value;
			durationBackfillQueue.delete(profileId);
			try {
				const summary = await backfillMissingDurations(profileId);
				console.info(
					'[media-organizer] duration backfill done:',
					profileId,
					`updated=${summary.updated}`,
					`failed=${summary.failed}`,
					`remaining=${summary.remaining}`
				);
			} catch (err) {
				console.warn(
					'[media-organizer] duration backfill failed:',
					profileId,
					err instanceof Error ? err.message : err
				);
			}
		}
	} finally {
		durationBackfillRunning = false;
	}
}

/** Compress on-disk media to AV1 (video) or AVIF (image). Keeps original if not smaller. */
export async function compressMedia(
	profileId: string,
	id: string,
	options?: { preset?: 'fast' | 'quality' }
): Promise<MediaItem> {
	const db = getProfileDb(profileId);
	const row = getMediaRow(profileId, id);
	if (!row) throw new Error('Media not found');

	const path = filePathForKey(profileId, row.storageKey);
	if (!existsSync(path)) throw new Error('Media file missing on disk');

	const { compressImageToAvif, compressVideoToAv1, renameWithExt } = await import('./compress');
	const preset = options?.preset ?? 'fast';

	const result =
		row.mediaType === 'video'
			? await compressVideoToAv1(path, { preset })
			: await compressImageToAvif(path);

	const picture =
		row.mediaType === 'video'
			? dimensionsToStore(null, null, result.width, result.height)
			: { width: result.width ?? row.width, height: result.height ?? row.height };
	if (row.mediaType === 'video') assertPlayableVideo(path, picture.width, picture.height);

	if (result.skipped && result.newSize === row.size) {
		const renameMime =
			(row.mediaType === 'video' && row.mimeType !== 'video/mp4') ||
			(row.mediaType === 'image' &&
				result.reason === 'Already AVIF' &&
				row.mimeType !== 'image/avif');
		const fixDims =
			row.mediaType === 'video' && (picture.width !== row.width || picture.height !== row.height);
		if (renameMime) {
			const nextName = renameWithExt(decryptName(row.originalName), result.ext);
			db.update(media)
				.set({
					mimeType: result.mimeType,
					originalName: encryptName(nextName),
					nameKey: nameLookupKey(nextName)
				})
				.where(eq(media.id, id))
				.run();
		}
		if (fixDims) {
			db.update(media)
				.set({ width: picture.width, height: picture.height })
				.where(eq(media.id, id))
				.run();
		}
		return getMediaMeta(profileId, id)!;
	}

	clearDerivedVideo(profileId, id);
	const nextName = renameWithExt(decryptName(row.originalName), result.ext);
	db.update(media)
		.set({
			size: result.newSize,
			mimeType: result.mimeType,
			originalName: encryptName(nextName),
			nameKey: nameLookupKey(nextName),
			width: picture.width,
			height: picture.height
		})
		.where(eq(media.id, id))
		.run();

	return getMediaMeta(profileId, id)!;
}

export function addMediaToAlbum(profileId: string, ids: string[], albumId: string): MediaItem[] {
	const db = getProfileDb(profileId);
	assertAlbum(profileId, albumId);
	db.transaction((tx) => {
		for (const id of ids) {
			const row = tx.select({ id: media.id }).from(media).where(eq(media.id, id)).get();
			if (!row) continue;
			tx.insert(albumMedia).values({ albumId, mediaId: id }).onConflictDoNothing().run();
		}
	});
	return getMediaByIds(profileId, ids);
}

export function removeMediaFromAlbum(
	profileId: string,
	ids: string[],
	albumId: string
): MediaItem[] {
	const db = getProfileDb(profileId);
	assertAlbum(profileId, albumId);
	db.transaction((tx) => {
		for (const id of ids) {
			const row = tx.select({ id: media.id }).from(media).where(eq(media.id, id)).get();
			if (!row) continue;
			tx.delete(albumMedia)
				.where(and(eq(albumMedia.albumId, albumId), eq(albumMedia.mediaId, id)))
				.run();
		}
	});
	return getMediaByIds(profileId, ids);
}

export function renameMedia(profileId: string, id: string, name: string): MediaItem {
	const db = getProfileDb(profileId);
	const trimmed = name.trim();
	if (!trimmed) throw new Error('Name is required');

	const result = db
		.update(media)
		.set({ originalName: encryptName(trimmed), nameKey: nameLookupKey(trimmed) })
		.where(eq(media.id, id))
		.run();
	if (result.changes === 0) throw new Error('Media not found');

	const meta = getMediaMeta(profileId, id);
	if (!meta) throw new Error('Media not found');
	return meta;
}

export function duplicateMedia(
	profileId: string,
	ids: string[],
	albumId: string | null
): MediaItem[] {
	const db = getProfileDb(profileId);
	if (albumId) assertAlbum(profileId, albumId);

	const created: MediaItem[] = [];

	for (const id of ids) {
		const row = getMediaRow(profileId, id);
		if (!row) continue;

		const newMediaId = newId();
		const src = filePathForKey(profileId, row.storageKey);
		const copyName = copyFileName(decryptName(row.originalName));
		const destKey = newMediaId;
		const dest = filePathForKey(profileId, destKey);
		if (!existsSync(src)) continue;

		let thumbKey: string | null = null;
		const removeCopies = () => {
			for (const key of [destKey, thumbKey]) {
				if (!key) continue;
				try {
					const path = filePathForKey(profileId, key);
					if (existsSync(path)) unlinkSync(path);
				} catch {
					/* ignore */
				}
			}
		};

		try {
			copyFileSync(src, dest);
			if (row.mediaType === 'video') assertPlayableVideo(dest, row.width, row.height);

			if (row.thumbnailKey) {
				const thumbSrc = filePathForKey(profileId, row.thumbnailKey);
				if (existsSync(thumbSrc)) {
					thumbKey = `${newMediaId}-thumb`;
					copyFileSync(thumbSrc, filePathForKey(profileId, thumbKey));
				}
			}

			db.transaction((tx) => {
				tx.insert(media)
					.values({
						id: newMediaId,
						originalName: encryptName(copyName),
						nameKey: nameLookupKey(copyName),
						mimeType: row.mimeType,
						mediaType: row.mediaType,
						size: row.size,
						width: row.width,
						height: row.height,
						storageKey: destKey,
						thumbnailKey: thumbKey,
						duration: normalizeDuration(row.duration),
						capturedAt: row.capturedAt,
						contentHash: row.contentHash,
						cameraMake: row.cameraMake,
						cameraModel: row.cameraModel,
						gpsLat: row.gpsLat,
						gpsLng: row.gpsLng,
						favorite: 0,
						sourcePath: null
					})
					.run();
				if (albumId) {
					tx.insert(albumMedia)
						.values({ albumId, mediaId: newMediaId })
						.onConflictDoNothing()
						.run();
				} else {
					const memberships = tx
						.select({ albumId: albumMedia.albumId })
						.from(albumMedia)
						.where(eq(albumMedia.mediaId, id))
						.all();
					for (const m of memberships) {
						tx.insert(albumMedia)
							.values({ albumId: m.albumId, mediaId: newMediaId })
							.onConflictDoNothing()
							.run();
					}
				}
			});
		} catch (err) {
			removeCopies();
			throw err;
		}

		const meta = getMediaMeta(profileId, newMediaId);
		if (meta) created.push(meta);
	}

	return created;
}

export function deleteMedia(profileId: string, ids: string[]): void {
	const db = getProfileDb(profileId);
	const doomed: string[] = [];
	db.transaction((tx) => {
		for (const id of ids) {
			const row = tx
				.select({
					storageKey: media.storageKey,
					thumbnailKey: media.thumbnailKey,
					storyboard: media.storyboard,
					playbackKey: media.playbackKey
				})
				.from(media)
				.where(eq(media.id, id))
				.get();
			tx.delete(media).where(eq(media.id, id)).run();
			if (row) {
				const storyboardKey = parseStoredStoryboard(row.storyboard)?.key;
				for (const key of [row.storageKey, row.thumbnailKey, storyboardKey, row.playbackKey]) {
					if (key) doomed.push(filePathForKey(profileId, key));
				}
			}
		}
	});
	// Files go only after the rows commit, so a rolled-back delete never loses media.
	for (const path of doomed) {
		try {
			if (existsSync(path)) unlinkSync(path);
		} catch {
			/* ignore */
		}
	}
}

/** Move media to trash (soft delete). Keeps files and album membership. */
export function softDeleteMedia(profileId: string, ids: string[]): MediaItem[] {
	const db = getProfileDb(profileId);
	if (!ids.length) return [];
	db.transaction((tx) => {
		for (const part of chunked(ids)) {
			tx.update(media)
				.set({ deletedAt: sql`(datetime('now'))` })
				.where(and(inArray(media.id, part), isNull(media.deletedAt)))
				.run();
		}
	});
	return getMediaByIds(profileId, ids);
}

/** Restore media from trash. */
export function restoreMedia(profileId: string, ids: string[]): MediaItem[] {
	const db = getProfileDb(profileId);
	if (!ids.length) return [];
	db.transaction((tx) => {
		for (const part of chunked(ids)) {
			tx.update(media)
				.set({ deletedAt: null })
				.where(and(inArray(media.id, part), isNotNull(media.deletedAt)))
				.run();
		}
	});
	return getMediaByIds(profileId, ids);
}

/**
 * Permanently delete trash items older than `days` (default 30).
 * Call on page load.
 */
export function purgeExpiredTrash(profileId: string, days: number = TRASH_RETENTION_DAYS): number {
	const db = getProfileDb(profileId);
	const retention = Math.max(1, Math.floor(days));
	const rows = db
		.select({ id: media.id })
		.from(media)
		.where(
			and(
				isNotNull(media.deletedAt),
				sql`${media.deletedAt} < datetime('now', ${`-${retention} days`})`
			)
		)
		.all();
	const ids = rows.map((r) => r.id);
	if (ids.length) deleteMedia(profileId, ids);
	return ids.length;
}

export type PreviewThumbFile = {
	path: string;
	mime: string;
};

export function getThumbnailPath(profileId: string, id: string): PreviewThumbFile | null {
	const db = getProfileDb(profileId);
	const row = db
		.select({ thumbnailKey: media.thumbnailKey })
		.from(media)
		.where(eq(media.id, id))
		.get();
	if (!row?.thumbnailKey) return null;
	if (!isValidThumbnail(profileId, row.thumbnailKey)) {
		clearInvalidThumbnail(profileId, id, row.thumbnailKey);
		return null;
	}
	const path = filePathForKey(profileId, row.thumbnailKey);
	return { path, mime: 'image/jpeg' };
}

export function getPreviewThumbPath(profileId: string, id: string): PreviewThumbFile | null {
	return getThumbnailPath(profileId, id);
}

export async function saveThumbnail(
	profileId: string,
	id: string,
	body: ReadableStream<Uint8Array> | null
): Promise<void> {
	const db = getProfileDb(profileId);
	const row = db
		.select({
			id: media.id,
			storageKey: media.storageKey,
			thumbnailKey: media.thumbnailKey,
			mediaType: media.mediaType
		})
		.from(media)
		.where(eq(media.id, id))
		.get();
	if (!row) throw new Error('Media not found');
	if (row.mediaType !== 'video') throw new Error('Thumbnails are only for videos');
	if (!body) throw new Error('Empty body');

	const thumbKey = `${id}-thumb`;
	const dest = filePathForKey(profileId, thumbKey);
	const tmp = tmpPathForKey(profileId, `${id}.thumb.tmp.jpg`);

	// SAFETY: Request body is a WHATWG ReadableStream; Node fromWeb accepts that contract.
	const nodeStream = Readable.fromWeb(body as import('node:stream/web').ReadableStream);
	await pipeline(nodeStream, createWriteStream(tmp));

	const size = statSync(tmp).size;
	if (!isThumbnailByteSizeOk(size)) {
		try {
			unlinkSync(tmp);
		} catch {
			/* ignore */
		}
		throw new Error('Invalid thumbnail');
	}

	if (existsSync(dest)) unlinkSync(dest);
	renameSync(tmp, dest);

	if (row.thumbnailKey && row.thumbnailKey !== thumbKey) {
		const old = filePathForKey(profileId, row.thumbnailKey);
		try {
			if (existsSync(old)) unlinkSync(old);
		} catch {
			/* ignore */
		}
	}

	db.update(media).set({ thumbnailKey: thumbKey }).where(eq(media.id, id)).run();
}

const previewJobs = new Map<string, Promise<boolean>>();

/** Kick off encode without awaiting — used by thumbnail GET for fast 404 + background fill. */
export function schedulePreviewThumbnail(profileId: string, id: string): void {
	void ensurePreviewThumbnail(profileId, id);
}

/** Gallery JPEG for a still image (sharp). No-op for videos. */
export async function ensureImageThumbnail(profileId: string, id: string): Promise<boolean> {
	if (getThumbnailPath(profileId, id)) return true;

	const db = getProfileDb(profileId);
	const row = db
		.select({
			id: media.id,
			storageKey: media.storageKey,
			mediaType: media.mediaType,
			width: media.width,
			height: media.height
		})
		.from(media)
		.where(eq(media.id, id))
		.get();
	if (!row || row.mediaType !== 'image') return false;

	const input = filePathForKey(profileId, row.storageKey);
	if (!existsSync(input)) return false;

	const { writeImagePreviewJpeg } = await import('./imageThumb');
	const thumbKey = previewThumbKey(id);
	const dest = filePathForKey(profileId, thumbKey);
	const tmp = tmpPathForKey(profileId, previewThumbTmpName(id));

	try {
		await writeImagePreviewJpeg(input, tmp, thumbEdgeForSource(row.width, row.height));
		if (!existsSync(tmp) || !isImagePreviewByteSizeOk(statSync(tmp).size)) {
			try {
				if (existsSync(tmp)) unlinkSync(tmp);
			} catch {
				/* ignore */
			}
			return false;
		}
		if (existsSync(dest)) unlinkSync(dest);
		renameSync(tmp, dest);
		db.update(media).set({ thumbnailKey: thumbKey }).where(eq(media.id, id)).run();
		return true;
	} catch {
		try {
			if (existsSync(tmp)) unlinkSync(tmp);
		} catch {
			/* ignore */
		}
		return false;
	}
}

/** Image: sharp preview. Video: ffmpeg poster. Dedupes in-flight work per id. */
export function ensurePreviewThumbnail(profileId: string, id: string): Promise<boolean> {
	const key = `${profileId}:${id}`;
	const existing = previewJobs.get(key);
	if (existing) return existing;
	const job = (async () => {
		if (getThumbnailPath(profileId, id)) return true;
		if (await ensureImageThumbnail(profileId, id)) return true;
		return ensureVideoThumbnail(profileId, id);
	})().finally(() => {
		previewJobs.delete(key);
	});
	previewJobs.set(key, job);
	return job;
}

/** Build a JPEG poster with ffmpeg when the browser cannot decode the file. */
export async function ensureVideoThumbnail(profileId: string, id: string): Promise<boolean> {
	if (getThumbnailPath(profileId, id)) return true;

	const db = getProfileDb(profileId);
	const row = db
		.select({
			id: media.id,
			storageKey: media.storageKey,
			mediaType: media.mediaType,
			duration: media.duration,
			width: media.width,
			height: media.height
		})
		.from(media)
		.where(eq(media.id, id))
		.get();
	if (!row || row.mediaType !== 'video') return false;

	const input = filePathForKey(profileId, row.storageKey);
	if (!existsSync(input)) return false;

	const { probeVideoDuration } = await import('./compress');
	const { extractJpegFrame } = await import('./videoThumb');
	const duration = normalizeDuration(row.duration) ?? (await probeVideoDuration(input)) ?? 0;
	const thumbKey = previewThumbKey(id);
	const dest = filePathForKey(profileId, thumbKey);
	const tmp = tmpPathForKey(profileId, previewThumbTmpName(id));
	// Unknown source dims → small gallery poster (1280 is wasteful for cards).
	const edge = row.width || row.height ? thumbEdgeForSource(row.width, row.height) : 480;

	for (const seek of thumbnailSeekCandidates(duration)) {
		try {
			await extractJpegFrame(input, tmp, seek, edge);
			if (!existsSync(tmp) || !isThumbnailByteSizeOk(statSync(tmp).size)) {
				try {
					if (existsSync(tmp)) unlinkSync(tmp);
				} catch {
					/* ignore */
				}
				continue;
			}
			if (existsSync(dest)) unlinkSync(dest);
			renameSync(tmp, dest);
			db.update(media).set({ thumbnailKey: thumbKey }).where(eq(media.id, id)).run();
			return true;
		} catch (err) {
			console.warn(
				'[media-organizer] video thumb failed:',
				id,
				`seek=${seek}`,
				err instanceof Error ? err.message.split('\n').slice(-2).join(' | ') : err
			);
			try {
				if (existsSync(tmp)) unlinkSync(tmp);
			} catch {
				/* ignore */
			}
		}
	}
	return false;
}

export function countAllMedia(profileId: string): number {
	const db = getProfileDb(profileId);
	return db.select({ c: count() }).from(media).where(isNull(media.deletedAt)).get()?.c ?? 0;
}

export function countTrashMedia(profileId: string): number {
	const db = getProfileDb(profileId);
	return db.select({ c: count() }).from(media).where(isNotNull(media.deletedAt)).get()?.c ?? 0;
}

export function countFavoriteMedia(profileId: string): number {
	const db = getProfileDb(profileId);
	return (
		db
			.select({ c: count() })
			.from(media)
			.where(and(isNull(media.deletedAt), eq(media.favorite, 1)))
			.get()?.c ?? 0
	);
}

export function countUnassignedMedia(profileId: string): number {
	const db = getProfileDb(profileId);
	return (
		db
			.select({ c: count() })
			.from(media)
			.where(
				and(
					isNull(media.deletedAt),
					notExists(db.select().from(albumMedia).where(eq(albumMedia.mediaId, media.id)))
				)
			)
			.get()?.c ?? 0
	);
}

export function findActiveByHash(profileId: string, hash: string): MediaItem | undefined {
	if (!hash) return undefined;
	const db = getProfileDb(profileId);
	const row = db
		.select()
		.from(media)
		.where(and(eq(media.contentHash, hash), isNull(media.deletedAt)))
		.get();
	if (!row) return undefined;
	return attachAlbums(profileId, [row])[0];
}

export type SourcePathHashIndex = {
	paths: string[];
	hashes: string[];
};

export function listSourcePathsAndHashes(profileId: string): SourcePathHashIndex {
	const db = getProfileDb(profileId);
	const rows = db
		.select({ sourcePath: media.sourcePath, contentHash: media.contentHash })
		.from(media)
		.where(isNull(media.deletedAt))
		.all();
	const paths: string[] = [];
	const hashes: string[] = [];
	for (const row of rows) {
		if (row.sourcePath) paths.push(row.sourcePath);
		if (row.contentHash) hashes.push(row.contentHash);
	}
	return { paths, hashes };
}

export function setMediaFavorite(profileId: string, ids: string[], favorite: boolean): MediaItem[] {
	if (!ids.length) return [];
	const db = getProfileDb(profileId);
	db.transaction((tx) => {
		for (const part of chunked(ids)) {
			tx.update(media)
				.set({ favorite: favorite ? 1 : 0 })
				.where(inArray(media.id, part))
				.run();
		}
	});
	return getMediaByIds(profileId, ids);
}

export async function exportMediaZip(
	profileId: string,
	ids: string[],
	outPath: string
): Promise<number> {
	const items = getMediaByIds(profileId, ids);
	const sources = [];
	for (const item of items) {
		const row = getMediaRow(profileId, item.id);
		if (!row) continue;
		const path = filePathForKey(profileId, row.storageKey);
		if (!existsSync(path)) continue;
		sources.push({ name: item.original_name, path });
	}
	return writeStoreZip(sources, outPath);
}

/** 64 KB default chunks cap local throughput near 530 MB/s; 1 MB roughly triples it. */
export const FILE_STREAM_CHUNK_BYTES = 1024 * 1024;

export function openFileReadStream(path: string, options?: { start?: number; end?: number }) {
	return createReadStream(path, { ...options, highWaterMark: FILE_STREAM_CHUNK_BYTES });
}
