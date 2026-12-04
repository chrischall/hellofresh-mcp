/**
 * The MCP server instructions (sent once, in the `initialize` result) map how
 * the tools fit together. They name tools, so guard them against the REAL
 * registrars: a renamed or removed tool must not leave the instructions
 * pointing at something that does not exist. That the built server actually
 * sends them is pinned end to end in `server-boot.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';
import { registeredTools } from './helpers.js';

describe('SERVER_INSTRUCTIONS', () => {
  it('names only registered tools', async () => {
    const registered = new Set((await registeredTools()).map((t) => t.name));
    const mentioned = [...new Set(SERVER_INSTRUCTIONS.match(/\bhf_[a-z_]+\b/g) ?? [])];
    expect(mentioned.length).toBeGreaterThan(0);
    expect(mentioned.filter((n) => !registered.has(n))).toEqual([]);
  });

  it('names the weekly-flow hubs and the one-call planners', () => {
    for (const tool of [
      'hf_list_deliveries',
      'hf_get_delivery',
      'hf_get_menu',
      'hf_select_meals',
      'hf_set_week_size',
      'hf_set_week_delivery_day',
      'hf_skip_week',
      'hf_unskip_week',
      'hf_weekly_plan',
      'hf_plan_weeks',
      'hf_suggest_meals',
    ]) {
      expect(SERVER_INSTRUCTIONS).toContain(tool);
    }
  });

  it('stays short enough to send on every connection', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(1_600);
  });
});
