/** HTTP Range (bytes) for media streaming. */

export type ByteRange = {
	start: number;
	end: number;
};

export type ByteRangeResult =
	| { kind: 'none' }
	| { kind: 'invalid' }
	| { kind: 'unsatisfiable' }
	| { kind: 'ok'; start: number; end: number };

/** Parse `Range: bytes=…`. Missing header is `none`; a real bytes range that cannot be served is `unsatisfiable`. */
export function parseByteRange(header: string | null, size: number): ByteRangeResult {
	if (!header) return { kind: 'none' };
	if (!header.startsWith('bytes=')) return { kind: 'invalid' };
	const part = header.slice('bytes='.length).split(',')[0]?.trim();
	if (!part) return { kind: 'invalid' };
	const [startStr, endStr] = part.split('-');
	let start = startStr ? Number(startStr) : Number.NaN;
	let end = endStr ? Number(endStr) : Number.NaN;

	if (Number.isNaN(start)) {
		const suffix = Number(endStr);
		if (!Number.isFinite(suffix) || suffix < 0) return { kind: 'invalid' };
		if (suffix === 0 || size <= 0) return { kind: 'unsatisfiable' };
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else if (Number.isNaN(end)) {
		if (!Number.isFinite(start) || start < 0) return { kind: 'invalid' };
		end = size - 1;
	} else if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < 0) {
		return { kind: 'invalid' };
	}

	if (!Number.isInteger(start) || !Number.isInteger(end)) return { kind: 'invalid' };
	if (size <= 0 || start >= size || end < start) return { kind: 'unsatisfiable' };
	end = Math.min(end, size - 1);
	return { kind: 'ok', start, end };
}

export function unsatisfiableRangeHeaders(size: number): {
	'Content-Range': string;
	'Accept-Ranges': string;
} {
	return {
		'Content-Range': `bytes */${size}`,
		'Accept-Ranges': 'bytes'
	};
}
