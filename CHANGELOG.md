# Changelog

## [0.7.1](https://github.com/chrischall/hellofresh-mcp/compare/v0.7.0...v0.7.1) (2026-12-23)


### Bug Fixes

* **deps:** bump @chrischall/mcp-utils to 3.17.1 ([#43](https://github.com/chrischall/hellofresh-mcp/issues/43)) ([cbe12ea](https://github.com/chrischall/hellofresh-mcp/commit/cbe12eafcbf12e04e291fb84dc6e32d0dd635da6))
* **deps:** bump the MCP SDK to 2.6.0 ([#44](https://github.com/chrischall/hellofresh-mcp/issues/44)) ([289439b](https://github.com/chrischall/hellofresh-mcp/commit/289439bc144a757783d7c04fbfe6d3b5b8874674))


### Documentation

* **readme:** say the ContextMint Bridge store listings aren't public yet ([#41](https://github.com/chrischall/hellofresh-mcp/issues/41)) ([2e2799e](https://github.com/chrischall/hellofresh-mcp/commit/2e2799e75b8c7569a917af28cde98130acd5f948))

## [0.7.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.6.0...v0.7.0) (2026-12-18)


### Features

* **deliveries:** filter hf_list_deliveries by a start / end date range ([#37](https://github.com/chrischall/hellofresh-mcp/issues/37)) ([55d6d74](https://github.com/chrischall/hellofresh-mcp/commit/55d6d74b29380ff5a94de7601957575f0a10b7a3))
* **server:** tell the client how the weekly-plan tools fit together, as MCP server instructions ([#31](https://github.com/chrischall/hellofresh-mcp/issues/31)) ([0275605](https://github.com/chrischall/hellofresh-mcp/commit/0275605b8f278a2866610360772a4ca781b33f32))


### Bug Fixes

* adopt mcp-utils 3.13 shared kit (brief view, mint hints, bridge port) ([#33](https://github.com/chrischall/hellofresh-mcp/issues/33)) ([eb77a9d](https://github.com/chrischall/hellofresh-mcp/commit/eb77a9d112307506880de3139e00dd4751aa4f6a))
* **deps:** Bump @chrischall/mcp-utils from 3.13.0 to 3.13.2 in the production-dependencies group ([#34](https://github.com/chrischall/hellofresh-mcp/issues/34)) ([2b0e3a3](https://github.com/chrischall/hellofresh-mcp/commit/2b0e3a3c42bed165056d39e6a98fd830661111ac))
* **deps:** Bump @modelcontextprotocol/server from 2.4.0 to 2.5.0 in the production-dependencies group across 1 directory ([#36](https://github.com/chrischall/hellofresh-mcp/issues/36)) ([542e612](https://github.com/chrischall/hellofresh-mcp/commit/542e612e07b75a07faf2fc4a896205e221d9c6c6))

## [0.6.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.5.2...v0.6.0) (2026-12-03)


### Features

* **ratings:** rate a delivered recipe with feedback, and get a recipe by name ([#23](https://github.com/chrischall/hellofresh-mcp/issues/23)) ([6e90c00](https://github.com/chrischall/hellofresh-mcp/commit/6e90c0031f1808530f9a35b385c559e938510c97))

## [0.5.2](https://github.com/chrischall/hellofresh-mcp/compare/v0.5.1...v0.5.2) (2026-12-02)


### Bug Fixes

* **cooking:** count cook days from the day a late box actually arrived ([#22](https://github.com/chrischall/hellofresh-mcp/issues/22)) ([94383fc](https://github.com/chrischall/hellofresh-mcp/commit/94383fcc05acc4c8ec0a151f375ed83ac572742b))
* **support:** leave the chat widget's upload settings out of the transcript ([#21](https://github.com/chrischall/hellofresh-mcp/issues/21)) ([c08f230](https://github.com/chrischall/hellofresh-mcp/commit/c08f23053f5fb0014c0c88a3f09a6c7892d80f8c))
* **tracking:** show a carrier-delivered box as delivered ([#18](https://github.com/chrischall/hellofresh-mcp/issues/18)) ([7ee6c02](https://github.com/chrischall/hellofresh-mcp/commit/7ee6c02dff801b754150a23ca975bf40184cb343))

## [0.5.1](https://github.com/chrischall/hellofresh-mcp/compare/v0.5.0...v0.5.1) (2026-12-01)


### Bug Fixes

* **deps:** Bump cross-spawn from 7.0.6 to 7.1.2 in the security group across 1 directory ([#16](https://github.com/chrischall/hellofresh-mcp/issues/16)) ([e7ac1e9](https://github.com/chrischall/hellofresh-mcp/commit/e7ac1e9c7afe02cd41f7992457a144edda73facc))
* **support:** verify a sent chat message only by a new transcript line ([#15](https://github.com/chrischall/hellofresh-mcp/issues/15)) ([5e2504b](https://github.com/chrischall/hellofresh-mcp/commit/5e2504b5f253c2688d1475f2104d9937f7669f5c))

## [0.5.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.4.0...v0.5.0) (2026-12-01)


### Features

* **support:** chat with HelloFresh support and see carrier tracking ([#13](https://github.com/chrischall/hellofresh-mcp/issues/13)) ([7ee91ee](https://github.com/chrischall/hellofresh-mcp/commit/7ee91eec19dd20b688d60f422df95e770c3fea2d))


### Bug Fixes

* **deps:** Bump @chrischall/mcp-utils from 3.8.1 to 3.9.0 in the production-dependencies group ([#10](https://github.com/chrischall/hellofresh-mcp/issues/10)) ([d84b4d4](https://github.com/chrischall/hellofresh-mcp/commit/d84b4d466304a9d8f6182e989b68e7d0aa67e8c2))

## [0.4.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.3.0...v0.4.0) (2026-11-12)


### Features

* **session:** keep the HelloFresh session across restarts ([#8](https://github.com/chrischall/hellofresh-mcp/issues/8)) ([e345475](https://github.com/chrischall/hellofresh-mcp/commit/e345475d4a8e31933b98b2a4e296df8beafa372c))

## [0.3.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.2.0...v0.3.0) (2026-11-12)


### Features

* pantry check — what to have on hand that HelloFresh doesn't ship ([#6](https://github.com/chrischall/hellofresh-mcp/issues/6)) ([a38d548](https://github.com/chrischall/hellofresh-mcp/commit/a38d548900f2bff062ee44b12b15e68af93a79de))

## [0.2.0](https://github.com/chrischall/hellofresh-mcp/compare/v0.1.0...v0.2.0) (2026-11-12)


### ⚠ BREAKING CHANGES

* hf_list_deliveries, hf_get_delivery and hf_weekly_plan renamed their price keys — `estimate` → `price`, `estimateNote` → `priceNote`, `estimateWarning` → `priceWarning` — and every price is now US dollars (`subTotal`, `discount`, `grandTotal`, `totalWithPremiums`); the cent fields `subtotalCents`, `discountCents` and `totalCents` are gone.

### Features

* real box prices, cooking-day plan, favorites, multi-week planning and promo tracker ([8a2012b](https://github.com/chrischall/hellofresh-mcp/commit/8a2012bce5d02b7702cb3d76a6e3156449f90bc6))

## 0.1.0 (2026-11-12)


### Features

* initial hellofresh-mcp — HelloFresh subscription, menus and weekly planner via the ContextMint Bridge ([d543e88](https://github.com/chrischall/hellofresh-mcp/commit/d543e88f72d830fb3fe7ee49a2923596aedfca93))


### Bug Fixes

* **planner:** one dish per recipe, base-course choice, box numbering from the first box, summary label ([10e4f75](https://github.com/chrischall/hellofresh-mcp/commit/10e4f75fe34b588914cd6ea425f2a7b5e9622b0f))
* **writes:** clearer first-box refusal; plan-size preview skips the un-resizable first box ([7103cd9](https://github.com/chrischall/hellofresh-mcp/commit/7103cd930c28a20926e89a3bef75324b68e20430))
* **writes:** resize one week via carts/size, refuse the first box, report plan-size override resets ([ae95d51](https://github.com/chrischall/hellofresh-mcp/commit/ae95d51f5eddb6ea3dd3438f8855de7886914862))
