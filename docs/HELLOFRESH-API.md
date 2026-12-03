# HelloFresh (US) web API — verified shapes

Everything here was captured on 2026-11-12 from the signed-in www.hellofresh.com
web app (bundle read + live calls). "VERIFIED" = a real request returned the
documented status from Node with a bearer token. Never commit tokens, cookies,
customer ids, addresses or emails — fixtures use synthetic placeholders.

Base: `https://www.hellofresh.com/gw` — every path below is relative to it.
Most calls take `country=US&locale=en-US` query params (case as shown).

## Auth

- The web app keeps its session in the cookie **`apiV2Auth`** on host
  **www.hellofresh.com** (host-only, NOT HttpOnly). Value = URL-encoded JSON:
  `{access_token, expires_in, refresh_token, token_type, user_data, refresh_expires_in, issued_at}`.
  - `access_token`: Auth0 RS256 JWT, **30 min** (`expires_in: 1800`).
  - `refresh_token`: opaque, **60 days** (`refresh_expires_in: 5184000`).
  - `issued_at`: unix seconds. `user_data`: `{id (customer uuid), email, country, ...}`.
  - Encoding (js-cookie v3): `encodeURIComponent(json)` then DE-code
    `%(2[346BF]|3[AC-F]|40|5[BDE]|60|7[BCD])` back to literals — so `"`→`%22`,
    `,`→`%2C`, while `{ } : [ ]` stay literal. Key order as listed above.
- Requests: `Authorization: Bearer <access_token>` from plain Node fetch WORKS
  (VERIFIED) — no Cloudflare wall when a bearer is present. Unauthenticated
  `/gw` POSTs get a Cloudflare "Just a moment…" challenge (`_cf_chl_opt`).
- Missing/expired bearer → `401 {"errorMessage":"no Bearer token"}` (or 401 on expiry).
- **Refresh** (VERIFIED): `POST /gw/refresh?country=us&locale=en-US`
  body `{"refresh_token": "<rt>"}` → 200, same JSON shape as the cookie value.
  **The refresh token ROTATES on every refresh and the response sets NO cookie.**
  So the MCP MUST write the new token set back into the browser's `apiV2Auth`
  cookie (fetchproxy cookie-write), or the browser keeps a superseded refresh
  token and the two sessions fork. Stale/revoked RT → `400 {"error":"invalid_grant"}`.
  VERIFIED: refresh from Node + `fpx write-cookies apiV2Auth=@file` → browser
  stays signed in with the new tokens.
- Login itself (`/gw/login`) is reCAPTCHA/Turnstile + Cloudflare walled — no
  server-side login. The bridge (ContextMint Bridge, fetchproxy) is the only way
  to obtain the first token set.

## Reads (all VERIFIED 200)

| Purpose | Request |
|---|---|
| Subscriptions | `GET /api/customers/me/subscriptions?country=US&locale=en-US` → `{count, items:[Subscription]}` |
| One subscription | `GET /api/subscriptions/{subscriptionId}?country=US&locale=en-US` → Subscription |
| Upcoming deliveries | `GET /api/customers/me/deliveries?country=US&locale=en-US` → `{count, items:[Delivery]}` (next ~7 weeks) |
| One delivery | `GET /api/subscriptions/{id}/delivery_dates/{week}?country=US&locale=en-US` → Delivery |
| Box sizes | `GET /api/subscriptions/{id}/product_options?country=US&locale=en-US` → `{items:[{handle:'classic-box-unified', name, products:[{handle:'US-CBU-{meals}-{people}-0', specs:{meals,size}}]}]}` |
| Customer plan | `GET /api/plans?country=US&locale=en-US` → `[{id (customerPlanId uuid), planType, planItems:[{productHandle, priceSetId}], legacySubscriptionId}]` |
| Menu weeks | `GET /menus-service/weeks?country=US&locale=en-US` → `{weeks:['2026-W46', …]}` |
| Delivery menu | `GET /my-deliveries/menu?subscription={id}&week={week}&locale=en-US&servings={people}&product-sku={sku}&customerPlanId={planId}&exclude-feedback=true` → DeliveryMenu |

Without `servings` + `product-sku` the menu call answers 400.

### Subscription (fields used)
`id` (string, e.g. "90000001"), `customer.id` (int — the numeric customer id the
cart PUT needs), `customer.uuid`, `product.sku` (e.g. `US-CBU-2-6-0`),
`product.unitPrice` (cents), `preset` ("pescatarian"…), `deliveryWeekday`
(1=Mon), `deliveryInterval` (weeks), `deliveryTime` / `deliveryOption.handle`
(e.g. `US-1-0800-2000` = Mondays 8AM–8PM), `nextDeliveryWeek`, `nextCutoffDate`,
`nextModifiableDeliveryWeek`, `firstDeliveryWeek` (ISO week of the account's
first box), `firstBoxDelivered` (boolean — false on a new account whose first box
is still upcoming), `customerPlanId`, `couponCode`, `pausedAt`,
`canceledAt`, `isActive`, `voucherInfo` (see Pricing). Also carries name, email,
shipping/billing address, payment token — NEVER return those unprojected.

### Delivery
`id` = week (`2026-W49`), `deliveryDate`, `cutoffDate` (ISO with offset),
`status` (`RUNNING` | `PAUSED` = skipped | `DELIVERED` | `DONATED` | …),
`subStatus`, `actionable`, `allowedActions{mealSwap, pause, oneOffChange, updateDeliveryWeekday, …}`,
`product{handle, specs{meals,size}, productName, price (cents, product only), shippingPrice, specialFee (cents)}`,
`deliveryOption{handle, deliveryName, deliveryDay}`,
`availableOneOffOptions[{handle, deliveryDate}]` (alternative delivery-day slots for that week),
`subscriptionId`, `orderId`, `tracking`.

### DeliveryMenu
`{id, week, meals:[Meal], mealsReady, addOns:{selectionLimit, groups[]}, modularity:[…], menuCollections[]}`
- `Meal = {recipeFamily, index (int), recipe, selection?, charge?}`
  - `selection = {limit, quantity?}` — `quantity` present ⇒ CURRENTLY SELECTED (e.g. 1).
  - `charge = {label:'+6.99/serving', unitAmount:699 (cents/serving), totalAmount:4194 (for the box size), reason:'premium', strategy:'per_meal'}` — premium upcharge.
  - `recipe = {id, name, headline, prepTime:'PT10M', totalTime:'PT20M', image, websiteURL, label{text,handle}, tags:[{name,type,…}], nutrition, cuisines:[{name,type}], category}`
    - `category` ∈ `Seafood | Poultry | Beef | Pork | Veggie | Lamb | null` — **seafood = `category === 'Seafood'`**.
    - kid friendly = a tag with `type === 'family-friendly'` (name "Kid Friendly"); quick = tag `quick` / `easy-prep`, or `totalTime` ≤ 30 min.
- `modularity[]`: one per base course: `{defaultCourseIndex, defaultCategory, noVariationsDefaultTitle, variations:[{index, title:'2x Shrimp', category}], addOns:[{index,title}]}`.
  Indexes listed in some `variations[].index` are protein-swap VARIANTS of a base course
  (e.g. #560 "2x Shrimp" of #67); the base menu is the meals that are NOT variants.
  The W49 menu had 536 meal entries (base + variants).

## Writes

Writes 1–5 VERIFIED live on 2026-11-12: 1, 2 and 5 with idempotent re-saves (same values), each followed by a re-read confirming no change; 3a, 3b and 4 with real changes (see each).

1. **Select meals for a week** — `PUT /v1/carts/{week}?subscription={id}&customer={customer.id (int)}&week={week}&product-sku={sku}&preference={subscription.preset}&update_quantity=false&ignore_addons=false`
   body `{"extras": [], "meals": [{"index": 67, "quantity": 1}, {"index": 71, "quantity": 1}]}`
   → 200 `{"hasSeamlessDowngraded": false}`. The meals list is the COMPLETE selection
   (replace, not add). Number of meals must equal the box's meal count. Verify by
   re-reading the delivery menu (`selection.quantity`). Only before `cutoffDate`.
2. **Skip / unskip a week** — `PATCH /api/subscriptions/{id}/delivery_dates/{week}?country=US&locale=en-US`
   body `{"delivery": {"id": "{week}", "subscriptionId": "{id}", "deliveryDate": "<from delivery>", "cutoffDate": "<from delivery>", "status": "PAUSED"}}`
   (`"RUNNING"` = unskip) → 201 `{count, items:[Delivery]}`.
3. **ONE week's box size and delivery day** — two different endpoints (corrected 2026-11-12):

   3a. **Box size for ONE week** — `PUT /carts/{week}/size?country=US&locale=en-US&subscription={id}`
   (under `/gw`, NOT `/gw/v1`), headers `Content-Type: application/json` + `Authorization: Bearer`,
   body `{"productHandle": "US-CBU-{meals}-{people}-0", "hfMarketCode": "US"}` (the site also sends an
   optional `"source"`; omit it) → 2xx; treat the body as possibly empty / not JSON. VERIFIED live
   (captured from the site's own request; it changed a week 2×6 → 2×2 and the re-read delivery showed
   `product.handle` `US-CBU-2-2-0`). Verify by re-reading `GET …/delivery_dates/{week}` → `product.handle`
   (re-read a few times, ~1.5 s apart, before calling it unverified). After a size change re-read the menu
   with the new `servings`/`product-sku` — selections may be reset.
   **First box rule:** the subscription's first box cannot be resized (a HelloFresh rule) — refuse when
   `week === subscription.firstDeliveryWeek` and `firstBoxDelivered === false`, without sending anything.

   3b. **Delivery day for ONE week (one-off)** — `POST /api/subscriptions/{id}/oneoff?country=US&locale=en-US`
   body `{"id": "{id}", "week": "{week}", "sku": "<the week's CURRENT product.handle>", "delivery_option": "US-2-0800-2000", "source": "one-off"}`
   → 201 `{count, items:[Delivery]}`. Changing `delivery_option` to one of `availableOneOffOptions[].handle`
   moves that week's day: VERIFIED end-to-end through `hf_set_week_delivery_day` (Mon → Tue → Mon, each
   re-read showing the new slot). **Do NOT use it to change the size:** a different `sku` answers 201 but is
   silently IGNORED (VERIFIED — the week kept its size). Use 3a for size.

4. **Permanent box size** — `PATCH /api/plans/{customerPlanId}?country=US&locale=en-US`
   body `{"productHandle": "US-CBU-2-6-0"}` → 204 (no body). VERIFIED. Verify by re-reading
   `GET /api/plans` → `planItems[0].productHandle`.
   **A real size change RESETS week-only size overrides** (VERIFIED: a week set to 2×2 via 3a reverted to
   the plan size after the plan went 2×6 → 2×4 → 2×6). Only a same-value re-save leaves them (and meal
   picks) alone. Before changing it, list the upcoming running weeks whose `product.handle` differs from
   the plan's; afterwards re-read `GET /api/customers/me/deliveries` to see which reverted, and re-apply
   them with 3a.
5. **Permanent delivery day/slot + frequency** — `POST /api/plans/{customerPlanId}/changePlanDeliveryDetails?country=US`
   body `{"deliveryOption": "US-1-0800-2000", "deliveryInterval": 1}` → 200 (empty body). VERIFIED (same-value re-save,
   overrides survived). `deliveryInterval` is in weeks (the site uses `0` for "on demand" — do NOT expose 0).
   Valid `deliveryOption` handles: `US-<weekday 1=Mon..7=Sun>-<from HHMM>-<to HHMM>`, e.g. the subscription's
   current one, or handles seen in deliveries' `availableOneOffOptions`. Verify via `GET /api/subscriptions/{id}`
   (`deliveryOption.handle`, `deliveryInterval`, `deliveryWeekday`).
   The legacy `PATCH /api/subscriptions/{id}/delivery_interval {interval,startDate}` exists but is NOT used.
6. **Meal-preference preset** — NOT supported in v1. `PATCH /api/subscriptions/{id} {"subscription":{"preset":…}}`
   → 400 `VALIDATION_ERROR … only deliveryTime and deliveryInterval are accepted` (VERIFIED, no change).
   Meals are always picked explicitly, so the preset does not matter to this MCP.
7. **Cancel** — `POST /api/plans/{planId}/cancel` — deliberately NOT exposed (irreversible; do it on the website).

Other endpoints seen (not in scope v1): favorites `PUT|DELETE /cfs/v2/favorites/recipe/{recipeId}?country&locale[&weekId]`, cart price `POST /v1/carts/{week}/price`, past deliveries, wallet/balance `/payments/customers/{uuid}/balance`.

## Pricing (estimate — no single "box total" read)

Box total ≈ `product.price + product.specialFee + product.shippingPrice + Σ premium charge.totalAmount` (cents)
minus the voucher discount for that box number:
`subscription.voucherInfo` → `{code, is_active, discount_type:'percent', discount_settings:{box_count:52, discount_rule:{box_rule:{"1":{applicable_to:'both', discount_value:6500}, "2":{applicable_to:'products', discount_value:1500}, …}}}}`
— `discount_value` is in hundredths of a percent (6500 = 65%, 1500 = 15%);
`applicable_to: 'products'` = product price only, `'both'` = product + shipping/fees.
Box number = count of delivered boxes + upcoming position (first box = 1); a skipped
(`PAUSED`) week takes no box number. When `firstBoxDelivered` is false the earliest
`RUNNING` upcoming delivery is box 1. When it is true, no delivered-box count is
readable, so the tools ASSUME the next running box is box 2 and say so (`next_box_number`
overrides).
Checked: a 6-person box $147.48 + $12.99 fee = $160.47; 15% of $147.48 = $22.12 off. A 2-person box $59.96 + $12.99 = $72.95.
Always label it an estimate and flag when `voucherInfo` is missing/inactive.

## Added 2026-11-12 (live-verified)

### Real box price — `POST /gw/calculate` (BRIDGE ONLY)
Cloudflare's WAF answers this POST from Node with `403` "Attention Required" (HTML) even with a valid
bearer; it succeeds as an in-tab fetch through the bridge (`fetch` capability, already in the pairing
scope) with `Authorization: Bearer <token>` + `Content-Type: application/json`. VERIFIED for three weeks.
Body (built from the subscription + delivery; the site's own shape):
`{"customerID": <customer.id int>, "subscriptionID": <id int>, "couponCode": "<subscription.couponCode or "">",
"shippingAddress": {"postcode": "<shippingAddress.postcode>"}, "planID": "<customerPlanId>", "locale": "en-US",
"country": "US", "products": [{"handle": "<sku>", "hfWeek": "<week>", "deliveryOption": "<delivery option>",
"recipeIndexes": ["640", "71"]}], "weekId": "<week>", "isFirstOrder": <week == firstDeliveryWeek>,
"isRecurring": <!isFirstOrder>, "isFutureWeek": <bool>, "boxSize": <people>}`
— **`recipeIndexes` are STRINGS** (numbers → `400 cannot unmarshal number … of type string`).
Response (dollars, not cents): `{grandTotal, subTotal, taxAmount, shippingAmount, shippingDiscountAmount,
discountAmount, couponCode, isRecurring, boxSize, currency, products:[{handle, hfWeek, unitPrice, paidPrice,
taxAmount, taxPercent, shippingAmount, couponMoneyValue, couponPercent, couponCode, charges (null), benefitIDs}]}`
plus customer/subscription ids and the shipping address — NEVER return those; project only the money fields.
Observed: 2×6 week → subTotal 147.48, shipping 12.99 (fully discounted), discountAmount 108.85, tax 1.03,
**grandTotal 52.65**; 2×2 week → 59.96 / 51.96 off / **21.41**. couponPercent 65 on each of the first three
boxes (so the voucher's `box_rule` reading in "Pricing" below is NOT reliable — prefer this endpoint).
**Premium recipe charges are NOT included** (`charges: null` even with a +$1.99/serving swap selected):
report them separately from the menu's `charge.totalAmount`.

### Recipe detail — `GET /gw/recipes/recipes/{recipe.id}?country=US&locale=en-US` (Node, VERIFIED)
`recipe.id` is the menu meal's `recipe.id` (24-hex). Fields: `name, headline, description, difficulty,
prepTime, totalTime (ISO), category{name}, cuisines[], tags[], allergens[{name}], nutrition[{name, amount, unit}]
(per serving), ingredients[{id, name, shipped, allergens, family}], yields[{yields: 2|3|4|6, ingredients:[{id,
amount, unit}]}] (join on ingredient id; amount may be null), steps[{index, instructions, instructionsHTML,
ingredients?, utensils?}] (6 steps typical), utensils[], cardLink (printable PDF), websiteUrl, averageRating,
ratingsCount, favoritesCount`.
Live-verified: each `ingredients[].shipped` is a boolean — `shipped: false` is a pantry staple HelloFresh does NOT
send (e.g. Salt, Cooking Oil, Black Pepper; often butter, eggs, sugar, flour). Amounts come from
`yields[{yields: servings}].ingredients[{id, amount, unit}]` joined on the ingredient id; a null `amount` means
"to taste" (`hf_pantry_check` sums the not-shipped amounts per name and unit across a week's picks).

### Favorites (VERIFIED round trip)
- List: `GET /gw/cfs/v2/favorites/recipe?country=US&locale=en-US` → `{skip, take, total, count, items:[{id,
  customer_uuid, customer_country, object_type:'recipe', object_id:<recipe.id>, created_at}]}` (never return customer_uuid).
- Add: `PUT /gw/cfs/v2/favorites/recipe/{recipe.id}?country=US&locale=en-US[&weekId=<week>]` → 204, no body.
- Remove: `DELETE /gw/cfs/v2/favorites/recipe/{recipe.id}?country=US&locale=en-US` → 204.

### Ratings (VERIFIED live 2026-12-03, a delivered W49 box)
- List: `GET /gw/cfs/{v2|v3}/ratings/recipe?country=us&locale=en-US` → `{skip, take, total, count, items}`.
  Item: `{id, customer_uuid, customer_country, object_type:"recipe", object_id (= recipe.id), object_uuid,
  comment, created_at, updated_at, week, rating, rating_scale}`. **The scale differs by version**: one 5-star
  rating reads `5/5` on v3 and `4/4` on v2 (4 stars: `4/5` and `3/4`). Never return `customer_uuid`.
- One recipe: `GET /gw/cfs/v3/ratings/recipe/{recipe.id}?country=US&locale=en-US&week={week}&with-category=true`
  → the item above plus `comment_categorisation: {likes:[Cat], dislikes:[Cat]}`, `Cat = {id, localised_value, slug,
  selected}`. 200 with `rating: 0` for an unrated recipe; without `with-category` the categories are absent.
  Observed: likes 27 taste, 28 ingredient-quality, 29 portion-size, 30 ease-of-cooking, 31 value-for-price,
  101 other; dislikes 27–31 plus 32 delivery-issues, 33 missing-ingredients. Read them from here rather than
  hard-coding.
- Rate: `PUT /gw/cfs/v3/ratings/recipe/{recipe.id}?country=US&locale=en-US` → **204**, no body. A star click on
  the Past Deliveries card sends `{rating, menu_id, hellofresh_week, origin:"web_past_deliveries"}`; "Send feedback"
  in the dialog sends `{rating, menu_id, comment, comment_categorisation:{liked:[catId], disliked:[catId]},
  hellofresh_week, origin}` — note **`liked`/`disliked`** on the write against `likes`/`dislikes` on the read.
  Rating again overwrites. `menu_id` is the delivered week's `menuId` (below). The tool sends no `origin`.

### Past deliveries — `GET /gw/my-deliveries/past-deliveries?country=US&locale=en-US&subscription={id}&from={week}&rating-scale=5` (Node, VERIFIED 2026-12-03)
→ `{weeks:[{week, menuId, meals:[{id (= recipe.id), shoppableProductId, name, headline, prepTime, totalTime,
image, websiteURL, label, tags, nutrition, category}]}]}`. `from={week}` answers that delivered week; a week with
no delivered box answers `weeks: []`. `menuId` is the rate call's `menu_id`.

## Added 2026-11-30 (live-verified)

### Carrier tracking — `GET /gw/scm/tracking-ids/track/public-id/{publicId}?country=US&locale=en-US` (Node, VERIFIED)
`publicId` = the UUID at the end of the delivery's `tracking.tracking_link`. Once a box is labelled, the
delivery (`GET /api/subscriptions/{id}/delivery_dates/{week}`) carries
`tracking: {tracking_id ('' observed), tracking_link: "https://www.hellofresh.com/delivery-tracking/<publicId>",
tracking_code: "HF…", tracking_link_type: "hf"}`. The tracking page (`/delivery-tracking/[publicId]`) reads:
`{boxes: [{external_id, tracking_id, country, carrier ("VEHO"), delivery_date, packing_date, tracking_code,
weight, lane, signed_by, public_url, carrier_tracking_url, hf_tracking_url, proof_of_delivery_photo_urls (null),
internal_status, internal_status_detail, last_status: Status, statuses: [Status] (newest first)}]}` with
`Status = {status, status_detail, internal_status, internal_status_detail, datetime, origin, message, source,
created_at, updated_at, est_delivery_time, sent, sent_at, processed_at, tracking_id}`.
Observed (a box that never left the depot): `statuses` = two `pre_transit/label_created` (origin
`tracking-create-endpoint`) then `delayed/shortage` with internal `exception/missing`, origin `us-dis`, message
"(box trace scans) box is still in shipped status for more than 6 hours on delivery_date as of 2pm customer local
time" — the event behind the "Delivery issue with your HelloFresh box" email. Never return `signed_by` (a
person's name), `external_id`, `lane` or the photo URLs (`projectTracking` counts the photos).
Then (12-01, a day late) a carrier scan joined `statuses` at the top: `status: "package.droppedOffAtVeho"`, empty
`status_detail` — while `last_status` stayed on the `delayed/shortage` flag. So `last_status` is NOT the newest
event: `projectTracking` reports a later history entry as `latestEvent` (and `delivered` from it).
Later scans that day: `package.pickedUpFromVeho` (driver out with it), then `package.delivered` — and on delivery
`last_status` DID move to `package.delivered`, box `internal_status`/`_detail` became `delivered/delivered`, the
delivery's own `status` became `DELIVERED`, `est_delivery_time` was the original date and `proof_of_delivery_photo_urls`
stayed empty. Carrier scans are named `package.<event>` with an empty `status_detail`: `delivered` is true for
`delivered`, `package.delivered` or a box `internal_status` of `delivered`.

### Delivery-issue form — categories only
`GET /gw/customer-complaints/users/me/categories?week={week}&country=US&locale=en-US` (in-tab, VERIFIED 200) →
`{recipe_categories, ingredient_categories, logistics_categories, quick_ingredient_categories,
quick_recipe_categories}`, each a tree `[{id (uuid), parent_id, depth, name, display_name, compensation_group,
child_categories?}]`. `logistics_categories` (the "I had delivery issues" funnel,
`/contact-page/self-report?funnel=logistics&week=…`): `late` → `late_delivery_same_day | _1_day | _2_plus_days`;
`early` → `early_delivery_same_day | early_delivery_before_scheduled_delivery_day`; `damaged` → `crushed | open |
wet | punctured`; `driver_did_not_follow_delivery_label_instructions` → `left_in_wrong_place | left_with_neighbour`.
There is NO "not delivered" category. The SUBMIT call and any credit/refund choice are NOT captured (that files
a real complaint): no tool wraps this form.

### Support chat (Sierra) — `eu.sierra.chat` (NOT /gw)
The "Chat now" button on `/contact-us` opens a third-party Sierra agent ("FreshBot", AI; a person can take
over — `contactCenterConfig.contactCenterEnabled: true`). It is loaded from
`https://eu.sierra.chat/agent/<agent key>/embed/production`; the agent key
(`rEVzK9YBnPzNiWEBnPzNic4p0Ya-JWIRjGNmiP8amMI`) is public (in that script URL on every page). API base
`https://eu.sierra.chat/-/api`. No Cloudflare / Turnstile wall (`turnstileSiteKey` null).

1. **Window token** (Node, VERIFIED): `POST /graphql`, JSON
   `{query: "query embedChatRefreshWindowTokenQuery($token:String!$userIdentityToken:String$windowId:String){embedBotByToken(token:$token fullscreen:false userIdentityToken:$userIdentityToken windowId:$windowId){__typename ...on EmbedBot{windowToken}...on Node{__isNode:__typename id}}}",
   variables: {token: <agent key>, userIdentityToken: null, windowId: <client uuid>}}` →
   `{data: {embedBotByToken: {__typename: "EmbedBot", windowToken: "<54 chars>"}}}`. No HelloFresh credential.
2. **Chat turn**: `POST /chat`, `content-type: text/plain`, header `x-window-token: <windowToken>`, body
   `{token: <agent key>, releaseHash: "production", [conversationID, encryptionKey,] clientEvent,
   userMessageText, memory: {variables: {MARKET_CODE: "US", MARKET_LOCALE: "en-US", CUSTOMER_ID: <customer.uuid>,
   ENTRY_REASON: "unknown-from_chat_now_button"}, secrets: {CUSTOMER_JWT: <HelloFresh access token>}},
   locale: "en-US", timeZone: <IANA>, userMessageIndex: 0, windowId}`.
   - `clientEvent: {type: "start", idempotencyKey: <uuid>}` (no conversation yet) — VERIFIED from Node:
     200, opens a conversation (sends no user text).
   - `clientEvent: {type: "message", message: {content: <text>}, idempotencyKey: <uuid>,
     idempotencyReplayResponse: true}` + `userMessageText: <text>` + the conversation's id and key — VERIFIED
     in-tab (the site's own send) and from Node (2026-12-02, through `hf_support_send`'s confirm gate): 200,
     the state snapshot holds the user line (so the send reports `verified`) and FreshBot's reply ~3 s later.
   - `{type: "inactivity", numSeconds: 120, …}` is sent by the widget after 2 min idle; not used.
   Answer: `text/plain`, a stream of `BOT_CHAT_EVENT_BEGIN<json>BOT_CHAT_EVENT_END` frames: `{conversationID:
   "audit-…"}`, `{encryptionKey}` (start only), `{type:"state", state:{events:[Event]}}` (full transcript
   snapshots, repeated), `{type:"message", text, isEndOfMessage?, attachments?}` (streamed reply chunks),
   `{type:"trace"}`. Response header `x-sierra-turn-id`.
   `Event` = `{<kind>: {...}, timestamp, eventId, idempotencyKey, tags, …}` where kind is `message: {author:
   "USER" | "AGENT" (FreshBot) | "HUMAN_AGENT", text, displayName, attachments: [{type:"custom", data:{label,
   path, type:"deep-link"}}], isProgressIndicator, …}`, or (from the widget bundle, not yet observed live)
   `agentTransfer: {isSynchronous}`, `humanAgentParticipation: {type: "JOIN" | "LEAVE"}`, `humanAgentTyping`,
   `queueInfo`, `endConversation`, `requestEndConversation`, `userSurvey`.
   Also seen live (2026-12-02), right after the user line: `fileUploadConfig: {…}` — widget settings, not a
   message; dropped from the transcript like `humanAgentTyping`.
3. **Live poll**: `POST /chat/live/poll`, same headers, body `{token, releaseHash, conversationID,
   encryptionKey, memory, locale, timeZone, windowId}` (the widget adds `stateCursor`, `lastStreamed`,
   `queueing`, `enableContactCenter`). VERIFIED with no human agent: holds ~48 s, then `204` (a shorter
   client wait, e.g. `hf_support_read` `wait_seconds: 20`, ends as `polled: "nothing_new"` — verified 2026-12-02). The widget only
   polls while a transfer is in progress; its answer is `{timestamp, streamEvent: {type:"state", isDelta?,
   stateCursor?, state:{events}}}` (bundle shape — NOT yet seen live). There is no read-only "get transcript"
   call for a bot-only conversation: the tools keep the transcript each turn streams back.
Observed reply (2026-11-30, a box flagged `exception/missing`): FreshBot repeats the tracking status, cannot
confirm delivery that day, asks to wait out the delivery window ("contact us again" after it), and attaches a
"Track delivery" deep link — no credit or refund offered at that stage.
Observed reply (2026-12-02, a message saying the late box arrived and needing nothing): FreshBot apologised for
the one-day delay and closed it out — no credit offered (none was asked for).
