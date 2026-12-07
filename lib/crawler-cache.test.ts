import { expect, it } from 'vitest';
import config from '../next.config.ts';

it("never lets the CDN keep a crawler's copy of the board", async () => {
  const rule = (await config.headers!()).find((item) => item.source === '/' && item.headers.some((h) => h.key === 'Vercel-CDN-Cache-Control'));
  const agent = rule?.missing?.find((item) => item.type === 'header' && item.key === 'user-agent')?.value;
  expect(agent).toBeDefined();
  // How Next matches a header condition: the whole value, no flags.
  const crawler = new RegExp(`^${agent}$`);
  for (const ua of ['meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', 'facebookexternalhit/1.1',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)',
    'GPTBot/1.0', 'CCBot/2.0']) expect(crawler.test(ua), ua).toBe(true);
  expect(crawler.test('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')).toBe(false);
});
