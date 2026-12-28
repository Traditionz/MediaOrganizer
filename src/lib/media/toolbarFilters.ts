export type ToolbarFilterState = {
	showImages: boolean;
	showVideos: boolean;
	dateFrom: string;
	dateTo: string;
};

/** Count of non-default media-type and date filters (upload settings are excluded). */
export function activeToolbarFilterCount(filters: ToolbarFilterState): number {
	return (
		(filters.showImages ? 0 : 1) +
		(filters.showVideos ? 0 : 1) +
		(filters.dateFrom ? 1 : 0) +
		(filters.dateTo ? 1 : 0)
	);
}

export function defaultToolbarFilters(): ToolbarFilterState {
	return { showImages: true, showVideos: true, dateFrom: '', dateTo: '' };
}
