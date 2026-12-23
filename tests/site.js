// Serves this repository's pages to the browser. Nothing leaves the test.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export async function openSite(page, path, { api = () => null } = {}) {
  const site = { outside: [], errors: [], alerts: [] };
  page.on('pageerror', (e) => site.errors.push(e.message));
  page.on('dialog', (d) => { site.alerts.push(d.message()); d.dismiss(); });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === 'site.test') {
      const file = root + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : '');
      return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: '' });
    }
    site.outside.push(url.hostname);
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ headers });
    const answer = await api(request, url);
    if (answer) return route.fulfill({ ...answer, headers: { ...headers, ...answer.headers } });
    return route.fulfill({ headers, contentType: 'application/json', body: '[]' });
  });
  await page.goto(`https://site.test${path}`);
  return site;
}
