// The test harness itself. No Chrome is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

test('without CHROME_PATH, Chrome is looked for where this platform installs it', () => {
  // A process of its own that believes it runs on Linux.
  const script = `
    import os from 'node:os';
    os.platform = () => 'linux';
    os.arch = () => 'x64';
    const { CHROME } = await import(${JSON.stringify(new URL('./lib/harness.mjs', import.meta.url).href)});
    console.log(CHROME);`;
  const env = { ...process.env };
  delete env.CHROME_PATH;
  const found = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(found.trim(), '/opt/google/chrome/chrome');
});
