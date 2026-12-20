import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#list')).toHaveClass(/active/);
});

async function swipeToPast(page) {
  const box = await page.locator('#list-body').boundingBox();
  const y = box.y + 40;
  const startX = box.x + box.width / 2;
  const endX = startX + Math.round(box.width * 0.55);
  await page.evaluate(({ y, startX, endX }) => {
    const fire = (type, x) => {
      const target = type === 'pointerdown' ? document.getElementById('input') : window;
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 61, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
      }));
    };
    fire('pointerdown', startX);
    fire('pointermove', endX);
    fire('pointerup', endX);
  }, { y, startX, endX });
  await page.waitForTimeout(520);
}

test('text above and below the editor are equally spaced, share typography, and center the dot visualizer', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({
      version: 1,
      runs: [{
        id: 'seed', startedAt: now - 1000, endedAt: now, completed: true, draft: 'old', totalTasks: 1,
        completedTasks: 1, expectedMinutes: 1, actualSeconds: 60,
        tasks: [{ text: 'old', minutes: 1, done: true, actualSeconds: 60, completedAt: now, resets: 0 }],
      }],
    }));
  });
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    await page.locator('#input').fill('one task - 10\ntwo task - 20');
    const metrics = await page.evaluate(() => {
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      const style = (selector) => {
        const s = getComputedStyle(document.querySelector(selector));
        return {
          fontSize: s.fontSize,
          lineHeight: s.lineHeight,
          letterSpacing: s.letterSpacing,
          textTransform: s.textTransform,
        };
      };
      return {
        label: box('.list-head .label'),
        editor: box('#editor'),
        dots: box('#history-dots'),
        summary: box('.summary'),
        labelStyle: style('.list-head .label'),
        summaryStyle: style('.summary'),
      };
    });
    const labelColor = await page.locator('#list-label').evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--fg)';
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return { actual: getComputedStyle(el).color, expected };
    });
    expect(labelColor.actual).toBe(labelColor.expected);
    const above = metrics.editor.top - metrics.label.bottom;
    const below = metrics.summary.top - metrics.editor.bottom;
    expect(Math.abs(above - below)).toBeLessThan(0.5);
    const dotsCenterY = metrics.dots.top + metrics.dots.height / 2;
    const dotsCenterX = metrics.dots.left + metrics.dots.width / 2;
    const editorCenterX = metrics.editor.left + metrics.editor.width / 2;
    expect(Math.abs((dotsCenterY - metrics.editor.bottom) - (metrics.summary.top - dotsCenterY))).toBeLessThan(0.5);
    expect(Math.abs(dotsCenterX - editorCenterX)).toBeLessThan(0.5);
    expect(metrics.labelStyle).toEqual(metrics.summaryStyle);
  }
});

test('main and side action button heights match across all screens', async ({ page }) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#list')).toHaveClass(/active/);

    await page.locator('#input').fill('task - 1');
    const mainHeight = await page.locator('#ready').evaluate((el) => el.getBoundingClientRect().height);

    const buttonStyle = (selector) => page.locator(selector).evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        height: el.getBoundingClientRect().height,
        fontSize: s.fontSize,
        fontWeight: s.fontWeight,
        paddingTop: s.paddingTop,
        paddingBottom: s.paddingBottom,
        lineHeight: s.lineHeight,
        borderWidth: s.borderWidth,
      };
    });
    const startStyle = await buttonStyle('#ready');

    const centerY = (selector) => page.locator(selector).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    const startCenter = await centerY('#ready');
    await page.locator('#ready').click();
    await expect(page.locator('#focus')).toHaveClass(/active/);
    const doneHeight = await page.locator('#done').evaluate((el) => el.getBoundingClientRect().height);
    const sideHeight = await page.locator('#edit-focus').evaluate((el) => el.getBoundingClientRect().height);
    const doneCenter = await centerY('#done');
    expect(doneHeight).toBe(mainHeight);
    expect(await buttonStyle('#done')).toEqual(startStyle);
    expect(Math.abs(doneCenter - startCenter)).toBeLessThan(0.5);

    await page.locator('#done').click();
    await expect(page.locator('#finished')).toHaveClass(/active/);
    const finishedMain = await page.locator('#finished-edit').evaluate((el) => el.getBoundingClientRect().height);
    const finishedUndo = await page.locator('#finished-undo').evaluate((el) => el.getBoundingClientRect().height);
    const finishedRestart = await page.locator('#finished-restart').evaluate((el) => el.getBoundingClientRect().height);
    expect(finishedMain).toBe(mainHeight);
    expect(finishedUndo).toBe(sideHeight);
    expect(finishedRestart).toBe(sideHeight);

    expect(Math.abs(await centerY('#finished-edit') - doneCenter)).toBeLessThan(0.5);
    await page.locator('#finished-edit').click();
    const clearHeight = await page.locator('#clear').evaluate((el) => el.getBoundingClientRect().height);
    expect(clearHeight).toBe(sideHeight);
    expect(Math.abs(await centerY('#ready') - doneCenter)).toBeLessThan(0.5);

    const now = new Date();
    const future = new Date(now.getTime() + 5 * 60 * 1000);
    const h24 = future.getHours();
    const mins = String(future.getMinutes()).padStart(2, '0');
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const ap = h24 >= 12 ? 'pm' : 'am';
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator('#input').fill(`${h12}:${mins}${ap}: future - 1`);
    await page.locator('#ready').click();
    await expect(page.locator('#wait-actions')).toBeVisible();
    await page.waitForTimeout(400);
    const waitMain = await page.locator('#wait-now').evaluate((el) => el.getBoundingClientRect().height);
    const waitSide = await page.locator('#wait-edit').evaluate((el) => el.getBoundingClientRect().height);
    const peek = await page.locator('#wait-peek').evaluate((el) => el.getBoundingClientRect().height);
    expect(waitMain).toBe(mainHeight);
    expect(waitSide).toBe(sideHeight);
    expect(peek).toBe(sideHeight);
    expect(Math.abs(await centerY('#wait-now') - doneCenter)).toBeLessThan(0.5);
  }
});

test('edit-window icon buttons match the corner toggle and small side buttons', async ({ page }) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    await page.evaluate(() => {
      const now = Date.now();
      const runs = [0, 1].map((i) => ({
        id: `icon-size-${i}`,
        startedAt: now - 10000 + i,
        endedAt: now - 5000 + i,
        completed: true,
        draft: `past task ${i + 1}`,
        totalTasks: 1,
        completedTasks: 1,
        expectedMinutes: 1,
        actualSeconds: 60,
        tasks: [{ text: `past task ${i + 1}`, minutes: 1, done: true, actualSeconds: 60, completedAt: now - 5000 + i }],
      }));
      localStorage.setItem('nowdothis.history.v1', JSON.stringify({ version: 1, runs }));
      localStorage.removeItem('nowdothis.v1');
    });
    await page.reload();
    await expect(page.locator('#list')).toHaveClass(/active/);
    await swipeToPast(page);
    await expect(page.locator('#history-delete')).toBeVisible();
    await page.locator('#history-delete').click();
    await expect(page.locator('#history-undo')).toBeVisible();
    await page.waitForTimeout(240);
    const boxes = await page.evaluate(() => {
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { width: r.width, height: r.height, centerY: r.top + r.height / 2 };
      };
      return {
        corner: box('#corner-toggle'),
        tool: box('.tool summary'),
        undo: box('#history-undo'),
        del: box('#history-delete'),
        reuse: box('#history-reuse'),
      };
    });
    for (const key of ['tool', 'del', 'reuse']) {
      expect(Math.abs(boxes[key].width - boxes.corner.width)).toBeLessThan(0.5);
      expect(Math.abs(boxes[key].height - boxes.corner.height)).toBeLessThan(0.5);
      expect(Math.abs(boxes[key].height - boxes.undo.height)).toBeLessThan(0.5);
    }
    for (const key of ['tool', 'undo', 'del', 'reuse']) {
      expect(Math.abs(boxes[key].centerY - boxes.del.centerY)).toBeLessThan(0.5);
    }
  }
});

test('wait countdown and peek fit inside the task slot in short landscape viewports', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const future = new Date(Date.now() + 5 * 60 * 1000);
  const h24 = future.getHours();
  const mins = String(future.getMinutes()).padStart(2, '0');
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ap = h24 >= 12 ? 'pm' : 'am';
  await page.locator('#input').fill(`${h12}:${mins}${ap}: future task - 1`);
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  const boxes = await page.evaluate(() => {
    const box = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    return {
      slot: box('.task-slot'),
      countdown: box('#wait-countdown'),
      peek: box('#wait-peek'),
    };
  });
  expect(boxes.countdown.left).toBeGreaterThanOrEqual(boxes.slot.left - 1);
  expect(boxes.countdown.right).toBeLessThanOrEqual(boxes.slot.right + 1);
  expect(boxes.peek.bottom).toBeLessThanOrEqual(boxes.slot.bottom + 1);
  expect(boxes.peek.top).toBeGreaterThanOrEqual(boxes.slot.top - 1);
});
