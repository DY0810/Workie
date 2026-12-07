/**
 * Every filter and the sort, compiled to SQL. Sorting in the database rather than in JS is
 * what keeps the page a single round trip and the row cap honest.
 *
 * Both tabs sort the same way — newest first, entry/junior above mid. The tabs differ in one
 * place only: Design shows the target locations and Engineering shows every US location, and
 * that difference lives in `visible()` with the other rules that hold on every route in.
 * Neither tab shows a job that is onsite in another country.
 */

import { and, asc, count, desc, eq, gte, inArray, isNull, like, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { cutoffTimestamp, httpUrl } from './dedupe.ts';
import { driver, type ReadDb } from './db/index.ts';
import { postings, postingSources } from './db/schema.ts';
import { GEO_TIER } from './geo.ts';
import { DESIGN_TYPE, VISIBLE_SENIORITY, WINDOW_MS, bare, type Params } from './params.ts';

/**
 * The date a posting counts as, for the 60-day cutoff and for the sort.
 *
 * `posted_at` alone is the ATS requisition's creation date, which for an internship is
 * routinely months before anyone can apply — a Summer 2027 role opened in Aug 2026 ages out
 * of a 60-day window while the employer is still advertising it. Flooring it at the run that
 * first SAW the posting keeps those listed: 1,204 rows, 49 of them internships.
 *
 * `coalesce(..., 0)` is load-bearing and not defensive noise. `first_seen_run` is a free-text
 * RUN IDENTIFIER (`text().notNull()`), not a timestamp by contract — `scripts/seed.ts` writes
 * the literal `SEED_RUN`. SQLite's scalar `max()` returns NULL if ANY argument is NULL, and
 * `NULL >= cutoff` is false, so without the coalesce every row whose run id does not happen to
 * parse as a date DISAPPEARS from the board. That is fail-closed on a column nothing guarantees
 * the format of; this degrades to plain `posted_at` instead.
 */
export const effectiveAt: SQL<number> = sql<number>`max(${postings.postedAt}, coalesce(unixepoch(${postings.firstSeenRun}) * 1000, 0))`;

/** The table never selects `description` — ~2k full bodies is ~8MB the table cannot use. */
const ROW = {
  id: postings.id,
  postedAt: postings.postedAt,
  /**
   * The clock the table SORTS by, so it must also be the clock the table SHOWS. Selecting
   * only `postedAt` left the band labelled "last 24 hours" sitting above rows whose own cell
   * read `668d`, on 95% of live engineering rows — the ordering used one date and the
   * rendering another.
   */
  effectiveAt,
  company: postings.company,
  title: postings.title,
  summary: postings.summary,
  badges: postings.badges,
  seniority: postings.seniority,
  employmentType: postings.employmentType,
  internshipSeason: postings.internshipSeason,
  paid: postings.paid,
  workMode: postings.workMode,
  location: postings.location,
  payRateMin: postings.payRateMin,
  payRateMax: postings.payRateMax,
  payRatePeriod: postings.payRatePeriod,
  payCurrencySymbol: postings.payCurrencySymbol,
  expectedGrad: postings.expectedGrad,
  canonicalUrl: postings.canonicalUrl,
} as const;

/**
 * `geoTier()` in SQL. Every tier number, the metro list and the state code are read from
 * `GEO_TIER`, so it stays the single editable constant, and `query.test.ts` cross-checks this
 * expression against `geoTier()` over the whole fixture corpus — which is the only reason it
 * is exported — so the two cannot drift apart silently. Both sides compare `city_norm` exactly,
 * against the same keys, so neither has a matching rule of its own to get wrong.
 *
 * `coalesce` on `work_mode` rather than a bare `=`: SQL three-valued logic would turn a NULL
 * work_mode into a NULL branch condition, which is not the same as "no".
 */
/**
 * Remote by either signal, written once because two rules read it: the `remote` tier below,
 * and the foreign-onsite exclusion further down. `coalesce` rather than a bare `=`: SQL
 * three-valued logic would turn a NULL `work_mode` into a NULL condition, which is not "no".
 */
const isRemoteSql: SQL = sql`(coalesce(${postings.workMode}, '') = 'remote'
  or (${postings.workMode} is null and ${postings.isRemote} = 1))`;

export const geoTierSql: SQL<number> = sql<number>`(case
  when ${postings.cityNorm} in (${sql.join(
    GEO_TIER.metros.map((alias) => sql`${alias}`),
    sql`, `,
  )}) then ${GEO_TIER.metro}
  when ${postings.state} = ${GEO_TIER.californiaCode} then ${GEO_TIER.california}
  when ${isRemoteSql} then ${GEO_TIER.remote}
  when ${postings.cityNorm} is null and ${postings.state} is null and ${postings.country} is null
    then ${GEO_TIER.unknown}
  else ${GEO_TIER.elsewhere} end)`;

/** The Design tab's one exclusion, written once. `visible()` negates it; the counter that
 *  explains an empty table asserts it, so the two cannot describe different sets. */
const outsideTargets: SQL = sql`${geoTierSql} = ${GEO_TIER.elsewhere}`;

/**
 * Any role in another country, remote included: a remote job posted from Warsaw is usually
 * hired there. The board hides these and Auto Apply never queues them.
 *
 * `country is not null` carries weight: an unparsed location is a missing-data problem, not
 * evidence of being abroad, and `<>` against NULL would answer NULL and hide the row anyway.
 */
export const foreign: SQL = sql`(${postings.country} is not null and ${postings.country} <> ${GEO_TIER.usCode})`;

/**
 * Every row the location rules hide, per track, in one expression — `visible()` negates it and
 * `outsideTargetLocations` asserts it, so the table and the number explaining an empty table
 * cannot disagree. Every track hides `foreign`; Design also hides the rest of `elsewhere`, because `elsewhere` is also where
 * Austin and Chicago live and Engineering is not a targeted-metro tab.
 */
const hiddenByLocation: SQL = sql`(${foreign}
  or (${postings.track} is 'design' and ${outsideTargets}))`;

/**
 * The two sides of the Design split, built from `DESIGN_TYPE` so the SQL and the dropdown
 * vocabulary cannot disagree about which types are freelance.
 *
 * `coalesce` on the employed side is the whole reason this is not one negated expression: a
 * posting whose employment type was never determined is NULL, `NULL not in (...)` answers NULL,
 * and the row would then belong to neither side and vanish from the tab entirely. Unknown is
 * not freelance, so it belongs with the employed rows — and today that is 18 of ~58 Design
 * postings, not an edge case.
 */
const freelanceTypes: SQL = sql.join(
  DESIGN_TYPE.freelance.map((type) => sql`${type}`),
  sql`, `,
);
const isFreelance: SQL = sql`${postings.employmentType} in (${freelanceTypes})`;
const isEmployed: SQL = sql`coalesce(${postings.employmentType}, '') not in (${freelanceTypes})`;

/**
 * Sort key 2 on both tabs: entry and junior above mid. Entry outranks junior too — the spec
 * only pins both above mid, and a total order beats an arbitrary one. Unchanged by entry
 * getting its own filter option: they were always separate here, only the filter folded them.
 */
const seniorityRank = sql<number>`(case ${postings.seniority}
  when 'entry' then 0 when 'junior' then 1 when 'mid' then 2 else 3 end)`;


/**
 * Employers whose postings are scams, by `company_norm` (normalizeCompany: "hussh 🤫" -> "hussh").
 * Never listed, never deep-linked, never discovered for Auto Apply.
 */
const BLOCKED_EMPLOYERS = ['hussh'];
export const notBlockedEmployer: SQL = notInArray(postings.companyNorm, BLOCKED_EMPLOYERS);

/** The rules that hold whatever the tab and whatever the filters. */
function structural(now: number): SQL[] {
  return [
    gte(effectiveAt, cutoffTimestamp(now)),
    isNull(postings.delistedAt),
    notBlockedEmployer,
    // Written against the ROW's own track, not the requested tab, so it holds identically on
    // the `?job=<id>` deep-link path where there is no tab: a senior DESIGN posting opens, a
    // senior engineering one still 404s.
    sql`(${postings.seniority} in ${VISIBLE_SENIORITY} or ${postings.track} = 'design')`,
  ];
}

/**
 * Structural visibility — not filters, and not negotiable. The 60-day cutoff, delisting, the
 * seniority ceiling and the location rules apply to every way into a posting, including the
 * `?job=<id>` deep link: a bookmarked drawer must not resurrect a delisted role, a `senior+`
 * one, or a posting the table it came from refuses to list.
 *
 * The location rules are written against `track` rather than against the requested tab, so
 * they hold in `getPostingDetail`, which has no tab. `is not` rather than `<>`: a posting with
 * no track yet is not a Design posting, and `<>` would answer NULL and hide it.
 */
function visible(now: number): SQL[] {
  return [...structural(now), sql`not ${hiddenByLocation}`];
}

/** What the reader asked for, as opposed to what they are allowed to see. */
export function userFilters(p: Omit<Params, 'page' | 'job'>, now: number): SQL[] {
  const parts: (SQL | undefined)[] = [];

  if (p.posted) parts.push(gte(effectiveAt, now - WINDOW_MS[p.posted]));

  // Every group filter is a SET, so each is an `in`. An empty set is "any" and adds nothing —
  // which is what makes the union semantics right: selecting `entry` and `junior` widens the
  // result, it does not intersect to nothing the way two `eq`s on one column would.
  if (p.type.length > 0) parts.push(inArray(postings.employmentType, p.type as never[]));
  if (p.mode.length > 0) parts.push(inArray(postings.workMode, p.mode as never[]));
  if (p.season.length > 0) parts.push(inArray(postings.internshipSeason, p.season as never[]));
  if (p.level.length > 0) parts.push(inArray(postings.seniority, p.level as never[]));

  // Unknown pay is SQL NULL, not false. Each selected state contributes to the union.
  if (p.pay.length > 0) parts.push(or(
    p.pay.includes('paid') ? eq(postings.paid, true) : undefined,
    p.pay.includes('unpaid') ? eq(postings.paid, false) : undefined,
    p.pay.includes('unknown') ? isNull(postings.paid) : undefined,
  ));

  // The Design split. Not reachable on Engineering — `parseParams` nulls `basis` there.
  if (p.basis) parts.push(p.basis === 'freelance' ? isFreelance : isEmployed);

  // ponytail: substring match on the JSON array text. Badge slugs are `[a-z0-9-]+` (enforced
  // in params.ts) so they cannot contain a quote and cannot partially match another slug.
  // Swap for `json_each` if badges ever hold arbitrary text.
  if (p.badge) parts.push(like(sql`${postings.badges}`, `%"${p.badge}"%`));

  return parts.filter((part) => part !== undefined);
}

/**
 * Roles the worker can auto-apply to are listed in Applications, not on the board: the ATSs with an adapter
 * (Greenhouse, Lever, Ashby; docs/auto-apply-support.md), whose hosts match `official()` in application-identity.ts.
 * Board-only: discovery reads `userFilters`, which must keep these rows.
 * `returned` are roles Auto Apply gave up on after a retry (`returnedToBoard`); they show here again.
 * ponytail: canonical URL only; a posting whose ATS link is only in its sources still shows here.
 */
function onlyOnBoard(returned: readonly string[]): SQL {
  const auto = sql`(${sql.join(['https://boards.greenhouse.io/%', 'https://job-boards.greenhouse.io/%', 'https://jobs.lever.co/%',
    'https://jobs.eu.lever.co/%', 'https://jobs.ashbyhq.com/%'].map((prefix) => sql`${postings.canonicalUrl} like ${prefix}`), sql` or `)})`;
  if (!returned.length) return sql`not ${auto}`;
  return sql`(not ${auto} or rtrim(lower(${postings.canonicalUrl}), '/') in (${sql.join(returned.map((url) => sql`${url}`), sql`, `)}))`;
}

function where(p: Params, now: number, returned: readonly string[]): SQL {
  return and(eq(postings.track, p.tab), ...visible(now), ...userFilters(p, now), onlyOnBoard(returned))!;
}

/**
 * Recency first, then seniority — the same two keys on both tabs. There is no last-24h bucket
 * key: `posted_at desc` already puts the newest on top, so a bucket above it changed nothing.
 * The page's "last 24 hours" band depends on this being the first key, and `query.test.ts`
 * asserts that the fresh rows come back as a prefix.
 */
/**
 * Keep each page's database payload and DOM bounded without making older matches
 * unreachable. Page links preserve filters and expose the rest of the result set.
 *
 * `listPostings` asks for one MORE than this; the page's "of Y" comes from `countPostings`,
 * run in parallel with it.
 */
export const ROW_CAP = 50;

export async function listPostings(db: ReadDb, p: Params, now: number = Date.now(), returned: readonly string[] = []) {
  return await driver(db)
    .select(ROW)
    .from(postings)
    .where(where(p, now, returned))
    .orderBy(desc(effectiveAt), asc(seniorityRank), asc(postings.id))
    // ROW_CAP + 1: the extra row is not rendered, it is the answer to "is there more?".
    .limit(ROW_CAP + 1)
    .offset((p.page - 1) * ROW_CAP)
    .all();
}

export type Row = Awaited<ReturnType<typeof listPostings>>[number];

/** Every row `listPostings` would return across all pages, for "page X of Y". */
export async function countPostings(db: ReadDb, p: Params, now: number = Date.now(), returned: readonly string[] = []): Promise<number> {
  const row = await driver(db).select({ n: count() }).from(postings).where(where(p, now, returned)).get();
  return row?.n ?? 0;
}

/** True when the tab holds no rows at all — the difference between "empty" and "no matches". */
export async function tabIsEmpty(db: ReadDb, p: Params, now: number = Date.now(), returned: readonly string[] = []): Promise<boolean> {
  const rows = await driver(db)
    .select({ id: postings.id })
    .from(postings)
    .where(where(bare(p), now, returned))
    .limit(1)
    .all();
  return rows.length === 0;
}

/**
 * How many postings these params would have matched but for the location rules. They are not
 * filters — they are not in `Params`, so `clear` cannot lift them — which means an empty table
 * has to be able to say that geography is why, rather than blaming the ingest. It counts under
 * the same filters it is explaining, so the number is an answer to the question the reader just
 * asked rather than a fact about the whole tab, and it counts exactly what the tab hid: all of
 * `elsewhere` on Design, foreign onsite anywhere else.
 */
export async function outsideTargetLocations(
  db: ReadDb,
  p: Params,
  now: number = Date.now(),
  returned: readonly string[] = [],
): Promise<number> {
  const row = await driver(db)
    .select({ n: count() })
    .from(postings)
    .where(and(eq(postings.track, p.tab), ...structural(now), ...userFilters(p, now), hiddenByLocation, onlyOnBoard(returned)))
    .get();
  return row?.n ?? 0;
}

/** Drawer-only fields. The one route handler serves exactly this shape. */
export async function getPostingDetail(db: ReadDb, id: number, now: number = Date.now()) {
  const row = (
    (await driver(db)
      .select({
        id: postings.id,
        title: postings.title,
        company: postings.company,
        location: postings.location,
        isRemote: postings.isRemote,
        description: postings.description,
        responsibilities: postings.responsibilities,
        skills: postings.skills,
        education: postings.education,
        expectedGrad: postings.expectedGrad,
        canonicalUrl: postings.canonicalUrl,
        // Keep the outer id qualified; Drizzle strips column qualifiers in select expressions.
        remotiveSourceUrl: sql<string | null>`(
          select ${postingSources.sourceUrl} from ${postingSources}
          where ${postingSources.postingId} = "postings"."id"
            and ${postingSources.source} = 'remotive'
          limit 1
        )`,
      })
      .from(postings)
      .where(and(eq(postings.id, id), ...visible(now)))
      .get()) ?? null
  );
  // The drawer renders it as a link, and it comes from a scraped feed: only http(s).
  return row && { ...row, remotiveSourceUrl: httpUrl(row.remotiveSourceUrl) };
}

export type PostingDetail = NonNullable<Awaited<ReturnType<typeof getPostingDetail>>>;
