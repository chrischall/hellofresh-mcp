// Shared bits for the hf_ tools: the account context every call starts from
// (the subscription and its plan id), the `week` / `view` parameters, the
// real-price (HelloFresh's calculator) and fallback-estimate helpers, the
// box-number helpers, and the brief line.

import { z } from 'zod';
import { McpToolError, briefLine, errorStatusOf, currentCallSignal, inBriefWindow, messageOf, viewParam, type View } from '@chrischall/mcp-utils';
import type { BoxPrice, HelloFreshClient } from '../client.js';
import {
  estimateBoxTotal,
  projectDelivery,
  projectFavorites,
  projectMenu,
  projectRatings,
  type ProjectedRating,
  type RatingScaleName,
  type BoxEstimate,
  type ProjectedDelivery,
  type ProjectedMenu,
  type SelectedMeal,
} from '../normalize.js';
import { HelloFreshBridgeError } from '../session.js';
import type { RawDeliveryMenu, RawSubscription } from '../types.js';
import { WEEK_PATTERN, isoWeekOf } from '../weeks.js';

// ---- parameters -----------------------------------------------------------------

export const HF_VIEWS = ['compact', 'full'] as const satisfies readonly View[];

/** The `view` parameter. `note` says what compact leaves out. */
export const hfView = (note: string) => viewParam(HF_VIEWS, { note });

export const weekParam = z
  .string()
  .trim()
  .regex(WEEK_PATTERN, 'an ISO week like 2026-W49')
  .describe('The delivery week as an ISO week, e.g. 2026-W49 (from hf_list_deliveries).');

/**
 * The ASSUMED box number of the next running delivery when HelloFresh says the
 * first box was delivered (or does not say) but not how many boxes since:
 * an established subscription is past its first box. Never used when the
 * first box is not yet delivered — then the next running box is box 1.
 */
export const ASSUMED_NEXT_BOX_NUMBER = 2;

export const nextBoxNumberParam = z
  .number()
  .int()
  .min(1)
  .max(1000)
  .optional()
  .describe(
    'Which box this account’s NEXT running delivery will be, counting every box ever delivered (1 = the first ' +
      'box). The voucher’s discount depends on it. Default: 1 when HelloFresh says the first box is not delivered ' +
      `yet; otherwise an assumed ${ASSUMED_NEXT_BOX_NUMBER} (HelloFresh does not say how many boxes were delivered).`,
  );

// ---- the account ------------------------------------------------------------------

export interface Account {
  subscription: RawSubscription;
  subscriptionId: string;
}

/** The account's subscription: the active one, else the first. */
export async function loadAccount(client: HelloFreshClient): Promise<Account> {
  const items = (await client.listSubscriptions()).items ?? [];
  const subscription = items.find((s) => s.isActive !== false && !s.canceledAt) ?? items[0];
  if (!subscription?.id) {
    throw new McpToolError('This account has no HelloFresh subscription.', {
      hint: 'Check that the browser is signed in to the HelloFresh account that holds the meal-kit plan.',
    });
  }
  return { subscription, subscriptionId: subscription.id };
}

/** Wait `ms` milliseconds (the default ToolDeps.sleep). */
export const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether `week` is the subscription's first box, not yet delivered — HelloFresh will not resize it. */
export function isUnresizableFirstBox(subscription: Pick<RawSubscription, 'firstDeliveryWeek' | 'firstBoxDelivered'>, week: string): boolean {
  return subscription.firstBoxDelivered === false && subscription.firstDeliveryWeek === week;
}

/** The customer plan id the menu read needs: the subscription's, else the plan whose legacy id matches. */
export async function customerPlanIdOf(client: HelloFreshClient, account: Account): Promise<string> {
  if (account.subscription.customerPlanId) return account.subscription.customerPlanId;
  const plans = await client.listPlans();
  const plan = plans.find((p) => p.legacySubscriptionId === account.subscriptionId) ?? plans[0];
  if (!plan?.id) throw new McpToolError('HelloFresh returned no customer plan for this subscription.');
  return plan.id;
}

/** The week's RAW menu for the delivery's box size (recipe ids included). */
export async function readRawMenu(
  client: HelloFreshClient,
  account: Account,
  delivery: Pick<ProjectedDelivery, 'week' | 'sku' | 'servings'>,
  week: string,
): Promise<RawDeliveryMenu> {
  if (!delivery.sku || !delivery.servings) {
    throw new McpToolError(`HelloFresh returned no box size for ${week}, so its menu cannot be read.`);
  }
  const customerPlanId = await customerPlanIdOf(client, account);
  try {
    return await client.getDeliveryMenu({
      subscriptionId: account.subscriptionId,
      week,
      servings: delivery.servings,
      sku: delivery.sku,
      customerPlanId,
    });
  } catch (err) {
    // HelloFresh answers 404 for a week whose menu it has not published yet (menus appear a few weeks ahead).
    if (errorStatusOf(err) === 404) throw new MenuNotPublishedError(week, err);
    throw err;
  }
}

/** HelloFresh has no menu for the week yet (404 on the delivery menu). */
export class MenuNotPublishedError extends McpToolError {
  constructor(readonly week: string, cause?: unknown) {
    super(`The ${week} menu is not published yet: HelloFresh releases each week's menu a few weeks ahead.`, {
      hint: 'Try again closer to the week (hf_list_deliveries shows the cutoff), or plan an earlier week now.',
      status: 404,
      cause,
    });
    this.name = 'MenuNotPublishedError';
  }
}

/** The week's menu for the delivery's box size. */
export async function readMenu(
  client: HelloFreshClient,
  account: Account,
  delivery: Pick<ProjectedDelivery, 'week' | 'sku' | 'servings'>,
  week: string,
): Promise<ProjectedMenu> {
  return projectMenu(await readRawMenu(client, account, delivery, week));
}

/** One week's picks, as hf_recent_picks lists them. */
export interface WeekPicks {
  week: string;
  /** `no_box`: the week is before the subscription's first delivery week, so it had no box (and is never read). */
  status: ProjectedDelivery['status'] | 'no_box';
  deliveryDate?: string;
  picks: ReturnType<typeof compactSelection>[];
}

/**
 * The picks of each week, best effort: a week before the subscription's
 * `firstDeliveryWeek` had no box (`no_box`, nothing is read); a skipped week
 * has none (and reads no menu); a week whose delivery or menu cannot be read
 * is listed in `unreadable` with the reason. `recipeNames` are the distinct
 * picked names.
 */
export async function readPicks(
  client: HelloFreshClient,
  account: Account,
  weeks: readonly string[],
): Promise<{ weeks: WeekPicks[]; recipeNames: string[]; unreadable: Array<{ week: string; reason: string }> }> {
  const first = account.subscription.firstDeliveryWeek;
  // ISO weeks (YYYY-Www) order as strings.
  const hadNoBox = (week: string) => !!first && week < first;
  const results = await Promise.all(
    weeks.filter((week) => !hadNoBox(week)).map(async (week) => {
      const read = await attempt(async () => {
        const delivery = projectDelivery(await client.getDelivery(account.subscriptionId, week));
        if (delivery.status === 'skipped') return { delivery, picks: [] as WeekPicks['picks'] };
        const menu = await readMenu(client, account, delivery, week);
        return { delivery, picks: menu.selected.map(compactSelection) };
      });
      return { week, read };
    }),
  );
  const read = results.flatMap(({ week, read: r }): WeekPicks[] =>
    r.ok ? [{ week, status: r.value.delivery.status, deliveryDate: dateOf(r.value.delivery.deliveryDate), picks: r.value.picks }] : [],
  );
  const noBox = weeks.filter(hadNoBox).map((week): WeekPicks => ({ week, status: 'no_box', picks: [] }));
  return {
    weeks: [...noBox, ...read].sort(byWeek),
    recipeNames: [...new Set(read.flatMap((w) => w.picks.map((p) => p.name)).filter((n): n is string => !!n))],
    unreadable: results.flatMap(({ week, read: r }) => (r.ok ? [] : [{ week, reason: r.reason }])),
  };
}

// ---- the real price (POST /gw/calculate) ------------------------------------------

/** How many weeks hf_list_deliveries prices at once (each is a menu read + an in-tab calculator call). */
export const PRICE_CONCURRENCY = 3;

export const PREMIUM_NOTE =
  'HelloFresh’s own price calculator (its checkout price) leaves premium recipe charges out: premiumUpcharge is ' +
  'the meals’ upcharge for the box, reported separately and added in totalWithPremiums.';

export const PREMIUM_UNKNOWN_NOTE =
  'HelloFresh’s own price calculator leaves premium recipe charges out, and the menu could not be read, so any ' +
  'premium upcharge is unknown and NOT included.';

/** HelloFresh's own price for a box (US dollars), plus the premiums it leaves out. */
export type HelloFreshPrice = { source: 'hellofresh' } & BoxPrice & {
  premiumUpcharge?: number;
  totalWithPremiums?: number;
  note: string;
};

export interface PriceInput {
  week: string;
  sku: string | undefined;
  /** Servings. */
  people: number | undefined;
  deliveryOption: string | undefined;
  deliveryDate: string | undefined;
  /** The box's meals (picked or suggested). */
  recipeIndexes: readonly number[];
  /** Their Σ premium upcharge for the box, cents — undefined when the meals are unknown. */
  premiumCents: number | undefined;
}

const roundCents = (dollars: number) => Math.round(dollars * 100) / 100;

/** Σ premium upcharge of a selection, in cents. */
export const premiumCentsOf = (meals: ReadonlyArray<{ premiumBoxCents: number; quantity?: number }>) =>
  meals.reduce((sum, m) => sum + m.premiumBoxCents * (m.quantity ?? 1), 0);

/**
 * The box's price from HelloFresh's own calculator (an in-tab fetch through the
 * bridge). Throws when an input is missing or the calculator fails: callers
 * fall back to the local estimate (`estimatedPrice`) with the reason.
 */
export async function hellofreshPrice(
  client: HelloFreshClient,
  account: Account,
  input: PriceInput,
  now: number,
): Promise<HelloFreshPrice> {
  const s = account.subscription;
  const deliveryOption = input.deliveryOption ?? s.deliveryOption?.handle;
  const needed: Record<string, unknown> = {
    'customer id': s.customer?.id,
    postcode: s.shippingAddress?.postcode,
    'box SKU': input.sku,
    servings: input.people,
    'delivery option': deliveryOption,
  };
  const missing = Object.keys(needed).filter((k) => needed[k] === undefined || needed[k] === '');
  if (missing.length > 0) throw new McpToolError(`HelloFresh returned no ${missing.join(', ')}, which its price calculator needs.`);
  const price = await client.calculatePrice({
    customerId: s.customer!.id!,
    subscriptionId: account.subscriptionId,
    couponCode: s.couponCode ?? '',
    postcode: s.shippingAddress!.postcode!,
    customerPlanId: await customerPlanIdOf(client, account),
    sku: input.sku!,
    week: input.week,
    deliveryOption: deliveryOption!,
    recipeIndexes: input.recipeIndexes,
    isFirstOrder: input.week === s.firstDeliveryWeek,
    // An upcoming box (no date: it is on the upcoming list, so assume so).
    isFutureWeek: input.deliveryDate ? Date.parse(input.deliveryDate) > now : true,
    boxSize: input.people!,
  });
  if (input.premiumCents === undefined) return { source: 'hellofresh', ...price, note: PREMIUM_UNKNOWN_NOTE };
  const premiumUpcharge = input.premiumCents / 100;
  return {
    source: 'hellofresh',
    ...price,
    premiumUpcharge,
    totalWithPremiums: roundCents(price.grandTotal! + premiumUpcharge),
    note: PREMIUM_NOTE,
  };
}

/** The local estimate, labelled as the fallback it is, with why HelloFresh's price could not be used. */
export function estimatedPrice(estimate: NumberedEstimate, reason: string, full: boolean) {
  return {
    source: 'estimate' as const,
    reason: `HelloFresh’s price calculator could not be used (${reason}), so this is a local estimate.`,
    ...estimateInDollars(estimate, full),
  };
}

// ---- favourites and ratings -------------------------------------------------------

export const RATING_SCALES: readonly RatingScaleName[] = ['v2', 'v3'];

/** The user's ratings on each scale, best effort: an unreadable scale is named with the reason. */
export async function readRatings(
  client: HelloFreshClient,
  scales: readonly RatingScaleName[] = RATING_SCALES,
): Promise<{ ratings: ProjectedRating[]; skipped: number; unreadable: Array<{ source: string; reason: string }> }> {
  const reads = await Promise.all(scales.map(async (scale) => ({ scale, read: await attempt(() => client.listRatings(scale)) })));
  const ratings: ProjectedRating[] = [];
  let skipped = 0;
  const unreadable: Array<{ source: string; reason: string }> = [];
  for (const { scale, read } of reads) {
    if (!read.ok) {
      unreadable.push({ source: `ratings ${scale}`, reason: read.reason });
      continue;
    }
    const projected = projectRatings(read.value, scale);
    ratings.push(...projected.ratings);
    skipped += projected.skipped;
  }
  return { ratings, skipped, unreadable };
}

/** Favourites + ratings for the planner, best effort (neither is needed to plan). */
export async function readPersonal(client: HelloFreshClient): Promise<{
  favoriteRecipeIds?: string[];
  ratings: ProjectedRating[];
  ratingsSkipped: number;
  unreadable: Array<{ source: string; reason: string }>;
}> {
  const [favorites, rated] = await Promise.all([attempt(async () => projectFavorites(await client.listFavorites())), readRatings(client)]);
  return {
    ...(favorites.ok ? { favoriteRecipeIds: favorites.value.favorites.map((f) => f.recipeId) } : {}),
    ratings: rated.ratings,
    ratingsSkipped: rated.skipped,
    unreadable: [...(favorites.ok ? [] : [{ source: 'favorites', reason: favorites.reason }]), ...rated.unreadable],
  };
}

// ---- estimates --------------------------------------------------------------------

/** Box number per running week (in week order), starting at `next`; skipped weeks take no number. */
export function boxNumbers(deliveries: readonly ProjectedDelivery[], next: number): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const d of [...deliveries].sort(byWeek)) {
    if (d.status === 'running' && d.week) numbers.set(d.week, next + numbers.size);
  }
  return numbers;
}

/** Where the box numbering starts, and the note saying how that was decided. */
export function boxNumbering(
  subscription: Pick<RawSubscription, 'firstBoxDelivered' | 'firstDeliveryWeek'>,
  nextBoxNumber: number | undefined,
): { next: number; note: string } {
  const counting = 'each later running week counts up by one (skipped weeks take no box number)';
  if (nextBoxNumber !== undefined) {
    return { next: nextBoxNumber, note: `Box numbers start at next_box_number ${nextBoxNumber} for the next running delivery; ${counting}.` };
  }
  if (subscription.firstBoxDelivered === false) {
    const first = subscription.firstDeliveryWeek ? ` (first delivery week ${subscription.firstDeliveryWeek})` : '';
    return {
      next: 1,
      note: `HelloFresh says this account’s first box is not delivered yet${first}, so the earliest running delivery is box 1 and ${counting}.`,
    };
  }
  const known =
    subscription.firstBoxDelivered === true
      ? `HelloFresh says the first box was delivered${subscription.firstDeliveryWeek ? ` in ${subscription.firstDeliveryWeek}` : ''} but not how many boxes since`
      : 'HelloFresh does not say whether the first box was delivered';
  return {
    next: ASSUMED_NEXT_BOX_NUMBER,
    note: `${known}, so this ASSUMES the next running delivery is box ${ASSUMED_NEXT_BOX_NUMBER} and ${counting}. Pass next_box_number to correct it.`,
  };
}

export const byWeek = (a: { week?: string }, b: { week?: string }) => (a.week ?? '').localeCompare(b.week ?? '');

export type NumberedEstimate = BoxEstimate & { boxNumber?: number };

/** The estimate for a box; an unknown box number gives an undiscounted estimate that says why. */
export function estimateFor(
  delivery: ProjectedDelivery,
  selection: ReadonlyArray<{ premiumBoxCents?: number; quantity?: number }>,
  account: Account,
  boxNumber: number | undefined,
): NumberedEstimate {
  if (boxNumber === undefined) {
    return {
      ...estimateBoxTotal(delivery, selection, null, 1),
      warning: 'This week is not among the upcoming deliveries, so its box number (and voucher discount) is unknown: the estimate is undiscounted. Pass box_number to apply the voucher.',
    };
  }
  return { boxNumber, ...estimateBoxTotal(delivery, selection, account.subscription.voucherInfo, boxNumber) };
}

/** Cents → US dollars (2 decimals). */
const usd = (cents: number) => Math.round(cents) / 100;

/**
 * The estimate as a `price` shows it: US dollars, named as HelloFresh's own
 * price is — so a caller reads ONE unit whatever the source. `subTotal` is
 * product + fees + shipping before the voucher, `grandTotal` that less the
 * discount (premiums excluded, as HelloFresh's calculator), `totalWithPremiums`
 * adds the meals' `premiumUpcharge`. Compact keeps the totals; full adds the
 * parts and the voucher rule applied.
 */
export function estimateInDollars(e: NumberedEstimate, full: boolean) {
  const beforeDiscount = e.productCents + e.feeCents + e.shippingCents;
  return {
    ...(e.boxNumber !== undefined ? { boxNumber: e.boxNumber } : {}),
    currency: 'USD' as const,
    ...(full ? { product: usd(e.productCents), fees: usd(e.feeCents), shipping: usd(e.shippingCents) } : {}),
    subTotal: usd(beforeDiscount),
    discount: usd(e.discountCents),
    grandTotal: usd(beforeDiscount - e.discountCents),
    premiumUpcharge: usd(e.premiumCents),
    totalWithPremiums: usd(e.totalCents),
    ...(full && e.voucher ? { voucher: e.voucher } : {}),
    ...(e.warning ? { warning: e.warning } : {}),
  };
}

/** A selection line without its zero-valued fields. */
export function compactSelection(s: SelectedMeal) {
  return {
    index: s.index,
    quantity: s.quantity,
    name: s.name,
    ...(s.premiumBoxCents > 0 ? { premiumBoxCents: s.premiumBoxCents } : {}),
    ...(s.baseIndex !== undefined ? { baseIndex: s.baseIndex } : {}),
  };
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * A best-effort read: the value, or the reason it could not be read. A caller
 * that cancelled is not a reason: its abort propagates.
 */
export async function attempt<T>(run: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (err) {
    if (currentCallSignal()?.aborted) throw err;
    return { ok: false, reason: messageOf(err) };
  }
}

/**
 * Whether a failure is the transport/bridge (unreachable, timed out, the
 * browser session unreadable) rather than HelloFresh answering — an HTTP 4xx
 * or a missing input is not.
 */
export function isBridgeFailure(err: unknown): boolean {
  if (err instanceof HelloFreshBridgeError) return true;
  if (err instanceof McpToolError) return err.kind === 'transport' || err.kind === 'timeout';
  // Duck-typed: a duplicated @fetchproxy package breaks instanceof.
  return err instanceof Error && err.name.startsWith('Fetchproxy');
}

/**
 * The calculator attempts of ONE tool call. The first attempt runs alone
 * (concurrent weeks wait for it); once one fails because of the
 * transport/bridge, every later week skips the calculator and gets that same
 * reason at once, so a down bridge costs one failure (one timeout), not one
 * per week. A cancelled call propagates (see `attempt`).
 */
export function calculatorGate() {
  let down: string | undefined;
  let first: Promise<unknown> | undefined;
  return async function price<T>(run: () => Promise<T>): Promise<Attempt<T>> {
    // Settled either way (it rejects only when the caller cancelled — then this call's own attempt rethrows too).
    if (first) await Promise.allSettled([first]);
    if (down !== undefined) return { ok: false, reason: down };
    const tried = attempt(async () => {
      try {
        return await run();
      } catch (err) {
        if (isBridgeFailure(err)) down = messageOf(err);
        throw err;
      }
    });
    first ??= tried;
    return tried;
  };
}

export type CalculatorGate = ReturnType<typeof calculatorGate>;

// ---- brief ----------------------------------------------------------------------------

/** `YYYY-MM-DD` of an ISO timestamp as HelloFresh wrote it (its own offset), or undefined. */
export const dateOf = (iso: string | undefined) => iso?.slice(0, 10);

/**
 * The deliveries whose delivery date falls in the inclusive `start`–`end` days,
 * and notes on what the range cannot show. HelloFresh's upcoming list has no
 * documented date filter or paging (docs/HELLOFRESH-API.md), so the range is applied here — on the
 * same date the brief line prints — and days the list does not reach are named
 * rather than read as "no box". With neither end given, nothing changes.
 */
export function deliveriesInRange(
  deliveries: readonly ProjectedDelivery[],
  start: string | undefined,
  end: string | undefined,
  today: string,
): { deliveries: ProjectedDelivery[]; notes: string[] } {
  const from = start ?? end;
  if (from === undefined) return { deliveries: [...deliveries], notes: [] };
  const notes: string[] = [];
  const dates = deliveries.flatMap((d) => dateOf(d.deliveryDate) ?? []).sort();
  const first = dates[0];
  const last = dates.at(-1);
  // One box a week at most, so the first and last listed ISO weeks are fully covered.
  if (first && from < today && isoWeekOf(from) < isoWeekOf(first)) {
    notes.push(`HelloFresh lists no week before ${first}, so earlier past boxes in this range are not shown`);
  }
  if (last && end && isoWeekOf(end) > isoWeekOf(last)) {
    notes.push(`HelloFresh lists no week after ${last} yet, so later days in this range are unknown`);
  }
  const undated = deliveries.length - dates.length;
  if (undated > 0) notes.push(`${undated} week${undated === 1 ? '' : 's'} with no delivery date left out of this range`);
  return { deliveries: deliveries.filter((d) => inBriefWindow(dateOf(d.deliveryDate), start, end)), notes };
}

/**
 * One delivery as one brief line (the shared `briefLine`, ≤ 120 chars):
 * `2026-W49 — 2026-11-30 — running, 2×6, cutoff 11-25`. The date is the
 * delivery day as HelloFresh wrote it (zone-less, so it is kept as is).
 */
export function deliveryBriefLine(d: ProjectedDelivery): string {
  const status = [
    d.status,
    ...(d.meals && d.servings ? [`${d.meals}×${d.servings}`] : []),
    ...(d.cutoffDate ? [`cutoff ${d.cutoffDate.slice(5, 10)}`] : []),
  ].join(', ');
  return briefLine({ title: d.week, date: dateOf(d.deliveryDate), status }, { untitled: 'unknown week' });
}
