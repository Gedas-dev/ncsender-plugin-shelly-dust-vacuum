// Builds docs/iVAC-WiFi-Guide.pdf from docs/ivac/guide.html. Usage: node docs/ivac/build.mjs
// (needs Chrome and puppeteer-core: PUPPETEER=<folder of puppeteer-core>). The figures come from
// node tests/demo/make-ivac.cjs figs docs/ivac
import fs from 'fs'; import path from 'path'; import { fileURLToPath, pathToFileURL } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const lib = process.env.PUPPETEER || '/home/claude/ncsender-plugin-spindle-camera/node_modules/puppeteer-core';
const puppeteer = (await import(pathToFileURL(path.join(lib, 'lib/esm/puppeteer/puppeteer-core.js')).href)).default;
const version = JSON.parse(fs.readFileSync(path.join(here, '..', '..', 'plugin', 'manifest.json'), 'utf8')).version;
const tmp = path.join(here, '.guide-build.html');
fs.writeFileSync(tmp, fs.readFileSync(path.join(here, 'guide.html'), 'utf8').replace(/__VERSION__/g, version));
const b = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
const p = await b.newPage();
await p.goto(pathToFileURL(tmp).href, { waitUntil: 'networkidle0' });
await p.pdf({ path: path.join(here, '..', 'iVAC-WiFi-Guide.pdf'), format: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<span></span>',
  footerTemplate: '<div style="font-size:8px;color:#667;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>iVAC Pro over WiFi from ncSender: wiring and setup</span><span>page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>' });
await b.close(); fs.unlinkSync(tmp);
