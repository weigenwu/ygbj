const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.FUSIONMARK_URL || 'http://127.0.0.1:8765/');
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 480;
      return canvas.toDataURL().split(',')[1];
    });
    const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.setInputFiles('#fileInput', file('arrows.png'));
    await page.waitForFunction(() => document.querySelector('#zoomOutput').textContent === '100%');
    const { x, y } = await page.locator('#imageCanvas').boundingBox();
    const drag = async (x1, y1, x2, y2) => {
      await page.mouse.move(x + x1, y + y1);
      await page.mouse.down();
      await page.mouse.move(x + x2, y + y2, { steps: 4 });
      await page.mouse.up();
    };
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem(
      Object.keys(localStorage).find(key => key.startsWith('fusionmark:v1:'))
    )));

    const checkCount = async n => assert.equal(await page.textContent('#arrowCount'), String(n));
    await checkCount(0);
    await drag(110, 100, 200, 130);
    await checkCount(1);
    assert(await page.locator('#alignArrowsButton').isDisabled());
    await drag(75, 360, 12, 325);
    await checkCount(2);
    await page.click('[data-color="#ffd84d"]');
    await page.locator('#strokeInput').press('End');
    await drag(480, 160, 460, 245);
    await checkCount(3);
    await page.click('[data-tool="circle"]');
    await page.mouse.click(x + 560, y + 360);
    await checkCount(3);
    const before = await saved();
    assert.deepEqual(before.map(m => m.type), ['arrow', 'arrow', 'arrow', 'circle']);
    assert.notEqual(before[0].lineWidth, before[2].lineWidth);
    assert.notEqual(before[0].color, before[2].color);

    const align = async reference => {
      await page.click('#alignArrowsButton');
      await checkCount(3);
      const after = await saved();
      assert.equal(after.length, before.length);
      assert.deepEqual(after[3], before[3]);
      for (const [index, arrow] of after.slice(0, 3).entries()) {
        const original = before[index];
        assert.deepEqual([arrow.x2, arrow.y2, arrow.color], [original.x2, original.y2, original.color]);
        assert.equal(arrow.lineWidth, reference.lineWidth);
        assert.equal(arrow.x1 - arrow.x2, reference.x1 - reference.x2);
        assert.equal(arrow.y1 - arrow.y2, reference.y1 - reference.y2);
      }
      return after;
    };
    const aligned = await align(before[2]);
    await page.click('#alignArrowsButton'); // Repeating the same calibration must not add another undo step.
    await page.keyboard.press('Control+z');
    assert.deepEqual(await saved(), before);
    await page.keyboard.press('Control+y');
    assert.deepEqual(await saved(), aligned);
    await page.keyboard.press('Control+z');
    await page.click('[data-tool="select"]');
    await page.mouse.click(x + 155, y + 115);
    const selected = await align(before[0]);
    assert(selected[1].x1 < 0, 'A tail can extend outside the image without changing the target or angle');
    await page.click('#deleteButton');
    await checkCount(2);
    await page.keyboard.press('Control+z');
    await checkCount(3);
    await page.keyboard.press('Control+y');
    await checkCount(2);

    await page.setInputFiles('#fileInput', file('second.png'));
    const open = async name => {
      await page.locator('.image-item').filter({ hasText: name }).click();
      await page.waitForSelector('#copyButton:enabled');
    };
    await open('second.png');
    await checkCount(0);
    await open('arrows.png');
    await checkCount(2);
    page.once('dialog', dialog => dialog.accept());
    await page.click('#clearButton');
    await checkCount(0);
    await page.keyboard.press('Control+z');
    await checkCount(2);
    assert.deepEqual(errors, []);
    console.log('Arrow alignment and per-image counts passed (mixed markers, delete, undo, redo, switch, clear)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
