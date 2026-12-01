import AxeBuilder from '@axe-core/playwright';
import { test, expect, openTrip, TRIPS } from './helpers.mjs';

test.describe('planning a trip', () => {
  test('sample chip plans a drive with a score, timeline and map', async ({ page }) => {
    await page.goto('/');
    await page.locator('.samples .chip[data-sample="0"]').click();
    await expect(page.locator('#trip')).toBeVisible();
    await expect(page.locator('#tripFrom')).toHaveText('San Jose');
    await expect(page.locator('#tripTo')).toHaveText('San Francisco');
    await expect(page.locator('#scoreNum')).toHaveText(/^\d{1,3}$/);
    await expect(page.locator('#verdictTitle')).not.toHaveText('—');
    await expect(page.locator('#timeline button.stop-btn')).toHaveCount(4);
    await expect(page.locator('#optBars .bar').first()).toBeVisible();
    await expect(page).toHaveURL(/from=San\+Jose/);
  });

  test('place search suggests matches', async ({ page }) => {
    await page.goto('/');
    await page.fill('#fromInput', 'Moab');
    const first = page.locator('#fromList [role=option]').first();
    await expect(first).toContainText('Moab');
    await first.click();
    await expect(page.locator('#fromInput')).toHaveValue(/Moab/);
  });

  test('no road between two places shows a clear error', async ({ page }) => {
    await page.goto(TRIPS.noroute);
    await expect(page.locator('#errorCard')).toBeVisible();
    await expect(page.locator('#errorTitle')).toHaveText('No road between those two');
  });

  test('falls back to the backup router when OSRM is down', async ({ page, context }) => {
    await context.route(/router\.project-osrm\.org/, r => r.abort());
    await openTrip(page, TRIPS.sf);
    await expect(page.locator('#timeline button.stop-btn')).toHaveCount(4);
  });
});

test.describe('trip controls', () => {
  test('compares routes and switches between them', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    const cards = page.locator('.route-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveClass(/\bon\b/);
    await expect(page.locator('.route-card em', { hasText: 'Fastest' })).toHaveCount(1);
    await cards.nth(1).click();
    await expect(cards.nth(1)).toHaveClass(/\bon\b/);
    await expect(page).toHaveURL(/route=1/);
  });

  test('rest stops lengthen the drive and appear in the timeline', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    const before = await page.locator('#statTime').innerText();
    await page.locator('#breaksSeg [data-breaks="short"]').click();
    await expect(page.locator('#statTime')).not.toHaveText(before);
    await expect(page.locator('#statTime')).toContainText('incl. 2 breaks');
    await expect(page.locator('.stop-break:not(.stop-sun)')).toHaveCount(2);
    await expect(page).toHaveURL(/breaks=short/);
    // Units are untouched by the breaks control (regression).
    await expect(page.locator('.seg-btn[data-units="imperial"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('units toggle converts temperatures and distances', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    const f = Number((await page.locator('.stop-temp').first().innerText()).replace('°', ''));
    await page.locator('.seg-btn[data-units="metric"]').click();
    const c = Number((await page.locator('.stop-temp').first().innerText()).replace('°', ''));
    expect(Math.abs(c - (f - 32) * 5 / 9)).toBeLessThanOrEqual(1);
    await expect(page.locator('#statDist')).toContainText('kilometres');
  });

  test('choosing a departure hour re-plans instantly', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    const before = await page.locator('#statLeave').innerText();
    await page.locator('#optBars .bar').nth(10).click();
    await expect(page.locator('#statLeave')).not.toHaveText(before);
    await expect(page.locator('#optBars .bar').nth(10)).toHaveClass(/\bsel\b/);
  });

  test('a shared link restores the route and breaks', async ({ page }) => {
    await openTrip(page, `${TRIPS.tahoe}&route=1&breaks=long`);
    await expect(page.locator('.route-card').nth(1)).toHaveClass(/\bon\b/);
    await expect(page.locator('#breaksSeg [data-breaks="long"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('hero drawing redraws its skies for the planned trip', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    for (const zone of ['a', 'b', 'c']) {
      await expect(page.locator(`#sceneSvg .wx-v.on[data-zone="${zone}"]`).first()).toBeAttached();
      const kinds = await page.locator(`#sceneSvg .wx-v.on[data-zone="${zone}"]`).evaluateAll(gs => [...new Set(gs.map(g => g.dataset.kind))]);
      expect(kinds).toHaveLength(1);
    }
    await expect(page.locator('#sceneCap')).toContainText('San Jose → South Lake Tahoe');
    await expect(page.locator('#sceneSvg .tag text').first()).toHaveText(/^\d{1,2}:\d{2}\s?[AP]M · .+ · .+/);
  });

  test('trip poster renders and can be downloaded', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    await page.locator('#posterBtn').click();
    await expect(page.locator('#posterDialog')).toBeVisible();
    await expect.poll(() => page.locator('#posterImg').evaluate(img => img.naturalWidth)).toBe(1080);
    await expect(page.locator('#posterDownload')).toHaveAttribute('download', 'san-jose-to-san-francisco.png');
  });
});

test.describe('official alerts', () => {
  test.use({ alerts: { minLat: 38.6 } });
  test('alerts in force at your ETA lower the score and are called out', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    await expect(page.locator('.tip-nws')).toContainText('Winter Storm Warning');
    await expect(page.locator('.stop-flag', { hasText: 'winter storm warning' }).first()).toBeVisible();
    expect(Number(await page.locator('#scoreNum').innerText())).toBeLessThanOrEqual(40);
  });
});

test.describe('accessibility', () => {
  const audit = async page => {
    const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).exclude('#map').analyze();
    return res.violations.filter(v => ['serious', 'critical'].includes(v.impact))
      .map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).slice(0, 4).join(' | ')}`);
  };
  test('landing page has no serious violations', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => document.querySelectorAll('.reveal').forEach(e => e.classList.add('in')));
    await page.waitForTimeout(1200);
    expect(await audit(page)).toEqual([]);
  });
  test('case study has no serious violations', async ({ page }) => {
    await page.goto('/case-study.html');
    await page.waitForTimeout(800);
    expect(await audit(page)).toEqual([]);
  });
  test('results in dark mode have no serious violations', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openTrip(page, TRIPS.tahoe);
    await page.waitForTimeout(1200);
    expect(await audit(page)).toEqual([]);
  });
  test('results have no serious violations', async ({ page }) => {
    await openTrip(page, TRIPS.tahoe);
    await page.waitForTimeout(1200);
    expect(await audit(page)).toEqual([]);
  });
});

test.describe('map', () => {
  const pinGap = page => page.evaluate(() => {
    const pins = [...document.querySelectorAll('#map .end-pin')].map(p => p.getBoundingClientRect());
    if (pins.length < 2) return 0;
    const [a, b] = [pins[0], pins[pins.length - 1]];
    const box = document.querySelector('#map').getBoundingClientRect();
    // Distance between the A and B pins as a share of the map's shorter side.
    return Math.hypot(a.x - b.x, a.y - b.y) / Math.min(box.width, box.height);
  });

  test('zooms to the route (start east of destination: San Jose → San Francisco)', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    await expect(page.locator('#map .wx-pin')).toHaveCount(2);
    // On the old "whole world" view both pins sat on top of each other.
    await expect.poll(() => pinGap(page), { timeout: 10_000 }).toBeGreaterThan(0.4);
  });

  test('still frames the trip when the forecast fails', async ({ page, context }) => {
    await context.route(/api\.open-meteo\.com/, r => r.fulfill({ status: 500, body: 'down' }));
    await page.goto(TRIPS.sf);
    await expect(page.locator('#errorCard')).toBeVisible();
    await expect.poll(() => pinGap(page), { timeout: 10_000 }).toBeGreaterThan(0.4);
  });
});

test('an idle results page is not animating anything (keeps laptops cool)', async ({ page }) => {
  await openTrip(page, TRIPS.tahoe);
  await page.locator('#timeline').scrollIntoViewIfNeeded();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(2500); // route draw-in, score count-up and reveals finish
  const running = await page.evaluate(() => document.getAnimations()
    .filter(a => a.playState === 'running' && a.effect?.getComputedTiming?.().iterations === Infinity)
    .map(a => `${a.animationName} on ${a.effect.target?.getAttribute?.('class') || a.effect.target?.tagName}`));
  expect(running).toEqual([]);
});

test.describe('time zones', () => {
  test('a trip across zones shows local time at each end, labelled', async ({ page }) => {
    await openTrip(page, TRIPS.phoenix);
    await expect(page.locator('#statLeave')).toContainText('PST');
    await expect(page.locator('#statArrive')).toContainText('MST');
    await expect(page.locator('#tzNote')).toBeVisible();
    await expect(page.locator('#timeline .stop.is-end .stop-time')).toContainText('MST');
    // Arrival clock time = leave + drive + the 1 h zone change.
    const mins = t => { const m = t.match(/(\d+):(\d+)\s*(AM|PM)/); return (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]); };
    const leave = mins(await page.locator('#statLeave').innerText());
    const arrive = mins(await page.locator('#statArrive').innerText());
    const [h, m] = (await page.locator('#statTime').innerText()).match(/(\d+):(\d+)/).slice(1).map(Number);
    expect(((arrive - leave - (h * 60 + m)) % 1440 + 1440) % 1440).toBe(60);
  });

  test('a same-zone trip viewed from home needs no zone labels', async ({ page }) => {
    await openTrip(page, TRIPS.sf);
    await expect(page.locator('#tzNote')).toBeHidden();
    await expect(page.locator('#statLeave')).not.toContainText('PST');
  });

  test.describe('viewer in another zone', () => {
    test.use({ timezoneId: 'America/New_York' });
    test('a typed departure means that time at the starting point', async ({ page }) => {
      await page.goto('/');
      await page.locator('.samples .chip[data-sample="0"]').click();
      await expect(page.locator('#trip')).toBeVisible();
      await expect(page.locator('#statLeave')).toContainText('PST');
      // Type 8:00 AM tomorrow: that's 8 AM in San Jose, not in New York.
      await page.locator('.chip[data-quick="tom8"]').click();
      await page.locator('#submitBtn').click();
      await expect(page.locator('#statLeave')).toContainText('8:00 AM');
      await expect(page.locator('#statLeave')).toContainText('Tomorrow · PST');
    });
  });
});

test('"Why this score?" adds up to the score', async ({ page }) => {
  await openTrip(page, TRIPS.tahoe);
  const score = Number(await page.locator('#scoreNum').innerText());
  await expect(page.locator('#whySummary')).toHaveText(`Why ${score}?`);
  await page.locator('#why summary').click();
  const pts = await page.locator('#whyList b').allInnerTexts();
  expect(100 - pts.reduce((a, t) => a + Number(t.replace('−', '')), 0)).toBe(score);
});

test('re-planning the same trip reuses recent answers instead of asking again', async ({ page }) => {
  let forecasts = 0, routes = 0;
  page.on('request', r => { if (/api\.open-meteo\.com/.test(r.url())) forecasts++; if (/router\.project-osrm\.org/.test(r.url())) routes++; });
  await openTrip(page, TRIPS.sf);
  expect([forecasts, routes]).toEqual([1, 1]);
  await page.locator('#editBtn').click();
  await page.locator('#submitBtn').click();
  await expect(page.locator('#trip')).toBeVisible();
  await page.waitForTimeout(500);
  expect([forecasts, routes]).toEqual([1, 1]);
});
