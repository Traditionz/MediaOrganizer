import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import type { MediaType } from '$lib/types';
import { DATA_DIR } from './dbUtil';

/** Shared by one-shot folder import and watched-folder scans. */

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi']);
const IMAGE_EXT = new Set([
	'.jpg',
	'.jpeg',
	'.png',
	'.gif',
	'.webp',
	'.avif',
	'.bmp',
	'.heic',
	'.heif'
]);

export function mediaTypeFromPath(filePath: string): MediaType | null {
	const ext = extname(filePath).toLowerCase();
	if (IMAGE_EXT.has(ext)) return 'image';
	if (VIDEO_EXT.has(ext)) return 'video';
	return null;
}

export function guessMimeFromPath(filePath: string, mediaType: MediaType): string {
	const ext = extname(filePath).toLowerCase();
	if (mediaType === 'video') {
		if (ext === '.webm') return 'video/webm';
		if (ext === '.mov') return 'video/quicktime';
		if (ext === '.mkv') return 'video/x-matroska';
		if (ext === '.avi') return 'video/x-msvideo';
		return 'video/mp4';
	}
	if (ext === '.png') return 'image/png';
	if (ext === '.webp') return 'image/webp';
	if (ext === '.gif') return 'image/gif';
	if (ext === '.avif') return 'image/avif';
	if (ext === '.bmp') return 'image/bmp';
	if (ext === '.heic' || ext === '.heif') return 'image/heic';
	return 'image/jpeg';
}

/** Relative path from an import root, always `/` separators. */
export function importSourcePath(root: string, filePath: string): string {
	const rel = relative(root, filePath).replaceAll('\\', '/');
	return rel || filePath.replaceAll('\\', '/');
}

/** Windows paths compare case-insensitively. */
function pathKey(path: string): string {
	return process.platform === 'win32' ? path.toLowerCase() : path;
}

function isSameOrInside(path: string, root: string): boolean {
	const p = pathKey(path);
	const r = pathKey(root);
	return p === r || p.startsWith(r + '\\') || p.startsWith(r + '/');
}

function realPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/** Resolve a user-supplied folder; reject files, missing paths, and the app's own storage. */
export function assertMediaFolder(rawPath: string, dataDirMessage: string): string {
	const resolved = resolve(rawPath);
	if (!existsSync(resolved)) throw new Error('Folder not found');
	const real = realPath(resolved);
	if (!statSync(real).isDirectory()) throw new Error('Path must be a folder');
	if (isSameOrInside(real, realPath(DATA_DIR))) throw new Error(dataDirMessage);
	return real;
}

/**
 * Media files under `dir`. Skips the app data directory (a parent folder may contain it) and
 * subfolders that cannot be read, such as Windows system folders, instead of failing the scan.
 * Symbolic links are skipped so a watched folder cannot walk into another profile's files.
 */
export function listMediaFiles(dir: string, recursive: boolean): string[] {
	const dataRoot = realPath(DATA_DIR);
	const out: string[] = [];
	const walk = (current: string, isRoot: boolean) => {
		let entries;
		try {
			entries = readdirSync(current, { withFileTypes: true });
		} catch (err) {
			if (isRoot) throw err;
			return;
		}
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const full = join(current, entry.name);
			if (entry.isDirectory()) {
				if (recursive && !isSameOrInside(realPath(full), dataRoot)) walk(full, false);
				continue;
			}
			if (entry.isFile() && mediaTypeFromPath(full)) out.push(full);
		}
	};
	walk(dir, true);
	return out;
}
