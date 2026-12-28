<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Folder from '@lucide/svelte/icons/folder';
	import Images from '@lucide/svelte/icons/images';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import User from '@lucide/svelte/icons/user';
	import Heart from '@lucide/svelte/icons/heart';
	import Clock from '@lucide/svelte/icons/clock';
	import MapPin from '@lucide/svelte/icons/map-pin';
	import Copy from '@lucide/svelte/icons/copy';
	import TagIcon from '@lucide/svelte/icons/tag';
	import { exactAlbumNameMatch, namedItemsForAddQuery } from '$lib/albumNaming';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { ScrollArea } from '$lib/components/ui/scroll-area/index.js';
	import type { Album, LibraryAlbumFilter, Profile, Tag } from '$lib/types';
	import { hasTagFilter, tagFilterId } from '$lib/media/libraryNav';
	import { endInternalDrag, getInternalDrag, isInternalDragActive } from '$lib/dragSession';
	import {
		MEDIA_IDS_MIME,
		dropEffectForTarget,
		resolveMediaIdsFromDrop,
		type DropEffect
	} from '$lib/mediaDropTargets';
	import { eventHtml } from '$lib/parse';
	import ContextMenu, { type ContextMenuItem } from './ContextMenu.svelte';

	interface Props {
		albums: Album[];
		activeAlbum: LibraryAlbumFilter;
		totalCount: number;
		unassignedCount: number;
		trashCount: number;
		favoritesCount?: number;
		profile: Profile;
		profiles: Profile[];
		profileBusy?: boolean;
		onselect: (albumId: LibraryAlbumFilter) => void;
		oncreate: (name: string) => Promise<Album | null | void>;
		ondelete: (id: string) => Promise<void>;
		onrename: (id: string, name: string) => Promise<void>;
		onduplicate: (id: string) => Promise<void>;
		onaddMedia: (ids: string[], albumId: string) => Promise<void>;
		onfavoriteMedia?: (ids: string[]) => Promise<void>;
		ontrashMedia?: (ids: string[]) => Promise<void>;
		onswitchProfile: (id: string) => Promise<void>;
		oncreateProfile: (name: string) => Promise<void>;
		ondeleteProfile: (id: string) => Promise<void>;
		onhome: () => Promise<void> | void;
		oneditPasscode: () => void;
		tags?: Tag[];
		oncreateTag?: (name: string, kind: 'tag' | 'person') => Promise<void>;
		ondeleteTag?: (id: string) => Promise<void>;
		onrenameTag?: (id: string, name: string) => Promise<void>;
		onassignTag?: (ids: string[], tagId: string) => Promise<void>;
	}

	let {
		albums,
		activeAlbum,
		totalCount,
		unassignedCount,
		trashCount,
		favoritesCount = 0,
		profile,
		profiles,
		profileBusy: profileBusyProp = false,
		onselect,
		oncreate,
		ondelete,
		onrename,
		onduplicate,
		onaddMedia,
		onfavoriteMedia,
		ontrashMedia,
		onswitchProfile,
		oncreateProfile,
		ondeleteProfile,
		onhome,
		oneditPasscode,
		tags = [],
		oncreateTag,
		ondeleteTag,
		onrenameTag,
		onassignTag
	}: Props = $props();

	let newName = $state('');
	let busy = $state(false);
	let dropTarget = $state<string | null>(null);
	let profileMenuOpen = $state(false);
	let creatingProfile = $state(false);
	let newProfileName = $state('');
	let profileBusy = $state(false);
	let renamingId = $state<string | null>(null);
	let renameName = $state('');
	let tagName = $state('');
	let personName = $state('');
	let contextMenu = $state<{
		open: boolean;
		x: number;
		y: number;
		albumId: string | null;
		tagId: string | null;
	}>({ open: false, x: 0, y: 0, albumId: null, tagId: null });

	const otherProfiles = $derived(profiles.filter((p) => p.id !== profile.id));
	const isBusy = $derived(profileBusy || profileBusyProp);

	const sortedAlbums = $derived([...albums].sort((a, b) => a.name.localeCompare(b.name)));
	const visibleAlbums = $derived(namedItemsForAddQuery(sortedAlbums, newName));
	const exactName = $derived(
		exactAlbumNameMatch(
			albums.map((a) => a.name),
			newName
		)
	);
	const tagItems = $derived(
		namedItemsForAddQuery(
			tags.filter((t) => t.kind === 'tag'),
			tagName
		)
	);
	const peopleItems = $derived(
		namedItemsForAddQuery(
			tags.filter((t) => t.kind === 'person'),
			personName
		)
	);

	const contextAlbum = $derived(albums.find((a) => a.id === contextMenu.albumId) ?? null);
	const contextTag = $derived(tags.find((t) => t.id === contextMenu.tagId) ?? null);

	const contextMenuItems = $derived.by((): ContextMenuItem[] => {
		if (contextTag) {
			const items: ContextMenuItem[] = [];
			if (onrenameTag) items.push({ id: 'rename', label: 'Rename' });
			if (onrenameTag && ondeleteTag) items.push({ id: 'sep-1', label: '', separator: true });
			if (ondeleteTag) items.push({ id: 'delete', label: 'Delete', danger: true });
			return items;
		}
		if (!contextAlbum) return [];
		return [
			{ id: 'copy-name', label: 'Copy name' },
			{ id: 'rename', label: 'Rename' },
			{ id: 'duplicate', label: 'Duplicate' },
			{ id: 'sep-1', label: '', separator: true },
			{ id: 'delete', label: 'Delete', danger: true }
		];
	});

	function autofocusCreate(node: HTMLInputElement) {
		queueMicrotask(() => {
			node.focus();
			node.select();
		});
	}

	let albumNavViewport = $state<HTMLElement | null>(null);

	$effect(() => {
		const nav = albumNavViewport;
		/* v8 ignore next -- ScrollArea binds viewportRef before this effect first runs */
		if (!nav) return;
		return attachAlbumNavScroll(nav);
	});

	/** Edge auto-scroll + wheel scroll while dragging media onto albums. */
	function attachAlbumNavScroll(nav: HTMLElement) {
		const EDGE_PX = 52;
		const MAX_SPEED = 22;
		let raf = 0;
		let velocity = 0;

		function stopScroll() {
			velocity = 0;
			if (raf) {
				cancelAnimationFrame(raf);
				raf = 0;
			}
		}

		function tick() {
			if (!isInternalDragActive()) {
				stopScroll();
				return;
			}
			const max = nav.scrollHeight - nav.clientHeight;
			if (max <= 0) {
				stopScroll();
				return;
			}
			nav.scrollTop = Math.max(0, Math.min(max, nav.scrollTop + velocity));
			raf = requestAnimationFrame(tick);
		}

		function updateVelocity(clientX: number, clientY: number) {
			const rect = nav.getBoundingClientRect();
			const inX = clientX >= rect.left && clientX <= rect.right;
			const inY = clientY >= rect.top - EDGE_PX && clientY <= rect.bottom + EDGE_PX;
			if (!inX || !inY) {
				stopScroll();
				return;
			}

			const distTop = clientY - rect.top;
			const distBottom = rect.bottom - clientY;
			let next = 0;
			if (distTop < EDGE_PX) {
				const t = 1 - Math.max(0, distTop) / EDGE_PX;
				next = -Math.max(2, Math.ceil(MAX_SPEED * t * t));
			} else if (distBottom < EDGE_PX) {
				const t = 1 - Math.max(0, distBottom) / EDGE_PX;
				next = Math.max(2, Math.ceil(MAX_SPEED * t * t));
			}

			velocity = next;
			if (velocity && !raf) raf = requestAnimationFrame(tick);
			if (!velocity) stopScroll();
		}

		function onDragOverCapture(e: DragEvent) {
			if (!isInternalDragActive()) return;
			updateVelocity(e.clientX, e.clientY);
		}

		function onDragLeave(e: DragEvent) {
			const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
			if (related && nav.contains(related)) return;
			stopScroll();
		}

		function onWheel(e: WheelEvent) {
			if (!isInternalDragActive()) return;
			if (nav.scrollHeight <= nav.clientHeight) return;
			e.preventDefault();
			nav.scrollTop += e.deltaY;
		}

		function onDragEnd() {
			stopScroll();
		}

		// Capture: album rows stopPropagation on dragover.
		nav.addEventListener('dragover', onDragOverCapture, true);
		nav.addEventListener('dragleave', onDragLeave);
		nav.addEventListener('wheel', onWheel, { passive: false });
		window.addEventListener('dragend', onDragEnd);
		window.addEventListener('drop', onDragEnd);

		return () => {
			stopScroll();
			nav.removeEventListener('dragover', onDragOverCapture, true);
			nav.removeEventListener('dragleave', onDragLeave);
			nav.removeEventListener('wheel', onWheel);
			window.removeEventListener('dragend', onDragEnd);
			window.removeEventListener('drop', onDragEnd);
		};
	}

	function cancelCreate() {
		newName = '';
	}

	function startRename(item: { id: string; name: string }) {
		renamingId = item.id;
		renameName = item.name;
	}

	function cancelRename() {
		renamingId = null;
		renameName = '';
	}

	async function submitRename() {
		const name = renameName.trim();
		if (!renamingId || !name || busy) return;
		const album = albums.find((a) => a.id === renamingId);
		if (album) {
			if (name === album.name) {
				cancelRename();
				return;
			}
			busy = true;
			try {
				await onrename(renamingId, name);
				cancelRename();
			} catch {
				/* keep input open so the user can retry */
			} finally {
				busy = false;
			}
			return;
		}
		const tag = tags.find((t) => t.id === renamingId);
		if (!tag || !onrenameTag) return;
		if (name === tag.name) {
			cancelRename();
			return;
		}
		busy = true;
		try {
			await onrenameTag(renamingId, name);
			cancelRename();
		} catch {
			/* keep input open so the user can retry */
		} finally {
			busy = false;
		}
	}

	async function submitCreate() {
		const name = newName.trim();
		if (!name || busy || exactName) return;
		busy = true;
		newName = '';
		try {
			await oncreate(name);
		} catch {
			newName = name;
		} finally {
			busy = false;
		}
	}

	async function submitTag(kind: 'tag' | 'person') {
		const name = (kind === 'person' ? personName : tagName).trim();
		if (!name || busy || !oncreateTag) return;
		busy = true;
		try {
			await oncreateTag(name, kind);
			if (kind === 'person') personName = '';
			else tagName = '';
		} catch {
			/* keep input */
		} finally {
			busy = false;
		}
	}

	function isOsFileOnly(dt: DataTransfer | null): boolean {
		if (!dt) return false;
		const types = [...dt.types];
		const hasFiles = types.includes('Files');
		return hasFiles && !isInternalDragActive();
	}

	function onDragOverTarget(e: DragEvent, target: string, effect?: DropEffect) {
		if (isOsFileOnly(e.dataTransfer)) return;
		if (
			!isInternalDragActive() &&
			!(e.dataTransfer && [...e.dataTransfer.types].includes(MEDIA_IDS_MIME))
		) {
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		if (e.dataTransfer) e.dataTransfer.dropEffect = effect ?? dropEffectForTarget(target);
		dropTarget = target;
	}

	function onDragLeaveTarget(e: DragEvent, target: string) {
		if (dropTarget === target) {
			const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
			const current = eventHtml(e);
			if (related && current?.contains(related)) return;
			dropTarget = null;
		}
	}

	function resolveDroppedMediaIds(e: DragEvent): string[] {
		const session = getInternalDrag();
		const sessionIds = session?.kind === 'media' ? session.mediaIds : null;
		const dt = e.dataTransfer;
		return resolveMediaIdsFromDrop(sessionIds, dt ? (type) => dt.getData(type) : null);
	}

	async function onDropTarget(e: DragEvent, albumId: string) {
		if (isOsFileOnly(e.dataTransfer)) return;
		const session = getInternalDrag();
		const dt = e.dataTransfer;
		if (!session && !dt) return;

		e.preventDefault();
		e.stopPropagation();
		dropTarget = null;

		const ids = resolveDroppedMediaIds(e);
		// End session before await so dragend / UI class clears even if request hangs.
		endInternalDrag();
		if (ids.length) await onaddMedia(ids, albumId);
	}

	async function onDropTagTarget(e: DragEvent, tagId: string) {
		if (isOsFileOnly(e.dataTransfer)) return;
		const session = getInternalDrag();
		const dt = e.dataTransfer;
		if (!session && !dt) return;
		e.preventDefault();
		e.stopPropagation();
		dropTarget = null;
		const ids = resolveDroppedMediaIds(e);
		endInternalDrag();
		if (ids.length && onassignTag) await onassignTag(ids, tagId);
	}

	async function onDropQuickAction(
		e: DragEvent,
		action: ((ids: string[]) => Promise<void>) | undefined
	) {
		if (isOsFileOnly(e.dataTransfer)) return;
		const session = getInternalDrag();
		const dt = e.dataTransfer;
		if (!session && !dt) return;

		e.preventDefault();
		e.stopPropagation();
		dropTarget = null;

		const ids = resolveDroppedMediaIds(e);
		endInternalDrag();
		if (ids.length && action) await action(ids);
	}

	function dropHighlight(target: string) {
		return dropTarget === target ? 'bg-primary/15 ring-1 ring-primary/40' : '';
	}

	function closeProfileMenu() {
		profileMenuOpen = false;
		creatingProfile = false;
		newProfileName = '';
	}

	async function switchProfile(id: string) {
		if (isBusy || id === profile.id) return;
		profileBusy = true;
		try {
			await onswitchProfile(id);
			closeProfileMenu();
		} finally {
			profileBusy = false;
		}
	}

	async function submitNewProfile(e: Event) {
		e.preventDefault();
		const name = newProfileName.trim();
		if (!name || isBusy) return;
		profileBusy = true;
		try {
			await oncreateProfile(name);
			closeProfileMenu();
		} finally {
			profileBusy = false;
		}
	}

	async function deleteCurrentProfile() {
		if (isBusy) return;
		profileBusy = true;
		try {
			await ondeleteProfile(profile.id);
			closeProfileMenu();
		} finally {
			profileBusy = false;
		}
	}

	function openAlbumContextMenu(e: MouseEvent, album: Album) {
		e.preventDefault();
		e.stopPropagation();
		contextMenu = {
			open: true,
			x: e.clientX,
			y: e.clientY,
			albumId: album.id,
			tagId: null
		};
	}

	function openTagContextMenu(e: MouseEvent, tag: Tag) {
		e.preventDefault();
		e.stopPropagation();
		contextMenu = {
			open: true,
			x: e.clientX,
			y: e.clientY,
			albumId: null,
			tagId: tag.id
		};
	}

	async function handleContextSelect(id: string) {
		if (contextTag) {
			if (id === 'rename') {
				startRename(contextTag);
				return;
			}
			if (id === 'delete' && ondeleteTag) {
				await ondeleteTag(contextTag.id);
			}
			return;
		}

		const album = contextAlbum;
		/* v8 ignore next -- menu items are empty (nothing to select) whenever contextAlbum is null */
		if (!album) return;

		if (id === 'copy-name') {
			try {
				await navigator.clipboard.writeText(album.name);
			} catch {
				/* ignore */
			}
			return;
		}
		if (id === 'rename') {
			startRename(album);
			return;
		}
		if (id === 'duplicate') {
			await onduplicate(album.id);
			return;
		}
		await ondelete(album.id);
	}
</script>

<aside
	class="mo-app-chrome border-sidebar-border flex h-full w-[var(--media-sidebar-width)] shrink-0 flex-col border-r"
>
	<div class="border-border border-b px-4 py-4">
		<p class="mo-section-label">Library</p>
		<Button
			type="button"
			variant="ghost"
			class="mt-1 h-auto justify-start px-0 py-0 text-xl font-bold tracking-tight"
			onclick={() => void onhome()}
			aria-label="Home"
		>
			Media Organizer
		</Button>

		<div class="mt-3">
			<DropdownMenu.Root
				bind:open={profileMenuOpen}
				onOpenChange={(next) => {
					if (!next) {
						creatingProfile = false;
						newProfileName = '';
					}
				}}
			>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							type="button"
							variant="ghost"
							size="sm"
							class="h-auto w-full justify-between gap-2 px-2 py-1.5 font-normal"
							disabled={isBusy}
							aria-haspopup="menu"
							aria-expanded={profileMenuOpen}
						>
							<span class="flex min-w-0 items-center gap-2">
								<User class="text-muted-foreground h-4 w-4 shrink-0" />
								<span class="truncate font-medium">{profile.name}</span>
							</span>
							<ChevronDown
								class={[
									'h-4 w-4 shrink-0 opacity-60 transition-transform',
									profileMenuOpen && 'rotate-180'
								]}
							/>
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content class="w-[var(--media-sidebar-width)]" align="start">
					{#if otherProfiles.length > 0}
						<DropdownMenu.Label>Switch to…</DropdownMenu.Label>
						{#each otherProfiles as p (p.id)}
							<DropdownMenu.Item disabled={isBusy} onclick={() => switchProfile(p.id)}>
								{p.name}
							</DropdownMenu.Item>
						{/each}
						<DropdownMenu.Separator />
					{/if}

					{#if creatingProfile}
						<form class="px-1 py-1" onsubmit={submitNewProfile}>
							<Input
								{@attach autofocusCreate}
								class="mb-1 min-w-0"
								placeholder="Profile name"
								bind:value={newProfileName}
								disabled={isBusy}
								onkeydown={(e) => {
									if (e.key === 'Escape') {
										e.preventDefault();
										creatingProfile = false;
										newProfileName = '';
									}
								}}
							/>
							<Button
								type="submit"
								size="sm"
								class="w-full"
								disabled={isBusy || !newProfileName.trim()}
							>
								Create
							</Button>
						</form>
					{:else}
						<DropdownMenu.Item
							disabled={isBusy}
							onSelect={(e) => {
								e.preventDefault();
								creatingProfile = true;
								newProfileName = '';
							}}
						>
							<Plus class="h-4 w-4" />
							New profile…
						</DropdownMenu.Item>
					{/if}

					<DropdownMenu.Item disabled={isBusy} onclick={() => oneditPasscode()}>
						<KeyRound class="h-4 w-4" />
						{profile.has_passcode ? 'Change passcode' : 'Add passcode'}
					</DropdownMenu.Item>

					<DropdownMenu.Item
						variant="destructive"
						disabled={isBusy}
						onclick={() => deleteCurrentProfile()}
					>
						<Trash2 class="h-4 w-4" />
						Delete current profile
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>
	</div>

	<ScrollArea class="min-h-0 flex-1" bind:viewportRef={albumNavViewport}>
		<nav class="p-3">
			<Button
				type="button"
				variant="ghost"
				class={['w-full justify-start gap-2 font-medium', activeAlbum === 'all' && 'mo-nav-active']}
				onclick={() => onselect('all')}
			>
				<Images class="h-5 w-5" />
				All media
				<Badge variant="secondary" class="mo-count-pill ml-auto">{totalCount}</Badge>
			</Button>

			<Button
				type="button"
				variant="ghost"
				class={[
					'mt-1 w-full justify-start gap-2 font-medium',
					activeAlbum === null && 'mo-nav-active'
				]}
				onclick={() => onselect(null)}
			>
				<Inbox class="h-5 w-5" />
				Unassigned
				<Badge variant="secondary" class="mo-count-pill ml-auto">{unassignedCount}</Badge>
			</Button>

			<div class="border-border/80 mt-2 rounded-xl border p-1">
				<div
					class={[
						'album-drop-row rounded-lg',
						activeAlbum === 'favorites' && 'mo-nav-active',
						dropHighlight('favorites')
					]}
					ondragenter={(e) => onDragOverTarget(e, 'favorites', 'copy')}
					ondragover={(e) => onDragOverTarget(e, 'favorites', 'copy')}
					ondragleave={(e) => onDragLeaveTarget(e, 'favorites')}
					ondrop={(e) => onDropQuickAction(e, onfavoriteMedia)}
					role="presentation"
				>
					<div
						class="album-drop-hit flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm font-medium"
						role="button"
						tabindex="0"
						onclick={() => onselect('favorites')}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								onselect('favorites');
							}
						}}
					>
						<Heart class="mo-favorite-icon h-5 w-5 shrink-0" />
						Favorites
						<Badge variant="secondary" class="mo-count-pill ml-auto shrink-0"
							>{favoritesCount}</Badge
						>
					</div>
				</div>
				<div
					class={[
						'album-drop-row mt-0.5 rounded-lg',
						activeAlbum === 'trash' && 'mo-nav-active',
						dropHighlight('trash')
					]}
					ondragenter={(e) => onDragOverTarget(e, 'trash', 'move')}
					ondragover={(e) => onDragOverTarget(e, 'trash', 'move')}
					ondragleave={(e) => onDragLeaveTarget(e, 'trash')}
					ondrop={(e) => onDropQuickAction(e, ontrashMedia)}
					role="presentation"
				>
					<div
						class="album-drop-hit flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-sm font-medium"
						role="button"
						tabindex="0"
						onclick={() => onselect('trash')}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								onselect('trash');
							}
						}}
					>
						<Trash2 class="h-5 w-5 shrink-0" />
						Trash
						<Badge variant="secondary" class="mo-count-pill ml-auto shrink-0">{trashCount}</Badge>
					</div>
				</div>
			</div>

			<Button
				type="button"
				variant="ghost"
				class={[
					'mt-1 w-full justify-start gap-2 font-medium',
					activeAlbum === 'recent' && 'mo-nav-active'
				]}
				onclick={() => onselect('recent')}
			>
				<Clock class="h-5 w-5" />
				Recent
			</Button>
			<Button
				type="button"
				variant="ghost"
				class={[
					'mt-1 w-full justify-start gap-2 font-medium',
					activeAlbum === 'untagged' && 'mo-nav-active'
				]}
				onclick={() => onselect('untagged')}
			>
				<TagIcon class="h-5 w-5" />
				Untagged
			</Button>
			<Button
				type="button"
				variant="ghost"
				class={[
					'mt-1 w-full justify-start gap-2 font-medium',
					activeAlbum === 'map' && 'mo-nav-active'
				]}
				onclick={() => onselect('map')}
			>
				<MapPin class="h-5 w-5" />
				Map
			</Button>
			<Button
				type="button"
				variant="ghost"
				class={[
					'mt-1 w-full justify-start gap-2 font-medium',
					activeAlbum === 'duplicates' && 'mo-nav-active'
				]}
				onclick={() => onselect('duplicates')}
			>
				<Copy class="h-5 w-5" />
				Duplicates
			</Button>

			<div class="mt-5 mb-2 px-2">
				<span class="mo-section-label">People</span>
			</div>
			<form
				class="mb-2"
				onsubmit={(e) => {
					e.preventDefault();
					void submitTag('person');
				}}
			>
				<Input
					placeholder="Person name"
					aria-label="New person"
					bind:value={personName}
					disabled={busy}
				/>
			</form>
			<ul class="mb-2 flex flex-col gap-0.5 p-0">
				{#each peopleItems as person (person.id)}
					<li>
						<div
							class={[
								'album-drop-row group flex items-center gap-0.5 rounded-lg',
								hasTagFilter(activeAlbum, person.id) && 'mo-nav-active',
								dropHighlight(person.id)
							]}
							ondragenter={(e) => onDragOverTarget(e, person.id)}
							ondragover={(e) => onDragOverTarget(e, person.id)}
							ondragleave={(e) => onDragLeaveTarget(e, person.id)}
							ondrop={(e) => onDropTagTarget(e, person.id)}
							oncontextmenu={(e) => openTagContextMenu(e, person)}
							role="presentation"
						>
							{#if renamingId === person.id}
								<form
									class="min-w-0 flex-1 px-1 py-0.5"
									onsubmit={(e) => {
										e.preventDefault();
										submitRename();
									}}
								>
									<Input
										{@attach autofocusCreate}
										class="h-7 min-w-0 text-xs"
										aria-label="Rename"
										bind:value={renameName}
										disabled={busy}
										onclick={(e) => e.stopPropagation()}
										onkeydown={(e) => {
											if (e.key === 'Escape') {
												e.preventDefault();
												cancelRename();
											}
										}}
										onblur={() => {
											if (renamingId === person.id) submitRename();
										}}
									/>
								</form>
							{:else}
								<Button
									type="button"
									variant="ghost"
									class="album-drop-hit min-w-0 flex-1 justify-start gap-2 font-medium"
									onclick={() => onselect(tagFilterId(person.id))}
								>
									<User class="h-4 w-4" />
									<span class="truncate">{person.name}</span>
									<Badge variant="secondary" class="mo-count-pill ml-auto"
										>{person.media_count ?? 0}</Badge
									>
								</Button>
								{#if onrenameTag}
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
										aria-label={`Rename person ${person.name}`}
										onclick={(e) => {
											e.stopPropagation();
											startRename(person);
										}}
									>
										<Pencil class="h-4 w-4" />
									</Button>
								{/if}
								{#if ondeleteTag}
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
										aria-label={`Delete person ${person.name}`}
										onclick={() => ondeleteTag(person.id)}
									>
										<Trash2 class="h-4 w-4" />
									</Button>
								{/if}
							{/if}
						</div>
					</li>
				{/each}
			</ul>

			<div class="mt-5 mb-2 px-2">
				<span class="mo-section-label">Tags</span>
			</div>
			<form
				class="mb-2"
				onsubmit={(e) => {
					e.preventDefault();
					void submitTag('tag');
				}}
			>
				<Input placeholder="Tag name" aria-label="New tag" bind:value={tagName} disabled={busy} />
			</form>
			<ul class="mb-2 flex flex-col gap-0.5 p-0">
				{#each tagItems as tag (tag.id)}
					<li>
						<div
							class={[
								'album-drop-row group flex items-center gap-0.5 rounded-lg',
								hasTagFilter(activeAlbum, tag.id) && 'mo-nav-active',
								dropHighlight(tag.id)
							]}
							ondragenter={(e) => onDragOverTarget(e, tag.id)}
							ondragover={(e) => onDragOverTarget(e, tag.id)}
							ondragleave={(e) => onDragLeaveTarget(e, tag.id)}
							ondrop={(e) => onDropTagTarget(e, tag.id)}
							oncontextmenu={(e) => openTagContextMenu(e, tag)}
							role="presentation"
						>
							{#if renamingId === tag.id}
								<form
									class="min-w-0 flex-1 px-1 py-0.5"
									onsubmit={(e) => {
										e.preventDefault();
										submitRename();
									}}
								>
									<Input
										{@attach autofocusCreate}
										class="h-7 min-w-0 text-xs"
										aria-label="Rename"
										bind:value={renameName}
										disabled={busy}
										onclick={(e) => e.stopPropagation()}
										onkeydown={(e) => {
											if (e.key === 'Escape') {
												e.preventDefault();
												cancelRename();
											}
										}}
										onblur={() => {
											if (renamingId === tag.id) submitRename();
										}}
									/>
								</form>
							{:else}
								<Button
									type="button"
									variant="ghost"
									class="album-drop-hit min-w-0 flex-1 justify-start gap-2 font-medium"
									onclick={() => onselect(tagFilterId(tag.id))}
								>
									<TagIcon class="h-4 w-4" />
									<span class="truncate">{tag.name}</span>
									<Badge variant="secondary" class="mo-count-pill ml-auto"
										>{tag.media_count ?? 0}</Badge
									>
								</Button>
								{#if onrenameTag}
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
										aria-label={`Rename tag ${tag.name}`}
										onclick={(e) => {
											e.stopPropagation();
											startRename(tag);
										}}
									>
										<Pencil class="h-4 w-4" />
									</Button>
								{/if}
								{#if ondeleteTag}
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
										aria-label={`Delete tag ${tag.name}`}
										onclick={() => ondeleteTag(tag.id)}
									>
										<Trash2 class="h-4 w-4" />
									</Button>
								{/if}
							{/if}
						</div>
					</li>
				{/each}
			</ul>

			<div class="mt-5 mb-2 px-2">
				<span class="mo-section-label">Albums</span>
			</div>

			<form
				class="mb-2"
				onsubmit={(e) => {
					e.preventDefault();
					submitCreate();
				}}
			>
				<Input
					placeholder="Album name"
					aria-label="New album"
					bind:value={newName}
					disabled={busy}
					onkeydown={(e) => {
						if (e.key === 'Escape') {
							e.preventDefault();
							cancelCreate();
						}
					}}
				/>
			</form>

			<ul class="flex w-full flex-col gap-0.5 p-0">
				{#each visibleAlbums as album (album.id)}
					<li>
						<div
							class={[
								'album-drop-row group flex items-center gap-0.5 rounded-lg',
								activeAlbum === album.id && 'mo-nav-active',
								dropHighlight(album.id)
							]}
							ondragenter={(e) => onDragOverTarget(e, album.id)}
							ondragover={(e) => onDragOverTarget(e, album.id)}
							ondragleave={(e) => onDragLeaveTarget(e, album.id)}
							ondrop={(e) => onDropTarget(e, album.id)}
							oncontextmenu={(e) => openAlbumContextMenu(e, album)}
							role="presentation"
						>
							{#if renamingId === album.id}
								<form
									class="min-w-0 flex-1 px-1 py-0.5"
									onsubmit={(e) => {
										e.preventDefault();
										submitRename();
									}}
								>
									<Input
										{@attach autofocusCreate}
										class="h-7 min-w-0 text-xs"
										aria-label="Rename"
										bind:value={renameName}
										disabled={busy}
										onclick={(e) => e.stopPropagation()}
										onkeydown={(e) => {
											if (e.key === 'Escape') {
												e.preventDefault();
												cancelRename();
											}
										}}
										onblur={() => {
											if (renamingId === album.id) submitRename();
										}}
									/>
								</form>
							{:else}
								<div
									class="album-drop-hit flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-1 py-1.5 text-left"
									role="button"
									tabindex="0"
									title={album.name}
									onclick={() => onselect(album.id)}
									onkeydown={(e) => {
										if (e.key === 'Enter' || e.key === ' ') {
											e.preventDefault();
											onselect(album.id);
										}
									}}
								>
									<Folder class="h-4 w-4 shrink-0" />
									<span class="truncate">{album.name}</span>
									<Badge variant="secondary" class="mo-count-pill ml-auto shrink-0"
										>{album.media_count ?? 0}</Badge
									>
								</div>
							{/if}

							{#if renamingId !== album.id}
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
									aria-label="Rename album"
									title="Rename album"
									onclick={(e) => {
										e.stopPropagation();
										startRename(album);
									}}
								>
									<Pencil class="h-4 w-4" />
								</Button>
							{/if}
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								class="album-drop-hit opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
								aria-label="Delete album"
								title="Delete album"
								onclick={(e) => {
									e.stopPropagation();
									ondelete(album.id);
								}}
							>
								<Trash2 class="h-4 w-4" />
							</Button>
						</div>
					</li>
				{:else}
					<li class="text-muted-foreground px-2 py-6 text-center text-sm">No albums yet.</li>
				{/each}
			</ul>
		</nav>
	</ScrollArea>
</aside>
<ContextMenu
	open={contextMenu.open}
	x={contextMenu.x}
	y={contextMenu.y}
	items={contextMenuItems}
	onselect={handleContextSelect}
	onclose={() => (contextMenu = { ...contextMenu, open: false })}
/>

<style>
	/* Nested controls steal HTML5 drops; hit parent row while media drag is active. */
	:global(html.mo-media-dragging) .album-drop-hit {
		pointer-events: none;
	}
</style>
