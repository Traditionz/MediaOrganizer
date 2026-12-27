import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaceFile } from './fsReplace';

describe('replaceFile', () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	test('replaces dest and keeps the new bytes when dest already exists', () => {
		const dir = join(tmpdir(), `mo-replace-${Date.now()}`);
		dirs.push(dir);
		mkdirSync(dir, { recursive: true });
		const dest = join(dir, 'photo.jpg');
		const tmp = join(dir, 'photo.jpg.tmp');
		writeFileSync(dest, 'original');
		writeFileSync(tmp, 'rotated');
		replaceFile(tmp, dest);
		expect(readFileSync(dest, 'utf8')).toBe('rotated');
		expect(existsSync(tmp)).toBe(false);
		expect(existsSync(`${dest}.replacing`)).toBe(false);
	});

	test('moves tmp into place when dest is missing', () => {
		const dir = join(tmpdir(), `mo-replace-new-${Date.now()}`);
		dirs.push(dir);
		mkdirSync(dir, { recursive: true });
		const dest = join(dir, 'out.bin');
		const tmp = join(dir, 'out.bin.tmp');
		writeFileSync(tmp, 'fresh');
		replaceFile(tmp, dest);
		expect(readFileSync(dest, 'utf8')).toBe('fresh');
	});
});
