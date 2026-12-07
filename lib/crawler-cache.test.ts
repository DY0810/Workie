import { expect, it } from 'vitest';
import config from '../next.config.ts';
import { CRAWLER, CRAWLER_HEADER } from './crawler.ts';

it("never lets the CDN keep a crawler's copy of the board, for any agent the board treats as a crawler", async () => {
  const rule = (await config.headers!()).find((item) => item.source === '/' && item.headers.some((h) => h.key === 'Vercel-CDN-Cache-Control'));
  expect(rule?.missing).toContainEqual({ type: 'header', key: 'user-agent', value: CRAWLER_HEADER });
  // How Next matches a header condition: the whole value, no flags.
  const header = new RegExp(`^${CRAWLER_HEADER}$`);
  for (const ua of ['meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', 'facebookexternalhit/1.1',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)',
    'GPTBot/1.0', 'CCBot/2.0',
    // Crafted casings: the page ignores case, so the CDN rule must too, letter by letter.
    'xEXTERNALAGENT', 'META-ExternalHit', 'eXtErNaLfEtChEr', 'SPIDER', 'CrAwL',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', '']) {
    expect(header.test(ua), ua).toBe(CRAWLER.test(ua));
  }
  expect(header.test('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36')).toBe(false);
});
