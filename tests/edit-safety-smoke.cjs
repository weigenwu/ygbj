const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.FUSIONMARK_URL || 'http://127.0.0.1:8765/');
    const openFile = async () => {
      // Keep the same name, bytes and modification time across reloads.
      await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 320;
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const data = new DataTransfer();
        data.items.add(new File([blob], 'review_Overlay.png', { type: 'image/png', lastModified: 1700000000000 }));
        const input = document.querySelector('#fileInput');
        input.files = data.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await page.waitForFunction(() => !document.querySelector('#copyButton').disabled
        && document.querySelector('#zoomOutput').textContent === '100%');
    };
    const checkCount = async count => {
      assert.equal(await page.textContent('#arrowCount'), String(count));
      assert.equal(await page.locator('#overlay polygon').count(), count);
    };
    await openFile();
    const image = page.locator('#imageCanvas');
    const interruptedDrag = async key => {
      const { x, y } = await image.boundingBox();
      await page.mouse.move(x + 210, y + 170);
      await page.mouse.down();
      await page.mouse.move(x + 300, y + 220, { steps: 3 });
      await page.keyboard.press(key);
      await page.mouse.up();
    };
    await interruptedDrag('Escape');
    await checkCount(0);
    assert(await page.isDisabled('#undoButton'));
    await page.keyboard.down('Space');
    assert(await page.locator('#viewport.space-pan').count());
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    assert.equal(await page.locator('#viewport.space-pan').count(), 0);
    await page.keyboard.up('Space');

    await image.click({ position: { x: 120, y: 90 } });
    await checkCount(1);
    const firstArrow = () => page.locator('#overlay polygon').first().getAttribute('points');
    const original = await firstArrow();
    for (const key of ['Delete', 'Control+z']) {
      await interruptedDrag(key);
      assert.equal(await firstArrow(), original, key + ' must preserve the earlier arrow');
      // Ignoring the shortcut may commit this drag. Cancelling it must leave no undo entry.
      if (await page.locator('#overlay polygon').count() === 2) await page.click('#undoButton');
      await checkCount(1);
      await page.click('#undoButton');
      await checkCount(0);
      assert(await page.isDisabled('#undoButton'));
      await page.click('#redoButton');
      await checkCount(1);
      assert.equal(await firstArrow(), original);
    }

    const warning = page.locator('#saveWarning');
    const reviewed = page.locator('#reviewed');
    await page.evaluate(() => {
      window.originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = () => { throw new DOMException('Storage full', 'QuotaExceededError'); };
    });
    await image.click({ position: { x: 360, y: 230 } });
    await checkCount(2);
    assert(await warning.isVisible());
    await page.evaluate(() => { Storage.prototype.setItem = window.originalSetItem; });
    await page.click('#retrySave');
    await warning.waitFor({ state: 'hidden' });
    await page.reload();
    await openFile();
    await checkCount(2);
    assert(!(await reviewed.isChecked()));
    await reviewed.check();
    await page.reload();
    await openFile();
    await checkCount(2);
    assert(await reviewed.isChecked());
    await image.click({ position: { x: 250, y: 160 } });
    await checkCount(3);
    assert(!(await reviewed.isChecked()));
    await page.reload();
    await openFile();
    await checkCount(3);
    assert(!(await reviewed.isChecked()));
    assert.deepEqual(errors, []);
    console.log('Edit safety passed (drag shortcuts, blur, save failure, retry, review and reload)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
