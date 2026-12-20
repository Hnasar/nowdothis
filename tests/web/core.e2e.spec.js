import { test, expect } from '@playwright/test';

async function openTray(page) {
  const corner = page.locator('#corner');
  if (!(await corner.evaluate((el) => el.classList.contains('open')))) {
    await page.locator('#corner-toggle').click();
  }
}

async function installPausedClock(page, time) {
  await page.clock.install({ time: new Date(time.getTime() - 60000) });
  await page.reload();
  await page.clock.pauseAt(time);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#list')).toHaveClass(/active/);
});

test('finishing a list shows done actions, edit -> clear, and undo/restart work', async ({ page }) => {
  await page.locator('#input').fill('one - 1\ntwo - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('two');
  await page.waitForTimeout(300);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('.all-done h1')).toHaveText('All done!');
  await expect(page.locator('#finished-stats')).toContainText('expected 2m');

  await page.locator('#finished-restart').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('one');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#input')).not.toHaveValue(/\[x\]/);
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('two');
  await page.waitForTimeout(300);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);

  await page.locator('#finished-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#input')).toHaveValue(/\[x\] one - 1/);
  await expect(page.locator('#clear')).toBeVisible();
  await page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#clear').click();
  await expect(page.locator('#input')).toHaveValue('');
  await expect(page.locator('#clear')).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')));
  expect(saved.tasks).toEqual([]);
});

test('done tasks store expected and actual time using took', async ({ page }) => {
  await page.locator('#input').fill('[x] finished - 30 took 10m');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')).tasks[0]);
  expect(saved.done).toBe(true);
  expect(saved.minutes).toBe(30);
  expect(saved.actualSeconds).toBe(600);
  await page.locator('#ready').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  await expect(page.locator('#input')).toHaveValue('[x] finished - 30 took 10m');
});

test('URLs in task text become clickable links in edit and focus views', async ({ page }) => {
  const text = 'read https://example.com/docs, then (www.example.org/help).';
  await page.locator('#input').fill(text);
  const editLinks = page.locator('#shadows-inner a.todo-link');
  await expect(editLinks).toHaveCount(2);
  await expect(editLinks.nth(0)).toHaveAttribute('href', 'https://example.com/docs');
  await expect(editLinks.nth(1)).toHaveAttribute('href', 'https://www.example.org/help');
  await expect(editLinks.nth(0)).toHaveAttribute('target', '_blank');
  await expect(editLinks.nth(0)).toHaveCSS('pointer-events', 'auto');

  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  const focusLinks = page.locator('#task a.todo-link');
  await expect(focusLinks).toHaveCount(2);
  await expect(focusLinks.nth(0)).toHaveAttribute('href', 'https://example.com/docs');
  await expect(focusLinks.nth(1)).toHaveAttribute('href', 'https://www.example.org/help');
  await expect(page.locator('#task-text')).toHaveText(text);
});

test('share link round-trips through import', async ({ page }) => {
  await page.locator('#input').fill('alpha - 5\n2pm: beta - 10');
  await openTray(page);
  await page.locator('#share').click();
  await expect(page.locator('#share-pop')).toBeVisible();
  await expect(page.locator('#share-pop .popover-title').first()).toHaveText('Import');
  const shareUrl = page.locator('#share-url');
  await expect(shareUrl).toHaveValue(/^https:\/\/hnasar\.github\.io\/nowdothis\/#l=/);
  const url = await shareUrl.inputValue();
  await page.keyboard.press('Escape');
  await expect(page.locator('#share-pop')).toBeHidden();

  await page.locator('#input').fill('different task');
  await openTray(page);
  await page.locator('#share').click();
  await page.locator('#import-url').fill(url);
  await expect(page.locator('#import-btn')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#import-btn').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('alpha');
  await page.locator('#edit-focus').click();
  const imported = await page.locator('#input').inputValue();
  expect(imported).toContain('alpha');
  expect(imported).toContain('2pm: beta');
});

test('tray order, theme toggle, and settings persist', async ({ page }) => {
  await openTray(page);
  const ids = await page.locator('#corner-actions button').evaluateAll((els) => els.map((el) => el.id));
  expect(ids).toEqual(['feedback-btn', 'theme', 'share', 'settings-btn']);

  const theme = page.locator('#theme');
  const oldTheme = await page.evaluate(() => (
    document.documentElement.dataset.theme ||
    (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  ));
  await theme.click();
  const newTheme = await page.evaluate(() => (
    document.documentElement.dataset.theme ||
    (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
  ));
  expect(newTheme).not.toBe(oldTheme);

  await page.locator('#settings-btn').click();
  await expect(page.locator('#settings-modal')).toBeVisible();
  await page.locator('#default-min').fill('15');
  await page.locator('.switch-row').click();
  const stored = await page.evaluate(() => ({
    theme: localStorage.getItem('nowdothis.theme'),
    defaultMin: localStorage.getItem('nowdothis.defaultMinutes'),
    notify: localStorage.getItem('nowdothis.notifyTaskName'),
  }));
  expect(stored).toEqual({ theme: newTheme, defaultMin: '15', notify: '1' });
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-modal')).toBeHidden();

  await page.locator('#input').fill('just a task');
  await expect(page.locator('#count')).toContainText('planned 15m');
  await expect(page.locator('#count')).toContainText('until');

  await page.reload();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await openTray(page);
  await page.locator('#settings-btn').click();
  await expect(page.locator('#default-min')).toHaveValue('15');
  await expect(page.locator('#notify-show')).toBeChecked();
});

test('feedback submits multipart form and shows existing reports', async ({ page }) => {
  let submitted = null;
  await page.route('https://nowdothis-push.hnasarat.workers.dev/feedback/issues*', (route) => (
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        issues: [{ number: 7, title: 'Existing report', state: 'closed', html_url: 'https://github.com/Hnasar/nowdothis/issues/7' }],
      }),
    })
  ));
  await page.route('https://nowdothis-push.hnasarat.workers.dev/feedback', async (route) => {
    const request = route.request();
    const body = request.postDataBuffer();
    submitted = {
      contentType: request.headers()['content-type'] || '',
      body: body ? body.toString('latin1') : '',
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        issue: { number: 99, title: 'Test bug', state: 'open', html_url: 'https://github.com/Hnasar/nowdothis/issues/99' },
      }),
    });
  });

  await openTray(page);
  await page.locator('#feedback-btn').click();
  await expect(page.locator('#feedback-modal')).toBeVisible();
  await expect(page.locator('#fb-report-list li')).toHaveCount(1);
  await expect(page.locator('#fb-report-list li')).toHaveClass(/closed/);

  await page.locator('#fb-title').fill('Test bug');
  await page.locator('#fb-body').fill('Steps to reproduce');
  await page.locator('#fb-file').setInputFiles({
    name: 'shot.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]),
  });
  await expect(page.locator('#fb-previews img')).toHaveCount(1);
  await page.locator('#fb-submit').click();
  await expect(page.locator('#fb-status a')).toHaveText('created issue #99');
  await expect(page.locator('#fb-status a')).toHaveAttribute('href', 'https://github.com/Hnasar/nowdothis/issues/99');
  await expect(page.locator('#fb-title')).toHaveValue('');
  await expect(page.locator('#fb-body')).toHaveValue('');

  expect(submitted.contentType).toContain('multipart/form-data');
  expect(submitted.body).toContain('name="title"');
  expect(submitted.body).toContain('Test bug');
  expect(submitted.body).toContain('Steps to reproduce');
  expect(submitted.body).toContain('filename="shot.png"');
  await page.keyboard.press('Escape');
  await expect(page.locator('#feedback-modal')).toBeHidden();
});

test('reload restores remaining task time and recomputes active bank', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 1m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(30000);
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('second');
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
  const bankBefore = await page.locator('#timer-delta').textContent();
  await page.clock.fastForward(10000);
  await page.reload();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('second');
  await expect(page.locator('#timer-label')).toHaveText('00:50');
  await expect(page.locator('#timer-delta')).toHaveText(bankBefore);
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
});

test('alarm preference survives reload with no active timer', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('nowdothis.alarm', '1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('alarm task - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-alarm')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.alarm'))).toBe('1');
});

test('default duration change does not rewrite persisted running or finished timing', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('untimed task');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(5 * 60 * 1000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await openTray(page);
  await page.locator('#settings-btn').click();
  await page.locator('#default-min').fill('50');
  await page.keyboard.press('Escape');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.reload();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-goal')).toHaveText('25:00');
  await expect(page.locator('#timer-label')).toHaveText('20:00');
  await page.clock.fastForward(20 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-stats')).toHaveText('expected 25m / actual 25m');
  await page.reload();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-stats')).toHaveText('expected 25m / actual 25m');
  const delta = (await page.locator('#finished-delta').textContent()).trim();
  const [body] = delta.split(/\s+/);
  const [dm, ds] = body.replace(/^[+-]|^±/, '').split(':').map(Number);
  expect(dm * 60 + ds).toBeLessThanOrEqual(2);
});

test('invalid share hash preserves a restored running timer', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('running - 2m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(30000);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')).timerStartedAt);
  expect(before).toBeGreaterThan(0);
  await page.goto('/?share=1#l=not-valid-payload');
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('running');
  await expect(page.locator('#list')).not.toHaveClass(/active/);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')).timerStartedAt);
  expect(after).toBe(before);
  expect(await page.evaluate(() => location.hash)).toBe('');
});
