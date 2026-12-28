<script lang="ts">
	import ArrowDownWideNarrow from '@lucide/svelte/icons/arrow-down-wide-narrow';
	import ArrowUpNarrowWide from '@lucide/svelte/icons/arrow-up-narrow-wide';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
	import Folder from '@lucide/svelte/icons/folder';
	import Heart from '@lucide/svelte/icons/heart';
	import ListFilter from '@lucide/svelte/icons/list-filter';
	import Search from '@lucide/svelte/icons/search';
	import ThemeToggle from '$lib/components/ThemeToggle.svelte';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Checkbox } from '$lib/components/ui/checkbox/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import { Separator } from '$lib/components/ui/separator/index.js';
	import { Slider } from '$lib/components/ui/slider/index.js';
	import { Spinner } from '$lib/components/ui/spinner/index.js';
	import * as ToggleGroup from '$lib/components/ui/toggle-group/index.js';
	import {
		MEDIA_SORT_OPTIONS,
		isMediaSortBy,
		mediaSortLabel,
		type MediaSortBy,
		type MediaSortDir
	} from '$lib/media/sort';
	import { activeToolbarFilterCount, defaultToolbarFilters } from '$lib/media/toolbarFilters';
	import type { ThemeMode, ViewMode } from '$lib/types';

	interface Props {
		viewMode: ViewMode;
		showImages: boolean;
		showVideos: boolean;
		dateFrom: string;
		dateTo: string;
		searchQuery: string;
		sortBy: MediaSortBy;
		sortDir: MediaSortDir;
		columns: number;
		selectMode: boolean;
		selectedCount: number;
		uploading: boolean;
		warnDuplicateUploads: boolean;
		theme: ThemeMode;
		onviewMode: (mode: ViewMode) => void;
		onshowImages: (value: boolean) => void;
		onshowVideos: (value: boolean) => void;
		ondateFrom: (value: string) => void;
		ondateTo: (value: string) => void;
		onsearchQuery: (value: string) => void;
		onsortBy: (value: MediaSortBy) => void;
		ontoggleSortDir: () => void;
		oncolumns: (value: number) => void;
		onwarnDuplicateUploads: (value: boolean) => void;
		ontoggleSelect: () => void;
		onclearSelection: () => void;
		onopenAlbumPicker: () => void;
		onopenPeoplePicker?: () => void;
		ondelete: () => void;
		onrestore?: () => void;
		onemptyTrash?: () => void;
		trashMode?: boolean;
		trashCount?: number;
		onuploadClick: () => void;
		ontheme: (theme: ThemeMode) => void;
		onexport?: () => void;
		onfavorite?: () => void;
		onhealth?: () => void;
		onfolderClick?: () => void;
	}

	let {
		viewMode,
		showImages,
		showVideos,
		dateFrom,
		dateTo,
		searchQuery,
		sortBy,
		sortDir,
		columns,
		selectMode,
		selectedCount,
		uploading,
		warnDuplicateUploads,
		theme,
		onviewMode,
		onshowImages,
		onshowVideos,
		ondateFrom,
		ondateTo,
		onsearchQuery,
		onsortBy,
		ontoggleSortDir,
		oncolumns,
		onwarnDuplicateUploads,
		ontoggleSelect,
		onclearSelection,
		onopenAlbumPicker,
		onopenPeoplePicker,
		ondelete,
		onrestore,
		onemptyTrash,
		trashMode = false,
		trashCount = 0,
		onuploadClick,
		ontheme,
		onexport,
		onfavorite,
		onhealth,
		onfolderClick
	}: Props = $props();

	const showSelectionActions = $derived(selectMode || selectedCount > 0);
	const sortDirLabel = $derived(sortDir === 'asc' ? 'Ascending' : 'Descending');
	const sortByLabel = $derived(mediaSortLabel(sortBy));
	const filterCount = $derived(
		activeToolbarFilterCount({ showImages, showVideos, dateFrom, dateTo })
	);
	const filtersActive = $derived(filterCount > 0);
	const showLibraryMenu = $derived(Boolean(onexport || onhealth));
	const selectionActionClass =
		'text-foreground enabled:opacity-100 transition-colors dark:bg-background/80';
	const selectionDangerClass = 'enabled:opacity-100 transition-colors';

	function asBool(v: boolean | 'indeterminate'): boolean {
		return v === true;
	}

	function onSortByChange(value: string) {
		/* v8 ignore next -- RadioGroup only emits MEDIA_SORT_OPTIONS values */
		if (isMediaSortBy(value)) onsortBy(value);
	}

	function resetFilters() {
		const next = defaultToolbarFilters();
		if (!showImages) onshowImages(next.showImages);
		if (!showVideos) onshowVideos(next.showVideos);
		if (dateFrom) ondateFrom(next.dateFrom);
		if (dateTo) ondateTo(next.dateTo);
	}
</script>

<div class="mo-app-chrome border-border/80 flex flex-col border-b">
	{#if showSelectionActions}
		<div class="mo-selection-bar flex flex-wrap items-center gap-1.5 px-3 py-2 sm:gap-2 sm:px-4">
			<Badge
				variant="secondary"
				class="h-7 rounded-full px-2.5 text-xs font-semibold tabular-nums shadow-sm"
			>
				{selectedCount} selected
			</Badge>
			{#if trashMode}
				<Button
					size="sm"
					class={selectionActionClass}
					disabled={!selectedCount}
					onclick={() => onrestore?.()}
				>
					Restore
				</Button>
				<Button
					size="sm"
					variant="destructive"
					class={selectionDangerClass}
					disabled={!selectedCount}
					onclick={ondelete}
				>
					Delete forever
				</Button>
			{:else}
				<Button
					size="sm"
					variant="outline"
					class={selectionActionClass}
					disabled={!selectedCount}
					onclick={onopenAlbumPicker}
				>
					Albums…
				</Button>
				{#if onopenPeoplePicker}
					<Button
						size="sm"
						variant="outline"
						class={selectionActionClass}
						disabled={!selectedCount}
						onclick={onopenPeoplePicker}
					>
						People…
					</Button>
				{/if}
				{#if onfavorite}
					<Button
						size="sm"
						variant="secondary"
						class={selectionActionClass}
						disabled={!selectedCount}
						onclick={() => onfavorite()}
					>
						<Heart class="size-3.5" />
						Favorite
					</Button>
				{/if}
				{#if onexport}
					<Button
						size="sm"
						variant="outline"
						class={selectionActionClass}
						disabled={!selectedCount}
						onclick={() => onexport()}
					>
						Export zip
					</Button>
				{/if}
				<Button
					size="sm"
					variant="destructive"
					class={selectionDangerClass}
					disabled={!selectedCount}
					onclick={ondelete}
				>
					Move to trash
				</Button>
			{/if}
			<div class="ml-auto flex items-center gap-1.5">
				<Button size="sm" variant="outline" onclick={onclearSelection}>Clear</Button>
				<Button size="sm" variant="ghost" onclick={ontoggleSelect}>Done</Button>
				<ThemeToggle {theme} {ontheme} />
			</div>
		</div>
	{:else}
		<div class="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-4">
			<div class="relative min-w-[12rem] flex-1 basis-52 sm:max-w-md">
				<Search
					class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
					aria-hidden="true"
				/>
				<Input
					type="search"
					class="bg-background/75 h-9 rounded-full pr-3 pl-9 shadow-sm"
					placeholder="Search media…"
					value={searchQuery}
					oninput={(e) => onsearchQuery(e.currentTarget.value)}
					aria-label="Search media"
				/>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<ToggleGroup.Root
					type="single"
					variant="outline"
					size="sm"
					value={viewMode}
					onValueChange={(v) => {
						if (v === 'grid' || v === 'collage') onviewMode(v);
					}}
				>
					<ToggleGroup.Item value="grid">Grid</ToggleGroup.Item>
					<ToggleGroup.Item value="collage">Collage</ToggleGroup.Item>
				</ToggleGroup.Root>
				<label class="text-muted-foreground flex items-center gap-2 text-sm">
					<span class="whitespace-nowrap">Cols {columns}</span>
					<Slider
						type="single"
						class="w-20 sm:w-24"
						min={2}
						max={8}
						step={1}
						value={columns}
						onValueChange={(v) => oncolumns(v)}
					/>
				</label>

				<div class="flex items-center gap-1" role="group" aria-label="Sort media">
					<span class="text-muted-foreground hidden text-sm sm:inline">Sort</span>
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									type="button"
									variant="outline"
									size="sm"
									class="min-w-28 justify-between gap-1.5 font-normal"
									aria-label="Sort by"
								>
									<span class="truncate">{sortByLabel}</span>
									<ChevronDown class="size-3.5 opacity-60" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end" class="min-w-36">
							<DropdownMenu.RadioGroup value={sortBy} onValueChange={onSortByChange}>
								{#each MEDIA_SORT_OPTIONS as option (option.value)}
									<DropdownMenu.RadioItem value={option.value}
										>{option.label}</DropdownMenu.RadioItem
									>
								{/each}
							</DropdownMenu.RadioGroup>
						</DropdownMenu.Content>
					</DropdownMenu.Root>
					<Button
						variant="outline"
						size="icon-sm"
						onclick={ontoggleSortDir}
						aria-label={`Sort direction: ${sortDirLabel}`}
						title={sortDirLabel}
					>
						{#if sortDir === 'asc'}
							<ArrowUpNarrowWide class="size-4" />
						{:else}
							<ArrowDownWideNarrow class="size-4" />
						{/if}
					</Button>
				</div>

				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								type="button"
								variant="outline"
								size="sm"
								class="gap-1.5"
								aria-label="Filters"
							>
								<ListFilter class="size-3.5" />
								Filters
								{#if filtersActive}
									<span
										data-slot="filter-count"
										class="bg-primary text-primary-foreground ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums"
									>
										{filterCount}
									</span>
								{/if}
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="end" class="bg-popover w-80 gap-3 p-3 shadow-lg">
						<Popover.Header class="flex flex-row items-center justify-between gap-2">
							<Popover.Title>Filters</Popover.Title>
							{#if filtersActive}
								<Button variant="link" size="xs" class="h-auto px-0" onclick={resetFilters}>
									Reset filters
								</Button>
							{/if}
						</Popover.Header>

						<div class="flex items-center gap-4">
							<label class="flex cursor-pointer items-center gap-1.5 text-sm">
								<Checkbox checked={showImages} onCheckedChange={(v) => onshowImages(asBool(v))} />
								Pictures
							</label>
							<label class="flex cursor-pointer items-center gap-1.5 text-sm">
								<Checkbox checked={showVideos} onCheckedChange={(v) => onshowVideos(asBool(v))} />
								Videos
							</label>
						</div>

						<div class="grid gap-2">
							<label class="text-muted-foreground flex flex-col gap-1 text-xs font-medium">
								From
								<Input
									type="date"
									value={dateFrom}
									aria-label="From date"
									onchange={(e) => ondateFrom(e.currentTarget.value)}
								/>
							</label>
							<label class="text-muted-foreground flex flex-col gap-1 text-xs font-medium">
								To
								<Input
									type="date"
									value={dateTo}
									aria-label="To date"
									onchange={(e) => ondateTo(e.currentTarget.value)}
								/>
							</label>
						</div>

						<Separator />

						<div class="flex flex-col gap-2" role="group" aria-label="Upload settings">
							<p
								class="text-muted-foreground text-[11px] font-semibold tracking-[0.14em] uppercase"
							>
								Upload settings
							</p>
							<label
								class="flex cursor-pointer items-center gap-1.5 text-sm"
								title="When on, ask whether to skip or upload files whose names already exist. When off, skip duplicates silently (Amazon Photos–style)."
							>
								<Checkbox
									checked={warnDuplicateUploads}
									onCheckedChange={(v) => onwarnDuplicateUploads(asBool(v))}
								/>
								<span class="whitespace-nowrap">Warn duplicates</span>
							</label>
						</div>
					</Popover.Content>
				</Popover.Root>
			</div>

			<div class="ml-auto flex flex-wrap items-center gap-1.5">
				{#if trashMode}
					<Button
						size="sm"
						variant="destructive"
						disabled={trashCount === 0}
						onclick={() => onemptyTrash?.()}
					>
						Empty trash
					</Button>
				{:else}
					<Button size="sm" onclick={onuploadClick}>
						{#if uploading}
							<Spinner class="size-3" />
						{/if}
						Upload
					</Button>
					{#if onfolderClick}
						<Button
							size="icon-sm"
							variant="outline"
							onclick={() => onfolderClick()}
							aria-label="Folder"
							title="Folder"
						>
							<Folder class="size-4" />
						</Button>
					{/if}
				{/if}
				<Button size="sm" variant="outline" onclick={ontoggleSelect}>Select</Button>
				{#if !trashMode && showLibraryMenu}
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label="More actions"
								>
									<EllipsisVertical class="size-4" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end" class="min-w-40">
							{#if onexport}
								<DropdownMenu.Item onclick={() => onexport()}>Export zip</DropdownMenu.Item>
							{/if}
							{#if onhealth}
								<DropdownMenu.Item onclick={() => onhealth()}>Library health</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				{/if}
				<ThemeToggle {theme} {ontheme} />
			</div>
		</div>
	{/if}
</div>
