// Screenshots live public sites with Dusk off and on, under a dark system, into test/output/sites/.
// Read-only: it only navigates, with a throwaway profile that is signed in to nothing.
//   node test/sites.mjs            all sites
//   node test/sites.mjs wiki hn    only those whose name contains an argument
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, start, state, sleep } from './lib/harness.mjs';
import { decode } from './lib/png.mjs';

const SITES = {
  wikipedia: 'https://en.wikipedia.org/wiki/Dark_mode',
  hackernews: 'https://news.ycombinator.com/',
  mdn: 'https://developer.mozilla.org/en-US/docs/Web/CSS/color_value',
  github: 'https://github.com/puppeteer/puppeteer',
  stackoverflow: 'https://stackoverflow.com/questions/231767/what-does-the-yield-keyword-do-in-python',
  substack: 'https://on.substack.com/',
  'airline-latam': 'https://www.latamairlines.com/cl/es',
  'airline-ryanair': 'https://www.ryanair.com/gb/en',
  'airline-southwest': 'https://www.southwest.com/',
  'google-search': 'https://www.google.com/search?q=dark+mode',
  apple: 'https://www.apple.com/',
  'sheets-public': 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit',
  'docs-public': 'https://docs.google.com/document/d/195j9eDD3ccgjQRttHhJPymLJUCOUjs-jmwTrekvdjFE/edit',
  pdf: 'https://arxiv.org/pdf/1706.03762',
  // Light-only pages of different ages and builds.
  govuk: 'https://www.gov.uk/',
  bbc: 'https://www.bbc.com/news',
  craigslist: 'https://sfbay.craigslist.org/',
  paulgraham: 'https://paulgraham.com/avg.html',
  sqlite: 'https://sqlite.org/lang_select.html',
  gnu: 'https://www.gnu.org/philosophy/free-sw.html',
  w3schools: 'https://www.w3schools.com/html/html_tables.asp',
  bootstrap: 'https://getbootstrap.com/docs/4.6/examples/pricing/',
  'bootstrap-form': 'https://getbootstrap.com/docs/4.6/examples/checkout/',
  stripe: 'https://stripe.com/',
  nasa: 'https://www.nasa.gov/',
  weather: 'https://forecast.weather.gov/MapClick.php?lat=37.77&lon=-122.42',
  jetsmart: 'https://jetsmart.com/cl/es/',
  united: 'https://www.united.com/en/us',
  w3c: 'https://www.w3.org/TR/css-color-4/',
  python: 'https://peps.python.org/pep-0008/',
  emol: 'https://www.emol.com/',
  amazon: 'https://www.amazon.com/dp/B08N5WRWNW',
};

const out = fileURLToPath(new URL('./output/sites/', import.meta.url));
fs.mkdirSync(out, { recursive: true });
const wanted = process.argv.slice(2);
const chosen = Object.entries(SITES).filter(([name]) => !wanted.length || wanted.some((w) => name.includes(w)));

// Share of the screen that is close to white.
function lightShare(png) {
  const image = decode(png);
  let hits = 0;
  let total = 0;
  for (let y = 2; y < image.height; y += 5) {
    for (let x = 2; x < image.width; x += 5) {
      total++;
      if (image.pixel(x, y).every((c) => c > 190)) hits++;
    }
  }
  return hits / total;
}

async function shoot(page, url, file) {
  await page.setViewport({ width: 1280, height: 850 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.goto(url, { waitUntil: 'load', timeout: 45000 }).catch((e) => {
    if (!/timeout/i.test(e.message)) throw e;
  });
  await sleep(5000);
  await page.bringToFront();
  const png = await page.screenshot({ captureBeyondViewport: false });
  fs.writeFileSync(out + file, png);
  // A second screenful further down, where tables, cards and footers usually are.
  await page.evaluate(() => scrollBy({ top: 1400, behavior: 'instant' }));
  await sleep(1200);
  fs.writeFileSync(out + file.replace('.png', '-2.png'), await page.screenshot({ captureBeyondViewport: false }));
  return lightShare(png);
}

const plain = await launch({ extension: false });
const dusk = await start();
const rows = [];
try {
  for (const [name, url] of chosen) {
    const row = { site: name };
    let a;
    let b;
    try {
      a = await plain.newPage();
      row.lightOff = (await shoot(a, url, `${name}-off.png`)).toFixed(2);
      b = await dusk.browser.newPage();
      const errors = [];
      b.on('console', (m) => m.text().startsWith('Dusk') && errors.push(m.text()));
      row.lightOn = (await shoot(b, url, `${name}-on.png`)).toFixed(2);
      row.state = await state(b);
      row.title = (await b.title()).slice(0, 40);
      row.duskLog = errors.slice(0, 3).join(' / ');
    } catch (error) {
      row.error = error.message.split('\n')[0].slice(0, 100);
    } finally {
      await a?.close().catch(() => {});
      await b?.close().catch(() => {});
    }
    rows.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  await plain.close();
  await dusk.close();
}
console.log('\nScreenshots in ' + out);
// Both browsers are closed by now, but a Chrome helper can outlive them holding the control pipe open.
process.exit(0);
