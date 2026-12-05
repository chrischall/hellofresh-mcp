# hellofresh-mcp

Unofficial HelloFresh (US) MCP (`@chrischall/hellofresh-mcp`): subscription,
delivery weeks, menus and meal picks, plus confirm-gated writes (pick meals,
one-week size / delivery day, skip / unskip, permanent plan size and schedule,
favourite / un-favourite a recipe, rate a delivered recipe), favourites and ratings reads, cooking-day
reads (recipe detail, cook order, pantry check), and four read-only planner tools
(profiles, suggest, weekly plan, multi-week plan). stdio
transport, tool prefix `hf_`.

## Commands

```bash
npm run build          # tsc → dist/, then esbuild → dist/bundle.js (the .mcpb entry, runs with NO node_modules)
npm test               # typecheck (src + tests) + vitest (server-boot spawns the built artifacts — build first)
npm run test:coverage  # 100% thresholds, run by CI
```

## How it talks to HelloFresh (fetchproxy *bootstrap*)

- The bridge (serverName `hellofresh-mcp`, port `HELLOFRESH_WS_PORT`, default
  37149) is used ONLY to read the `apiV2Auth` cookie on `www.hellofresh.com`
  and to write a refreshed token set back to it. Every API call is plain Node
  `fetch` to `https://www.hellofresh.com/gw` with `Authorization: Bearer` —
  except `POST /gw/calculate` (the real box price), which Cloudflare refuses
  from Node: it runs as an in-tab fetch (`bridge.fetchInTab`, the `fetch`
  capability already in the pairing scope) with the same bearer. Its answer
  carries ids and the address: project to money fields only.
- The refresh token ROTATES on every `POST /gw/refresh` and the response sets
  no cookie: a Node-side refresh MUST be written back (js-cookie v3 encoding,
  `encodeAuthCookie` in `src/session.ts`) or the browser is signed out. The
  lifecycle (cache → browser cookie → refresh + write-back, 401 replay once) is
  in `src/session.ts`; read its header before touching it.
- The session survives restarts through `src/session-cache.ts` (one 0600 file,
  `user_data` stripped, cross-process lock around a refresh). A STORED refresh
  token is POSTed without the browser only when it is our own and its
  write-back failed — any other may already be rotated by the browser.
- Changing the bridge's declared scope (cookie `apiV2Auth`, cookie write)
  forces every user to re-pair.
- No token value may appear in an error, result or log (`redactValues`).
  Subscription / delivery records are projected to an allowlist: never return
  name, email, address or payment fields.

## Layout

- `src/tools/index.ts` — `TOOL_REGISTRARS`, the ONE registrar list.
  `src/index.ts` registers it; the roster, annotation and hints tests drive it.
  A new tool also needs a `manifest.json` `tools` entry, a README row, a line
  in `skills/hellofresh/SKILL.md` and an intent in `tests/hints.test.ts` (all
  tested), and `tests/server-boot.test.ts` `minTools` raised.
- `src/instructions.ts` — `SERVER_INSTRUCTIONS`, the MCP server instructions
  `runMcp` sends once at `initialize`: the map of how the tools fit together
  (weekly flow, one-call planners, confirm-gated writes). Per-call rules stay in
  each tool's description. Keep it generic (no household routine) and short;
  every `hf_` name in it must be a registered tool (`tests/instructions.test.ts`),
  and `tests/server-boot.test.ts` checks the built server sends it. Renaming a
  tool or changing the weekly flow means updating it.
- `src/tools/writes/` (`shared.ts` gate + checks, `week.ts`, `plan.ts`) — every write is plan → `confirmWrite` → execute →
  re-read, answering `status: verified | unverified`. `registerGated` maps
  the compact write definitions onto mcp-utils' `registerWrite` (which carries
  the `_meta` hint and annotation overrides).
- `src/tools/favorites.ts` — favourites (list + confirm-gated add/remove,
  verified by re-reading the list), the ratings list, and `hf_rate_recipe`
  (confirm-gated; stars plus the website's feedback categories, read live from
  the rating itself; verified by re-reading that rating). The planner reads both
  best effort (`readPersonal` in `src/tools/shared.ts`).
- `src/cooking.ts` + `src/tools/cooking.ts` — `hf_get_recipe` /
  `hf_cooking_plan` / `hf_pantry_check`: a pure recipe projection, cook-order
  ranking and pantry aggregation, and the
  read-only tools (recipe text is third-party: answered as untrusted content).
- `src/support.ts` + `src/tools/support.ts` — `hf_support_start` / `hf_support_send`
  (confirm-gated) / `hf_support_read`: HelloFresh's website chat, a third-party
  Sierra agent on `eu.sierra.chat` (NOT /gw). Its request carries the HelloFresh
  access token (`memory.secrets.CUSTOMER_JWT`, as the site sends it): never log
  or return it. Conversations (id + encryption key) live in memory only; the
  key is never returned. Replies are answered as untrusted content.
- `src/tools/promo.ts` — `hf_promo_status`: the voucher's boxes used/left and each
  running week's real discount from the calculator (bounded by `PRICE_CONCURRENCY`),
  with warnings. Read-only.
- `src/planner.ts` — pure scoring for `hf_suggest_meals` / `hf_weekly_plan`
  (and `hf_plan_weeks`, which runs the weekly plan per week in `src/tools/planner.ts`),
  driven by a planner profile (`src/profiles.ts`: `HELLOFRESH_PROFILES` →
  `HELLOFRESH_PROFILES_FILE` → built-in `couple` / `family`, parsed once, a bad
  config is a tool error). No household-specific rules belong in the repo:
  personal profiles live in the user's local config.
- `docs/HELLOFRESH-API.md` — the ONLY source of endpoint shapes. Never code an
  endpoint or body that isn't in it; add it there (live-verified) first.
- `skills/hellofresh/` — the MCP-usage skill. Its `<!-- fleet:… -->` sections
  are generated: `npm run build && npx mcp-utils-skill-sections --write`
  (`npm run skills:check`, run by `tests/docs.test.ts`, fails on drift); fix
  the source data (`manifest.json`, `mint.yaml`, `_meta.mint`), never the
  generated text. `skills/hellofresh-fpx/` — the standalone shell tier (its
  `scripts/hf-token.mjs` is executed by `tests/fpx-token-helper.test.ts`;
  `references/SETUP.md` is a verbatim copy of `@fetchproxy/cli`'s shared
  setup reference, re-copied when that package is bumped).
- Env vars: a new one goes in `mint.yaml`, `server.json`, the README
  configuration table and a `manifest.json` `user_config` setting (all tested
  against `mint.yaml`).

## Rules specific to this repo

- The repo is public: no real customer, subscription or plan ids, customer
  uuids, emails or addresses anywhere — fixtures are synthetic. `git grep` any
  value captured from a live session before committing. Recipes on the menu
  fixture are public and fine.
- Out of scope, by decision: cancelling the subscription (irreversible — the
  website only), the meal-preference preset (the API refuses it), and add-ons.
  Likewise the delivery-issue
  form (`/contact-page/self-report`): only its categories GET is verified; its
  submit / credit choice is not, so there is no `hf_report_delivery_issue`.
- US market only (`country=US`, `locale=en-US`).
- Tests make no network calls.
