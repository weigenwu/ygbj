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
    const rgb = [205, 141, 73];
    const png = async (name, color, width = 640) => {
      const data = await page.evaluate(({color, width}) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = 400;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'rgb(' + color.join(',') + ')';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL().split(',')[1];
      }, {color, width});
      return { name, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
    };
    await page.setInputFiles('#fileInput', await png('Overlay.png', rgb));
    await page.waitForFunction(() => document.querySelector('#zoomOutput').textContent === '100%');
    const expectPixel = expected => page.waitForFunction(color => {
      const pixel = document.querySelector('#imageCanvas').getContext('2d').getImageData(5, 5, 1, 1).data;
      return color.every((value, i) => value === pixel[i]);
    }, expected, { timeout: 5000 });
    await expectPixel(rgb);
    const { x, y } = await page.locator('#imageCanvas').boundingBox();
    await page.mouse.click(x + 320, y + 200);
    await page.keyboard.press('=');
    const view = () => page.evaluate(() => [
      document.querySelector('#stage').style.transform,
      document.querySelector('#overlay polygon')?.getAttribute('points')
    ]);
    const initial = await view();
    assert(initial[1] && await page.locator('#zoomOutput').textContent() !== '100%');
    const toggle = async (id, color) => {
      await page.click('#channel' + id);
      await expectPixel(color);
      assert.deepEqual(await view(), initial);
    };
    await toggle('Red', [205, 0, 0]);
    await toggle('Green', [205, 141, 0]);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#exportButton')]);
    const exported = await page.evaluate(async base64 => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      const marker = ctx.getImageData(285, 165, 40, 40).data.some((v, i) => i % 4 === 2 && v > 100);
      return [image.width, image.height, ...ctx.getImageData(5, 5, 1, 1).data, marker];
    }, (await readFile(await download.path())).toString('base64'));
    assert.deepEqual(exported, [640, 400, 205, 141, 0, 255, true]);
    await toggle('Green', [205, 0, 0]);
    await toggle('Original', rgb);
    await toggle('Blue', [0, 0, 73]);
    await page.selectOption('#annotationMode', 'cic');
    await expectPixel(rgb);
    assert(await page.locator('#channelPanel').isHidden());

    await page.reload();
    await page.setInputFiles('#fileInput', await Promise.all([
      png('A_RED.png', [193, 0, 0]), png('A_GREEN.png', [81, 81, 81]), png('A_DAPI.png', [0, 0, 123]),
      png('A_Overlay.png', rgb), png('B_GREEN.png', [0, 37, 0]), png('small.png', rgb, 320)
    ]));
    await expectPixel(rgb);
    assert.equal(await page.locator('#currentName').textContent(), 'A_Overlay.png');
    await page.click('#channelRed');
    await expectPixel([193, 0, 0]);
    await page.click('#channelGreen');
    await expectPixel([193, 81, 0]);
    await page.click('#channelBlue');
    await expectPixel([193, 81, 123]);
    const chooseGreen = async file => {
      await page.click('#channelSources');
      await page.selectOption('#sourceGreen', {label: (await page.locator('#sourceGreen option').allTextContents()).find(s => s.endsWith(file))});
      await page.click('#sourceForm button[type=submit]');
    };
    await chooseGreen('small.png');
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('尺寸不同'));
    await expectPixel([193, 81, 123]);
    await chooseGreen('B_GREEN.png');
    await expectPixel([193, 37, 123]);
    await page.click('#channelOriginal');
    await expectPixel(rgb);
    await page.locator('.image-item').filter({hasText: 'A_RED.png'}).click();
    await expectPixel([193, 0, 0]);
    await page.click('#channelGreen');
    await expectPixel([193, 81, 0]);
    await page.reload();
    const sample = await png('sample.png', [20, 60, 90]);
    await page.evaluate(data => {
      const files = new DataTransfer();
      for (const name of ['field_Overlay002_overlay.png', 'RED/field_Overlay002_ch01_SV.png',
        'DAPI/field_Overlay002_ch00_SV.png', 'MetaData/field_Overlay002_ch0_LUT_Blue.png',
        'MetaData/field_Overlay002_ch1_LUT_Red.png', 'MetaData/LeicaLogo.jpg']) {
        const file = new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name.split('/').pop(), {type: 'image/png'});
        Object.defineProperty(file, 'webkitRelativePath', {value: 'group/' + name});
        files.items.add(file);
      }
      const input = document.querySelector('#folderInput');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    }, sample.buffer.toString('base64'));
    await expectPixel([20, 60, 90]);
    assert.equal(await page.locator('.image-item').count(), 3);
    assert.equal(await page.locator('#channelGreen small').textContent(), '未指定');
    await page.locator('.image-item').filter({hasText: 'ch01_SV'}).click();
    await expectPixel([20, 0, 0]);
    await page.click('#channelBlue');
    await expectPixel([20, 0, 90]);
    assert.deepEqual(errors, []);
    console.log('Channels passed (RGB, separate files, source selection, dimensions, zoom, marker, PNG, CIC)');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
