// The read tools: subscription, deliveries (the canonical whats-on read),
// one delivery, a week's menu, box sizes and recent picks. Every record goes
// out through the normalize.ts allowlist projections — the raw subscription
// and delivery records carry the customer's name, email, addresses and
// payment token, none of which is ever returned.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  briefResult,
  briefViewParam,
  briefWindowParams,
  McpToolError,
  isBriefView,
  mapWithConcurrency,
  minifiedResult,
  resolveView,
  todayIso,
  toolAnnotations,
} from '@chrischall/mcp-utils';
import {
  parseSku,
  projectDelivery,
  projectTracking,
  trackingPublicId,
  projectSubscription,
  type ProjectedDelivery,
  type ProjectedMeal,
  type ProjectedVariant,
  type SelectedMeal,
} from '../normalize.js';
import { isoWeekOf, shiftWeek } from '../weeks.js';
import type { RawDelivery, RawSubscription } from '../types.js';
import { LOOKUP, foodMeta } from './hints.js';
import {
  HF_VIEWS,
  PRICE_CONCURRENCY,
  attempt,
  type Account,
  type CalculatorGate,
  boxNumbering,
  boxNumbers,
  calculatorGate,
  deliveriesInRange,
  deliveryBriefLine,
  byWeek,
  compactSelection,
  dateOf,
  estimateFor,
  estimatedPrice,
  hellofreshPrice,
  hfView,
  loadAccount,
  nextBoxNumberParam,
  premiumCentsOf,
  readMenu,
  readPicks,
  weekParam,
} from './shared.js';
import type { ToolDeps } from './index.js';

const readOnly = (title: string) => toolAnnotations({ title, readOnly: true, idempotent: true, openWorld: true });

// ---- projections for the compact rung --------------------------------------------

function fullVoucher(v: RawSubscription['voucherInfo']) {
  if (!v) return undefined;
  const rules = v.discount_settings?.discount_rule?.box_rule ?? {};
  return {
    code: v.code,
    active: v.is_active === true,
    discountType: v.discount_type,
    boxCount: v.discount_settings?.box_count,
    boxRules: Object.entries(rules)
      .map(([box, rule]) => ({ box: Number(box), percent: (rule?.discount_value ?? 0) / 100, appliesTo: rule?.applicable_to }))
      .sort((a, b) => a.box - b.box),
  };
}

function compactDelivery(d: ProjectedDelivery) {
  return {
    week: d.week,
    deliveryDate: dateOf(d.deliveryDate),
    cutoffDate: d.cutoffDate,
    status: d.status,
    meals: d.meals,
    servings: d.servings,
    sku: d.sku,
    deliveryName: d.deliveryName,
  };
}

const premiumFields = (perServing: number, box: number) =>
  perServing > 0 || box > 0 ? { premiumPerServingCents: perServing, premiumBoxCents: box } : {};

function compactVariant(v: ProjectedVariant) {
  return {
    index: v.index,
    title: v.title,
    ...(v.seafoodKind ? { seafoodKind: v.seafoodKind } : {}),
    ...premiumFields(v.premiumPerServingCents, v.premiumBoxCents),
    ...(v.selectedQuantity > 0 ? { selected: v.selectedQuantity } : {}),
  };
}

function compactMeal(m: ProjectedMeal) {
  return {
    index: m.index,
    name: m.name,
    category: m.category,
    ...(m.seafoodKind ? { seafoodKind: m.seafoodKind } : {}),
    kidFriendly: m.kidFriendly,
    quick: m.quick,
    totalMinutes: m.totalMinutes,
    ...premiumFields(m.premiumPerServingCents, m.premiumBoxCents),
    ...(m.selectedQuantity > 0 ? { selected: m.selectedQuantity } : {}),
    ...(m.variants.length > 0 ? { variants: m.variants.map(compactVariant) } : {}),
  };
}

// ---- menu filters ------------------------------------------------------------------

interface MenuFilters {
  seafood_only?: boolean;
  kid_friendly?: boolean;
  max_minutes?: number;
  max_premium_per_serving?: number;
  selected_only?: boolean;
}

type Filtered = ProjectedMeal & { onlyVariantsMatch?: true };

/**
 * Kid-friendliness and time belong to the recipe, so they gate the course and
 * its swaps alike. Seafood, premium and selection are per dish: a course that
 * fails them is still listed when one of its swaps passes (with only the
 * passing swaps, and `onlyVariantsMatch`).
 */
function applyFilters(meals: ProjectedMeal[], f: MenuFilters): Filtered[] {
  const dish = (d: { isSeafood: boolean; premiumPerServingCents: number; selectedQuantity: number }) =>
    (!f.seafood_only || d.isSeafood) &&
    (f.max_premium_per_serving === undefined || d.premiumPerServingCents <= f.max_premium_per_serving) &&
    (!f.selected_only || d.selectedQuantity > 0);
  return meals.flatMap((m): Filtered[] => {
    const recipeOk =
      (!f.kid_friendly || m.kidFriendly) &&
      (f.max_minutes === undefined || (m.totalMinutes !== undefined && m.totalMinutes <= f.max_minutes));
    if (!recipeOk) return [];
    const variants = m.variants.filter(dish);
    if (dish(m)) return [{ ...m, variants }];
    return variants.length > 0 ? [{ ...m, variants, onlyVariantsMatch: true }] : [];
  });
}

// ---- registration -------------------------------------------------------------------

export function registerReadTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;

  /**
   * The box's carrier tracking, best effort: none before the box is labelled
   * (no HelloFresh tracking link yet); a failed read keeps the delivery's own
   * code and link and says why.
   */
  const readTracking = async (raw: RawDelivery, full: boolean): Promise<Record<string, unknown>> => {
    const publicId = trackingPublicId(raw.tracking);
    if (!publicId) return {};
    const read = await attempt(async () => projectTracking(await client.getTracking(publicId)));
    if (!read.ok || read.value.boxes.length === 0) {
      return {
        tracking: { trackingCode: raw.tracking?.tracking_code || undefined, trackingUrl: raw.tracking?.tracking_link },
        trackingError: read.ok ? 'HelloFresh returned no tracked box for this delivery.' : read.reason,
      };
    }
    const [first, ...more] = read.value.boxes;
    const shape = (b: typeof first) => (full ? b : { ...b, history: undefined });
    return { tracking: shape(first), ...(more.length > 0 ? { moreBoxes: more.map(shape) } : {}) };
  };
  const now = deps.now ?? Date.now;

  server.registerTool(
    'hf_get_subscription',
    {
      description:
        'Read the HelloFresh meal-kit subscription: the plan’s box size (meals × people, SKU), price per box, ' +
        'meal-preference preset, delivery weekday/slot and frequency, the next delivery week and its cutoff, ' +
        'pause/cancel state and the voucher (discount code). Never returns name, email, address or payment details.',
      annotations: readOnly('HelloFresh: get subscription'),
      _meta: foodMeta('lookup', { aliases: ['hellofresh plan', 'meal kit subscription'] }),
      inputSchema: z.object({
        view: hfView('compact keeps the plan, schedule and voucher code; full adds the plan id and the voucher’s per-box discount rules.'),
      }),
    },
    async ({ view }) => {
      const { subscription } = await loadAccount(client);
      const projected = projectSubscription(subscription);
      if (resolveView(view, HF_VIEWS) === 'compact') return minifiedResult({ subscription: projected });
      return minifiedResult({
        subscription: { ...projected, customerPlanId: subscription.customerPlanId, voucher: fullVoucher(subscription.voucherInfo) },
      });
    },
  );

  /** HelloFresh's price for a running week's box (its picks' premiums added), else the labelled local estimate. */
  async function priceWeek(
    account: Account,
    delivery: ProjectedDelivery,
    week: string,
    selection: SelectedMeal[] | undefined,
    full: boolean,
    fallbackBoxNumber: () => Promise<number | undefined>,
    gate: CalculatorGate,
  ) {
    const real = await gate(() =>
      hellofreshPrice(
        client,
        account,
        {
          week,
          sku: delivery.sku,
          people: delivery.servings,
          deliveryOption: delivery.deliveryOption,
          deliveryDate: delivery.deliveryDate,
          recipeIndexes: (selection ?? []).map((m) => m.index),
          premiumCents: selection ? premiumCentsOf(selection) : undefined,
        },
        now(),
      ),
    );
    if (real.ok) return real.value;
    const estimate = estimateFor(delivery, selection ?? [], account, await fallbackBoxNumber());
    if (!selection) {
      const note = 'The menu could not be read, so premium upcharges are not included.';
      estimate.warning = estimate.warning ? `${estimate.warning} ${note}` : note;
    }
    return estimatedPrice(estimate, real.reason, full);
  }

  server.registerTool(
    'hf_list_deliveries',
    {
      description:
        'List upcoming HelloFresh deliveries (about the next 7 weeks): each week’s delivery date, meal-pick cutoff, ' +
        'status (running, skipped, delivered), box size and, for running weeks, the box price — HelloFresh’s own ' +
        'checkout total (voucher, shipping and tax applied) plus the picked meals’ premium upcharge, or a labelled ' +
        'local estimate when that cannot be read. Answers "what HelloFresh boxes are coming?" — view "brief" gives ' +
        'one line per week (no prices). start / end (YYYY-MM-DD, inclusive) keep only the weeks delivered in that range.',
      annotations: readOnly('HelloFresh: list deliveries'),
      _meta: foodMeta('whats-on', {
        canonical: true,
        when: { start: 'start', end: 'end' },
        aliases: ['hellofresh', 'meal kit', 'meal delivery', 'dinner box', 'hellofresh box'],
      }),
      inputSchema: z.object({
        ...briefWindowParams(),
        view: briefViewParam(
          ['compact', 'full'],
          'Here "compact" gives the week, dates, status, box size and the price; "full" adds every allowlisted ' +
            'delivery field (allowed actions, alternative delivery-day slots) and, for an estimate, every estimate ' +
            'field; a brief line reads `2026-W49 — 2026-11-30 — running, 2×6, cutoff 11-25`, with no prices (no per-week calls).',
        ),
        next_box_number: nextBoxNumberParam,
      }),
    },
    async ({ start, end, view, next_box_number }) => {
      if (start && end && start > end) {
        throw new McpToolError(`start ${start} is after end ${end}.`, { hint: 'Pass start on or before end (both inclusive).' });
      }
      const account = await loadAccount(client);
      const listed = ((await client.listDeliveries()).items ?? []).map(projectDelivery).sort(byWeek);
      const { deliveries, notes } = deliveriesInRange(listed, start, end, todayIso({ now: new Date(now()) }));
      if (isBriefView(view)) {
        return briefResult(deliveries.map(deliveryBriefLine), {
          header: notes,
          whoWrote: 'Week ids and statuses come from HelloFresh.',
        });
      }
      const numbering = boxNumbering(account.subscription, next_box_number);
      // Numbered over every listed week: a range must not renumber the boxes.
      const numbers = boxNumbers(listed, numbering.next);
      const full = view === 'full';
      const running = deliveries.filter((d): d is ProjectedDelivery & { week: string } => d.status === 'running' && !!d.week);
      const gate = calculatorGate();
      const priced = new Map(
        await mapWithConcurrency(running, PRICE_CONCURRENCY, async (d) => {
          const menu = await attempt(() => readMenu(client, account, d, d.week));
          const selection = menu.ok ? menu.value.selected : undefined;
          const price = await priceWeek(account, d, d.week, selection, full, async () => numbers.get(d.week), gate);
          return [d.week, price] as const;
        }),
      );
      const anyEstimate = [...priced.values()].some((p) => p.source === 'estimate');
      return minifiedResult({
        deliveries: deliveries.map((d) => {
          const base = full ? d : compactDelivery(d);
          const price = d.week ? priced.get(d.week) : undefined;
          return price ? { ...base, price } : base;
        }),
        ...(notes.length > 0 ? { rangeNotes: notes } : {}),
        ...(priced.size > 0
          ? {
              priceNote:
                'Every price amount is in US dollars, for both sources. price.source "hellofresh" is HelloFresh’s own ' +
                'checkout price; "estimate" is a local fallback (product + fees + shipping − voucher) used when the ' +
                'calculator could not be read. In both, grandTotal leaves premium recipe upcharges out, premiumUpcharge ' +
                `reports them and totalWithPremiums adds them.${anyEstimate ? ` ${numbering.note}` : ''}`,
            }
          : {}),
      });
    },
  );

  server.registerTool(
    'hf_get_delivery',
    {
      description:
        'Read one HelloFresh delivery week: delivery date and slot, meal-pick cutoff, status, box size, the meals ' +
        'currently picked (with any premium upcharge), allowed actions, alternative delivery days, the box price ' +
        '— HelloFresh’s own checkout total plus the picked meals’ premium upcharge, or a labelled local estimate ' +
        'when that cannot be read — and, once the box is labelled, its carrier tracking: carrier, tracking code, ' +
        'live status (e.g. delayed / shortage, delivered) and, in the full view, the status history.',
      annotations: readOnly('HelloFresh: get delivery'),
      _meta: LOOKUP,
      inputSchema: z.object({
        week: weekParam,
        box_number: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .describe(
            'This box’s number, counting every box ever delivered — overrides the number derived from next_box_number. ' +
              'Only used by the local estimate (when HelloFresh’s price cannot be read).',
          ),
        next_box_number: nextBoxNumberParam,
        view: hfView('compact keeps the essentials; full adds every allowlisted field (prices, slot handle, sub-status) and, for an estimate, every estimate field.'),
      }),
    },
    async ({ week, box_number, next_box_number, view }) => {
      const account = await loadAccount(client);
      const raw = await client.getDelivery(account.subscriptionId, week);
      const delivery = projectDelivery(raw);
      const menu = delivery.status === 'skipped' ? undefined : await attempt(() => readMenu(client, account, delivery, week));
      const selected = menu?.ok ? menu.value.selected : undefined;
      const full = resolveView(view, HF_VIEWS) === 'full';
      const tracking = await readTracking(raw, full);

      let boxNumberNote: string | undefined;
      // The upcoming list is read only when the estimate needs a derived box number.
      const fallbackBoxNumber = async () => {
        if (box_number !== undefined) return box_number;
        const numbering = boxNumbering(account.subscription, next_box_number);
        boxNumberNote = numbering.note;
        const upcoming = ((await client.listDeliveries()).items ?? []).map(projectDelivery);
        return boxNumbers(upcoming, numbering.next).get(week);
      };
      const price = delivery.status === 'running' ? await priceWeek(account, delivery, week, selected, full, fallbackBoxNumber, calculatorGate()) : undefined;

      return minifiedResult({
        ...(full
          ? delivery
          : {
              ...compactDelivery(delivery),
              week,
              productName: delivery.productName,
              deliveryDay: delivery.deliveryDay,
              allowedActions: delivery.allowedActions,
              oneOffDaySlots: delivery.oneOffDaySlots,
            }),
        ...(selected ? { selection: selected.map(compactSelection) } : {}),
        ...(menu && !menu.ok ? { selectionError: menu.reason } : {}),
        ...(price ? { price } : {}),
        ...(boxNumberNote ? { boxNumberNote } : {}),
        ...tracking,
      });
    },
  );

  server.registerTool(
    'hf_get_menu',
    {
      description:
        'Read the HelloFresh menu for a delivery week at that week’s box size: every recipe with its index (used to ' +
        'pick meals), category, seafood kind (shrimp/fish/other), kid-friendly, quick, total minutes, premium ' +
        'upcharge per serving and per box, protein swaps (variants) and what is currently picked. Filters: ' +
        'seafood_only, kid_friendly, max_minutes, max_premium_per_serving, selected_only.',
      annotations: readOnly('HelloFresh: get menu'),
      _meta: foodMeta('lookup', { aliases: ['hellofresh menu', 'hellofresh recipes', 'meal options'] }),
      inputSchema: z.object({
        week: weekParam,
        seafood_only: z.boolean().optional().describe('Only seafood dishes (a course is kept for a seafood protein swap).'),
        kid_friendly: z.boolean().optional().describe('Only recipes HelloFresh tags kid friendly.'),
        max_minutes: z.number().int().positive().optional().describe('Only recipes that take at most this many minutes in total.'),
        max_premium_per_serving: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Highest premium upcharge per serving, in US cents (0 = no premium meals; 699 = up to $6.99).'),
        selected_only: z.boolean().optional().describe('Only the meals currently picked for the week.'),
        view: hfView(
          'compact keeps index, name, category, seafood kind, kid-friendly, quick, minutes, premiums (only when non-zero), ' +
            'selection and swaps; full adds headline, tags, cuisine, label and recipe URL.',
        ),
      }),
    },
    async ({ week, view, ...filters }) => {
      const account = await loadAccount(client);
      const delivery = projectDelivery(await client.getDelivery(account.subscriptionId, week));
      const menu = await readMenu(client, account, delivery, week);
      const meals = applyFilters(menu.meals, filters);
      const active = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined));
      const full = resolveView(view, HF_VIEWS) === 'full';
      return minifiedResult({
        week,
        box: { sku: delivery.sku, meals: delivery.meals, servings: delivery.servings },
        cutoffDate: delivery.cutoffDate,
        status: delivery.status,
        mealsReady: menu.mealsReady,
        selected: menu.selected.map(compactSelection),
        ...(Object.keys(active).length > 0 ? { filters: active } : {}),
        total: menu.meals.length,
        shown: meals.length,
        meals: meals.map((m) =>
          full ? m : { ...compactMeal(m), ...(m.onlyVariantsMatch ? { onlyVariantsMatch: true } : {}) },
        ),
      });
    },
  );

  server.registerTool(
    'hf_list_box_sizes',
    {
      description:
        'List the HelloFresh box sizes this subscription can switch to — meals per week × people (servings), with ' +
        'the SKU that names it — and mark the current plan size.',
      annotations: readOnly('HelloFresh: list box sizes'),
      _meta: foodMeta('lookup', { aliases: ['box size', 'servings', 'how many meals'] }),
      inputSchema: z.object({
        view: hfView('compact is one flat list sorted by meals then people; full keeps HelloFresh’s product groups.'),
      }),
    },
    async ({ view }) => {
      const account = await loadAccount(client);
      const current = account.subscription.product?.sku;
      const options = await client.getProductOptions(account.subscriptionId);
      const groups = (options.items ?? []).map((g) => ({
        handle: g.handle,
        name: g.name,
        products: (g.products ?? []).flatMap((p) => {
          const size = parseSku(p.handle);
          if (!p.handle || !size) return [];
          const meals = Number(p.specs?.meals ?? size.meals);
          const people = Number(p.specs?.size ?? size.people);
          return [{ sku: p.handle, meals, people, ...(p.handle === current ? { current: true as const } : {}) }];
        }),
      }));
      if (resolveView(view, HF_VIEWS) === 'full') return minifiedResult({ current, groups });
      const sizes = groups.flatMap((g) => g.products).sort((a, b) => a.meals - b.meals || a.people - b.people);
      return minifiedResult({ current, sizes });
    },
  );

  server.registerTool(
    'hf_recent_picks',
    {
      description:
        'List the HelloFresh meals picked in recent weeks — the current week and the weeks_back weeks before it — ' +
        'to avoid repeating a recipe. Best effort: each week’s menu is read separately, and weeks that cannot be ' +
        'read are listed with the reason. Weeks before the subscription’s first delivery week had no box ' +
        '(status no_box).',
      annotations: readOnly('HelloFresh: recent picks'),
      _meta: foodMeta('lookup', { aliases: ['recent hellofresh meals', 'what did we have'] }),
      inputSchema: z.object({
        weeks_back: z.number().int().min(0).max(12).optional().describe('How many weeks before through_week to include (default 4).'),
        through_week: weekParam
          .optional()
          .describe('The last week to include, as an ISO week (default: the current week).'),
      }),
    },
    async ({ weeks_back, through_week }) => {
      const account = await loadAccount(client);
      const through = through_week ?? isoWeekOf(todayIso({ now: new Date(now()) }));
      const back = weeks_back ?? 4;
      const weeks = Array.from({ length: back + 1 }, (_, i) => shiftWeek(through, i - back));
      const { weeks: read, recipeNames, unreadable } = await readPicks(client, account, weeks);
      return minifiedResult({
        throughWeek: through,
        ...(read.some((w) => w.status === 'no_box') ? { firstDeliveryWeek: account.subscription.firstDeliveryWeek } : {}),
        weeks: read,
        recipeNames,
        ...(unreadable.length > 0 ? { unreadable } : {}),
      });
    },
  );
}
