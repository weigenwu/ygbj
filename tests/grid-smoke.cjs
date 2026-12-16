const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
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
      canvas.width = 384;
      canvas.height = 576;
      canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(',')[1];
    });
    const file = name => ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.setInputFiles('#fileInput', file('field_Overlay002_overlay.png'));
    await page.waitForFunction(() => document.querySelector('#zoomOutput').textContent === '100%');
    const toggle = page.locator('#gridToggle');
    const grid = page.locator('#overlay > #guideGrid');
    const labels = page.locator('#gridNumbers');
    const numberToggle = page.locator('#showGridNumbers');
    const checkNumbers = async columns => {
      assert(await labels.isVisible());
      const rows = await page.evaluate(() => {
        const box = document.querySelector('#imageCanvas').getBoundingClientRect();
        return Array.from(document.querySelectorAll('#gridNumbers > div'), row =>
          Array.from(row.children, label => {
            const rect = label.getBoundingClientRect();
            return [Number(label.textContent), (rect.left + rect.width / 2 - box.left) / box.width];
          }));
      });
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0], rows[1]);
      assert.equal(rows[0].length, columns);
      rows[0].forEach(([label, center], i) => {
        assert.equal(label, i + 1);
        assert(Math.abs(center - (i + 0.5) / columns) < 0.001);
      });
    };
    const strength = page.locator('#gridStrength');
    assert.deepEqual(await strength.evaluate(s => [s.type, s.min, s.max, s.step]), ['range', '5', '100', '5']);
    const checkStrength = async value => {
      assert.equal(await strength.inputValue(), String(value));
      assert.equal(await page.textContent('#gridStrengthValue'), value + '%');
      assert.equal(await page.evaluate(() => Number(getComputedStyle(document.querySelector('#guideGrid')).opacity)), value / 100);
    };
    const canvas = page.locator('#imageCanvas');
    const checkGrid = async divisions => {
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      assert.equal(await grid.locator('path').count(), 2);
      // The fit-to-view animation frame can replace the SVG group between Playwright calls.
      const aligned = await page.evaluate(n => {
        const group = document.querySelector('#overlay > #guideGrid');
        const [path, other] = group.querySelectorAll('path');
        const image = document.querySelector('#imageCanvas').getBoundingClientRect();
        const matrix = path.getScreenCTM();
        const step = 384 / n;
        const context = new OffscreenCanvas(1, 1).getContext('2d');
        const lines = new Path2D(path.getAttribute('d'));
        return group === group.parentNode.firstElementChild
          && path.getAttribute('d') === other.getAttribute('d')
          && getComputedStyle(path).strokeDasharray !== 'none'
          && Math.abs(matrix.e - image.x) < 0.1 && Math.abs(matrix.f - image.y) < 0.1
          && Math.abs(matrix.a * 384 - image.width) < 0.1 && Math.abs(matrix.d * 576 - image.height) < 0.1
          && context.isPointInStroke(lines, step, step / 2) && context.isPointInStroke(lines, step / 2, step)
          && Math.abs(path.getTotalLength() - ((n - 1) * 576 + (576 / step - 1) * 384)) < 0.1;
      }, divisions);
      assert(aligned, 'Dashed square grid should match image coordinates and stay behind all markers');
    };
    assert.equal(await page.inputValue('#gridSize'), '12');
    await checkGrid(12);
    await checkNumbers(12);
    await numberToggle.uncheck();
    assert(await labels.isHidden());
    await checkGrid(12);
    await numberToggle.check();
    await checkNumbers(12);
    await checkStrength(40);
    await strength.press('ArrowLeft');
    await checkStrength(35);
    assert.equal(await page.textContent('#arrowCount'), '0');
    for (const channel of ['Red', 'Green', 'Original']) {
      await page.click('#channel' + channel);
      await page.waitForSelector('#copyButton:enabled');
      await checkGrid(12);
    }
    await toggle.click();
    assert.equal(await grid.count(), 0);
    assert(await labels.isHidden());
    await page.setInputFiles('#fileInput', file('portrait.png'));
    await page.locator('.image-item').filter({ hasText: 'portrait.png' }).click();
    await page.waitForSelector('#copyButton:enabled');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await grid.count(), 0);
    for (const size of [6, 48, 24]) {
      await page.selectOption('#gridSize', String(size));
      await checkGrid(size);
      if (size === 6) await checkNumbers(6);
    }
    await page.focus('#gridSize');
    await page.keyboard.press('g');
    assert.equal(await grid.count(), 0);
    await page.keyboard.press('g');
    await checkGrid(24);
    await checkStrength(35);
    assert(await page.isDisabled('#undoButton'));
    await page.click('#zoomInButton');
    const box = await canvas.boundingBox();
    assert(box.width > 384);
    await checkGrid(24);
    await checkStrength(35);
    await page.click('[data-tool="pan"]');
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 120, { steps: 4 });
    await page.mouse.up();
    assert(Math.abs((await canvas.boundingBox()).x - box.x - 40) < 0.1);
    await checkGrid(24);
    await checkNumbers(24);
    await page.selectOption('#annotationMode', 'cic');
    const { x, y, width, height } = await canvas.boundingBox();
    await page.mouse.click(x + width / 2, y + height / 2);
    await checkGrid(24);
    assert.match(await page.textContent('#currentMeta'), /1 个标记.*CIC 手动圈选 1/);
    const exportPng = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
      return readFile(await download.path());
    };
    const withGrid = await exportPng();
    // Intercept the PNG sent to PowerPoint without modifying the system clipboard.
    await page.evaluate(() => {
      navigator.clipboard.write = async ([item]) => {
        const blob = await item.getType('image/png');
        window.copiedPng = Array.from(new Uint8Array(await blob.arrayBuffer()));
      };
    });
    await page.click('#copyButton');
    await page.waitForFunction(() => window.copiedPng);
    assert(withGrid.equals(Buffer.from(await page.evaluate(() => window.copiedPng))));
    await toggle.click();
    assert.equal(await grid.count(), 0);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert(withGrid.equals(await exportPng()), 'Grid visibility must not alter the exported PNG');
    await toggle.click();
    await page.click('#undoButton');
    await checkGrid(24);
    assert.match(await page.textContent('#currentMeta'), /0 个标记.*CIC 手动圈选 0/);
    assert(await page.isDisabled('#undoButton'));
    assert(!withGrid.equals(await exportPng()), 'The exported PNG must include the CIC circle');
    await numberToggle.uncheck();
    await page.reload();
    await page.setInputFiles('#fileInput', file('restored.png'));
    await page.waitForSelector('#copyButton:enabled');
    await checkStrength(35);
    assert(await labels.isHidden());
    assert(!(await numberToggle.isChecked()));
    await numberToggle.check();
    assert.equal(await page.inputValue('#gridSize'), '24');
    await checkNumbers(24);
    assert.deepEqual(errors, []);
    console.log('Grid passed (columns, labels, strength, reload, zoom, pan, CIC, counting, undo, PNG)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
