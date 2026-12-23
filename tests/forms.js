// The contact and bug forms are the same on every public page, so their tests are too.
import { test, expect } from '@playwright/test';
import { openSite } from './site.js';

export function testForms(path, forms) {
  const FIELDS = {
    contact: { open: 'openContactForm', fill: { name: 'Vi', email: 'vi@example.com', message: 'Hello' }, sent: { type: 'contact', name: 'Vi', email: 'vi@example.com', message: 'Hello' } },
    bug: { open: 'openBugReport', fill: { title: 'Broken', email: 'vi@example.com', description: 'Steps' }, sent: { type: 'bug', title: 'Broken', email: 'vi@example.com', message: 'Steps' } },
  };
  for (const name of forms) {
    const { open, fill, sent } = FIELDS[name];
    const element = name === 'bug' ? '#bug-report-element' : '#contact-form-element';

    const submit = async (page, { portalDown = false, databaseDown = false, tooMany = '' }) => {
      const received = { portal: [], database: [] };
      const site = await openSite(page, path, {
        api(request, url) {
          if (url.pathname === '/api/feedback') {
            received.portal.push(request.postDataJSON());
            if (tooMany === 'portal') return { status: 429, json: { success: false } };
            return { status: portalDown ? 500 : 200, json: { success: !portalDown } };
          }
          if (url.pathname === '/rest/v1/messages') {
            received.database.push(request.postDataJSON());
            if (tooMany === 'database') return { status: 429, json: {} };
            return { status: databaseDown ? 500 : 201, body: '' };
          }
          return url.hostname.includes('jsdelivr') ? { contentType: 'text/javascript', body: 'window.supabase = { createClient: () => ({}) }' } : null;
        },
      });
      await page.evaluate((fn) => window[fn](), open);
      const form = page.locator(element);
      await expect(form).toContainText('12 months');
      for (const [field, value] of Object.entries(fill)) await form.locator(`[name="${field}"]`).fill(value);
      await form.locator('[type="submit"]').click();
      await expect.poll(() => site.alerts.length).toBe(1);
      return { ...received, alert: site.alerts[0], errors: site.errors };
    };

    test(`${path} ${name} form sends once`, async ({ page }) => {
      const result = await submit(page, {});
      expect(result.portal).toEqual([sent]);
      expect(result.database).toEqual([]);
      expect(result.alert).toContain('Thank you');
      expect(result.errors).toEqual([]);
    });

    test(`${path} ${name} form saves directly when the portal is down, and says when both fail`, async ({ page, context }) => {
      const saved = await submit(page, { portalDown: true });
      expect(saved.database).toEqual([sent]);
      expect(saved.alert).toContain('Thank you');
      const lost = await submit(await context.newPage(), { portalDown: true, databaseDown: true });
      expect(lost.alert).toContain('Failed');
    });

    test(`${path} ${name} form says when too many messages were sent`, async ({ page, context }) => {
      const refused = await submit(page, { tooMany: 'portal' });
      expect(refused.alert).toContain('try again in an hour');
      expect(refused.database).toEqual([]);
      const direct = await submit(await context.newPage(), { portalDown: true, tooMany: 'database' });
      expect(direct.alert).toContain('try again in an hour');
    });
  }
}

export function testPage(path) {
  test(`${path} loads cleanly, fits a phone and does not call Google`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const site = await openSite(page, path, {
      api: (request, url) => (url.hostname.includes('jsdelivr') ? { contentType: 'text/javascript', body: 'window.supabase = { createClient: () => ({}) }' } : null),
    });
    const fontsLoaded = await page.evaluate(async () => {
      const loaded = await Promise.all(["900 20px 'Inter Tight'", "italic 20px 'Instrument Serif'"].map((f) => document.fonts.load(f)));
      return loaded.every((faces) => faces.length > 0);
    });
    expect(fontsLoaded).toBe(true);
    await page.mouse.move(200, 400);
    await page.mouse.wheel(300, 0);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.scrollX), 'sideways scroll').toBe(0);
    expect(site.outside.filter((host) => /google|gstatic/.test(host))).toEqual([]);
    expect(site.errors).toEqual([]);
  });
}
