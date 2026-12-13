import { test, expect, type Page } from '@playwright/test';

interface Rect { x: number; y: number; width: number; height: number }

function barShown(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: { findOne: (s: string) => unknown }[] } }).Konva?.stages[0];
    return !!stage?.findOne('.action-bar');
  });
}

/** Stage rect of the selected node, or null when nothing is selected. */
function selected(page: Page): Promise<Rect | null> {
  return page.evaluate(() => {
    interface Transformer { nodes: () => { getClientRect: () => Rect }[] }
    const stage = (window as unknown as { Konva: { stages: { findOne: (s: string) => Transformer | undefined }[] } }).Konva.stages[0];
    return stage.findOne('Transformer')?.nodes()[0]?.getClientRect() ?? null;
  });
}

/** Horizontal distance between the centers of the bar and the selection. */
async function barOffCenter(page: Page) {
  const bar = await page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: { findOne: (s: string) => { getClientRect: () => Rect } | undefined }[] } }).Konva.stages[0];
    return stage.findOne('.action-bar')?.getClientRect() ?? null;
  });
  const sel = await selected(page);
  return bar && sel ? Math.abs(bar.x + bar.width / 2 - (sel.x + sel.width / 2)) : Infinity;
}

async function rightClickSelection(page: Page) {
  const sel = await selected(page);
  if (!sel) throw new Error('no selection');
  await page.locator('.konvajs-content').click({ button: 'right', position: { x: sel.x + sel.width / 2, y: sel.y + sel.height / 2 } });
}

test('the Actions toggle hides and shows the action bar of a selection', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  await page.getByText('Box', { exact: true }).first().dblclick();
  const toggle = page.getByRole('button', { name: 'Actions', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => barShown(page)).toBe(true);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => barShown(page)).toBe(false);

  await toggle.click();
  await expect.poll(() => barOffCenter(page)).toBeLessThan(2);
});

test('a locked box keeps its outline while the action bar is off', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  await page.getByText('Box', { exact: true }).first().dblclick();
  await expect.poll(() => barShown(page)).toBe(true);
  await rightClickSelection(page);
  await page.getByRole('menu').getByRole('button', { name: 'Lock', exact: true }).click();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect.poll(() => barShown(page)).toBe(false);

  const frame = await page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: { findOne: (s: string) => { getClientRect: () => Rect } | undefined }[] } }).Konva.stages[0];
    return stage.findOne('.locked-frames')?.getClientRect() ?? null;
  });
  expect(frame?.width).toBeGreaterThan(10);
});

test('the context menu turns a box while the action bar is off', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
  await page.getByText('Box', { exact: true }).first().dblclick();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect.poll(() => barShown(page)).toBe(false);

  const before = await selected(page);
  if (!before) throw new Error('no selection');
  expect(Math.round(before.width)).not.toBe(Math.round(before.height));
  await rightClickSelection(page);
  await page.getByRole('menu').getByRole('button', { name: 'Rotate 90°' }).click();
  await expect
    .poll(async () => {
      const r = await selected(page);
      return r && { width: Math.round(r.width), height: Math.round(r.height) };
    })
    .toEqual({ width: Math.round(before.height), height: Math.round(before.width) });
});
