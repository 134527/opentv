import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createQuotaFixture } from './fixtures/opendesign-quota.ts';
import { browserTestConfig, launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { mediaRetryCopy } from '../web/src/i18n/media-retry.ts';

const menus = {
  'zh-CN': { usage: /用量/, billing: '管理套餐与积分' },
  'en-US': { usage: /Usage/, billing: 'Manage billing' },
  'ja-JP': { usage: /使用量/, billing: 'Manage billing' },
  'ko-KR': { usage: /사용량/, billing: 'Manage billing' },
};

for (const count of [1, 2]) {
  test('video order help follows the original account and workspace, count ' + count, async t => {
    const executablePath = resolveChromeBinary();
    if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
    const { studio, state, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true });
    const { store, providers, executor } = studio;
    const { project, canvas } = await store.createProject({ name: 'Sunrise' });
    const node = createVideoNode('film', 'Sunrise', 'Sunrise at sea', { batchCount: count });
    await store.updateCanvas(project.id, canvas.id, { nodes: [node] });
    state.pollFailure = { status: 401, body: {} };
    await assert.rejects(executor.runNode(project.id, canvas.id, node.id));
    const [order] = (await store.getProject(project.id)).videoOrders!;
    assert.equal(order.workspaceId, 'ws_team');
    assert.equal(order.taskId, 'vwt_1');
    const { url } = await studio.listen(0, '127.0.0.1');
    const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
    const screenshots = browserTestConfig.screenshots;
    const previewPath = '/api/projects/' + project.id + '/canvases/' + canvas.id + '/nodes/film/media-retry';
    const original = await (await studio.app.request(previewPath)).text();
    const show = async (scenario: string, locale: keyof typeof mediaRetryCopy) => {
      await providers.updateUserSettings({ locale });
      const page = await browser.newPage();
      try {
        await page.setViewport({ width: 1600, height: 1120 });
        if (scenario === 'offline' || scenario === 'stale') {
          await page.setRequestInterception(true);
          page.on('request', req => {
            if (req.url().endsWith('/media-retry')) void req.respond(scenario === 'offline'
              ? { status: 503 } : { contentType: 'application/json', body: original });
            else void req.continue();
          });
        }
        await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
        const selector = '.react-flow__node[data-id="film"]';
        await page.waitForSelector(selector);
        await page.$eval(selector, el => (el as HTMLElement).click());
        await page.waitForSelector('.otv-media-retry', { timeout: 7000 });
        const text = await page.$eval('.otv-media-retry', el => el.textContent!);
        const shortcut = '[data-testid="media-account-settings"]';
        const copy = '[data-testid="copy-media-task"]';
        if (screenshots) {
          await mkdir(screenshots, { recursive: true });
          await page.waitForNetworkIdle();
          await page.screenshot({ path: join(screenshots, [locale, scenario, count].join('-') + '.png') });
        }
        if (scenario === 'owner') {
          assert.ok(text.includes(order.taskId) && await page.$(copy), text);
          assert.match(text, menus[locale].usage);
          await page.click(shortcut);
          const target = 'a[data-testid="settings-opendesign-go-link"]';
          await page.waitForSelector(target, { timeout: 5000 });
          const link = await page.$eval(target, el => ({ href: el.getAttribute('href')!, label: el.textContent!.trim() }));
          const href = new URL(link.href);
          assert.equal(href.pathname, '/cloud/dashboard');
          assert.equal(href.searchParams.get('workspaceId'), order.workspaceId);
          assert.equal(href.searchParams.get('billing'), 'plan');
          assert.equal(link.label, menus[locale].billing);
        } else {
          const controls = await page.evaluate((id, shortcut, copy) => ({
            task: document.querySelector('.otv-media-retry')!.textContent!.includes(id),
            shortcut: !!document.querySelector(shortcut), copy: !!document.querySelector(copy),
          }), order.taskId, shortcut, copy);
          assert.deepEqual(controls, { task: false, shortcut: false, copy: false }, text);
          assert.ok(text.includes(mediaRetryCopy[locale].usage), text);
          if (count === 2) {
            assert.ok(await page.$('[data-testid="media-retry"][data-state="check"]'));
          }
        }
      } finally { await page.close(); }
    };
    try {
      for (const locale of ['zh-CN', 'en-US', 'ja-JP', 'ko-KR'] as const) {
        await t.test('verified destination ' + locale, () => show('owner', locale));
      }
      for (const locale of ['zh-CN', 'en-US'] as const) {
        await t.test('unavailable preview ' + locale, () => show('offline', locale));
      }
      state.workspace = 'workspace-B';
      await providers.getAccountStatus(true);
      for (const locale of ['zh-CN', 'en-US'] as const) {
        await t.test('workspace changed ' + locale, () => show('workspace', locale));
      }
      await t.test('cached response from previous workspace', () => show('stale', 'en-US'));
      const mismatch = await (await studio.app.request(previewPath)).text();
      assert.ok(!mismatch.includes(order.taskId) && !mismatch.includes('verified'));
      state.workspace = 'ws_team';
      await state.switchAccount();
      await providers.getAccountStatus(true);
      await t.test('account changed', () => show('account', 'en-US'));
      await t.test('cached response from previous account', () => show('stale', 'en-US'));
      state.workspace = 'workspace-B';
      await providers.getAccountStatus(true);
      await t.test('both changed', () => show('both', 'zh-CN'));
      assert.equal(state.requests.length, 1);
    } finally { await browser.close(); }
  });
}
