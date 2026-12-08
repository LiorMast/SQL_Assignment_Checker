// One-off: renders gui/public/icons/icon.svg to the PNG icons of the tablet app's manifest (run it again after changing
// the SVG: `npx tsx tools/make-icons.ts`). The maskable icon keeps the artwork inside the central safe zone.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(__dirname, '..', 'gui', 'public', 'icons');
const BACKGROUND = '#3b5bdb';

async function main(): Promise<void> {
  const svg = `data:image/svg+xml;base64,${fs.readFileSync(path.join(DIR, 'icon.svg')).toString('base64')}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const [name, size, inset] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['maskable-512.png', 512, 0.15]] as const) {
      await page.setViewportSize({ width: size, height: size });
      const pad = Math.round(size * inset);
      const background = inset ? BACKGROUND : 'transparent';
      await page.setContent(`<body style="margin:0;background:${background}"><img src="${svg}" style="display:block;margin:${pad}px;width:${size - 2 * pad}px;height:${size - 2 * pad}px"></body>`);
      await page.screenshot({ path: path.join(DIR, name), omitBackground: !inset });
      console.log(`wrote ${name}`);
    }
  } finally {
    await browser.close();
  }
}

void main();
