import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

const DESIGN = '^XA\n^FO50,50^A0N,60,60^FN1"Lot"^FDabc^FS\n^XZ';

const openExport = async (page: Page) => {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export with placeholders…' }).click();
  return page.getByRole('dialog');
};

test('the menu entry saves the design with the typed pattern and proposes it again', async ({ page }) => {
  // Without the picker the browser downloads the file, which the test can read.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import ZPL' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(DESIGN);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  const dialog = await openExport(page);
  const pattern = dialog.getByLabel('Placeholder pattern');
  await expect(pattern).toBeFocused();
  await expect(pattern).toHaveValue('{{*}}');

  await pattern.fill('<*');
  await expect(dialog.getByRole('alert')).toHaveText('The pattern needs at least one character before and after the *.');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();

  await pattern.fill('<*>');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('label-placeholders.zpl');
  const zpl = (await readFile(await saved.path())).toString();
  expect(zpl).toContain('^FD<field_1>^FS');
  expect(zpl).not.toContain('^FN');
  await expect(dialog).toBeHidden();

  await expect((await openExport(page)).getByLabel('Placeholder pattern')).toHaveValue('<*>');
});
