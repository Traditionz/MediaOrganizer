import { existsSync, renameSync, unlinkSync } from 'node:fs';

/**
 * Move `tmp` onto `dest` without deleting `dest` first.
 * If rename cannot replace, the original is moved aside and restored on failure.
 */
export function replaceFile(tmp: string, dest: string): void {
	try {
		renameSync(tmp, dest);
		return;
	} catch {
		/* dest exists and cannot be replaced in one step (older Windows). */
	}
	const aside = `${dest}.replacing`;
	if (existsSync(aside)) unlinkSync(aside);
	if (existsSync(dest)) renameSync(dest, aside);
	try {
		renameSync(tmp, dest);
		if (existsSync(aside)) unlinkSync(aside);
	} catch (err) {
		if (existsSync(aside) && !existsSync(dest)) {
			try {
				renameSync(aside, dest);
			} catch {
				/* keep aside so the original bytes still exist */
			}
		}
		throw err;
	}
}
