import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA_DIR } from './dbUtil';
import {
	assertMediaFolder,
	guessMimeFromPath,
	importSourcePath,
	listMediaFiles,
	mediaTypeFromPath
} from './mediaFiles';

describe('mediaFiles', () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	test('guessMimeFromPath covers image and video extensions', () => {
		expect(guessMimeFromPath('a.heic', 'image')).toBe('image/heic');
		expect(guessMimeFromPath('a.bmp', 'image')).toBe('image/bmp');
		expect(guessMimeFromPath('a.avif', 'image')).toBe('image/avif');
		expect(guessMimeFromPath('a.mkv', 'video')).toBe('video/x-matroska');
		expect(guessMimeFromPath('a.avi', 'video')).toBe('video/x-msvideo');
		expect(guessMimeFromPath('a.mov', 'video')).toBe('video/quicktime');
		expect(mediaTypeFromPath('a.heif')).toBe('image');
		expect(mediaTypeFromPath('notes.txt')).toBeNull();
	});

	test('importSourcePath keeps nested relative paths', () => {
		expect(importSourcePath('/photos', '/photos/Vacation/a.jpg')).toBe('Vacation/a.jpg');
	});

	test('assertMediaFolder rejects a symlink into the app data directory', () => {
		const dir = join(tmpdir(), `mo-symlink-data-${Date.now()}`);
		dirs.push(dir);
		mkdirSync(dir, { recursive: true });
		const link = join(dir, 'into-data');
		symlinkSync(DATA_DIR, link);
		expect(() => assertMediaFolder(link, 'Cannot import from the app data directory')).toThrow(
			'Cannot import from the app data directory'
		);
	});

	test('listMediaFiles skips symlink directories', () => {
		const dir = join(tmpdir(), `mo-walk-${Date.now()}`);
		dirs.push(dir);
		mkdirSync(join(dir, 'keep'), { recursive: true });
		writeFileSync(join(dir, 'keep', 'shot.png'), 'png');
		const link = join(dir, 'sneak');
		symlinkSync(DATA_DIR, link);
		const files = listMediaFiles(dir, true);
		expect(files.some((path) => path.includes('sneak'))).toBe(false);
		expect(files.some((path) => path.endsWith('shot.png'))).toBe(true);
	});
});
