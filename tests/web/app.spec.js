import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.clear(); } catch {}
  });
  await page.goto('/');
  await expect(page.locator('#list')).toHaveClass(/active/);
});

test('autosaves list edits and preserves formatting through start/edit', async ({ page }) => {
  const raw = 'Read a book - 30\n\nMake some tea (5)';
  const input = page.locator('#input');
  await input.fill(raw);
  await expect(page.locator('#count')).toContainText('planned 35m');
  await expect(page.locator('#count')).toContainText('until');

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')));
  expect(saved.tasks.map((t) => t.text)).toEqual(['Read a book', 'Make some tea']);
  expect(saved.tasks.map((t) => t.minutes)).toEqual([30, 5]);
  expect(saved.draft).toBe(raw);

  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('Read a book');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#input')).toHaveValue(raw);
});

test('completes a task and undo restores it', async ({ page }) => {
  await page.locator('#input').fill('first task - 1\nsecond task - 1');
  await page.locator('#ready').click();
  await expect(page.locator('#task-text')).toHaveText('first task');

  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('second task');
  await expect(page.locator('#undo-toast')).toBeVisible();
  await page.locator('#undo-toast').click();
  await expect(page.locator('#task-text')).toHaveText('first task');
});

test('starting a partially completed list shows the undo toast', async ({ page }) => {
  await page.locator('#input').fill('first - 1\nsecond - 1');
  await page.locator('#ready').click();
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('second');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#undo-toast')).toBeHidden();
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('second');
  await expect(page.locator('#undo-toast')).toBeVisible();
  await page.locator('#undo-toast').click();
  await expect(page.locator('#task-text')).toHaveText('first');
});

test('Escape toggles between edit and focus', async ({ page }) => {
  await page.locator('#input').fill('one task');
  await page.locator('#input').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#input')).toBeFocused();
});

test('edit then start preserves remaining task time', async ({ page }) => {
  await page.locator('#input').fill('focus task - 5');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-goal')).toHaveText('05:00');
  expect(await page.locator('#timer-reset, #timer-resets').count()).toBe(0);
  await page.waitForTimeout(1200);
  const before = await page.locator('#timer-label').textContent();
  const toSeconds = (value) => {
    const [m, s] = value.trim().split(':').map(Number);
    return m * 60 + s;
  };
  expect(toSeconds(before)).toBeLessThan(5 * 60);
  expect(toSeconds(before)).toBeGreaterThan(4 * 60);

  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  const after = await page.locator('#timer-label').textContent();
  expect(toSeconds(after)).toBeLessThanOrEqual(toSeconds(before));
  expect(toSeconds(before) - toSeconds(after)).toBeLessThanOrEqual(2);
});

test('speedrun pace tracks cumulative delta, split flashes, and final result', async ({ page }) => {
  const parsePace = (value) => {
    const trimmed = value.trim();
    if (trimmed[0] === '±') return 0;
    const sign = trimmed[0] === '-' ? -1 : 1;
    const parts = trimmed.slice(1).split(':').map(Number);
    const seconds = parts.reduce((acc, part) => acc * 60 + part, 0);
    return sign * seconds;
  };
  const formatPace = (value) => {
    const rounded = Math.round(value);
    const abs = Math.abs(rounded);
    const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '±';
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const sec = abs % 60;
    const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
    return `${sign}${body}`;
  };
  const paceState = async (locator) => {
    const text = (await locator.textContent()).trim();
    const value = parsePace(text.split(/\s+/)[0]);
    return {
      text,
      value,
      cls: value > 0 ? 'ahead' : value < 0 ? 'behind' : 'even',
      word: value > 0 ? 'ahead' : value < 0 ? 'behind' : 'on pace',
    };
  };

  await page.locator('#input').fill('first - 5s\nsecond - 1s\nthird - 5s');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-delta')).toBeHidden();
  await expect(page.locator('#split-flash')).toBeHidden();

  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toBeVisible();
  await expect(page.locator('#split-flash')).toHaveClass(/ahead/);
  await expect(page.locator('#split-flash')).toHaveCSS('animation-name', 'split-flash');
  const split1 = await paceState(page.locator('#split-flash'));
  expect(split1.value).toBeGreaterThan(0);
  await expect(page.locator('#timer-delta')).toBeVisible();
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
  await expect(page.locator('#timer-delta')).toHaveClass(/pulse/);
  const cumulative1 = await paceState(page.locator('#timer-delta'));
  expect(cumulative1.value).toBe(split1.value);
  expect(cumulative1.text).toBe(formatPace(split1.value));

  await page.waitForTimeout(2200);
  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toHaveClass(/behind/);
  const split2 = await paceState(page.locator('#split-flash'));
  expect(split2.value).toBeLessThan(0);
  const cumulative2 = await paceState(page.locator('#timer-delta'));
  expect(cumulative2.value).toBe(split1.value + split2.value);
  expect(cumulative2.text).toBe(formatPace(cumulative2.value));
  expect(await page.locator('#timer-delta').evaluate((el, cls) => el.classList.contains(cls), cumulative2.cls)).toBe(true);

  await page.waitForTimeout(350);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  const finishedDelta = await paceState(page.locator('#finished-delta'));
  await expect(page.locator('#finished-delta')).toBeVisible();
  // Third task was completed immediately, so its split is positive and added to the cumulative result.
  expect(finishedDelta.value).toBeGreaterThan(0);
  expect(finishedDelta.value).toBeGreaterThan(cumulative2.value);
  expect(finishedDelta.text).toBe(`${formatPace(finishedDelta.value)} ${finishedDelta.word}`);
  await expect(page.locator('#finished-delta')).toHaveClass(new RegExp(finishedDelta.cls));
  await expect(page.locator('#timer-delta')).toBeHidden();
});

test('rapid resize events are debounced before refitting task text', async ({ page }) => {
  await page.locator('#input').fill('a very long task that needs to wrap across multiple lines on the focus screen for fitting');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  const before = await page.locator('#task').evaluate((el) => getComputedStyle(el).fontSize);
  await page.evaluate(() => {
    document.getElementById('task-slot').style.height = '3rem';
    for (let i = 0; i < 8; i += 1) window.dispatchEvent(new Event('resize'));
  });
  const during = await page.locator('#task').evaluate((el) => getComputedStyle(el).fontSize);
  expect(during).toBe(before);
  await page.waitForTimeout(300);
  const after = await page.locator('#task').evaluate((el) => getComputedStyle(el).fontSize);
  expect(parseFloat(after)).toBeLessThan(parseFloat(before));
});

test('wait screen hides next task behind peek and start now has undo', async ({ page }) => {
  const future = new Date(Date.now() + 5 * 60 * 1000);
  const h = future.getHours();
  const m = String(future.getMinutes()).padStart(2, '0');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const ap = h >= 12 ? 'pm' : 'am';
  await page.locator('#input').fill(`${h12}:${m}${ap}: hidden future task`);
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await expect(page.locator('#wait-next')).toBeHidden();
  await expect(page.locator('#wait-peek')).toBeVisible();

  await page.locator('#wait-peek').click();
  await expect(page.locator('#wait-next')).toBeVisible();
  await expect(page.locator('#wait-next')).toHaveText('hidden future task');
  await page.locator('#wait-next').click();
  await expect(page.locator('#wait-next')).toBeHidden();
  await expect(page.locator('#wait-peek')).toBeVisible();

  await page.locator('#wait-now').click();
  await expect(page.locator('#focus-actions')).toBeVisible();
  await expect(page.locator('#undo-toast')).toBeVisible();
  await page.locator('#undo-toast').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
});

test('overdue timed tasks are scheduled from now and match the summary end time', async ({ page }) => {
  const now = new Date();
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  const pastMinutes = Math.max(0, minutesNow - 30);
  const h24 = Math.floor(pastMinutes / 60);
  const mins = String(pastMinutes % 60).padStart(2, '0');
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ap = h24 >= 12 ? 'pm' : 'am';
  await page.locator('#input').fill(`first - 15\n${h12}:${mins}${ap}: timed - 15`);
  const count = await page.locator('#count').textContent();
  const end = (await page.locator('.shadow-end').last().textContent()).trim();
  expect(count).toContain('planned 30m');
  expect(count.split('until ')[1].trim()).toBe(end);
});

test('a past final timed task rolls to the next day and waits instead of starting now', async ({ page }) => {
  const now = new Date();
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  test.skip(minutesNow === 0, 'cannot construct an earlier time today at midnight');
  const pastMinutes = minutesNow - 1;
  const h24 = Math.floor(pastMinutes / 60);
  const mins = String(pastMinutes % 60).padStart(2, '0');
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ap = h24 >= 12 ? 'pm' : 'am';
  await page.locator('#input').fill(`${h12}:${mins}${ap}: timed - 1`);
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await expect(page.locator('#wait-next')).toBeHidden();
  await expect(page.locator('#wait-label')).toContainText('Relax until the next task');
});

test('scheduled intervals continue after a done timed task and never show seconds', async ({ page }) => {
  await page.locator('#input').fill('[x] 7:54am: Plan - 1s\nDress - 3m\n10:15am: prep - 15m');
  const lines = page.locator('.shadow-line');
  await expect(lines.nth(1).locator('.shadow-time')).toBeVisible();
  const intervals = await page.locator('.shadow-time').allTextContents();
  expect(intervals.length).toBeGreaterThanOrEqual(2);
  for (const interval of intervals) expect(interval).not.toMatch(/\d+:\d+:\d+/);
});

test('editing mid-day inserts the current time between completed and pending tasks', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 5\nsecond - 10\nthird - 15');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('second');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const input = page.locator('#input');
  const lines = (await input.inputValue()).split('\n');
  expect(lines[0]).toMatch(/^\[x\] first - 5 took /);
  expect(lines[1]).toBe('2:30pm');
  expect(lines[2]).toBe('second - 10');
  expect(lines[3]).toBe('third - 15');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('2:30');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('2:40');
  await expect(page.locator('.shadow-line').nth(3).locator('.shadow-time')).toContainText('2:40');
  await expect(page.locator('.shadow-line').nth(3).locator('.shadow-time')).toContainText('2:55');
  await expect(page.locator('#count')).toContainText('planned 25m');
  await expect(page.locator('#count')).toContainText('until 2:55 PM');

  // Entering edit again in the same minute must not duplicate the anchor line.
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const again = (await input.inputValue()).split('\n');
  expect(again.filter((line) => line === '2:30pm')).toHaveLength(1);
});

test('editing mid-day anchors overdue timed tasks to now instead of rolling to tomorrow', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('[x] 9am: Plan - 15 took 15m\n11am: Commute - 60\nLunch - 30\nMerge - 60');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-edit')).toBeVisible();
  await page.locator('#wait-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const lines = (await page.locator('#input').inputValue()).split('\n');
  expect(lines[0]).toMatch(/^\[x\] 9am/);
  expect(lines[1]).toBe('2:30pm');
  expect(lines[2]).toBe('11am: Commute - 60');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('2:30');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('3:30');
  await expect(page.locator('.shadow-line').nth(3).locator('.shadow-time')).toContainText('3:30');
  await expect(page.locator('.shadow-line').nth(3).locator('.shadow-time')).toContainText('4:00');
  await expect(page.locator('.shadow-line').nth(4).locator('.shadow-time')).toContainText('4:00');
  await expect(page.locator('.shadow-line').nth(4).locator('.shadow-time')).toContainText('5:00');
  await expect(page.locator('#count')).toContainText('planned 2h30m');
  await expect(page.locator('#count')).toContainText('until 5:00 PM');
});

test('editing mid-day leaves a future timed first task anchored and does not touch fresh untimed lists', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('[x] 9am: Plan - 15 took 15m\n4pm: Meeting - 30\nFollowup - 30');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-edit')).toBeVisible();
  await page.locator('#wait-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await page.locator('#input').inputValue()).toBe('[x] 9am: Plan - 15 took 15m\n4pm: Meeting - 30\nFollowup - 30');
  await expect(page.locator('.shadow-line').nth(1).locator('.shadow-time')).toContainText('4:00');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('4:30');
  await expect(page.locator('#count')).toContainText('until 5:00 PM');

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 5\nsecond - 5');
  const original = await page.locator('#input').inputValue();
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await page.locator('#input').inputValue()).toBe(original);
});

test('page itself cannot scroll or be dragged vertically', async ({ page }) => {
  await page.locator('#input').fill(Array.from({ length: 30 }, (_, i) => `task ${i + 1}`).join('\n'));
  const overflow = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).overflow,
    body: getComputedStyle(document.body).overflow,
    pageHeight: document.body.getBoundingClientRect().height,
    viewportHeight: window.innerHeight,
    bodyPosition: getComputedStyle(document.body).position,
  }));
  expect(overflow.html).toBe('hidden');
  expect(overflow.body).toBe('hidden');
  expect(overflow.bodyPosition).toBe('fixed');
  expect(overflow.pageHeight).toBeLessThanOrEqual(overflow.viewportHeight + 1);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('keyboard-shrunk mobile viewport keeps finished-list controls visible and tappable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const vv = new EventTarget();
    Object.assign(vv, { width: 390, height: 500, offsetTop: 0, offsetLeft: 0, scale: 1, pageTop: 0, pageLeft: 0 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    const now = Date.now();
    const task = { text: 'finished task', minutes: 1, done: true, actualSeconds: 60, completedAt: now, resets: 0 };
    localStorage.setItem('nowdothis.v1', JSON.stringify({
      tasks: [task], index: 1, draft: '[x] finished task - 1 took 1m', runId: 'r1', runStartedAt: now - 5000, runArchived: true,
    }));
    localStorage.setItem('nowdothis.history.v1', JSON.stringify({
      version: 1,
      runs: [{ id: 'r1', startedAt: now - 5000, endedAt: now - 1000, completed: true, draft: '[x] finished task - 1 took 1m', totalTasks: 1, completedTasks: 1, expectedMinutes: 1, actualSeconds: 60, tasks: [task] }],
    }));
  });
  await page.reload();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').click();
  await expect(page.locator('html')).toHaveClass(/keyboard-open/);
  const metrics = await page.evaluate(() => {
    const box = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const ready = box('#ready');
    const hit = document.elementFromPoint((ready.left + ready.right) / 2, (ready.top + ready.bottom) / 2);
    return {
      body: box('body'),
      editor: box('#editor'),
      meta: box('#editor-meta'),
      ready,
      hitReady: hit ? hit.id : null,
    };
  });
  expect(metrics.body.top).toBe(0);
  expect(metrics.body.bottom).toBe(500);
  expect(metrics.editor.top).toBeGreaterThanOrEqual(0);
  expect(metrics.editor.bottom - metrics.editor.top).toBeGreaterThan(250);
  expect(metrics.meta.bottom).toBeLessThanOrEqual(500);
  expect(metrics.ready.bottom).toBeLessThanOrEqual(500);
  expect(metrics.hitReady).toBe('ready');
  await expect(page.locator('.corner')).toHaveCSS('visibility', 'hidden');
  await expect(page.locator('.corner')).toHaveCSS('pointer-events', 'none');
  await page.locator('#ready').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
});

test('Booting a past-goal task does not replay the screen-flash alarm', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('nowdothis.v1', JSON.stringify({
      tasks: [{ text: 'past task', minutes: 1 }],
      index: 0,
      timerStartedAt: Date.now() - 120000,
    }));
    localStorage.setItem('nowdothis.alarm', '1');
  });
  await page.reload();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('past task');
  await expect(page.locator('#screen-flash')).not.toHaveClass(/fire/);
});

test('long editor content uses a native scroll container', async ({ page }) => {
  const tasks = Array.from({ length: 40 }, (_, i) => `task number ${i + 1}`).join('\n');
  await page.locator('#input').fill(tasks);
  const metrics = await page.evaluate(() => {
    const editor = document.getElementById('editor');
    const input = document.getElementById('input');
    const shadows = document.getElementById('shadows-inner');
    editor.scrollTop = 160;
    return {
      overflowing: editor.scrollHeight > editor.clientHeight,
      editorScrollTop: editor.scrollTop,
      inputScrollTop: input.scrollTop,
      transform: getComputedStyle(shadows).transform,
    };
  });
  expect(metrics.overflowing).toBe(true);
  expect(metrics.editorScrollTop).toBeGreaterThan(0);
  expect(metrics.inputScrollTop).toBe(0);
  expect(metrics.transform).toBe('none');
});

test('help has privacy note and repo link', async ({ page }) => {
  await page.locator('.tool summary').click();
  const note = page.locator('.tool-note');
  await expect(note).toContainText('privately stored on your device');
  await expect(note.locator('a')).toHaveAttribute('href', 'https://github.com/Hnasar/nowdothis');
});

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('time labels stay inside the editor', async ({ page }) => {
    await page.locator('#input').fill('2pm\nMerge pherrit - 15\nPrep goals - 15');
    const label = page.locator('.shadow-time').first();
    await expect(label).toHaveText(/\d{1,2}:\d{2}-\d{1,2}:\d{2} (AM|PM)/);
    const fits = await page.evaluate(() => {
      const editor = document.getElementById('editor').getBoundingClientRect();
      return [...document.querySelectorAll('.shadow-time')].every((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left >= editor.left && rect.right <= editor.right - 1;
      });
    });
    expect(fits).toBe(true);
  });

  test('switching to edit does not focus the keyboard on mobile', async ({ page }) => {
    await page.locator('#input').fill('one task');
    await page.locator('#ready').click();
    await expect(page.locator('#focus')).toHaveClass(/active/);
    await page.locator('#edit-focus').click();
    await expect(page.locator('#list')).toHaveClass(/active/);
    await expect(page.locator('#input')).not.toBeFocused();
  });

  test('wrapped lines get continuation arrows without shifting text', async ({ page }) => {
    const line = 'write a very long task that definitely wraps across several lines on a narrow screen';
    await page.locator('#input').fill(`${line}\nnext task`);
    await expect(page.locator('.wrap-mark')).not.toHaveCount(0);
    const lefts = await page.evaluate(() => {
      const text = document.querySelector('.shadow-line .shadow-text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const byLine = new Map();
      for (const rect of range.getClientRects()) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        const top = Math.round(rect.top);
        const left = Math.round(rect.left);
        if (!byLine.has(top) || left < byLine.get(top)) byLine.set(top, left);
      }
      return [...byLine.values()];
    });
    expect(lefts.length).toBeGreaterThan(1);
    expect(new Set(lefts).size).toBe(1);
  });
});
