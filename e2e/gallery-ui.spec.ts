import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
	createProfile,
	enterSelectMode,
	exitSelectMode,
	fixtures,
	mediaCards,
	openFilters,
	openProfileGate,
	uniqueName,
	uploadFiles,
	waitForUploadIdle
} from './helpers';

const shotsDir = fs.existsSync('/opt/cursor/artifacts')
	? '/opt/cursor/artifacts'
	: path.join('test-results', 'gallery-ui');

async function setTheme(page: Page, mode: 'light' | 'dark'): Promise<void> {
	const html = page.locator('html');
	const isDark = (await html.getAttribute('class'))?.includes('dark') ?? false;
	if (mode === 'dark' && !isDark) {
		await page.getByRole('button', { name: 'Switch to dark mode' }).click();
	}
	if (mode === 'light' && isDark) {
		await page.getByRole('button', { name: 'Switch to light mode' }).click();
	}
	if (mode === 'dark') await expect(html).toHaveClass(/dark/);
	else await expect(html).not.toHaveClass(/dark/);
}

async function shot(page: Page, name: string): Promise<void> {
	fs.mkdirSync(shotsDir, { recursive: true });
	await page.screenshot({
		path: path.join(shotsDir, `${name}.png`),
		fullPage: false
	});
}

test.describe('gallery-first studio screenshots', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('captures dark and light gallery, filters, and selection', async ({ page }) => {
		test.setTimeout(120_000);
		await openProfileGate(page);
		await createProfile(page, uniqueName('GalleryUI'));
		await uploadFiles(page, [fixtures.photoA, fixtures.vacation]);
		await waitForUploadIdle(page);
		await page.getByRole('radio', { name: 'Grid' }).click();
		const slider = page.locator('[data-slot="slider"]');
		await expect(slider).toBeVisible();
		const box = await slider.boundingBox();
		if (!box) throw new Error('columns slider missing');
		await page.mouse.click(box.x + 4, box.y + box.height / 2);
		await expect(page.getByText('Cols 2')).toBeVisible();
		await expect(mediaCards(page)).toHaveCount(2);

		const first = mediaCards(page).first();
		await first.hover();
		await first.getByRole('button', { name: 'Favorite' }).click();
		await page.mouse.move(0, 0);
		await expect(first.locator('[aria-label="Favorited"]')).toBeVisible();
		await expect(first.locator('.mo-media-scrim')).toHaveCSS('opacity', '0');

		for (const theme of ['dark', 'light'] as const) {
			await setTheme(page, theme);
			await page.mouse.move(0, 0);
			await expect(first.locator('.mo-media-scrim')).toHaveCSS('opacity', '0');
			await shot(page, `gallery_grid_${theme}`);

			const hovered = mediaCards(page).nth(1);
			await hovered.hover();
			await expect(hovered.locator('.mo-media-scrim')).toHaveCSS('opacity', '1');
			await shot(page, `gallery_grid_hover_${theme}`);
			await page.mouse.move(0, 0);
			await expect(hovered.locator('.mo-media-scrim')).toHaveCSS('opacity', '0');

			await openFilters(page);
			const videos = page.getByRole('checkbox', { name: 'Videos' });
			await videos.click();
			await expect(videos).toHaveAttribute('data-state', 'unchecked');
			await expect(videos).toHaveAttribute('aria-checked', 'false');
			await expect(videos).toHaveCSS('opacity', '1');
			await expect(page.getByRole('button', { name: 'Reset filters' })).toBeVisible();
			await expect(page.locator('[data-slot="filter-count"]')).toHaveText('1');
			await expect(page.locator('[data-slot="popover-content"]')).toHaveCSS('opacity', '1');
			await shot(page, `gallery_filters_${theme}`);
			await page.getByRole('button', { name: 'Reset filters' }).click();
			await page.keyboard.press('Escape');
			await expect(page.getByLabel('From date')).toHaveCount(0);

			await enterSelectMode(page);
			await mediaCards(page).first().click();
			await expect(page.getByText('1 selected')).toBeVisible();
			const bar = page.locator('.mo-selection-bar');
			for (const name of [
				'Albums…',
				'People…',
				'Favorite',
				'Export zip',
				'Move to trash'
			] as const) {
				const action = bar.getByRole('button', { name });
				await expect(action).toBeEnabled();
				await expect(action).toHaveCSS('opacity', '1');
			}
			await shot(page, `gallery_selection_${theme}`);
			await exitSelectMode(page);
		}
	});
});
