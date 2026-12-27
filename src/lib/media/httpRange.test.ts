import { describe, expect, test } from 'bun:test';
import { parseByteRange, unsatisfiableRangeHeaders } from './httpRange';

describe('parseByteRange', () => {
	test('missing or non-bytes headers are none/invalid', () => {
		expect(parseByteRange(null, 100)).toEqual({ kind: 'none' });
		expect(parseByteRange('', 100)).toEqual({ kind: 'none' });
		expect(parseByteRange('items=1-2', 100)).toEqual({ kind: 'invalid' });
		expect(parseByteRange('bytes=', 100)).toEqual({ kind: 'invalid' });
		expect(parseByteRange('bytes=foo', 100)).toEqual({ kind: 'invalid' });
	});

	test('open-ended and closed ranges', () => {
		expect(parseByteRange('bytes=0-9', 100)).toEqual({ kind: 'ok', start: 0, end: 9 });
		expect(parseByteRange('bytes=10-', 100)).toEqual({ kind: 'ok', start: 10, end: 99 });
		expect(parseByteRange('bytes=0-999', 100)).toEqual({ kind: 'ok', start: 0, end: 99 });
		expect(parseByteRange('bytes=-20', 100)).toEqual({ kind: 'ok', start: 80, end: 99 });
	});

	test('unsatisfiable ranges', () => {
		expect(parseByteRange('bytes=100-110', 100)).toEqual({ kind: 'unsatisfiable' });
		expect(parseByteRange('bytes=999999-', 10)).toEqual({ kind: 'unsatisfiable' });
		expect(parseByteRange('bytes=-0', 10)).toEqual({ kind: 'unsatisfiable' });
		expect(parseByteRange('bytes=0-1', 0)).toEqual({ kind: 'unsatisfiable' });
	});

	test('416 Content-Range', () => {
		expect(unsatisfiableRangeHeaders(42)).toEqual({
			'Content-Range': 'bytes */42',
			'Accept-Ranges': 'bytes'
		});
	});
});
