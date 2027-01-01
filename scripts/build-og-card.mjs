#!/usr/bin/env node
/**
 * Render the 1200x630 social card to public/og.jpg.
 *
 * Run when the card design, the photograph or the brand assets change, then
 * run npm run build:assets so the Worker serves the new bytes:
 *
 *   node scripts/build-og-card.mjs
 *
 * Needs Playwright with Chromium (npx playwright install chromium). The output
 * is committed, so nobody needs this to deploy.
 *
 * The page's opening line (Brendan Sibeth, 1 January 2027): white, the headline in Inter Display, and the one red
 * line in from the left edge and home into the D of DAP. The mark is the 2027 kit's file, never redrawn: its own line is
 * a twelfth of its height, and the line drawn here is the same thickness on the same centre.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pub = join(root, 'public');
const outFile = join(pub, 'og.jpg');

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium');
  process.exit(1);
}

const b64 = (file) => readFileSync(join(pub, file)).toString('base64');

const MARK = 120;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:"Inter Display";src:url(data:font/woff2;base64,${b64('fonts/2027/InterDisplay-Medium.woff2')}) format("woff2");font-weight:500}
@font-face{font-family:"Inter";src:url(data:font/woff2;base64,${b64('fonts/2027/Inter-Regular.woff2')}) format("woff2");font-weight:400}
*{margin:0;box-sizing:border-box}
body{position:relative;width:1200px;height:630px;overflow:hidden;background:#FFFFFF;color:#181819}
.copy{position:absolute;left:72px;top:72px}
h1{font-family:"Inter Display";font-weight:500;font-size:88px;line-height:1;letter-spacing:-.045em}
p{margin-top:30px;font-family:"Inter";font-size:30px;letter-spacing:-.02em;color:#626165}
.mark{position:absolute;right:72px;bottom:64px;height:${MARK}px;width:${(MARK * 310) / 120}px}
.line{position:absolute;left:0;right:${72 + (MARK * 310) / 120 - 2}px;bottom:${64 + MARK / 2 - MARK / 24}px;height:${MARK / 12}px;background:#D8412F}
</style></head><body>
<div class="copy"><h1>Regulators move.<br>Your software should adapt.</h1><p>DAP Bellwether. Regulatory intelligence for $0.01 a call.</p></div>
<span class="line"></span>
<img class="mark" src="data:image/svg+xml;base64,${b64('brand/2027/dap-mark-light.svg')}" alt="">
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: outFile, type: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: 1200, height: 630 } });
} finally {
  await browser.close();
}
console.log(`public/og.jpg written, 1200x630, ${readFileSync(outFile).length} bytes`);
