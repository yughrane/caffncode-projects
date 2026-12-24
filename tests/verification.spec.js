// Runs the real verification worker on this computer, with a stand-in for the register.
// The register's own rules are tested in caffncode-admin.
import { test, expect } from '@playwright/test';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';
import { readFileSync } from 'node:fs';

const REGISTER = {
  'shop.test': { name: 'Shop <b>', work: 'Design', status: 'live', live_since: '2026-12-01', hosts: ['shop.myshopify.com'] },
  'soon.test': { name: 'Soon', work: 'Design', status: 'preview', hosts: ['soon.vercel.app'] },
  'old.test': { name: 'Old', work: 'Design', status: 'retired', hosts: [] },
};

let worker;
let asked;
let down;
test.describe.configure({ mode: 'default' });
test.beforeEach(() => {
  asked = [];
  down = false;
  worker = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: readFileSync(new URL('../verification/worker.js', import.meta.url), 'utf8'),
    compatibilityDate: '2026-01-01',
    bindings: { SUPABASE_URL: 'https://supabase.test', SUPABASE_KEY: 'key' },
    ratelimits: { LIMIT: { namespace_id: '1', simple: { limit: 30, period: 60 } } },
    async outboundService(request) {
      const { p_domain, p_from } = await request.json();
      asked.push([p_domain, p_from]);
      if (down) return new Response('', { status: 500 });
      const row = REGISTER[p_domain];
      if (!row) return Response.json(null);
      const { hosts, ...shown } = row;
      return Response.json({ domain: p_domain, ...shown, own_site: p_from === p_domain || hosts.includes(p_from) });
    },
  }));
});
test.afterEach(() => worker.dispose());

async function check(site, from, headers = {}) {
  const res = await worker.dispatchFetch(`https://verification.test/${site === undefined ? '' : `?site=${encodeURIComponent(site)}`}`, {
    headers: { ...headers, ...(from && { referer: from }) },
  });
  const html = await res.text();
  return { res, html, stamp: html.match(/class="stamp \w+">([^<]*)/)?.[1] };
}

test('says who made a listed site, and whether you came from it', async () => {
  for (const [site, from, stamp] of [
    ['shop.test', 'https://shop.test/', 'Verified'],
    ['shop.test', 'https://www.shop.test/', 'Verified'],
    ['shop.test', 'https://shop.myshopify.com/', 'Verified'],
    ['shop.test', null, 'On our list'],
    ['shop.test', 'https://verification.test/', 'On our list'],
    ['shop.test', 'https://copycat.test/', 'Wrong site'],
    ['shop.test', 'https://shop.test.copycat.test/', 'Wrong site'],
    ['soon.test', 'https://soon.vercel.app/', 'Preview'],
    ['soon.test', 'https://copycat.test/', 'Wrong site'],
    ['old.test', 'https://old.test/', 'Retired'],
    ['copycat.test', 'https://copycat.test/', 'Not on our list'],
  ]) expect((await check(site, from)).stamp, `${site} from ${from}`).toBe(stamp);
});

test('understands an address however it is typed', async () => {
  for (const site of ['shop.test', ' WWW.Shop.test ', 'https://shop.test/a?b=c', 'http://www.shop.test:443/', 'shop.test.']) {
    expect((await check(site)).stamp, site).toBe('On our list');
  }
  asked = [];
  for (const site of ['hello', 'javascript:alert(1)', '"><script>alert(1)</script>', '127.0.0.1', 'a b.test', 'x'.repeat(400)]) {
    const { res, html } = await check(site);
    expect(res.status, site).toBe(400);
    expect(html).not.toContain('<script');
  }
  expect((await check()).html).toContain('Did CaffnCode make this site?');
  expect(asked).toEqual([]);
});

test('lookalike letters are shown as what they are', async () => {
  const { html, stamp } = await check('shоp.test'); // Cyrillic о
  expect(stamp).toBe('Not on our list');
  expect(html).toContain('xn--');
});

test('shows register text as text, and runs no scripts', async () => {
  const { res, html } = await check('shop.test');
  expect(html).toContain('Shop &#60;b&#62;');
  expect(html).toContain('1 December 2026');
  expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(res.headers.get('cache-control')).toContain('no-store');
});

test('never calls a site fake because the register is down', async () => {
  down = true;
  const { res, stamp } = await check('shop.test', 'https://shop.test/');
  expect(res.status).toBe(503);
  expect(stamp).toBe('Not checked');
});

test('limits how fast one visitor can check', async () => {
  let last;
  for (let i = 0; i < 70; i++) last = await check('shop.test', null, { 'cf-connecting-ip': `2001:db8::${i}` }); // one home's addresses; 70, so a new minute can't hide the limit
  expect(last.res.status).toBe(429);
  expect((await check('shop.test', null, { 'cf-connecting-ip': '2001:db8:0:1::1' })).res.status).toBe(200);
});

test('fits a phone, and the box works', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'verification.test') return route.abort();
    const res = await worker.dispatchFetch(url.href);
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
  await page.goto('https://verification.test/');
  await page.fill('input', `${'long'.repeat(12)}.test`);
  await page.click('button');
  await expect(page.locator('.stamp')).toHaveText('Not on our list');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(await page.locator('.stamp').evaluate((e) => getComputedStyle(e).borderTopWidth)).toBe('3px'); // the security policy lets the styles in
});
