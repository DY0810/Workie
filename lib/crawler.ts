// One word list for the board's crawler test and the CDN rule in next.config.ts: if they disagree, an agent the page
// treats as a crawler gets its not-found reply cached for everyone on that URL.
const WORDS = ['bot', 'crawl', 'spider', 'externalagent', 'externalhit', 'externalfetcher'];

export const CRAWLER = new RegExp(WORDS.join('|'), 'i');

// A header condition is matched whole and takes no flags, so every letter carries both cases.
export const CRAWLER_HEADER = `.*(?:${WORDS.map((w) => [...w].map((c) => `[${c.toUpperCase()}${c}]`).join('')).join('|')}).*`;
