// The MCP server instructions: sent ONCE, in the `initialize` result, so a
// client learns how the tools fit together without reading ~30 descriptions.
// Each tool description still carries its own per-call rules (confirm gate,
// cutoff, untrusted text); this is only the map between them. Every `hf_` name
// here is checked against the registered tools (tests/instructions.test.ts),
// and the built server is checked to send exactly this (tests/server-boot.test.ts).
// Generic server behaviour only: no household routine belongs here.

/** How the HelloFresh tools fit together, as MCP server instructions. */
export const SERVER_INSTRUCTIONS = [
  'HelloFresh (US) meal-kit subscription. Weeks are ISO weeks (e.g. 2026-W49).',
  'Weekly flow: hf_list_deliveries lists upcoming weeks with status (running / skipped / delivered) and meal-pick cutoff; hf_get_delivery shows one week (picks, size, price, alternative delivery days).',
  'Meals are picked by the menu indexes hf_get_menu gives for that week. hf_select_meals replaces the week’s picks; the count must equal the box’s meals per week.',
  'Per week: hf_set_week_size (may reset that week’s picks, so pick after it), hf_set_week_delivery_day (a slot from hf_get_delivery), hf_skip_week / hf_unskip_week. A skipped week must be unskipped before its size, day or meals can change.',
  'Week changes are refused once that week’s cutoff has passed. hf_change_plan_size and hf_change_delivery_schedule change the plan for all future weeks; a plan size change resets one-week sizes.',
  'One-call helpers (read-only): hf_weekly_plan plans one week for a planner profile (hf_list_profiles) and returns the follow-up writes in order (unskip, size, meals); hf_plan_weeks does up to 6 weeks; hf_suggest_meals ranks one week’s menu. They boost favourites, never repeat a recent pick, and never suggest a recipe rated 2 of 5 or lower.',
  'Cooking: hf_get_recipe, hf_cooking_plan, hf_pantry_check. Account writes (meals, sizes, days, skips, plan, favourites, ratings, support messages) are confirm-gated: preview first, then the user approves.',
].join('\n');
