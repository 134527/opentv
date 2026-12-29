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
          if (scenario === 'workspace') {
            await page.locator('.otv-subbar-jobs-pill').click();
            await page.waitForSelector('[data-testid="recover-video-order"]', { timeout: 5000 });
            const jobs = await page.$eval('[data-testid="recover-video-order"]', el => el.closest('.otv-popover')!.textContent!);
            assert.ok(!jobs.includes(order.taskId), 'Task queue must not expose the original platform ID');
            if (screenshots && count === 1) {
              const popover = await page.waitForSelector('.otv-popover:has([data-testid="recover-video-order"])');
              await popover!.screenshot({ path: join(screenshots, locale + '-queue.png') });
            }
          }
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

test('long receipts preserve manual selection and keep the warning and footer visible', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const { studio, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true });
  const { store } = studio;
  const { project, canvas } = await store.createProject({ name: 'Sunrise' });
  const node = createVideoNode('film', 'Sunrise', 'Sunrise at sea');
  await store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  const taskId = 'a  b'.padEnd(1024, 'x');
  await store.addProjectCost(project.id, 0, {
    id: 'order', taskId, canvasId: canvas.id, nodeId: node.id, status: 'pending',
    compatible: { providerId: 'custom', protocol: 'openai-videos' }, accountHash: 'fixture',
    take: { id: 'take', createdAt: '', modelId: 'custom-model', prompt: 'Sunrise' },
  });
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1024, height: 720 });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (req.url().endsWith('/media-retry')) void req.respond({ status: 503 });
      else void req.continue();
    });
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
    const selector = '.react-flow__node[data-id="film"]';
    await page.waitForSelector(selector);
    await page.$eval(selector, el => (el as HTMLElement).click());
    await page.waitForSelector('.otv-order-help bdi');
    await page.locator('.otv-media-retry-actions button').click();
    await page.waitForNetworkIdle();
    const result = await page.evaluate(() => {
      const dock = document.querySelector('.otv-visual-dock')!.getBoundingClientRect();
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const selection = window.getSelection()!;
      selection.selectAllChildren(document.querySelector('.otv-order-help bdi')!);
      return {
        warning: rect('.otv-media-retry > span').top >= dock.top,
        footer: rect('.otv-dock-footer-bar').bottom <= dock.bottom,
        exact: selection.toString() === document.querySelector('.otv-order-help bdi')!.textContent,
      };
    });
    if (browserTestConfig.screenshots) {
      await mkdir(browserTestConfig.screenshots, { recursive: true });
      await page.screenshot({ path: join(browserTestConfig.screenshots, 'long.png') });
    }
    assert.deepEqual(result, { warning: true, footer: true, exact: true });
  } finally { await browser.close(); }
});

test('the mounted account adapter can recover a single video without exposing billing controls', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const { accountStatus } = await import('../web/src/platform/capabilities.ts');
  const { studio, state, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true });
  const { store, executor } = studio;
  const { project, canvas } = await store.createProject({ name: 'Sunrise' });
  const node = createVideoNode('film', 'Sunrise', 'Sunrise at sea');
  await store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  state.pollFailure = { status: 401, body: {} };
  await assert.rejects(executor.runNode(project.id, canvas.id, node.id));
  state.pollFailure = undefined;
  const [order] = (await store.getProject(project.id)).videoOrders!;
  await store.addProjectCost(project.id, 0, { ...order, waitTimedOut: true });
  const account = accountStatus({
    state: 'signed-in', user: { id: 'fixture' },
    workspace: { id: state.workspace, name: 'Studio', role: 'owner' },
  });
  assert.equal(account.accountScope, undefined);
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1024, height: 720 });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/api/account/status') {
        void req.respond({ contentType: 'application/json', body: JSON.stringify({ account }) });
      } else void req.continue();
    });
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
    const selector = '.react-flow__node[data-id="film"]';
    await page.waitForSelector(selector);
    await page.$eval(selector, el => (el as HTMLElement).click());
    await page.waitForSelector('.otv-media-retry', { timeout: 5000 });
    assert.equal(await page.$('[data-testid="copy-media-task"], [data-testid="media-account-settings"]'), null);
    assert.ok(!(await page.$eval('.otv-media-retry', el => el.textContent!)).includes(order.taskId));
    assert.ok(!(await page.$eval(selector, el => el.textContent!)).includes(order.taskId));
    const run = '[data-testid="dock-run-btn"]';
    assert.ok(await page.$(run), 'Keep the original single video action');
    await page.click(run);
    await t.waitFor(async () => assert.equal((await store.getProject(project.id)).videoOrders![0].status, 'saved'),
      { timeout: 10000 });
    assert.equal(state.requests.length, 1);
  } finally { await browser.close(); }
});

test('a saved failure from an older project hides the platform ID after an account switch', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const { studio, state, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true });
  const { store } = studio;
  const { project, canvas } = await store.createProject({ name: 'Sunrise' });
  const node = createVideoNode('film', 'Sunrise', 'Sunrise at sea', {
    status: 'error', errorMessage: 'Cloud video task vwt_1 failed. / 云端视频任务（vwt_1）未成功。',
  });
  await store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  await store.addProjectCost(project.id, 0, {
    id: 'order', taskId: 'vwt_1', canvasId: canvas.id, nodeId: node.id, status: 'failed',
    workspaceId: 'ws_team', accountHash: 'fixture', take: { id: 'take', createdAt: '', modelId: node.data.model, prompt: 'Sunrise' },
  });
  await state.switchAccount();
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      await studio.providers.updateUserSettings({ locale });
      const page = await browser.newPage();
      await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
      const strip = await page.waitForSelector('.otv-node-error-strip', { timeout: 6000 });
      assert.doesNotMatch(await strip!.evaluate(el => el.textContent + el.getAttribute('title')), /vwt_1/);
      if (browserTestConfig.screenshots) {
        await mkdir(browserTestConfig.screenshots, { recursive: true });
        await page.waitForNetworkIdle();
        await strip!.screenshot({ path: join(browserTestConfig.screenshots, locale + '-failed.png') });
      }
      await page.close();
    }
  } finally { await browser.close(); }
});

test('long platform task IDs stay out of poll failures and legacy tooltips', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const { studio, state, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true, videoTaskPrefix: 'vwt_long_' });
  const { store, executor } = studio;
  const { project, canvas } = await store.createProject({ name: 'Sunrise' });
  const node = createVideoNode('film', 'Sunrise', 'Sunrise at sea');
  await store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  state.pollHandler = taskId => ({ status: 'failed', error: { code: 'generic', task_id: taskId } });
  const args = [project.id, canvas.id, node.id] as const;
  const message = await executor.runNode(...args).then(() => assert.fail('Expected failure'), (err: Error) => err.message);
  const [order] = (await store.getProject(project.id)).videoOrders!;
  assert.equal(order.taskId, 'vwt_long_1');
  await t.test('new failure', async () => {
    assert.ok(!message.includes(order.taskId), message);
    assert.ok(!(await store.getCanvas(project.id, canvas.id)).nodes[0].data.errorMessage?.includes(order.taskId));
  });
  await store.updateNode(...args, { data: { errorMessage: 'OpenDesign task failed: {"code":"generic"} (task_id=vwt_long_1)' } });
  await state.switchAccount();
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const page = await browser.newPage();
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
    const strip = await page.waitForSelector('.otv-node-error-strip', { timeout: 6000 });
    assert.doesNotMatch(await strip!.evaluate(el => el.textContent + el.getAttribute('title')), /vwt_long_1/);
  } finally { await browser.close(); }
});

test('the queue identifies pending platform videos by node title', async t => {
  const executablePath = resolveChromeBinary();
  if (!executablePath || !existsSync('web/dist/index.html')) return t.skip('Requires web build and Chrome');
  const { studio, state, createVideoNode } = await createQuotaFixture(t, { mediaBatches: true, videoQuota: 2 });
  const { store, executor } = studio;
  const { project, canvas } = await store.createProject({ name: 'Ocean' });
  const nodes = ['Sunrise', 'Sunset'].map((name, index) => createVideoNode('film-' + index, name, name));
  await store.updateCanvas(project.id, canvas.id, { nodes });
  state.pollFailure = { status: 401, body: {} };
  for (const node of nodes) await assert.rejects(executor.runNode(project.id, canvas.id, node.id));
  state.pollFailure = undefined;
  const { url } = await studio.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1600, height: 1120 });
    await page.goto(url + '/projects/' + project.id + '/canvas/' + canvas.id);
    await page.waitForSelector('.react-flow__node[data-id="film-1"]');
    await page.locator('.otv-subbar-jobs-pill').click();
    const buttons = '[data-testid="recover-video-order"]';
    await page.waitForSelector(buttons);
    const rows = await page.$$eval(buttons, els => els.map(el => el.parentElement!.textContent!));
    assert.equal(rows.length, 2);
    assert.ok(rows[0].includes('Sunrise') && rows[1].includes('Sunset'), JSON.stringify(rows));
    assert.doesNotMatch(rows.join(' '), /vwt_/);
    if (browserTestConfig.screenshots) {
      await mkdir(browserTestConfig.screenshots, { recursive: true });
      const popover = await page.waitForSelector('.otv-popover:has([data-testid="recover-video-order"])');
      await popover!.screenshot({ path: join(browserTestConfig.screenshots, 'two-videos.png') });
    }
    await (await page.$$(buttons))[1].click();
    await t.waitFor(async () => assert.deepEqual((await store.getProject(project.id)).videoOrders!.map(o => o.status),
      ['pending', 'saved']), { timeout: 10000 });
    assert.equal(state.requests.length, 2);
  } finally { await browser.close(); }
});
