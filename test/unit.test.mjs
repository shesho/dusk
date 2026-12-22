// The pure parts, without Chrome: colour parsing and mapping (shared/color.js), and what gets registered
// (shared/settings.js). Expected values are written out, not worked out by the code under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const EXTENSION = process.env.DUSK_EXTENSION || fileURLToPath(new URL('../extension', import.meta.url));
for (const file of ['shared/color.js', 'shared/settings.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), { filename: file });
}
const { DuskColor: Color, DuskSettings: Settings } = globalThis;

test('literal colours of every syntax are read', () => {
  for (const [css, r, g, b, a = 1] of [
    ['#abc', 170, 187, 204],
    ['#11223380', 17, 34, 51, 128 / 255],
    ['yellowgreen', 154, 205, 50],
    ['RebeccaPurple', 102, 51, 153],
    ['rgb(10 20 30 / 50%)', 10, 20, 30, 0.5],
    ['hsl(120, 100%, 25%)', 0, 128, 0],
    ['hsl(0.5turn 100% 50%)', 0, 255, 255],
    ['hwb(0 20% 40%)', 153, 51, 51],
    ['oklab(0.51975 -0.1403 0.10768)', 0, 128, 0],
    ['oklch(45.2% 0.3132 264.05)', 0, 0, 255],
    ['lab(54.29 80.8 69.89)', 255, 0, 0],
    ['lch(54.29 106.84 40.86)', 255, 0, 0],
    ['color(srgb 1 0.5 0)', 255, 128, 0],
  ]) {
    assert.deepEqual(Color.parse(css), { r, g, b, a }, css);
  }
  assert.equal(Color.parse('var(--surface)'), null);
});

const WHITE = { r: 255, g: 255, b: 255, a: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

test('white goes to the canvas grey, black text is lifted, light text stays', () => {
  assert.deepEqual(Color.mapRgb(WHITE, 'bg'), { r: 30, g: 30, b: 30, a: 1 });
  assert.deepEqual(Color.mapRgb(BLACK, 'text'), { r: 235, g: 235, b: 235, a: 1 });
  assert.deepEqual(Color.mapRgb(WHITE, 'text'), WHITE);
});

test('the tint colours neutral surfaces towards the theme, and leaves text alone', () => {
  try {
    Color.setTint(0, -0.006); // blue
    const blue = Color.mapRgb(WHITE, 'bg');
    assert.ok(blue.b > blue.r, JSON.stringify(blue));
    assert.deepEqual(Color.mapRgb(BLACK, 'text'), { r: 235, g: 235, b: 235, a: 1 });
    Color.setTint(0.006, 0); // red
    const red = Color.mapRgb(WHITE, 'bg');
    assert.ok(red.r > red.g, JSON.stringify(red));
  } finally {
    Color.setTint(0, 0);
  }
});

test("a child set to Off is excluded from its parent's On", () => {
  const scripts = Settings.registrations({ mode: 'off', sites: { 'example.org': 'on', 'mail.example.org': 'off' } });
  assert.deepEqual(scripts.map((s) => s.id), ['dusk:iso:site:example.org', 'dusk:main:site:example.org']);
  for (const script of scripts) {
    assert.deepEqual(script.matches, ['*://*.example.org/*'], script.id);
    assert.deepEqual(script.excludeMatches, ['*://*.mail.example.org/*'], script.id);
  }
});
