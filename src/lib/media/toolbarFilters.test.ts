import { describe, expect, test } from 'bun:test';
import { activeToolbarFilterCount, defaultToolbarFilters } from './toolbarFilters';

describe('activeToolbarFilterCount', () => {
	test('defaults are inactive', () => {
		expect(activeToolbarFilterCount(defaultToolbarFilters())).toBe(0);
	});

	test('counts media-type and date filters only', () => {
		expect(
			activeToolbarFilterCount({
				showImages: false,
				showVideos: false,
				dateFrom: '2024-01-01',
				dateTo: '2024-12-31'
			})
		).toBe(4);
		expect(
			activeToolbarFilterCount({
				...defaultToolbarFilters(),
				showImages: false,
				dateFrom: '2024-01-01'
			})
		).toBe(2);
	});
});
