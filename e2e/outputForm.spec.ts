import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

// Enter in the last field clicks a button outside the form, and only a real browser does that.

const DESIGN = '^XA\n^FO50,50^A0N,60,60^FN1"Lot"^FDabc^FS\n^FO50,150^A0N,60,60^FN2"Weight"^FDw^FS\n^XZ';
// TEST-NET-1 leads nowhere. The route below answers before a packet leaves.
const PRINTER = 'http://192.0.2.1:9100/';

const openOutput = async (page: Page, design = DESIGN) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import ZPL' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(design);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Output' }).click();
  return page.getByRole('dialog');
};

test('a scan with Enter as its suffix fills both fields and sends', async ({ page }) => {
  const sent: string[] = [];
  await page.route(PRINTER, (route) => {
    sent.push(route.request().postData() ?? '');
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  const dialog = await openOutput(page);
  await dialog.getByText('ZPL printer (network)', { exact: true }).click();
  await dialog.getByPlaceholder('192.168.1.100').fill('192.0.2.1');

  await dialog.getByLabel('Lot').click();
  await page.keyboard.type('L1');
  await page.keyboard.press('Enter');
  await expect(dialog.getByLabel('Weight')).toBeFocused();
  expect(sent).toEqual([]);
  await page.keyboard.type('12');
  await page.keyboard.press('Enter');

  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toContain('^FDL1^FS');
  expect(sent[0]).toContain('^FD12^FS');
  await expect(dialog.getByLabel('Lot')).toBeFocused();
});

test('a PNG saved by Enter holds the value typed in the last field', async ({ page }) => {
  // Without the picker the file downloads, which the test can read.
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  const dialog = await openOutput(page);
  await dialog.getByText('File', { exact: true }).click();
  await dialog.getByText('PNG', { exact: true }).click();
  const save = async () => {
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    return readFile(await (await download).path());
  };

  const reopen = async () => {
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Output' }).click();
    await dialog.getByLabel('Weight').click();
  };

  await dialog.getByLabel('Weight').click();
  const plain = await save();
  await reopen();
  expect((await save()).equals(plain)).toBe(true);

  await reopen();
  await page.keyboard.type('WWWWWW');
  const typed = await save();

  expect(typed.equals(plain)).toBe(false);
});

test('Enter stops at a value the barcode cannot encode and goes through at one it can', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  const dialog = await openOutput(page, `^XA
^FO50,50^BY2^BEN,80,Y,N^FN1"Code"^FD5901234123457^FS
^XZ`);
  await dialog.getByText('File', { exact: true }).click();
  await dialog.getByText('PNG', { exact: true }).click();

  const code = dialog.getByLabel('Code');
  await code.click();
  await page.keyboard.type('ABC');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Cannot encode', { exact: false })).toBeVisible();
  await expect(code).toBeFocused();

  const download = page.waitForEvent('download');
  await page.keyboard.type('4006381333931');
  await page.keyboard.press('Enter');
  await download;
  await expect(dialog).toBeHidden();
});
