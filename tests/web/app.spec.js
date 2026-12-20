import { test, expect } from '@playwright/test';

async function installPausedClock(page, time) {
  await page.clock.install({ time: new Date(time.getTime() - 60000) });
  await page.reload();
  await page.clock.pauseAt(time);
}

async function expectColorVar(locator, cssVar) {
  const colors = await locator.evaluate((el, name) => {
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

test('editing while a task runs counts wall time toward remaining and bank', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('focus task - 2m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(30000);
  await expect(page.locator('#timer-label')).toHaveText('01:30');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.clock.fastForward(45000);
  expect(await page.locator('#input').inputValue()).toBe('focus task - 2m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-label')).toHaveText('00:45');
  await page.clock.fastForward(5000);
  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toBeVisible();
  await expect(page.locator('#split-flash')).toHaveClass(/ahead/);
  const split = (await page.locator('#split-flash').textContent()).trim();
  const [m, sec] = split.slice(1).split(':').map(Number);
  const splitSeconds = m * 60 + sec;
  expect(splitSeconds).toBeGreaterThanOrEqual(35);
  expect(splitSeconds).toBeLessThanOrEqual(45);
});

test('bank uses negative-ahead green, positive-behind red, and split flashes at completion', async ({ page }) => {
  const parsePace = (value) => {
    const trimmed = value.trim().split(/\s+/)[0];
    if (trimmed[0] === '±') return 0;
    const sign = trimmed[0] === '-' ? -1 : 1;
    const parts = trimmed.slice(1).split(':').map(Number);
    return sign * parts.reduce((acc, part) => acc * 60 + part, 0);
  };
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 1m\nsecond - 1m\nthird - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-delta')).toBeHidden();
  await expect(page.locator('#split-flash')).toBeHidden();
  await expect(page.locator('#timer-overtime')).toBeHidden();

  await page.clock.fastForward(10000);
  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toBeVisible();
  await expect(page.locator('#split-flash')).toHaveClass(/ahead/);
  const split1 = parsePace(await page.locator('#split-flash').textContent());
  expect(split1).toBeLessThan(0);
  expect(split1).toBeLessThanOrEqual(-45);
  await expectColorVar(page.locator('#split-flash'), '--pace-ahead');
  await expect(page.locator('#timer-delta')).toBeVisible();
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
  await expect(page.locator('#timer-delta')).toHaveClass(/pulse/);
  await expectColorVar(page.locator('#timer-delta'), '--pace-ahead');
  const bank1 = parsePace(await page.locator('#timer-delta').textContent());
  expect(bank1).toBeLessThan(0);
  expect(Math.abs(bank1 - split1)).toBeLessThanOrEqual(1);

  await page.clock.fastForward(70000);
  await expect(page.locator('#split-flash')).toBeHidden();
  await expect(page.locator('#timer-label')).toHaveText('00:00');
  await expect(page.locator('#timer-overtime')).toBeVisible();
  await expectColorVar(page.locator('#timer-overtime'), '--pace-behind');
  const overtimeText1 = (await page.locator('#timer-overtime').textContent()).trim();
  expect(overtimeText1).toBe('+00:10');
  // Still ahead overall, so bank stays negative/green while overtime is red.
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
  const bankOvertime = parsePace(await page.locator('#timer-delta').textContent());
  expect(bankOvertime).toBeLessThan(0);
  expect(bankOvertime).toBeGreaterThanOrEqual(-42);

  await page.clock.fastForward(60000);
  const overtimeText2 = (await page.locator('#timer-overtime').textContent()).trim();
  expect(overtimeText2).toBe('+01:10');
  const bankOvertime2 = parsePace(await page.locator('#timer-delta').textContent());
  expect(bankOvertime2).toBeGreaterThan(0);
  expect(bankOvertime2 - bankOvertime).toBeGreaterThanOrEqual(59);
  await expect(page.locator('#timer-delta')).toHaveClass(/behind/);
  await expectColorVar(page.locator('#timer-delta'), '--pace-behind');
  await expect(page.locator('#split-flash')).toBeHidden();

  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toHaveClass(/behind/);
  await expectColorVar(page.locator('#split-flash'), '--pace-behind');
  const split2 = parsePace(await page.locator('#split-flash').textContent());
  expect(split2).toBeGreaterThan(0);
  const bank2 = parsePace(await page.locator('#timer-delta').textContent());
  expect(bank2).toBeGreaterThan(0);
  expect(Math.abs(bank2 - split2)).toBeLessThanOrEqual(1);

  await expect(page.locator('#task-text')).toHaveText('third');
  await page.clock.fastForward(300);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-delta')).toBeVisible();
  const finalBank = parsePace(await page.locator('#finished-delta').textContent());
  expect(finalBank).toBeLessThan(0);
  await expect(page.locator('#finished-delta')).toContainText('ahead');
  await expect(page.locator('#finished-delta')).toHaveClass(/ahead/);
  await expectColorVar(page.locator('#finished-delta'), '--pace-ahead');
});

test('bank carries across back-to-back tasks and recovers only when starting after a planned gap', async ({ page }) => {
  const parsePace = (value) => {
    const trimmed = value.trim();
    if (trimmed[0] === '±') return 0;
    const sign = trimmed[0] === '-' ? -1 : 1;
    const parts = trimmed.slice(1).split(':').map(Number);
    return sign * parts.reduce((acc, part) => acc * 60 + part, 0);
  };
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2pm: exercise - 20m\n2:30pm: shower - 10m\n3pm: drive - 30m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('exercise');

  await page.clock.fastForward(25 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await expect(page.locator('#split-flash')).toBeHidden();
  await expect(page.locator('#timer-delta')).toHaveClass(/behind/);
  const afterExercise = parsePace(await page.locator('#timer-delta').textContent());
  expect(afterExercise).toBeGreaterThanOrEqual(295);
  expect(afterExercise).toBeLessThanOrEqual(305);

  // Waiting through the planned gap holds bank until the next task actually starts.
  await page.clock.fastForward(2 * 60 * 1000);
  expect(parsePace(await page.locator('#timer-delta').textContent())).toBe(afterExercise);
  await page.clock.fastForward(3 * 60 * 1000);
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('shower');
  await expect(page.locator('#timer-label')).toHaveText('10:00');
  await expect(page.locator('#timer-delta')).toHaveClass(/even/);
  expect(parsePace(await page.locator('#timer-delta').textContent())).toBe(0);

  await page.clock.fastForward(10 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await expect(page.locator('#timer-delta')).toHaveClass(/even/);
  expect(parsePace(await page.locator('#timer-delta').textContent())).toBe(0);
});

test('a late start after a planned gap recovers only the gap and carries the rest', async ({ page }) => {
  const parsePace = (value) => {
    const trimmed = value.trim();
    if (trimmed[0] === '±') return 0;
    const sign = trimmed[0] === '-' ? -1 : 1;
    const parts = trimmed.slice(1).split(':').map(Number);
    return sign * parts.reduce((acc, part) => acc * 60 + part, 0);
  };
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2pm: exercise - 20m\n2:30pm: shower - 10m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(35 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('shower');
  await expect(page.locator('#timer-delta')).toHaveClass(/behind/);
  const partial = parsePace(await page.locator('#timer-delta').textContent());
  expect(partial).toBeGreaterThanOrEqual(295);
  expect(partial).toBeLessThanOrEqual(305);
});

test('bank carries unchanged across a back-to-back task without a planned gap', async ({ page }) => {
  const parsePace = (value) => {
    const trimmed = value.trim();
    if (trimmed[0] === '±') return 0;
    const sign = trimmed[0] === '-' ? -1 : 1;
    const parts = trimmed.slice(1).split(':').map(Number);
    return sign * parts.reduce((acc, part) => acc * 60 + part, 0);
  };
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2pm: exercise - 20m\n2:20pm: shower - 10m\n2:30pm: drive - 10m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(25 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('shower');
  await expect(page.locator('#timer-delta')).toHaveClass(/behind/);
  const carried = parsePace(await page.locator('#timer-delta').textContent());
  expect(carried).toBeGreaterThanOrEqual(295);
  expect(carried).toBeLessThanOrEqual(305);
  await page.clock.fastForward(10 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#split-flash')).toHaveClass(/behind/);
  expect(parsePace(await page.locator('#split-flash').textContent())).toBe(carried);
  await expect(page.locator('#task-text')).toHaveText('drive');
});

test('timer holds remaining at zero with a red overtime counter', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('quick - 1s');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-overtime')).toBeHidden();
  await page.clock.fastForward(2200);
  await expect(page.locator('#timer-label')).toHaveText('00:00');
  await expect(page.locator('#timer-goal')).toHaveText('00:01');
  await expect(page.locator('#timer-overtime')).toBeVisible();
  await expect(page.locator('#timer-overtime')).toHaveText(/^\+00:0[12]$/);
  const colors = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--pace-behind)';
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { overtime: getComputedStyle(document.getElementById('timer-overtime')).color, expected };
  });
  expect(colors.overtime).toBe(colors.expected);
});

test('manually checked tasks use planned time as actual for totals, finished result, and history', async ({ page }) => {
  await page.locator('#input').fill('[x] manual task - 10m\n[x] second - 5m');
  await page.locator('#ready').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-stats')).toHaveText('expected 15m / actual 15m');
  await expect(page.locator('#finished-delta')).toContainText('±0:00 on pace');
  await expect(page.locator('#finished-delta')).toHaveClass(/even/);
  const run = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.history.v1') || '{"runs":[]}').runs.at(-1));
  expect(run.actualSeconds).toBe(15 * 60);
});

test('restart clears done timing data and hides the bank', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 1m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(30000);
  await page.locator('#done').click();
  await expect(page.locator('#task-text')).toHaveText('second');
  await expect(page.locator('#timer-delta')).toBeVisible();
  await expect(page.locator('#timer-delta')).toHaveClass(/ahead/);
  await page.clock.fastForward(300);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-restart').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-delta')).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')));
  expect(saved.tasks.every((t) => !t.done && t.actualSeconds === undefined && t.completedAt === undefined)).toBe(true);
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

test('editing mid-day leaves the draft untouched, projects from now-cursor, and shows a non-editable now separator', async ({ page }) => {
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
  const value = await input.inputValue();
  const lines = value.split('\n');
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatch(/^\[x\] first - 5 took /);
  expect(lines[1]).toBe('second - 10');
  expect(lines[2]).toBe('third - 15');
  expect(value).not.toContain('2:30');
  await expect(page.locator('.shadow-time')).toHaveCount(0);
  await expect(page.locator('#count')).toContainText('planned 25m');
  await expect(page.locator('#count')).toContainText('until 2:55 PM');
  const separator = page.locator('#now-separator');
  await expect(separator).toBeVisible();
  await expect(separator).toContainText('now');
  await expect(separator).toContainText('2:30');
  await expect(separator).toHaveCSS('pointer-events', 'none');
  await expect(separator).toHaveCSS('user-select', 'none');
  const layout = await page.evaluate(() => {
    const sep = document.getElementById('now-separator');
    const lines = [...document.querySelectorAll('.shadow-line')];
    const sepBox = sep.getBoundingClientRect();
    const pendingBox = lines[1].getBoundingClientRect();
    return {
      position: getComputedStyle(sep).position,
      separatorCenter: sepBox.top + sepBox.height / 2,
      pendingTop: pendingBox.top,
      lineHeights: lines.map((line) => line.getBoundingClientRect().height),
      lineHeight: parseFloat(getComputedStyle(lines[0]).lineHeight),
    };
  });
  expect(layout.position).toBe('absolute');
  expect(Math.abs(layout.separatorCenter - layout.pendingTop)).toBeLessThan(2);
  for (const height of layout.lineHeights) expect(Math.abs(height - layout.lineHeight)).toBeLessThan(0.5);

  // Entering edit again never mutates or accumulates time lines in the draft.
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect((await input.inputValue()).split('\n')).toHaveLength(3);

  await input.fill('[x] all done - 5m');
  await expect(page.locator('#now-separator')).toBeHidden();
});

test('now separator time right-aligns with scheduled task time labels', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 720 });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#list')).toHaveClass(/active/);
    await page.locator('#input').fill('[x] 2:00pm: first - 5 took 5m\n3:00pm: second - 10\n4:00pm: third - 15');
    await expect(page.locator('#now-separator')).toBeVisible();
    const alignment = await page.evaluate(() => {
      const label = document.getElementById('now-separator-label').getBoundingClientRect();
      const time = document.querySelector('.shadow-time').getBoundingClientRect();
      return { labelRight: label.right, timeRight: time.right };
    });
    expect(Math.abs(alignment.labelRight - alignment.timeRight)).toBeLessThan(0.5);
  }
});

test('running task projections use remaining time from now-cursor and flag pushed anchors red', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('exercise - 20m\n2:25pm: meeting - 30m\n2:50pm: call - 10m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(10 * 60 * 1000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const exerciseTime = page.locator('.shadow-line').nth(0).locator('.shadow-time');
  await expect(exerciseTime).toContainText('2:10');
  await expect(exerciseTime).toContainText('2:20');
  await expect(exerciseTime).not.toHaveClass(/conflict/);
  const meetingTime = page.locator('.shadow-line').nth(1).locator('.shadow-time');
  await expect(meetingTime).toContainText('2:25');
  await expect(meetingTime).toContainText('2:55');
  await expect(meetingTime).not.toHaveClass(/conflict/);
  const callTime = page.locator('.shadow-line').nth(2).locator('.shadow-time');
  await expect(callTime).toContainText('2:55');
  await expect(callTime).toContainText('3:05');
  await expect(callTime).toHaveClass(/conflict/);
  await expect(page.locator('#count')).toContainText('until 3:05 PM');
});

test('editing mid-day preserves user anchors and shows overdue and pushed schedule conflicts in red', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const original = '[x] 9am: Plan - 15 took 15m\n11am: Commute - 60\nLunch - 30\n4pm: Meeting - 30\nFollowup - 10';
  await page.locator('#input').fill(original);
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('Commute');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await page.locator('#input').inputValue()).toBe(original);

  const commuteTime = page.locator('.shadow-line').nth(1).locator('.shadow-time');
  await expect(commuteTime).toContainText('2:30');
  await expect(commuteTime).toContainText('3:30');
  await expect(commuteTime).toHaveClass(/conflict/);
  const colors = await page.evaluate(() => {
    const el = document.querySelector('.shadow-line:nth-child(2) .shadow-time');
    const probe = document.createElement('span');
    probe.style.color = 'var(--pace-behind)';
    document.body.appendChild(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { actual: getComputedStyle(el).color, expected };
  });
  expect(colors.actual).toBe(colors.expected);
  const meetingTime = page.locator('.shadow-line').nth(3).locator('.shadow-time');
  await expect(meetingTime).toContainText('4:00');
  await expect(meetingTime).not.toHaveClass(/conflict/);
  await expect(page.locator('.shadow-line').nth(4).locator('.shadow-time')).toContainText('4:30');
  await expect(page.locator('#count')).toContainText('until 4:40 PM');
});

test('editing mid-day leaves a future timed first task anchored and untouched', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const original = '[x] 9am: Plan - 15 took 15m\n4pm: Meeting - 30\nFollowup - 30';
  await page.locator('#input').fill(original);
  await page.locator('#ready').click();
  await expect(page.locator('#wait-edit')).toBeVisible();
  await page.locator('#wait-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await page.locator('#input').inputValue()).toBe(original);
  await expect(page.locator('.shadow-line').nth(1).locator('.shadow-time')).toContainText('4:00');
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('4:30');
  await expect(page.locator('.shadow-line').nth(1).locator('.shadow-time')).not.toHaveClass(/conflict/);
  await expect(page.locator('#count')).toContainText('until 5:00 PM');
});

test('user inline anchors take precedence over a previous bare time line without editing the draft', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const original = '2pm\n3pm: meeting - 30m\nfollowup - 10m';
  await page.locator('#input').fill(original);
  await expect(page.locator('#input')).toHaveValue(original);
  const meetingTime = page.locator('.shadow-line').nth(1).locator('.shadow-time');
  await expect(meetingTime).toContainText('3:00');
  await expect(meetingTime).toContainText('3:30');
  await expect(meetingTime).not.toHaveClass(/conflict/);
  await expect(page.locator('.shadow-line').nth(2).locator('.shadow-time')).toContainText('3:30');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await page.locator('#wait-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  expect(await page.locator('#input').inputValue()).toBe(original);
});

test('inline time parsing does not split clock-like or ratio-like task names', async ({ page }) => {
  await page.locator('#input').fill('12:00 standup - 15m\n2:30 meeting - 5m\n1:1 ratio - 5m');
  await expect(page.locator('#count')).toContainText('planned 25m');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')).tasks);
  expect(saved.map((t) => t.text)).toEqual(['12:00 standup', '2:30 meeting', '1:1 ratio']);
  expect(saved.every((t) => t.start == null)).toBe(true);
});

test('a bare time header attaches only to the immediately following task even when done', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 6, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2pm\n[x] task A - 5m took 5m\ntask B - 5m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('task B');
  await expect(page.locator('#timer-goal')).toHaveText('05:00');
  await expect(page.locator('#wait-actions')).toBeHidden();
});

test('done timed tasks do not roll pending untimed work to tomorrow or corrupt bank', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('[x] 1pm: old - 5m\nwork - 10m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('work');
  await expect(page.locator('#timer-delta')).toHaveClass(/even/);
  await expect(page.locator('#timer-delta')).toHaveText('±0:00');
  await page.clock.fastForward(10 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-delta')).toContainText('±0:00 on pace');
  await expect(page.locator('#finished-delta')).toHaveClass(/even/);
});

test('pending untimed work keeps overdue timed anchors on today', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 14, 30, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 15\n2pm: timed - 15m');
  await expect(page.locator('#count')).toContainText('until 3:00 PM');
  const lines = page.locator('.shadow-line');
  await expect(lines.nth(0).locator('.shadow-time')).toContainText('2:30');
  await expect(lines.nth(0).locator('.shadow-time')).toContainText('2:45');
  const timed = lines.nth(1).locator('.shadow-time');
  await expect(timed).toContainText('2:45');
  await expect(timed).toContainText('3:00');
  await expect(timed).toHaveClass(/conflict/);
});

test('anchors resolve consistently relative to now rather than a later moving cursor', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 19, 10, 0, 0));
  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('work - 4h\n1am: early - 10m\n5pm: later - 10m');
  const early = page.locator('.shadow-line').nth(1).locator('.shadow-time');
  await expect(early).toContainText('2:00');
  await expect(early).toContainText('2:10');
  await expect(early).toHaveClass(/conflict/);
  const later = page.locator('.shadow-line').nth(2).locator('.shadow-time');
  await expect(later).toContainText('5:00');
  await expect(later).toContainText('5:10');
  await expect(later).not.toHaveClass(/conflict/);
  await expect(page.locator('#count')).toContainText('until 5:10 PM');
});

test('on-time anchored running task is not a conflict after time passes, while a late start is', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2pm: meeting - 30m\n2:35pm: call - 10m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(5 * 60 * 1000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const meeting = page.locator('.shadow-line').nth(0).locator('.shadow-time');
  await expect(meeting).toContainText('2:05');
  await expect(meeting).toContainText('2:30');
  await expect(meeting).not.toHaveClass(/conflict/);

  await page.locator('#input').fill('1:55pm: late meeting - 30m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const late = page.locator('.shadow-line').nth(0).locator('.shadow-time');
  await expect(late).toHaveClass(/conflict/);
});

test('changing default duration mid-run keeps active and finished timing stable', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('untimed task');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-goal')).toHaveText('25:00');
  await page.clock.fastForward(60000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#corner-toggle').click();
  await page.locator('#settings-btn').click();
  await page.locator('#default-min').fill('50');
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-modal')).toBeHidden();
  await expect(page.locator('#count')).toContainText('planned 25m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#timer-goal')).toHaveText('25:00');
  await expect(page.locator('#timer-label')).toHaveText('24:00');
  await page.clock.fastForward(24 * 60 * 1000);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-stats')).toHaveText('expected 25m / actual 25m');
  await expect(page.locator('#finished-delta')).toContainText('±0:00 on pace');
});

test('editing a completed task preserves its wall-clock checkpoint and bank', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2:30pm: anchored - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await page.locator('#wait-now').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(30000);
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-delta')).toBeVisible();
  const before = await page.locator('#finished-delta').textContent();
  expect(before).toContain('ahead');
  await page.locator('#finished-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await expect(page.locator('#input')).toHaveValue(/took 30s/);
  await page.locator('#ready').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await expect(page.locator('#finished-delta')).toHaveText(before);
});

test('timer identity follows the running task across edits and resets on replacement or empty list', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 2m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(60000);
  await expect(page.locator('#timer-label')).toHaveText('01:00');
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('zero - 1m\nfirst - 2m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('first');
  await expect(page.locator('#timer-label')).toHaveText('01:00');

  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('replacement - 3m\nsecond - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('replacement');
  await expect(page.locator('#timer-goal')).toHaveText('03:00');
  await expect(page.locator('#timer-label')).toHaveText('03:00');

  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('');
  await page.locator('#ready').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  const cleared = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1') || 'null'));
  expect(cleared.timerStartedAt).toBeUndefined();
  await page.locator('#input').fill('fresh - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('fresh');
  await expect(page.locator('#timer-label')).toHaveText('01:00');
});

test('task alarm stays scheduled while editing a running task', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 12, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('timed task - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#timer-alarm').click();
  await expect(page.locator('#timer-alarm')).toHaveAttribute('aria-pressed', 'true');
  await page.clock.fastForward(10000);
  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.evaluate(() => {
    window.__alarmFires = 0;
    const el = document.getElementById('screen-flash');
    new MutationObserver(() => {
      if (el.classList.contains('fire')) window.__alarmFires += 1;
    }).observe(el, { attributes: true, attributeFilter: ['class'] });
  });
  await page.clock.fastForward(51000);
  expect(await page.evaluate(() => window.__alarmFires)).toBeGreaterThanOrEqual(1);
});

test('waiting time stays excluded when edit crosses the anchor or start now is undone', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2:05pm: future - 2m');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await page.clock.fastForward(60000);
  await page.locator('#wait-edit').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.clock.fastForward(5 * 60 * 1000);
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('future');
  await expect(page.locator('#timer-label')).toHaveText('01:00');

  await page.locator('#edit-focus').click();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('2:20pm: later - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await page.clock.fastForward(5 * 60 * 1000);
  await page.locator('#wait-alarm').click();
  await expect(page.locator('#wait-alarm')).toHaveAttribute('aria-checked', 'true');
  const fillBefore = await page.locator('#timer-fill').evaluate((el) => el.style.transform);
  expect(fillBefore).not.toBe('scaleX(0)');
  await page.locator('#wait-now').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.locator('#undo-toast').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await expect(page.locator('#wait-alarm')).toHaveAttribute('aria-checked', 'true');
  const fill = await page.locator('#timer-fill').evaluate((el) => el.style.transform);
  expect(parseFloat(fill.slice(7))).toBeCloseTo(parseFloat(fillBefore.slice(7)), 2);
});

test('split flash does not leak from a wait screen into the next task', async ({ page }) => {
  await installPausedClock(page, new Date(2026, 11, 19, 14, 0, 0));
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('first - 1m\n2:30pm: second - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await page.clock.fastForward(10000);
  await page.locator('#done').click();
  await expect(page.locator('#wait-actions')).toBeVisible();
  await page.locator('#wait-now').click();
  await expect(page.locator('#focus-actions')).toBeVisible();
  await expect(page.locator('#task-text')).toHaveText('second');
  await expect(page.locator('#split-flash')).toBeHidden();
});

test('undo targets the task just completed rather than pre-checked tasks', async ({ page }) => {
  await page.locator('#input').fill('first - 1m\n[x] already done - 2m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('first');
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-undo').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('first');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')));
  expect(saved.tasks[1].done).toBe(true);

  await page.reload();
  await expect(page.locator('#list')).toHaveClass(/active/);
  await page.locator('#input').fill('[x] old - 1m\nA - 1m');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('A');
  await page.locator('#done').click();
  await expect(page.locator('#finished')).toHaveClass(/active/);
  await page.locator('#finished-undo').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('A');
  expect((await page.evaluate(() => JSON.parse(localStorage.getItem('nowdothis.v1')))).tasks[0].done).toBe(true);
});

test('long focus titles prefer wrapping at punctuation over mid-word breaks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#input').fill('Ornaments/oatmeal - 1');
  await page.locator('#ready').click();
  await expect(page.locator('#focus')).toHaveClass(/active/);
  await expect(page.locator('#task-text')).toHaveText('Ornaments/oatmeal');
  const geometry = await page.locator('#task-text').evaluate((el) => {
    const task = el.closest('#task');
    const nodes = [...el.childNodes];
    const wbrIndex = nodes.findIndex((node) => node.nodeName === 'WBR');
    if (wbrIndex < 0) return null;
    const rectsFor = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map((rect) => ({ top: rect.top, width: rect.width }));
    };
    // Force a width that fits the prefix but not the whole title so the test
    // does not depend on platform font metrics.
    task.style.setProperty('white-space', 'nowrap');
    task.style.setProperty('width', 'max-content');
    task.style.setProperty('max-width', 'none');
    const beforeWidth = rectsFor(nodes[wbrIndex - 1])[0].width;
    task.style.removeProperty('white-space');
    task.style.setProperty('max-width', `${beforeWidth + 1}px`);
    const before = nodes.slice(0, wbrIndex).flatMap(rectsFor);
    const after = nodes.slice(wbrIndex + 1).flatMap(rectsFor);
    return { beforeTops: before.map((rect) => rect.top), afterTops: after.map((rect) => rect.top) };
  });
  expect(geometry).not.toBeNull();
  expect(new Set(geometry.beforeTops).size).toBe(1);
  expect(new Set(geometry.afterTops).size).toBe(1);
  expect(geometry.afterTops[0]).toBeGreaterThan(geometry.beforeTops[0]);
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
