// What a rich text editor saves must be the same with Dusk on as off: Chrome writes computed colours into markup on
// some edits and on drags, and those have to happen against the originals. The others must not pay for restoring.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, settled, sleep } from './lib/harness.mjs';

let dusk;
before(async () => (dusk = await start()));
after(async () => dusk?.close());

// the caret at the start or end of an element's text, or a selection between two such places
const select = (page, from, to = from) =>
  page.evaluate((a, b) => {
    const at = ([id, where]) => {
      let node = document.getElementById(id);
      while (node.firstChild && node.firstChild.nodeName !== 'BR') node = where === 'end' ? node.lastChild : node.firstChild;
      const length = node.nodeType === 3 ? node.length : 0;
      return [node, where === 'end' ? length : where === 'start' ? 0 : where];
    };
    document.getElementById('editor').focus();
    getSelection().setBaseAndExtent(...at(a), ...at(b));
  }, from, to);
const key = (page, name, command) => page.keyboard.press(name, command ? { commands: [command] } : undefined);
const type = (page) => page.keyboard.type('new');
const exec = (page, ...args) => page.evaluate((a) => document.execCommand(...a), args);

// Edits Chrome answers by writing styles: these must run against the originals.
const REWRITING = {
  'join with the line above': async (p) => { await select(p, ['two', 'start']); await key(p, 'Backspace'); },
  'join and type at once': async (p) => { await select(p, ['three', 'start']); await key(p, 'Backspace'); await type(p); },
  'join with the line below': async (p) => { await select(p, ['one', 'end']); await key(p, 'Delete'); },
  'type over two lines': async (p) => { await select(p, ['one', 6], ['two', 6]); await type(p); },
  'delete the last word, which is code': async (p) => { await select(p, ['code', 'end']); await key(p, 'Backspace', 'deleteWordBackward'); await type(p); },
  'delete the line, which ends coloured': async (p) => { await select(p, ['red', 'end']); await key(p, 'Backspace', 'deleteToBeginningOfLine'); await type(p); },
  'delete a coloured emoji': async (p) => { await select(p, ['emoji', 'end']); await key(p, 'Backspace'); await type(p); },
  'select a coloured run and type': async (p) => { await select(p, ['red', 'start'], ['red', 'end']); await type(p); },
  'Enter on an empty list item': async (p) => { await select(p, ['empty', 'start']); await key(p, 'Enter'); await type(p); },
  'turn a list off': async (p) => { await select(p, ['item', 3]); await exec(p, 'insertUnorderedList'); },
  'outdent a list item': async (p) => { await select(p, ['item', 3]); await exec(p, 'outdent'); },
};

// Edits that write no colour: nothing is restored for them.
const PLAIN = {
  'typing': async (p) => { await select(p, ['one', 3]); await type(p); },
  'Enter at the end of a line': async (p) => { await select(p, ['two', 'end']); await key(p, 'Enter'); await type(p); },
  'Enter inside a line': async (p) => { await select(p, ['one', 3]); await key(p, 'Enter'); },
  'a line break': async (p) => { await select(p, ['one', 3]); await p.keyboard.down('Shift'); await key(p, 'Enter'); await p.keyboard.up('Shift'); },
  'Backspace inside a word': async (p) => { await select(p, ['one', 3]); await key(p, 'Backspace'); },
  'deleting a word between words': async (p) => { await select(p, ['one', 10]); await key(p, 'Backspace', 'deleteWordBackward'); },
  'bold on a selection': async (p) => { await select(p, ['one', 0], ['one', 5]); await key(p, 'b', 'toggleBold'); },
  'italic from a toolbar': async (p) => { await select(p, ['one', 0], ['one', 5]); await exec(p, 'italic'); },
  'undo': async (p) => { await select(p, ['one', 3]); await type(p); await key(p, 'z', 'undo'); },
};

// Runs an edit and says what the editor then holds, and how often the originals were put back.
async function run(edit, mode) {
  const page = await dusk.open('/editing.html', { wait: false });
  if (mode === 'auto') await settled(page, 'on');
  else await sleep(100);
  await page.evaluate(() => {
    window.restores = 0;
    new MutationObserver((records) => {
      window.restores += records.filter((r) => /\braw\b/.test(r.oldValue || '')).length;
    }).observe(document.documentElement, { attributeFilter: ['data-dusk'], attributeOldValue: true });
  });
  await edit(page);
  await sleep(60);
  const out = await page.evaluate(() => ({ markup: document.getElementById('editor').innerHTML, restores: window.restores }));
  await page.close();
  return out;
}

const bothWays = async (edits) => {
  await dusk.settings({ mode: 'off' });
  const off = {};
  for (const [name, edit] of Object.entries(edits)) off[name] = (await run(edit, 'off')).markup;
  await dusk.settings();
  const on = {};
  for (const [name, edit] of Object.entries(edits)) on[name] = await run(edit, 'auto');
  return { off, on };
};

test('edits that make Chrome write styles leave the markup they leave without Dusk', async () => {
  const { off, on } = await bothWays(REWRITING);
  for (const name of Object.keys(REWRITING)) assert.equal(on[name].markup, off[name], name);
});

test('typing, Enter, formatting and undo leave the same markup without restoring anything', async () => {
  const { off, on } = await bothWays(PLAIN);
  for (const name of Object.keys(PLAIN)) {
    assert.equal(on[name].markup, off[name], name);
    assert.equal(on[name].restores, 0, `${name} restored the originals`);
  }
});

// Chrome writes the drag data before it dispatches dragstart, so this needs a real drag.
async function drag(mode) {
  await dusk.settings({ mode });
  const page = await dusk.open('/editing.html', { wait: false });
  if (mode === 'auto') await settled(page, 'on');
  else await sleep(150);
  await page.bringToFront();
  await page.evaluate(() => {
    getSelection().selectAllChildren(document.getElementById('two'));
    addEventListener('dragstart', (e) => (window.data = e.dataTransfer.getData('text/html')), true);
  });
  const center = (selector) => page.$eval(selector, (e) => {
    const box = e.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  });
  const from = await center('#red');
  const to = await center('#target');
  await page.mouse.move(...from);
  await page.mouse.down();
  await sleep(300);
  // small steps, as a hand makes them
  for (let i = 1; i <= 8; i++) await page.mouse.move(from[0] + i, from[1] + i);
  await page.mouse.move(...to, { steps: 10 });
  await page.mouse.up();
  await sleep(300);
  const out = await page.evaluate(() => ({ data: window.data, editor: document.getElementById('editor').innerHTML,
    target: document.getElementById('target').innerHTML }));
  await page.close();
  return out;
}

test('a dragged selection carries the page\'s own colours', async () => {
  const off = await drag('off');
  assert.match(off.target, /coloured/, 'the drop arrived');
  const on = await drag('auto');
  assert.doesNotMatch(on.data, /oklab/);
  assert.equal(on.target, off.target);
  assert.equal(on.editor, off.editor);
});

test('colours an editor reads back are the page\'s', async () => {
  const read = (mode) => async () => {
    const page = await dusk.open('/editing.html', { wait: false });
    if (mode === 'auto') await settled(page, 'on');
    else await sleep(100);
    const out = [];
    for (const id of ['red', 'code', 'one']) {
      await select(page, [id, 2]);
      out.push(await page.evaluate(() => [document.queryCommandValue('foreColor'), document.queryCommandValue('backColor')]));
    }
    await page.close();
    return out;
  };
  await dusk.settings({ mode: 'off' });
  const off = await read('off')();
  await dusk.settings();
  assert.deepEqual(await read('auto')(), off);
});
