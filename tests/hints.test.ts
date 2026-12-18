/**
 * Context-group hints (`_meta.mint`), asserted against the SERVED tool list
 * with the mcp-utils contract kit. The intent table below is this server's
 * decision — a new tool cannot skip it; the kit checks the contract rules.
 */

import { describe, expect, it } from 'vitest';
import { expectCanonicalReadContract, expectMintHintContract, mintHintReport } from '@chrischall/mcp-utils/test';
import { registeredTools } from './helpers.js';

/** The intent every tool declares (hf_healthcheck joins no group). */
const EXPECTED: Record<string, string> = {
  hf_get_subscription: 'lookup',
  hf_list_deliveries: 'whats-on',
  hf_get_delivery: 'lookup',
  hf_get_menu: 'lookup',
  hf_list_box_sizes: 'lookup',
  hf_recent_picks: 'lookup',
  hf_select_meals: 'change',
  hf_set_week_size: 'change',
  hf_set_week_delivery_day: 'change',
  hf_skip_week: 'change',
  hf_unskip_week: 'change',
  hf_change_plan_size: 'change',
  hf_change_delivery_schedule: 'change',
  hf_list_profiles: 'lookup',
  hf_suggest_meals: 'other',
  hf_weekly_plan: 'other',
  hf_plan_weeks: 'other',
  hf_get_recipe: 'lookup',
  hf_cooking_plan: 'whats-on',
  hf_pantry_check: 'lookup',
  hf_list_favorites: 'lookup',
  hf_list_ratings: 'lookup',
  hf_favorite_recipe: 'change',
  hf_unfavorite_recipe: 'change',
  hf_rate_recipe: 'change',
  hf_promo_status: 'lookup',
  hf_support_start: 'send',
  hf_support_send: 'send',
  hf_support_read: 'lookup',
};

const byIntent = (table: Record<string, string>) => {
  const out: Record<string, string[]> = {};
  for (const [name, intent] of Object.entries(table)) (out[intent] ??= []).push(name);
  for (const names of Object.values(out)) names.sort();
  return out;
};

describe('context-group hints', () => {
  it('meet the mcp-host contract: food domain, a hint on every tool but the healthcheck', async () => {
    expectMintHintContract(await registeredTools(), { prefix: 'hf', domain: 'food' });
  });

  it('every tool declares the intent in the table', async () => {
    const report = mintHintReport(await registeredTools(), { prefix: 'hf', domain: 'food' });
    const actual = Object.fromEntries(Object.entries(report.byIntent).map(([k, v]) => [k, [...v].sort()]));
    expect(actual).toEqual(byIntent(EXPECTED));
  });

  it('hf_list_deliveries is the one canonical read, for whats-on, with a brief view', async () => {
    const tools = await registeredTools();
    expect(mintHintReport(tools, { prefix: 'hf' }).canonical).toEqual(['hf_list_deliveries']);
    const view = tools.find((t) => t.name === 'hf_list_deliveries')?.inputSchema?.properties?.view as { enum?: string[] };
    expect(view.enum).toContain('brief');
  });

  it('every canonical read records whether it takes a date range', async () => {
    // Each delivery week has one delivery date, so the read is RANGED on it.
    expectCanonicalReadContract(await registeredTools(), { hf_list_deliveries: 'ranged' });
  });

  it('nothing is listable per person, and only hf_list_deliveries takes a date range', async () => {
    for (const t of await registeredTools()) {
      const mint = t._meta?.mint as Record<string, unknown> | undefined;
      expect(mint?.subject, t.name).toBeUndefined();
      expect(mint?.when, t.name).toEqual(t.name === 'hf_list_deliveries' ? { start: 'start', end: 'end' } : undefined);
    }
  });
});
