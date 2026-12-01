// Draws the PNG icons Chrome needs from extension/icons/icon.svg.
//
//   npm run icons
//
// Uses the Chromium that the Chrome test uses (see test/e2e/chrome.mjs).
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const icons = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'icons');
const svg = await readFile(join(icons, 'icon.svg'), 'utf8');

const browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {});
try {
  for (const size of [16, 32, 48, 128]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<style>html, body { margin: 0; background: transparent; } svg { display: block; width: ${size}px; height: ${size}px; }</style>${svg}`,
    );
    await page.screenshot({ path: join(icons, `icon-${size}.png`), omitBackground: true });
    await page.close();
    console.log(`drew icon-${size}.png`);
  }
} finally {
  await browser.close();
}
