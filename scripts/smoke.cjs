'use strict';
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const project = path.resolve(__dirname, '..');
async function run(demo) {
  const instance = await electron.launch({ executablePath: process.env.CARDPILOT_ELECTRON_PATH || undefined, args: [project, '--smoke', ...(demo ? ['--fixture'] : [])], timeout: 30000 });
  const errors = [];
  try {
    const page = await instance.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    await page.waitForSelector('#primary-action:not([disabled])');
    if (demo) {
      await page.waitForFunction(() => document.querySelector('#session-status').textContent === 'Сейчас собираем');
      assert.equal(await page.locator('#current-title').textContent(), 'Portal 2');
      assert.equal(await page.locator('#queue-count').textContent(), '7');
      await page.locator('#next-button').click();
      await page.waitForFunction(() => document.querySelector('#current-title').textContent === 'Hades');
      await page.locator('#queue-tools-button').click();
      await page.locator('#search').fill('Stardew');
      assert.equal(await page.locator('.queue-item').count(), 1);
      await page.locator('.queue-item').click();
      await page.locator('#priority-button').click();
      await page.waitForFunction(() => document.querySelector('#priority-button').getAttribute('aria-pressed') === 'true');
      await page.locator('#exclude-button').click();
      await page.waitForFunction(() => !document.querySelector('.queue-item'));
      await page.locator('#filter').selectOption('excluded');
      await page.locator('#exclude-button').click();
      await page.locator('#settings-button').click();
      await page.locator('[name="stopAfterMinutes"]').fill('90');
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('#settings-status').textContent === 'Сохранено');
      await page.getByRole('button', { name: 'Закрыть настройки' }).click();
      await page.locator('#journal-button').click();
      assert.ok(await page.locator('.log-row').count() > 0);
      await page.getByRole('button', { name: 'Закрыть журнал' }).click();
      await page.locator('#filter').selectOption('remaining'); await page.locator('#search').fill('');
      await page.locator('#queue-tools-button').click();
      await page.locator('.queue-item').first().click();
      await page.screenshot({ path: path.join(project, 'test-output', 'compact-window.png') });
      await page.locator('#primary-action').click();
      await page.waitForFunction(() => document.querySelector('#session-status').textContent === 'На паузе');
    } else {
      const state = (await page.evaluate(() => window.cardpilot.snapshot())).value;
      assert.equal(state.account, null); assert.equal(state.games.length, 0);
      assert.equal(state.network.steamcommunity, 0); assert.equal(state.network.login, 0);
      assert.equal(await page.locator('#primary-action').textContent(), 'Подключить Steam');
      assert.ok(await page.locator('#next-button').isDisabled());
    }
    await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(620, 420));
    await page.waitForFunction(() => window.innerWidth <= 620);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(errors, []);
    console.log(`${demo ? 'Connected fixture' : 'Disconnected'} compact UI: passed`);
  } finally { await instance.close(); }
}
(async () => { await fs.rm(path.join(project, 'test-output'), { recursive: true, force: true }); await run(false); await run(true); })().catch(e => { console.error(e); process.exitCode = 1; });
