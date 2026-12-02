import { test, expect, openTrip, scoreSettled, TRIPS, META } from './helpers.mjs';

test.describe('the answer comes first', () => {
  test('recommends a better time or route, and one tap applies it', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    await expect(page.locator('#verdictTitle')).toHaveText(/^(Leave|Go)\b/);
    await expect(page.locator('#bandPill')).toContainText('/100');
    const before = Number(await page.locator('#scoreNum').innerText());
    const btn = page.locator('#decisionBtn');
    if (await btn.isVisible()) {
      await btn.click();
      await scoreSettled(page);
      await expect.poll(async () => Number(await page.locator('#scoreNum').innerText())).toBeGreaterThanOrEqual(before + 8);
    } else {
      // Nothing clearly better: the call is to go as planned.
      await expect(page.locator('#verdictTitle')).toHaveText(/^(Good to go|Go,|Rough)/);
    }
  });

  test('the chart and the card suggest the same hour, and never a night start when day works', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    const label = await page.locator('#bestLabel').innerText();          // "Suggested: Tomorrow 8 AM · 96"
    const when = label.replace('Suggested: ', '').split(' · ')[0];
    await expect(page.locator('#decisionBtnLabel')).toHaveText(`Switch to ${when}`);
    await expect(page.locator('#optBars .bar.best')).toHaveCount(1);
    await expect(page.locator('#optBars .bar.best')).not.toHaveClass(/night/);
    // The readout names your plan until you point at another hour.
    await expect(page.locator('#optRead')).toContainText('your plan');
    await page.locator('#optBars .bar.best').hover();
    await expect(page.locator('#optRead')).toContainText('suggested');
  });

  test('the decision card sits above the stats', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    const call = await page.locator('#verdict').boundingBox();
    const stats = await page.locator('.stats').boundingBox();
    expect(call.y).toBeLessThan(stats.y);
    await expect(page.locator('.caveat')).toContainText('no live traffic');
  });

  test('confidence drops for drives far in the future', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    await expect(page.locator('#confPill')).toHaveAttribute('data-level', 'high');
    const fiveDays = Math.floor(META.now / 1000) + 5 * 86400;
    await openTrip(page, `${TRIPS.sf}&leave=${fiveDays}`);
    await expect(page.locator('#confPill')).toHaveAttribute('data-level', 'low');
    await expect(page.locator('#confPill')).toContainText('expect it to change');
  });
});

test.describe('saved drives', () => {
  test('save a drive, then see that its forecast changed on the next visit', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    const score = Number(await page.locator('#scoreNum').innerText());
    await page.locator('#saveBtn').click();
    await expect(page.locator('#saveBtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.saved-item')).toHaveCount(1);

    // Pretend it scored much worse when saved, and that the last check was long ago.
    await page.evaluate(() => {
      const list = JSON.parse(localStorage.getItem('wtt-saved'));
      list[0].score = 20; list[0].now = 20; list[0].checkedAt = 0;
      localStorage.setItem('wtt-saved', JSON.stringify(list));
    });
    await page.goto('/');
    await expect(page.locator('.saved-score')).toHaveText(`20 → ${score}`);
    await expect(page.locator('.saved-note')).toHaveText('Forecast improved');

    // Opening it plans the trip again.
    await page.locator('.saved-open').click();
    await expect(page.locator('#trip')).toBeVisible();
    await expect(page.locator('#tripTo')).toHaveText('San Francisco');
  });

  test('a calendar reminder links back to the drive', async ({ page }) => {
    const tomorrow = Math.floor(META.now / 1000) + 30 * 3600;
    await openTrip(page, `${TRIPS.sf}&leave=${tomorrow}`);
    await page.locator('#saveBtn').click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-remind]').click()]);
    expect(dl.suggestedFilename()).toBe('recheck-drive.ics');
    const text = (await (await dl.createReadStream()).toArray()).join('');
    expect(text).toContain('BEGIN:VEVENT');
    expect(text).toContain('San Jose → San Francisco');
    expect(text).toMatch(/URL:http.*from=San\+Jose/);
  });
});
