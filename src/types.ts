// Raw HelloFresh web-API shapes, as documented in docs/HELLOFRESH-API.md.
// Only the fields this server reads are typed; everything is optional because
// the API is undocumented and may drop a field at any time. Subscriptions also
// carry the customer's name, email, addresses and payment token — those are
// deliberately NOT typed here, and src/normalize.ts projects to an allowlist.

/** `US-CBU-{meals}-{people}-0` box handle. */
export type ProductSku = string;

export interface VoucherBoxRule {
  /** `'products'` = product price only; `'both'` = product + shipping/fees. */
  applicable_to?: string;
  /** Hundredths of a percent: 6500 = 65 %. */
  discount_value?: number;
}

export interface VoucherInfo {
  code?: string;
  is_active?: boolean;
  discount_type?: string;
  discount_settings?: {
    box_count?: number;
    discount_rule?: { box_rule?: Record<string, VoucherBoxRule | undefined> };
  };
}

export interface RawSubscription {
  id?: string;
  customer?: { id?: number; uuid?: string };
  product?: { sku?: ProductSku; unitPrice?: number; name?: string };
  preset?: string;
  deliveryWeekday?: number;
  deliveryInterval?: number;
  deliveryTime?: string;
  deliveryOption?: { handle?: string; deliveryName?: string };
  nextDeliveryWeek?: string;
  nextCutoffDate?: string;
  nextModifiableDeliveryWeek?: string;
  /** The ISO week of the account's first box. */
  firstDeliveryWeek?: string;
  /** Whether that first box has been delivered (false on a new account: the next running box is box 1). */
  firstBoxDelivered?: boolean;
  customerPlanId?: string;
  couponCode?: string | null;
  pausedAt?: string | null;
  canceledAt?: string | null;
  isActive?: boolean;
  voucherInfo?: VoucherInfo | null;
  /** Only the postcode is typed: the price calculator needs it. It is never returned. */
  shippingAddress?: { postcode?: string } | null;
}

export interface RawDelivery {
  id?: string;
  deliveryDate?: string;
  cutoffDate?: string;
  status?: string;
  subStatus?: string;
  actionable?: boolean;
  allowedActions?: Record<string, unknown>;
  product?: {
    handle?: ProductSku;
    specs?: { meals?: number | string; size?: number | string };
    productName?: string;
    price?: number;
    shippingPrice?: number;
    specialFee?: number;
  };
  deliveryOption?: { handle?: string; deliveryName?: string; deliveryDay?: string };
  availableOneOffOptions?: Array<{ handle?: string; deliveryDate?: string }>;
  subscriptionId?: string;
  /** Present once a box is labelled; `tracking_link` ends in the public id `GET /scm/tracking-ids/…` takes. */
  tracking?: RawDeliveryTracking;
}

export interface RawDeliveryTracking {
  tracking_id?: string;
  tracking_link?: string;
  tracking_code?: string;
  tracking_link_type?: string;
}

/** One tracking status (`last_status` and each `statuses[]` entry). */
export interface RawTrackingStatus {
  status?: string;
  status_detail?: string;
  internal_status?: string;
  internal_status_detail?: string;
  datetime?: string;
  origin?: string;
  message?: string;
  est_delivery_time?: string | null;
}

/**
 * `GET /scm/tracking-ids/track/public-id/{publicId}`. Each box also carries
 * `external_id`, `lane`, `weight` and `signed_by` (a person's name) —
 * deliberately NOT returned by `projectTracking`.
 */
export interface RawTracking {
  boxes?: Array<{
    external_id?: string;
    tracking_id?: string;
    country?: string;
    carrier?: string;
    delivery_date?: string;
    packing_date?: string | null;
    tracking_code?: string;
    weight?: number;
    lane?: string;
    signed_by?: string;
    public_url?: string;
    carrier_tracking_url?: string;
    hf_tracking_url?: string;
    proof_of_delivery_photo_urls?: string[] | null;
    internal_status?: string;
    internal_status_detail?: string;
    last_status?: RawTrackingStatus;
    statuses?: RawTrackingStatus[];
  }>;
}

export interface ListOf<T> {
  count?: number;
  items?: T[];
}

export interface ProductOptions {
  items?: Array<{
    handle?: string;
    name?: string;
    products?: Array<{ handle?: ProductSku; specs?: { meals?: number | string; size?: number | string } }>;
  }>;
}

export interface CustomerPlan {
  id?: string;
  planType?: string;
  planItems?: Array<{ productHandle?: ProductSku; priceSetId?: string }>;
  legacySubscriptionId?: string;
}

export interface MenuWeeks {
  weeks?: string[];
}

export interface RawTag {
  name?: string;
  type?: string;
}

export interface RawRecipe {
  /** 24-hex; the favourites and ratings endpoints key on it. */
  id?: string;
  name?: string;
  headline?: string;
  prepTime?: string;
  totalTime?: string;
  websiteURL?: string;
  label?: { text?: string; handle?: string } | null;
  tags?: RawTag[];
  cuisines?: Array<{ name?: string; type?: string }> | null;
  category?: string | null;
}

export interface RawMeal {
  recipeFamily?: string;
  index: number;
  recipe?: RawRecipe;
  selection?: { limit?: number; quantity?: number } | null;
  charge?: { label?: string; unitAmount?: number; totalAmount?: number; reason?: string; strategy?: string } | null;
}

export interface RawModularity {
  defaultCourseIndex?: number;
  defaultCategory?: string | null;
  noVariationsDefaultTitle?: string;
  variations?: Array<{ index: number; title?: string; category?: string | null }>;
}

export interface RawDeliveryMenu {
  id?: string;
  week?: string;
  meals?: RawMeal[];
  mealsReady?: boolean;
  modularity?: RawModularity[];
}

/** `GET /cfs/v2/favorites/recipe` (items also carry `customer_uuid`, deliberately untyped: never returned). */
export interface RawFavorites {
  total?: number;
  count?: number;
  items?: Array<{ id?: string; object_type?: string; object_id?: string; created_at?: string }>;
}

/**
 * `GET /cfs/{v2|v3}/ratings/recipe` (docs/HELLOFRESH-API.md "Ratings", observed 2026-12-03). Items are
 * `{id, customer_uuid, customer_country, object_type, object_id (= recipe id), object_uuid, comment,
 * created_at, updated_at, week, rating, rating_scale}`: still parsed defensively, never returned whole
 * (the customer uuid).
 */
export interface RawRatings {
  total?: number;
  count?: number;
  items?: unknown[];
}

/** One feedback category of a rating read `with-category=true`. */
export interface RawRatingCategory {
  id?: number;
  localised_value?: string;
  slug?: string;
  selected?: boolean;
}

/**
 * `GET /cfs/v3/ratings/recipe/{recipeId}?week=…&with-category=true`: the user's rating of one recipe
 * (200 with `rating: 0` when unrated), with every feedback category and whether it is selected.
 */
export interface RawRecipeRating {
  object_id?: string;
  comment?: string;
  week?: string;
  rating?: number;
  rating_scale?: number;
  updated_at?: string;
  comment_categorisation?: { likes?: RawRatingCategory[]; dislikes?: RawRatingCategory[] };
}

/** `GET /my-deliveries/past-deliveries?subscription=…&from={week}&rating-scale=5`: delivered weeks. */
export interface RawPastDeliveries {
  weeks?: Array<{
    week?: string;
    /** The rate call's `menu_id`. */
    menuId?: string;
    meals?: Array<{ id?: string; name?: string; headline?: string; category?: string }>;
  }>;
}

/** One meal line of a cart PUT. */
export interface CartMeal {
  index: number;
  quantity: number;
}

/**
 * `POST /gw/calculate`'s answer (US dollars). It also carries the customer and
 * subscription ids and the shipping address — deliberately NOT typed here:
 * `projectCalculation` keeps only the money fields.
 */
export interface RawCalculation {
  grandTotal?: number;
  subTotal?: number;
  taxAmount?: number;
  shippingAmount?: number;
  shippingDiscountAmount?: number;
  discountAmount?: number;
  couponCode?: string | null;
  currency?: string;
  products?: Array<{ couponPercent?: number; couponCode?: string | null }> | null;
}

/** `GET /gw/recipes/recipes/{id}` (docs/HELLOFRESH-API.md "Recipe detail"). Third-party text throughout. */
export interface RawRecipeDetail {
  id?: string;
  name?: string;
  headline?: string;
  description?: string;
  /** HelloFresh's difficulty level (1 = easiest). */
  difficulty?: number | string | null;
  prepTime?: string;
  totalTime?: string;
  category?: { name?: string } | null;
  allergens?: Array<{ name?: string }> | null;
  /** Per serving. */
  nutrition?: Array<{ name?: string; amount?: number | null; unit?: string }> | null;
  ingredients?: Array<{ id?: string; name?: string; shipped?: boolean }> | null;
  /** Amounts per box size, joined to `ingredients` on id; `amount` may be null. */
  yields?: Array<{ yields?: number; ingredients?: Array<{ id?: string; amount?: number | null; unit?: string }> | null }> | null;
  steps?: Array<{ index?: number; instructions?: string; instructionsHTML?: string }> | null;
  /** Shape not pinned down in the docs: a name or `{name}`. */
  utensils?: Array<string | { name?: string }> | null;
  cardLink?: string | null;
  websiteUrl?: string | null;
}
