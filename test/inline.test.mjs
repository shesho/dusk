// Colours written in style attributes.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { start, colorOf } from './lib/harness.mjs';
import { luminance } from './lib/color.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());
beforeEach(async () => dusk.settings());

test('a form control named style does not stop the other style attributes', async () => {
  const page = await dusk.open('/inline-form.html');
  assert.ok(luminance(await colorOf(page, '#box')) < 0.05, String(await colorOf(page, '#box')));
  await page.close();
});
