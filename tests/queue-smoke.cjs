const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [], downloads = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('download', download => downloads.push(download.suggestedFilename()));
    await page.goto(process.env.FUSIONMARK_URL || 'http://127.0.0.1:8765/');
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 320;
      return canvas.toDataURL().split(',')[1];
    });
    const names = ['A_Overlay.png', 'A_RED.png', 'B_视野,2_Overlay.png', 'B_视野,2_GREEN.png'];
    const [first, red, second] = names;
    const filter = page.locator('#overlayOnly');
    const current = async (name, arrows) => {
      await page.waitForFunction(expected => document.querySelector('#currentName').textContent === expected
        && !document.querySelector('#copyButton').disabled, name);
      assert.equal(await page.textContent('#arrowCount'), String(arrows));
    };
    await page.setInputFiles('#fileInput', names.map(name =>
      ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })));
    await current(first, 0);
    assert(!(await filter.isChecked()));
    const list = page.locator('.image-item:visible strong');
    assert.equal(await list.count(), 4);
    await page.locator('.image-item').filter({ hasText: red }).click();
    await current(red, 0);
    await filter.check();
    await current(first, 0);
    assert.deepEqual(await list.allTextContents(), [first, second]);

    const image = page.locator('#imageCanvas');
    await image.click({ position: { x: 120, y: 120 } });
    await image.click({ position: { x: 180, y: 120 } });
    await page.click('[data-tool="circle"]');
    await image.click({ position: { x: 320, y: 180 } });
    await current(first, 2);
    await page.click('#nextImage');
    await current(second, 0);
    await page.click('#previousImage');
    await current(first, 2);
    await page.keyboard.press(']');
    await current(second, 0);
    await page.keyboard.press('[');
    await current(first, 2);
    assert.deepEqual(downloads, []);

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportCounts')]);
    assert.match(download.suggestedFilename(), /\.csv$/i);
    const csv = await readFile(await download.path());
    assert.equal(csv.subarray(0, 3).toString('hex'), 'efbbbf');
    // The second filename contains a comma, so split only outside quoted fields.
    const [headers, ...rows] = csv.toString('utf8', 3).trimEnd().split(/\r?\n/).map(line =>
      line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(cell => cell.replace(/^"|"$/g, '').replaceAll('""', '"')));
    for (const key of ['文件名', '箭头数', '圆圈数', 'CIC圈数', '标注状态']) assert(headers.includes(key), key);
    const column = name => rows.map(row => row[headers.indexOf(name)]);
    assert.deepEqual(column('文件名'), [first, second]);
    assert.deepEqual(column('箭头数'), ['2', '']);
    assert.equal(column('圆圈数')[0], '1');
    assert.equal(column('CIC圈数')[0], '0');
    assert.equal(column('标注状态')[1], '未标注');

    await page.click('#channelRed');
    await page.waitForSelector('#copyButton:enabled');
    await page.click('#channelGreen');
    await page.waitForSelector('#copyButton:enabled');
    await page.selectOption('#splitCountInput', '2');
    await page.waitForSelector('.compare-canvas:visible');
    const compare = page.locator('.compare-select');
    assert.equal(await compare.inputValue(), '1');
    await page.locator('.image-item').filter({ hasText: second }).click();
    await current(second, 0);
    assert.equal(await compare.inputValue(), '0', 'Opening a comparison should swap the two panes');
    await page.check('#reviewed');
    assert.match(await page.textContent('#reviewProgress'), /1 \/ 2/);
    const [zero] = await Promise.all([page.waitForEvent('download'), page.click('#exportCounts')]);
    assert.match(await readFile(await zero.path(), 'utf8'), /"已核对",0,0,0/);
    await page.selectOption('#annotationMode', 'cic');
    await image.click({ position: { x: 220, y: 180 } });
    assert(!(await page.isChecked('#reviewed')));
    const [cic] = await Promise.all([page.waitForEvent('download'), page.click('#exportCounts')]);
    assert.match(await readFile(await cic.path(), 'utf8'), /"待核对",0,1,1/);
    await page.selectOption('#annotationMode', 'fluorescence');
    await compare.selectOption('');
    assert.equal(await compare.inputValue(), '');
    assert(await page.locator('.compare-canvas').isHidden());
    await page.click('#previousImage');
    await current(first, 2);
    assert.equal(await page.textContent('#channelStatus'), '红 + 绿');
    assert.equal(await compare.inputValue(), '');
    const [marked] = await Promise.all([page.waitForEvent('download'), page.click('#exportNextButton')]);
    await current(second, 0);
    assert.match(marked.suggestedFilename(), /RED-GREEN.*png$/);
    assert(await page.isDisabled('#exportNextButton'));
    assert(await filter.isChecked());
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 160;
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([blob], 'slide.png', { type: 'image/png' }));
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data }));
    });
    await page.waitForFunction(() => document.querySelector('#imageCanvas').width === 256
      && !document.querySelector('#copyButton').disabled);
    assert.match(await page.textContent('#currentName'), /PPT/);
    assert.equal(await page.textContent('#arrowCount'), '0');
    assert(!(await filter.isChecked()));
    await page.reload();
    await page.setInputFiles('#fileInput', ['overlay001_000_ch00.tif-1.png', 'Merged_overlay001_000_ch01.tif-1.png',
      'overlay001_000_ch02.tif-1.png', 'Merged_overlay005_000_ch01.tif-1.png'].map(name =>
      ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })));
    await current('Merged_overlay001_000_ch01.tif-1.png', 0);
    await filter.check();
    assert.deepEqual(await list.allTextContents(), ['Merged_overlay001_000_ch01.tif-1.png', 'Merged_overlay005_000_ch01.tif-1.png']);
    assert.deepEqual(errors, []);
    console.log('Queue passed (OVERLAY filtering, navigation, mixed counts, CSV, PPT paste)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
