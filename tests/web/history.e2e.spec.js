import { test, expect } from '@playwright/test';
import { inflateRawSync } from 'node:zlib';

async function openTray(page) {
  const corner = page.locator('#corner');
  if (!(await corner.evaluate((el) => el.classList.contains('open')))) {
    await page.locator('#corner-toggle').click();
  }
}

async function swipe(page, direction) {
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55) * direction;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 21, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });
  await fire('pointerdown', startX);
  await fire('pointermove', startX + dx);
  await fire('pointerup', startX + dx);
  await page.waitForTimeout(520);
}

async function dotsState(page) {
  return page.evaluate(() => {
    const dots = document.getElementById('history-dots');
    return {
      hidden: dots.hidden,
      label: dots.getAttribute('aria-label'),
      count: dots.querySelectorAll('.history-dot').length,
      visible: parseFloat(dots.style.getPropertyValue('--dot-visible') || '0'),
      active: parseFloat(dots.style.getPropertyValue('--dot-active') || '0'),
      track: parseFloat(dots.style.getPropertyValue('--dot-track') || '0'),
      animating: dots.classList.contains('animating'),
    };
  });
}

async function installPausedClock(page, time) {
  await page.clock.install({ time: new Date(time.getTime() - 60000) });
  await page.reload();
  await page.clock.pauseAt(time);
}

async function expectListLabelColor(page, cssVar) {
  const colors = await page.locator('#list-label').evaluate((el, name) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { actual: getComputedStyle(el).color, expected };
  }, cssVar);
  expect(colors.actual).toBe(colors.expected);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#list')).toHaveClass(/active/);
});

test('swiping browses past runs and preserves the live draft', async ({ page }) => {
  await page.locator('#input').fill('one - 1\ntwo - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('two');
  await page.waitForTimeout(300);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);

  await page.locator('#finished-restart').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#history-dots')).toBeVisible();
  await expectListLabelColor(page, '--fg');
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 1, label: 'Current list, 2 of 2' });

  await page.locator('#input').fill('fresh live draft - 5');
  await swipe(page, 1);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expectListLabelColor(page, '--muted');
  await expect(page.locator('#input')).toHaveAttribute('readonly', '');
  await expect(page.locator('#input')).toHaveValue(/\[x\] one - 1/);
  await expect(page.locator('#input')).toHaveValue(/\[x\] two - 1/);
  await expect(page.locator('#count')).toHaveText(/planned 2m\s+actual 0m/);
  await expect(page.locator('#ready')).toBeHidden();
  await expect(page.locator('#clear')).toBeHidden();
  await expect(page.locator('#history-reuse')).toBeVisible();
  await expect(page.locator('#history-reuse')).toHaveAttribute('aria-label', 'Duplicate in new list');
  await expect(page.locator('#history-delete')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ active: 0, label: 'Past list, 1 of 2' });

  await swipe(page, -1);
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expectListLabelColor(page, '--fg');
  await expect(page.locator('#input')).not.toHaveAttribute('readonly', '');
  await expect(page.locator('#input')).toHaveValue('fresh live draft - 5');
  await expect(page.locator('#ready')).toBeVisible();
  await expect(page.locator('#history-reuse')).toBeHidden();
  await expect(page.locator('#history-delete')).toBeHidden();
  expect(await dotsState(page)).toMatchObject({ active: 1, label: 'Current list, 2 of 2' });

  await swipe(page, 1);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await page.keyboard.press('Escape');
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#focus')).toHaveClass(/active/);
});

test('undo from the finished screen removes the archived run', async ({ page }) => {
  await page.locator('#input').fill('solo - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1') || '{"runs":[]}').runs.length);
  expect(before).toBe(1);

  await page.locator('#finished-undo').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1') || '{"runs":[]}').runs.length);
  expect(after).toBe(0);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
});

test('replacing a partially completed list archives a partial run', async ({ page }) => {
  await page.locator('#input').fill('replacement - 5');
  await openTray(page);
  await page.locator('#share').click();
  const shareUrl = page.locator('#share-url');
  await expect(shareUrl).toHaveValue(/^https:\/\/hnasar\.github\.io\/nowdothis\/#l=/);
  const url = await shareUrl.inputValue();
  await page.keyboard.press('Escape');

  await page.locator('#input').fill('one - 5\ntwo - 5');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('two');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);

  await openTray(page);
  await page.locator('#share').click();
  await page.locator('#import-url').fill(url);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#import-btn').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('replacement');
  await page.locator('#edit-focus').click();

  await expect(page.locator('#history-dots')).toBeVisible();
  await swipe(page, 1);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#input')).toHaveValue(/\[x\] one - 5/);
  await expect(page.locator('#input')).toHaveValue(/\ntwo - 5/);
  await expect(page.locator('#count')).toHaveText(/planned 10m\s+actual 0m/);
  const run = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs.at(-1));
  expect(run.completed).toBe(false);
  expect(run.completedTasks).toBe(1);
  expect(run.totalTasks).toBe(2);
});

test('settings clear history empties history without touching the live list', async ({ page }) => {
  await page.locator('#input').fill('kept - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  await expect(page.locator('#history-dots')).toBeVisible();

  await openTray(page);
  await page.locator('#settings-btn').click();
  await expect(page.locator('#settings-modal')).toBeVisible();
  await expect(page.locator('#clear-history')).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#clear-history').click();
  await expect(page.locator('#settings-modal')).toBeVisible();
  await expect(page.locator('#clear-history')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.history.v1'))).toBeNull();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-modal')).toBeHidden();
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
  await expect(page.locator('#input')).toHaveValue(/\[x\] kept - 1/);
  await expect(page.locator('#ready')).toBeVisible();
  await page.locator('#ready').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.history.v1'))).toBeNull();
  await page.locator('#finished-edit').click();
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
});

test('duplicating a past list archives the current edited live list first', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [{
      id: 'past-to-duplicate', startedAt: now - 20000, endedAt: now - 10000, completed: false,
      draft: '[x] old past - 5 took 5m\nnext past - 10', totalTasks: 2, completedTasks: 1,
      expectedMinutes: 15, actualSeconds: 300,
      tasks: [
        { text: 'old past', minutes: 5, done: true, actualSeconds: 300, completedAt: now - 10000 },
        { text: 'next past', minutes: 10, done: false, actualSeconds: null, completedAt: null },
      ],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('current draft - 7\nother current - 3');
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue(/old past/);
  await expect(page.locator('#history-reuse')).toHaveAttribute('aria-label', 'Duplicate in new list');
  await page.locator('#history-reuse').click();
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expect(page.locator('#input')).toHaveValue('old past - 5\nnext past - 10');
  const saved = await page.evaluate(() => ({
    live: JSON.parse(localStorage.getItem('nowdothis.v1')),
    runs: JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs,
  }));
  expect(saved.live.tasks.map((task) => task.text)).toEqual(['old past', 'next past']);
  expect(saved.live.tasks.every((task) => !task.done)).toBe(true);
  expect(saved.runs).toHaveLength(2);
  expect(saved.runs[1].draft).toBe('current draft - 7\nother current - 3');
  expect(saved.runs[1].completed).toBe(false);
  expect(saved.runs[1].tasks.map((task) => task.text)).toEqual(['current draft', 'other current']);
});

test('past view duplicate resets tasks and delete has temporary undo', async ({ page }) => {
  await page.locator('#input').fill('old task - 5');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('#clear').click();
  await expect(page.locator('#input')).toHaveValue('');

  await swipe(page, 1);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#history-reuse')).toBeVisible();
  await expect(page.locator('#history-delete')).toBeVisible();
  const pastOrder = await page.evaluate(() => [...document.querySelectorAll('#editor-meta .meta-right > *')].filter((el) => !el.hidden).map((el) => el.id || el.dataset.meta || el.className));
  expect(pastOrder).toEqual(['history-delete', 'history-reuse', 'tools']);
  expect(await page.locator('#history-reuse svg rect').count()).toBe(2);
  expect(await page.locator('#history-reuse svg path').getAttribute('d')).toContain('M10 11.5v5M7.5 14h5');
  await page.locator('#history-reuse').click();
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expect(page.locator('#input')).toHaveValue('old task - 5');
  await expect(page.locator('#ready')).toBeVisible();
  const reused = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')).tasks[0]);
  expect(reused.done).toBeFalsy();

  await swipe(page, 1);
  await page.locator('#history-delete').click();
  await expect(page.locator('#history-undo')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs.length)).toBe(0);
  await expect.poll(async () => (await dotsState(page)).count).toBe(1);
  expect(await dotsState(page)).toMatchObject({ active: 0, label: 'Current list, 1 of 1' });
  await page.locator('#history-undo').click();
  await expect(page.locator('#history-undo')).toBeHidden();
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#input')).toHaveValue(/\[x\] old task - 5 took /);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs.length)).toBe(1);
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 0, label: 'Past list, 1 of 2' });
});

test('swiping left/right navigates history with finger-following preview', async ({ page }) => {
  await page.locator('#input').fill('swipe task - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 1, track: 0 });

  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const metaBefore = await page.locator('#editor-meta').boundingBox();
  const summaryBefore = await page.locator('#count').textContent();
  const lineBefore = await page.locator('#shadows-inner .shadow-line').first().boundingBox();
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7,
      pointerType: 'touch',
      isPrimary: true,
      clientX: x,
      clientY: y,
    }));
  }, { type, x, y });

  await fire('pointerdown', startX);
  await fire('pointermove', startX + dx);
  await expect(page.locator('.swipe-clone')).toHaveCount(1);
  await expect.poll(() => page.locator('.swipe-clone').evaluate((el) => el.style.transform)).toContain(`translate3d(${dx}px, 0px, 0px)`);
  const during = await page.evaluate(() => {
    const clone = document.querySelector('.swipe-clone');
    const body = document.getElementById('list-body');
    const match = body.style.transform.match(/translate3d\((-?[\d.]+)px/);
    const dots = document.getElementById('history-dots');
    return {
      clone: clone.style.transform,
      body: body.style.transform,
      bodyX: match ? parseFloat(match[1]) : 0,
      cloneOpacity: parseFloat(clone.style.opacity),
      bodyOpacity: parseFloat(body.style.opacity),
      labelClone: document.querySelectorAll('.swipe-label-clone').length,
      labelCloneOpacity: parseFloat(document.querySelector('.swipe-label-clone').style.opacity),
      labelOpacity: parseFloat(document.getElementById('list-label').style.opacity),
      dotActive: parseFloat(dots.style.getPropertyValue('--dot-active')),
      dotsAnimating: dots.classList.contains('animating'),
      metaLeft: document.getElementById('editor-meta').getBoundingClientRect().left,
      readyLeft: document.getElementById('ready').getBoundingClientRect().left,
      summary: document.getElementById('count').textContent,
      metaClone: document.querySelectorAll('.meta-clone').length,
      metaRootOpacity: parseFloat(getComputedStyle(document.getElementById('editor-meta')).opacity),
      toolsOpacity: parseFloat(getComputedStyle(document.querySelector('#editor-meta [data-meta="tools"]')).opacity),
      cloneToolsOpacity: parseFloat(getComputedStyle(document.querySelector('.meta-clone [data-meta="tools"]')).opacity),
      summaryOpacity: parseFloat(document.getElementById('count').style.opacity),
      cloneSummaryOpacity: parseFloat(document.querySelector('.meta-clone .summary').style.opacity),
      readyOpacity: parseFloat(document.getElementById('ready').style.opacity),
      cloneReuseOpacity: parseFloat(document.querySelector('.meta-clone [data-meta="reuse"]').style.opacity),
    };
  });
  expect(during.clone).toContain(`translate3d(${dx}px, 0px, 0px)`);
  expect(during.body).toContain('translate3d');
  expect(-during.bodyX).toBeGreaterThan(box.width - dx + 14);
  expect(during.cloneOpacity).toBeGreaterThan(0.7);
  expect(during.cloneOpacity).toBeLessThan(1);
  expect(during.bodyOpacity).toBeGreaterThan(0.7);
  expect(during.bodyOpacity).toBeLessThan(1);
  expect(during.labelClone).toBe(1);
  expect(during.labelCloneOpacity).toBeGreaterThan(0);
  expect(during.labelCloneOpacity).toBeLessThan(1);
  expect(during.labelOpacity).toBeGreaterThan(0);
  expect(during.labelOpacity).toBeLessThan(1);
  expect(during.dotActive).toBeGreaterThan(0);
  expect(during.dotActive).toBeLessThan(1);
  expect(during.dotsAnimating).toBe(false);
  expect(during.metaLeft).toBe(metaBefore.x);
  expect(during.readyLeft).toBeGreaterThan(metaBefore.x);
  expect(during.summary).toBe(summaryBefore);
  expect(during.metaClone).toBe(1);
  expect(during.metaRootOpacity).toBe(1);
  expect(during.toolsOpacity).toBe(1);
  expect(during.cloneToolsOpacity).toBe(0);
  expect(during.summaryOpacity).toBeGreaterThan(0);
  expect(during.summaryOpacity).toBeLessThan(1);
  expect(during.cloneSummaryOpacity).toBeGreaterThan(0);
  expect(during.cloneSummaryOpacity).toBeLessThan(1);
  expect(during.summaryOpacity + during.cloneSummaryOpacity).toBeCloseTo(1, 2);
  expect(during.readyOpacity).toBeGreaterThan(0);
  expect(during.readyOpacity).toBeLessThan(1);
  expect(during.cloneReuseOpacity).toBeGreaterThan(0);
  expect(during.cloneReuseOpacity).toBeLessThan(1);
  const cloneLine = await page.locator('.swipe-clone .shadow-line').first().boundingBox();
  expect(Math.abs(cloneLine.y - lineBefore.y)).toBeLessThan(0.05);
  expect(Math.abs(cloneLine.x - (lineBefore.x + dx))).toBeLessThan(0.05);
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await fire('pointerup', startX + dx);
  await expect(page.locator('#history-dots')).toHaveClass(/animating/);
  await expect(page.locator('.meta-clone')).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  await expect(page.locator('.swipe-label-clone')).toHaveCount(0);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#list-label')).not.toHaveAttribute('style', /opacity/);
  await expect(page.locator('#history-dots')).not.toHaveClass(/animating/);
  expect(await dotsState(page)).toMatchObject({ active: 0, label: 'Past list, 1 of 2' });
  await expect(page.locator('#input')).toHaveAttribute('readonly', '');
  await expect(page.locator('.meta-clone, .meta-ghost')).toHaveCount(0);
  await expect(page.locator('#editor-meta')).toHaveCSS('opacity', '1');
  await expect(page.locator('#count')).toHaveText(/planned 1m\s+actual 0m/);
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaBefore.x);

  // Tapping a read-only past list must not focus its textarea or shift the viewport.
  const pastY = (await page.locator('#list-body').boundingBox()).y;
  const pastBorder = await page.locator('#editor').evaluate((el) => getComputedStyle(el).borderColor);
  await page.locator('#input').click({ position: { x: 60, y: 40 } });
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => document.activeElement.id)).not.toBe('input');
  expect((await page.locator('#list-body').boundingBox()).y).toBe(pastY);
  expect(await page.locator('#editor').evaluate((el) => getComputedStyle(el).borderColor)).toBe(pastBorder);
  expect(await page.locator('#input').evaluate((el) => ({ tabIndex: el.tabIndex, inputMode: el.inputMode }))).toEqual({ tabIndex: -1, inputMode: 'none' });

  await fire('pointerdown', startX);
  await fire('pointermove', startX - dx);
  await fire('pointerup', startX - dx);
  await page.waitForTimeout(500);
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expect(page.locator('#input')).not.toHaveAttribute('readonly', '');
  expect(await dotsState(page)).toMatchObject({ active: 1, label: 'Current list, 2 of 2' });
});

test('rapid consecutive swipes settle cleanly without stale transitions', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 2 }, (_, i) => ({
      id: `fast-${i}`, startedAt: now - 20000 + i * 1000, endedAt: now - 10000 + i * 5000, completed: true,
      draft: `old task ${i + 1}`, totalTasks: 1, completedTasks: 1,
      expectedMinutes: i === 0 ? 1 : 15, actualSeconds: i === 0 ? 60 : 1200,
      tasks: [{ text: `old task ${i + 1}`, minutes: i === 0 ? 1 : 15, done: true, actualSeconds: i === 0 ? 60 : 1200, completedAt: now - 9000 + i }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const fire = async (type, x, pointerId) => page.evaluate(({ type, x, y, pointerId }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y, pointerId });
  const fastSwipe = async (dir, pointerId) => {
    const endX = startX + dx * dir;
    await fire('pointerdown', startX, pointerId);
    await fire('pointermove', endX, pointerId);
    await fire('pointerup', endX, pointerId);
  };

  // A slow cancelled swipe followed quickly by a committed swipe must not let the
  // cancelled swipe's settle timer snap the list back to live.
  const cancelEndX = startX + dx * 0.3;
  await fire('pointerdown', startX, 51);
  await fire('pointermove', cancelEndX, 51);
  await page.waitForTimeout(160);
  await fire('pointerup', cancelEndX, 51);
  await page.waitForTimeout(40);
  await fastSwipe(1, 52);
  await page.waitForTimeout(650);

  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  await expect(page.locator('.swipe-label-clone')).toHaveCount(0);
  await expect(page.locator('.meta-clone, .meta-ghost')).toHaveCount(0);
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  await expect(page.locator('#list')).not.toHaveClass(/gesture-active/);
  await expect(page.locator('#input')).toHaveValue('old task 2');
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#count')).toHaveText(/planned 15m\s+actual 20m/);
  expect(await dotsState(page)).toMatchObject({ count: 3, active: 1, label: 'Past list, 2 of 3' });
  const clean = await page.evaluate(() => {
    const body = document.getElementById('list-body');
    const label = document.getElementById('list-label');
    const list = document.getElementById('list');
    return {
      bodyTransform: body.style.transform,
      bodyTransition: body.style.transition,
      bodyOpacity: body.style.opacity,
      labelOpacity: label.style.opacity,
      labelTransition: label.style.transition,
      duration: list.style.getPropertyValue('--swipe-duration'),
    };
  });
  expect(clean).toEqual({ bodyTransform: '', bodyTransition: '', bodyOpacity: '', labelOpacity: '', labelTransition: '', duration: '' });
});

test('rapid committed swipes flush the prior settle before starting the next swipe', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 3 }, (_, i) => ({
      id: `rapid-${i}`, startedAt: now - 30000 + i * 1000, endedAt: now - 15000 + i * 3000, completed: true,
      draft: `old task ${i + 1}`, totalTasks: 1, completedTasks: 1,
      expectedMinutes: (i + 1) * 5, actualSeconds: (i + 1) * 10 * 60,
      tasks: [{ text: `old task ${i + 1}`, minutes: (i + 1) * 5, done: true, actualSeconds: (i + 1) * 10 * 60, completedAt: now - 9000 + i }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const fire = async (type, x, pointerId) => page.evaluate(({ type, x, y, pointerId }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y, pointerId });

  // First commit settles slowly (zero release velocity); second commit finishes faster.
  const endX = startX + dx;
  await fire('pointerdown', startX, 61);
  await fire('pointermove', endX, 61);
  await page.waitForTimeout(160);
  await fire('pointerup', endX, 61);
  await page.waitForTimeout(40);
  await fire('pointerdown', startX, 62);
  await fire('pointermove', startX + dx * 0.35, 62);
  await expect(page.locator('.swipe-clone')).toHaveCount(1);
  await expect(page.locator('.swipe-label-clone')).toHaveCount(1);
  await expect(page.locator('.meta-clone')).toHaveCount(1);
  await page.waitForTimeout(5);
  await fire('pointermove', endX, 62);
  await page.waitForTimeout(2);
  await fire('pointerup', endX, 62);
  await page.waitForTimeout(650);

  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  await expect(page.locator('.swipe-label-clone')).toHaveCount(0);
  await expect(page.locator('.meta-clone, .meta-ghost')).toHaveCount(0);
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  await expect(page.locator('#list')).not.toHaveClass(/gesture-active/);
  await expect(page.locator('#input')).toHaveValue('old task 2');
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#count')).toHaveText(/planned 10m\s+actual 20m/);
  expect(await dotsState(page)).toMatchObject({ count: 4, active: 1, label: 'Past list, 2 of 4' });
});

test('browsing history preserves a running task timer', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [{
      id: 'past-for-timer', startedAt: now - 10000, endedAt: now - 5000, completed: true,
      draft: 'old task', totalTasks: 1, completedTasks: 1, expectedMinutes: 1, actualSeconds: 60,
      tasks: [{ text: 'old task', minutes: 1, done: true, actualSeconds: 60, completedAt: now - 5000 }],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('live task - 2m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(60000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await swipe(page, 1);
  await page.clock.fastForward(500);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await swipe(page, -1);
  await page.clock.fastForward(500);
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('live task');
  await expect(page.locator('#timer-label')).toHaveText('00:59');
});

test('starting during a swipe settle cannot start from the history target', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [{
      id: 'settle-ready', startedAt: now - 10000, endedAt: now - 5000, completed: true,
      draft: 'old A', totalTasks: 1, completedTasks: 1, expectedMinutes: 5, actualSeconds: 300,
      tasks: [{ text: 'old A', minutes: 5, done: true, actualSeconds: 300, completedAt: now - 5000 }],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('live draft - 5');
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const fire = async (type, x, pointerId) => page.evaluate(({ type, x, y, pointerId }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y, pointerId });
  await fire('pointerdown', startX, 71);
  await fire('pointermove', startX + dx, 71);
  await page.waitForTimeout(40);
  await fire('pointerup', startX + dx, 71);
  await page.waitForTimeout(30);
  await page.evaluate(() => document.getElementById('ready').click());
  await page.waitForTimeout(650);
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#input')).toHaveAttribute('readonly', '');
  await expect(page.locator('#input')).toHaveValue('old A');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1') || 'null'));
  expect(saved).not.toBeNull();
  await swipe(page, -1);
  await expect(page.locator('#input')).toHaveValue('live draft - 5');
});

test('undo restores the correct run when history changed while the undo toast was visible', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [{
      id: 'only-b', startedAt: now - 10000, endedAt: now - 5000, completed: true,
      draft: 'only B', totalTasks: 1, completedTasks: 1, expectedMinutes: 5, actualSeconds: 300,
      tasks: [{ text: 'only B', minutes: 5, done: true, actualSeconds: 300, completedAt: now - 5000 }],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await swipe(page, 1);
  await page.locator('#history-delete').click();
  await expect(page.locator('#history-undo')).toBeVisible();
  await page.evaluate(() => {
    const now = Date.now();
    const runs = JSON.parse(localStorage.getItem('nowdothis.history.v1') || '{"runs":[]}').runs;
    runs.push({
      id: 'new-c', startedAt: now - 4000, endedAt: now - 2000, completed: true,
      draft: 'new C - 7', totalTasks: 1, completedTasks: 1, expectedMinutes: 7, actualSeconds: 420,
      tasks: [{ text: 'new C', minutes: 7, done: true, actualSeconds: 420, completedAt: now - 2000 }],
    });
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
  });
  await page.locator('#history-undo').click();
  await page.waitForTimeout(400);
  await expect(page.locator('#input')).toHaveValue(/only B/);
  await expect(page.locator('#list-label')).toContainText('Past list');
  const runs = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs.map((r) => r.draft));
  expect(runs).toEqual(['only B', 'new C - 7']);
});

test('sharing from a past view shares the viewed past list without changing live drafts', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [{
      id: 'past-private', startedAt: now - 10000, endedAt: now - 5000, completed: true,
      draft: 'secret past task', totalTasks: 1, completedTasks: 1, expectedMinutes: 5, actualSeconds: 300,
      tasks: [{ text: 'secret past task', minutes: 5, done: true, actualSeconds: 300, completedAt: now - 5000 }],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('live share task - 5');
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue('secret past task');
  await openTray(page);
  await page.locator('#share').click();
  await expect(page.locator('#share-url')).toHaveValue(/^https:\/\/hnasar\.github\.io\/nowdothis\/#l=/);
  const url = await page.locator('#share-url').inputValue();
  const payload = url.split('#l=')[1];
  let json;
  if (payload.startsWith('r')) {
    json = JSON.parse(Buffer.from(payload.slice(1), 'base64url').toString('utf8'));
  } else {
    json = JSON.parse(inflateRawSync(Buffer.from(payload.slice(1), 'base64url')).toString('utf8'));
  }
  const texts = json.map((entry) => entry[0]);
  expect(texts).toEqual(['secret past task']);
  expect(texts).not.toContain('live share task');
  await page.keyboard.press('Escape');
  await expect(page.locator('#input')).toHaveValue('secret past task');
  await swipe(page, -1);
  await expect(page.locator('#input')).toHaveValue('live share task - 5');
});

test('past list times stay frozen to when the run was archived', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 20, 10, 47, 0));
  await page.evaluate(() => {
    const endedAt = new Date(2026, 11, 18, 11, 22, 0).getTime();
    const startedAt = endedAt - 60 * 60 * 1000;
    const runs = [{
      id: 'frozen-past', startedAt, endedAt, completed: false,
      draft: '8am: old plan - 1m\nold followup - 10m',
      totalTasks: 2, completedTasks: 0, expectedMinutes: 11, actualSeconds: 0,
      tasks: [
        { text: 'old plan', minutes: 1, start: 480, done: false, actualSeconds: null, completedAt: null },
        { text: 'old followup', minutes: 10, done: false, actualSeconds: null, completedAt: null },
      ],
    }];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue('8am: old plan - 1m\nold followup - 10m');
  const first = page.locator('.shadow-line').nth(0).locator('.shadow-time');
  await expect(first).toContainText('11:22');
  await expect(first).toContainText('11:23');
  await expect(first).not.toContainText('10:47');
  await expect(first).toHaveClass(/conflict/);
  const second = page.locator('.shadow-line').nth(1).locator('.shadow-time');
  await expect(second).toContainText('11:23');
  await expect(second).toContainText('11:33');
  await expect(page.locator('#now-separator')).toBeHidden();

  await page.clock.setFixedTime(new Date(2026, 11, 21, 9, 0, 0));
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(300);
  await expect(first).toContainText('11:22');
  await expect(first).not.toContainText('9:00');
});

test('pulling a header-only draft does not clear it or archive an empty run', async ({ page }) => {
  await page.locator('#input').fill('2pm');
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 81, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });
  await fire('pointerdown', startX);
  await fire('pointermove', startX - Math.round(box.width * 0.55));
  await fire('pointerup', startX - Math.round(box.width * 0.55));
  await page.waitForTimeout(350);
  await expect(page.locator('#input')).toHaveValue('2pm');
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.history.v1'))).toBeNull();
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
});

test('edge swipes snap back cleanly instead of sticking', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 2 }, (_, i) => ({
      id: `edge-${i}`, startedAt: now - 10000 + i, endedAt: now - 9000 + i, completed: true,
      draft: `old task ${i + 1}`, totalTasks: 1, completedTasks: 1, expectedMinutes: 1, actualSeconds: 60,
      tasks: [{ text: `old task ${i + 1}`, minutes: 1, done: true, actualSeconds: 60, completedAt: now - 9000 + i, resets: 0 }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await dotsState(page)).toMatchObject({ count: 3, active: 2, label: 'Current list, 3 of 3' });
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });

  // Edge swipe at empty live view (nothing newer than current).
  await fire('pointerdown', startX);
  await fire('pointermove', startX - 120);
  await fire('pointerup', startX - 120);
  await page.waitForTimeout(320);
  expect(await page.evaluate(() => document.getElementById('list-body').style.transform)).toBe('');
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  expect(await dotsState(page)).toMatchObject({ active: 2, label: 'Current list, 3 of 3' });

  // Go to oldest run, then swipe further back past it.
  await swipe(page, 1);
  await swipe(page, 1);
  await expect(page.locator('#list-label')).toContainText('Past list');
  expect(await dotsState(page)).toMatchObject({ active: 0, label: 'Past list, 1 of 3' });
  const cornerBefore = await page.locator('#corner-toggle').boundingBox();
  await fire('pointerdown', startX);
  await fire('pointermove', startX + 120);
  await fire('pointerup', startX + 120);
  await page.waitForTimeout(320);
  expect(await page.evaluate(() => document.getElementById('list-body').style.transform)).toBe('');
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  await expect(page.locator('#list-label')).toContainText('Past list');
  expect(await dotsState(page)).toMatchObject({ active: 0, label: 'Past list, 1 of 3' });
  const cornerAfter = await page.locator('#corner-toggle').boundingBox();
  expect(cornerAfter).toEqual(cornerBefore);
  expect(errors).toEqual([]);
});

test('a quick left flick never archives or creates a new list', async ({ page }) => {
  await page.locator('#input').fill('pending task - 5');
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 12, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });
  await fire('pointerdown', startX);
  await fire('pointermove', startX - dx);
  await expect(page.locator('#new-list-pull')).toHaveClass(/primed/);
  await fire('pointerup', startX - dx);
  await page.waitForTimeout(350);
  await expect(page.locator('#input')).toHaveValue('pending task - 5');
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.history.v1'))).toBeNull();
  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  await expect(page.locator('#new-list-pull')).not.toHaveClass(/primed|held|firing/);
  await expect(page.locator('#new-list-pull')).toHaveCSS('opacity', '0');
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
});

test('holding a primed left pull archives and starts a new list', async ({ page }) => {
  await page.locator('#input').fill('pending task - 5');
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
  await expect(page.locator('#new-list-hint')).toHaveClass(/visible/);
  await expect(page.locator('#new-list-hint')).toHaveCSS('visibility', 'visible');
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const metaLeft = (await page.locator('#editor-meta').boundingBox()).x;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 11, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });
  const bodyX = () => page.evaluate(() => {
    const m = document.getElementById('list-body').style.transform.match(/translate3d\((-?[\d.]+)px/);
    return m ? parseFloat(m[1]) : 0;
  });
  const pullState = () => page.evaluate(() => {
    const pull = document.getElementById('new-list-pull');
    const button = pull.querySelector('.new-list-pull-button');
    const matrix = new DOMMatrixReadOnly(getComputedStyle(button).transform);
    return {
      opacity: parseFloat(pull.style.opacity || '0'),
      primed: pull.classList.contains('primed'),
      buttonScale: matrix.a,
      clones: document.querySelectorAll('.swipe-clone').length,
      history: localStorage.getItem('nowdothis.history.v1'),
      input: document.getElementById('input').value,
    };
  });

  // Partial pull: increasing friction moves the list less than the finger and reveals the button.
  await fire('pointerdown', startX);
  await fire('pointermove', startX - 60);
  await expect.poll(async () => -(await bodyX())).toBeGreaterThan(20);
  const smallX = await bodyX();
  expect(-smallX).toBeLessThan(60);
  let state = await pullState();
  expect(state.opacity).toBeGreaterThan(0);
  expect(state.primed).toBe(false);
  expect(state.clones).toBe(0);
  expect(state.history).toBeNull();
  expect(state.input).toBe('pending task - 5');
  await expect(page.locator('#list')).toHaveClass(/gesture-active/);
  await expect.poll(() => page.locator('#new-list-hint').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);

  // Past the threshold: more friction, and the button becomes primed.
  await fire('pointermove', startX - 190);
  await expect.poll(async () => (await pullState()).primed).toBe(true);
  const primedX = await bodyX();
  expect(-primedX).toBeGreaterThan(-smallX);
  expect(-primedX - (-smallX)).toBeLessThan(190 - 60);
  expect(-primedX).toBeLessThan(190);
  await expect.poll(async () => (await pullState()).buttonScale).toBeGreaterThan(1);
  state = await pullState();
  expect(state.clones).toBe(0);
  expect(state.history).toBeNull();

  // Backing off below the threshold unprimes and returns the list without archiving.
  await fire('pointermove', startX - 60);
  await expect.poll(async () => (await pullState()).primed).toBe(false);
  expect(Math.abs((await bodyX()) - smallX)).toBeLessThan(1);
  state = await pullState();
  expect(state.clones).toBe(0);
  expect(state.history).toBeNull();
  expect(state.input).toBe('pending task - 5');

  // Releasing below the threshold snaps back to the live list.
  await fire('pointerup', startX - 60);
  await page.waitForTimeout(300);
  expect(await bodyX()).toBe(0);
  await expect(page.locator('#list-body')).not.toHaveClass(/swiping/);
  await expect(page.locator('#new-list-pull')).toHaveCSS('opacity', '0');
  expect(await page.evaluate(() => localStorage.getItem('nowdothis.history.v1'))).toBeNull();
  await expect(page.locator('#input')).toHaveValue('pending task - 5');
  await expect(page.locator('#list')).not.toHaveClass(/gesture-active/);
  await expect(page.locator('#new-list-hint')).toHaveClass(/visible/);

  // Releasing while primed fires the button animation and opens a new archived live list.
  await fire('pointerdown', startX);
  await fire('pointermove', startX - 190);
  await expect.poll(async () => (await pullState()).primed).toBe(true);
  expect(await page.locator('#new-list-pull .new-list-pull-button').evaluate((el) => getComputedStyle(el).transitionDuration)).toContain('0.16s');
  expect(await page.locator('#new-list-pull .new-list-pull-button').evaluate((el) => getComputedStyle(el, '::after').animationName)).toBe('none');
  await expect(page.locator('#new-list-pull')).toHaveClass(/held/);
  expect(await page.locator('#new-list-pull .new-list-pull-button').evaluate((el) => getComputedStyle(el, '::after').animationName)).toBe('new-list-pulse');
  await fire('pointerup', startX - 190);
  const firing = await page.evaluate(() => ({
    firing: document.getElementById('new-list-pull').classList.contains('firing'),
    clones: document.querySelectorAll('.swipe-clone').length,
    cloneTransition: document.querySelector('.swipe-clone').style.transition,
    buttonAnimation: getComputedStyle(document.querySelector('#new-list-pull .new-list-pull-button')).animationName,
  }));
  expect(firing.firing).toBe(true);
  expect(firing.clones).toBe(1);
  expect(firing.cloneTransition).toContain('transform');
  expect(firing.buttonAnimation).toBe('new-list-fire');
  await page.waitForTimeout(600);
  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  await expect(page.locator('#new-list-pull')).not.toHaveClass(/primed|firing/);
  await expect(page.locator('#new-list-pull')).toHaveCSS('opacity', '0');
  await expect(page.locator('#input')).toHaveValue('');
  await expect(page.locator('#list-label')).toHaveText('Now do this');
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 1, label: 'Current list, 2 of 2' });
  await expect(page.locator('#new-list-hint')).not.toHaveClass(/visible/);
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')));
  expect(history.runs).toHaveLength(1);
  expect(history.runs[0].draft).toBe('pending task - 5');
  expect(history.runs[0].completed).toBe(false);

  // Empty live list: swipe left is a no-op.
  await fire('pointerdown', startX);
  await fire('pointermove', startX - dx);
  await fire('pointerup', startX - dx);
  await page.waitForTimeout(350);
  await expect(page.locator('.swipe-clone')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1')).runs)).toHaveLength(1);
  expect(await page.evaluate(() => document.getElementById('list-body').style.transform)).toBe('');
  await expect(page.locator('#new-list-pull')).toHaveCSS('opacity', '0');
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 1, label: 'Current list, 2 of 2' });

  // Swipe right from the new live list reveals the archived list.
  await fire('pointerdown', startX);
  await fire('pointermove', startX + dx);
  await fire('pointerup', startX + dx);
  await page.waitForTimeout(500);
  await expect(page.locator('#list-label')).toContainText('Past list');
  await expect(page.locator('#input')).toHaveValue('pending task - 5');
  await expect(page.locator('#input')).toHaveAttribute('readonly', '');
  expect(await dotsState(page)).toMatchObject({ count: 2, active: 0, label: 'Past list, 1 of 2' });
});

test('stable bottom controls stay fully opaque while summary crossfades between past pages', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = [
      { id: 'meta-a', startedAt: now - 30000, endedAt: now - 20000, completed: true, draft: 'older task', totalTasks: 1, completedTasks: 1, expectedMinutes: 5, actualSeconds: 300, tasks: [{ text: 'older task', minutes: 5, done: true, actualSeconds: 300, completedAt: now - 20000, resets: 0 }] },
      { id: 'meta-b', startedAt: now - 10000, endedAt: now - 5000, completed: true, draft: 'newer task', totalTasks: 1, completedTasks: 1, expectedMinutes: 15, actualSeconds: 1200, tasks: [{ text: 'newer task', minutes: 15, done: true, actualSeconds: 1200, completedAt: now - 5000, resets: 0 }] },
    ];
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue('newer task');
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.3);
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });

  await fire('pointerdown', startX);
  await fire('pointermove', startX + dx);
  const mid = await page.evaluate(() => {
    const real = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).opacity);
    const cloneSel = (sel) => parseFloat(getComputedStyle(document.querySelector('.meta-clone ' + sel)).opacity);
    return {
      tools: real('#editor-meta [data-meta="tools"]'),
      reuse: real('#editor-meta [data-meta="reuse"]'),
      del: real('#editor-meta [data-meta="delete"]'),
      cloneTools: cloneSel('[data-meta="tools"]'),
      cloneReuse: cloneSel('[data-meta="reuse"]'),
      cloneDel: cloneSel('[data-meta="delete"]'),
      summary: parseFloat(document.getElementById('count').style.opacity),
      cloneSummary: cloneSel('.summary'),
    };
  });
  expect(mid.tools).toBe(1);
  expect(mid.reuse).toBe(1);
  expect(mid.del).toBe(1);
  expect(mid.cloneTools).toBe(0);
  expect(mid.cloneReuse).toBe(0);
  expect(mid.cloneDel).toBe(0);
  expect(mid.summary).toBeGreaterThan(0);
  expect(mid.summary).toBeLessThan(1);
  expect(mid.cloneSummary).toBeGreaterThan(0);
  expect(mid.cloneSummary).toBeLessThan(1);
  expect(mid.summary + mid.cloneSummary).toBeCloseTo(1, 2);
  await fire('pointercancel', startX + dx);
  await page.waitForTimeout(450);
  await expect(page.locator('#input')).toHaveValue('newer task');
  await expect(page.locator('#editor-meta [data-meta="tools"]')).toHaveCSS('opacity', '1');
});

test('dot visualizer windows many runs and animates with swipe progress', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 10 }, (_, i) => ({
      id: `run-${i}`,
      startedAt: now - 10000 + i,
      endedAt: now - 9000 + i,
      completed: true,
      draft: `old task ${i + 1}`,
      totalTasks: 1,
      completedTasks: 1,
      expectedMinutes: 1,
      actualSeconds: 60,
      tasks: [{ text: `old task ${i + 1}`, minutes: 1, done: true, actualSeconds: 60, completedAt: now - 9000 + i, resets: 0 }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#history-nav, #history-prev, #history-next, #history-jump')).toHaveCount(0);
  await expect(page.locator('#history-dots')).toBeVisible();
  const initial = await dotsState(page);
  expect(initial).toMatchObject({ count: 11, visible: 7, active: 10, track: -4, label: 'Current list, 11 of 11' });

  const placement = await page.evaluate(() => {
    const dots = document.getElementById('history-dots').getBoundingClientRect();
    const editor = document.getElementById('editor').getBoundingClientRect();
    const summary = document.querySelector('.summary').getBoundingClientRect();
    return {
      dotsCenterX: dots.left + dots.width / 2,
      editorCenterX: editor.left + editor.width / 2,
      dotsCenterY: dots.top + dots.height / 2,
      gapTop: dots.top + dots.height / 2 - editor.bottom,
      gapBottom: summary.top - (dots.top + dots.height / 2),
    };
  });
  expect(Math.abs(placement.dotsCenterX - placement.editorCenterX)).toBeLessThan(0.5);
  expect(placement.gapTop).toBeGreaterThan(0);
  expect(Math.abs(placement.gapTop - placement.gapBottom)).toBeLessThan(0.5);

  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const dx = Math.round(box.width * 0.55);
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 13, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });

  await fire('pointerdown', startX);
  await fire('pointermove', startX + Math.round(dx * 0.6));
  await expect.poll(async () => (await dotsState(page)).active).toBeLessThan(10);
  const dragging = await dotsState(page);
  expect(dragging.active).toBeGreaterThan(9);
  expect(dragging.animating).toBe(false);
  await fire('pointerup', startX + Math.round(dx * 0.6));
  expect((await dotsState(page)).animating).toBe(true);
  await page.waitForTimeout(500);
  expect(await dotsState(page)).toMatchObject({ count: 11, visible: 7, active: 9, track: -4, animating: false, label: 'Past list, 10 of 11' });

  await swipe(page, 1);
  await swipe(page, 1);
  await swipe(page, 1);
  const centered = await dotsState(page);
  expect(centered).toMatchObject({ count: 11, visible: 7, active: 6, track: -3, label: 'Past list, 7 of 11' });
  const pillPlacement = await page.evaluate(() => {
    const win = document.querySelector('.history-dots-window').getBoundingClientRect();
    const indicator = document.querySelector('.history-dots-indicator');
    const rect = indicator.getBoundingClientRect();
    return {
      windowCenter: win.left + win.width / 2,
      pillCenter: rect.left + rect.width / 2,
      width: rect.width,
      height: rect.height,
      borderRadius: getComputedStyle(indicator).borderRadius,
    };
  });
  expect(Math.abs(pillPlacement.windowCenter - pillPlacement.pillCenter)).toBeLessThan(0.5);
  expect(pillPlacement.width).toBe(pillPlacement.height);
  expect(pillPlacement.width).toBeLessThan(8);
  expect(pillPlacement.borderRadius).toBe('50%');

  await swipe(page, -1);
  expect(await dotsState(page)).toMatchObject({ active: 7, track: -4, label: 'Past list, 8 of 11' });
});

test('deleting a page drops it down then slides the next page in', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 4 }, (_, i) => ({
      id: `del-${i}`, startedAt: now - 10000 + i, endedAt: now - 9000 + i, completed: true,
      draft: `old task ${i + 1}`, totalTasks: 1, completedTasks: 1, expectedMinutes: 1, actualSeconds: 60,
      tasks: [{ text: `old task ${i + 1}`, minutes: 1, done: true, actualSeconds: 60, completedAt: now - 9000 + i, resets: 0 }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await swipe(page, 1);
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue('old task 3');
  const metaLeft = (await page.locator('#editor-meta').boundingBox()).x;
  await page.locator('#history-delete').click();
  await expect(page.locator('#list-body')).toHaveClass(/delete-drop/);
  await expect(page.locator('#list-body')).toHaveCSS('animation-name', 'page-delete-drop, page-delete-fade');
  await expect(page.locator('#list-body')).toHaveCSS('animation-duration', '0.36s, 0.36s');
  const deleteKeyframes = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === 'page-delete-fade') {
          return [...rule.cssRules].map((frame) => ({ key: frame.keyText, opacity: frame.style.opacity }));
        }
      }
    }
    return [];
  });
  expect(deleteKeyframes).toEqual([
    { key: '0%', opacity: '1' },
    { key: '45%', opacity: '0' },
    { key: '100%', opacity: '0' },
  ]);
  const dropKeyframes = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === 'page-delete-drop') {
          return [...rule.cssRules].map((frame) => ({ key: frame.keyText, transform: frame.style.transform }));
        }
      }
    }
    return [];
  });
  expect(dropKeyframes).toEqual([
    { key: '0%', transform: 'translate3d(0px, 0px, 0px)' },
    { key: '100%', transform: 'translate3d(0px, calc(100% + 60vh), 0px)' },
  ]);
  await expect(page.locator('#history-undo')).toBeHidden();
  await expect(page.locator('#input')).toHaveValue('old task 3');
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);
  await expect(page.locator('#list-body')).toHaveClass(/delete-in-left/, { timeout: 1500 });
  await expect(page.locator('#list-body')).toHaveCSS('animation-name', 'page-delete-in-left');
  await expect(page.locator('#history-undo')).toBeVisible();
  await expect(page.locator('#history-undo')).toHaveCSS('animation-name', 'history-undo-in');
  await expect(page.locator('#history-undo')).toHaveCSS('animation-duration', '0.2s');
  const undoKeyframes = await page.evaluate(() => {
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) {
        if (rule.type === CSSRule.KEYFRAMES_RULE && rule.name === 'history-undo-in') {
          return [...rule.cssRules].map((frame) => ({ key: frame.keyText, opacity: frame.style.opacity, transform: frame.style.transform }));
        }
      }
    }
    return [];
  });
  expect(undoKeyframes).toEqual([
    { key: '0%', opacity: '0', transform: 'translateY(0.35rem)' },
    { key: '100%', opacity: '1', transform: 'none' },
  ]);
  await expect(page.locator('#input')).toHaveValue('old task 2');
  await expect(page.locator('#editor-meta [data-meta="tools"]')).toHaveCSS('opacity', '1');
  await expect.poll(async () => (await dotsState(page)).count).toBe(4);
  expect(await dotsState(page)).toMatchObject({ active: 1, label: 'Past list, 2 of 4' });
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);
  await expect.poll(() => page.locator('#list-body').evaluate((el) => el.classList.contains('delete-in-left')), { timeout: 1000 }).toBe(false);
  await expect(page.locator('#list-body')).not.toHaveClass(/delete-drop|delete-in-left/);
  await page.waitForTimeout(400);
  const undoOrder = await page.evaluate(() => [...document.querySelectorAll('#editor-meta .meta-right > *')].filter((el) => !el.hidden).map((el) => el.id || el.dataset.meta || el.className));
  expect(undoOrder).toEqual(['history-undo', 'history-delete', 'history-reuse', 'tools']);
  const undoBox = await page.locator('#history-undo').boundingBox();
  const deleteBox = await page.locator('#history-delete').boundingBox();
  const reuseBox = await page.locator('#history-reuse').boundingBox();
  expect(undoBox).not.toBeNull();
  expect(deleteBox).not.toBeNull();
  expect(reuseBox).not.toBeNull();
  expect(undoBox.x + undoBox.width).toBeLessThanOrEqual(deleteBox.x + 0.5);
  expect(deleteBox.x + deleteBox.width).toBeLessThanOrEqual(reuseBox.x + 0.5);
  expect(Math.abs((undoBox.y + undoBox.height / 2) - (deleteBox.y + deleteBox.height / 2))).toBeLessThan(1);
  expect(Math.abs((undoBox.y + undoBox.height / 2) - (reuseBox.y + reuseBox.height / 2))).toBeLessThan(1);

  await page.locator('#history-undo').click();
  await expect(page.locator('#history-undo')).toBeHidden();
  await expect(page.locator('#list-body')).toHaveClass(/undo-in-right/);
  await expect(page.locator('#list-body')).toHaveCSS('animation-name', 'page-undo-in-right');
  await expect(page.locator('#list-body')).toHaveCSS('animation-duration', '0.23s');
  await expect(page.locator('.undo-ghost')).toHaveCount(1);
  await expect(page.locator('.undo-ghost')).toHaveClass(/out-left/);
  await expect(page.locator('.undo-ghost')).toHaveCSS('animation-duration', '0.23s');
  await expect(page.locator('#history-dots')).toHaveClass(/animating/);
  await expect(page.locator('#input')).toHaveValue('old task 3');
  await page.waitForTimeout(320);
  await expect(page.locator('.undo-ghost')).toHaveCount(0);
  await expect(page.locator('#list-body')).not.toHaveClass(/undo-in-right/);
  await expect(page.locator('#history-dots')).not.toHaveClass(/animating/);
  expect(await dotsState(page)).toMatchObject({ count: 5, active: 2, label: 'Past list, 3 of 5' });
});

test('little + hints at the new-list gesture only when the live list has text', async ({ page }) => {
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
  await expect(page.locator('#new-list-hint')).not.toHaveClass(/visible/);
  await expect(page.locator('#new-list-hint')).toHaveCSS('visibility', 'hidden');
  await page.locator('#input').fill('write something - 5');
  await expect(page.locator('#new-list-hint')).toHaveClass(/visible/);
  await expect(page.locator('#new-list-hint')).toHaveCSS('visibility', 'visible');
  await expect.poll(() => page.locator('#new-list-hint').evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  const placement = await page.evaluate(() => {
    const hint = document.getElementById('new-list-hint').getBoundingClientRect();
    const icon = document.querySelector('#new-list-hint svg').getBoundingClientRect();
    const indicator = document.querySelector('.history-dots-indicator').getBoundingClientRect();
    const editor = document.getElementById('editor').getBoundingClientRect();
    const summary = document.querySelector('.summary').getBoundingClientRect();
    return {
      iconGap: icon.left - indicator.right,
      hintRight: hint.right,
      editorRight: editor.right,
      centerY: hint.top + hint.height / 2,
      editorBottom: editor.bottom,
      summaryTop: summary.top,
    };
  });
  expect(placement.iconGap).toBeGreaterThan(0);
  expect(placement.iconGap).toBeLessThan(8);
  expect(placement.editorRight - placement.hintRight).toBeGreaterThan(40);
  expect(placement.centerY).toBeGreaterThan(placement.editorBottom);
  expect(placement.centerY).toBeLessThan(placement.summaryTop);

  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.getElementById('input') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 17, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });

  await fire('pointerdown', startX);
  await fire('pointermove', startX - 60);
  await expect.poll(() => page.locator('#new-list-hint').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await fire('pointerup', startX - 60);
  await expect(page.locator('#list')).not.toHaveClass(/gesture-active/);
  await expect(page.locator('#new-list-hint')).toHaveClass(/visible/);
  await page.locator('#input').fill('');
  await expect(page.locator('#new-list-hint')).not.toHaveClass(/visible/);
});

test('tap hold drag on the dot visualizer scrubs across many runs at once', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    const runs = Array.from({ length: 10 }, (_, i) => ({
      id: `scrub-${i}`,
      startedAt: now - 10000 + i,
      endedAt: now - 9000 + i,
      completed: true,
      draft: `old task ${i + 1}`,
      totalTasks: 1,
      completedTasks: 1,
      expectedMinutes: 1,
      actualSeconds: 60,
      tasks: [{ text: `old task ${i + 1}`, minutes: 1, done: true, actualSeconds: 60, completedAt: now - 9000 + i, resets: 0 }],
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
    localStorage.removeItem('nowdothis.v1');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const metaLeft = (await page.locator('#editor-meta').boundingBox()).x;
  const box = await page.locator('.history-dots-window').boundingBox();
  const y = box.y + box.height / 2;
  const startX = box.x + box.width / 2;
  const fire = async (type, x) => page.evaluate(({ type, x, y }) => {
    const target = type === 'pointerdown' ? document.querySelector('.history-dots-window') : window;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 31, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  }, { type, x, y });

  await fire('pointerdown', startX);
  await expect(page.locator('#history-dots')).toHaveClass(/scrubbing/);
  await expect(page.locator('#list')).toHaveClass(/gesture-active|scrubbing/);
  await fire('pointermove', startX - 40);
  await expect.poll(async () => (await dotsState(page)).active).toBe(5);
  await expect(page.locator('#input')).toHaveValue('old task 6');
  expect(await dotsState(page)).toMatchObject({ active: 5, label: 'Past list, 6 of 11' });
  await expect(page.locator('#list-body')).toHaveClass(/scrub-backward/);
  await expect(page.locator('.scrub-ghost')).toHaveCount(1);
  await expect(page.locator('.scrub-ghost')).toHaveClass(/out-right/);
  await expect(page.locator('.scrub-ghost')).toHaveCSS('animation-name', 'scrub-ghost-out-right');
  await expect(page.locator('#editor-meta [data-meta="tools"]')).toHaveCSS('opacity', '1');
  await expect(page.locator('#editor-meta [data-meta="reuse"]')).toHaveCSS('opacity', '1');
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);

  await fire('pointermove', startX - 20);
  await expect.poll(async () => (await dotsState(page)).active).toBe(7.5);
  await expect(page.locator('#input')).toHaveValue('old task 9');
  expect(await dotsState(page)).toMatchObject({ label: 'Past list, 9 of 11' });
  await expect(page.locator('#list-body')).toHaveClass(/scrub-forward/);
  await expect(page.locator('.scrub-ghost')).toHaveClass(/out-left/);
  await expect(page.locator('.scrub-ghost')).toHaveCSS('animation-name', 'scrub-ghost-out-left');
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);

  await fire('pointerup', startX - 20);
  await expect(page.locator('#history-dots')).toHaveClass(/animating/);
  await expect.poll(async () => (await dotsState(page)).active).toBe(8);
  await expect(page.locator('#history-dots')).not.toHaveClass(/scrubbing/);
  await expect(page.locator('#list')).not.toHaveClass(/scrubbing|gesture-active/);
  await expect(page.locator('#input')).toHaveValue('old task 9');
  await expect.poll(() => page.locator('#history-dots').evaluate((el) => el.classList.contains('animating')), { timeout: 800 }).toBe(false);
  await expect(page.locator('.scrub-ghost')).toHaveCount(0);
  expect((await page.locator('#editor-meta').boundingBox()).x).toBe(metaLeft);
});

test('history survives reload, and malformed history falls back safely', async ({ page }) => {
  await page.locator('#input').fill('persist - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.reload();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  await expect(page.locator('#history-dots')).toBeVisible();
  await swipe(page, 1);
  await expect(page.locator('#input')).toHaveValue(/\[x\] persist - 1/);

  await page.evaluate(() => {
    localStorage.removeItem('nowdothis.v1');
    localStorage.setItem('nowdothis.history.v1', '{not json');
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#history-dots')).toBeVisible();
  expect(await dotsState(page)).toMatchObject({ count: 1, active: 0, label: 'Current list, 1 of 1' });
});
