// Favourites and ratings (docs/HELLOFRESH-API.md "Added 2026-11-12"):
//
//   hf_list_favorites    — read: the user's favourite recipe ids (never the
//                          customer uuid each item carries), named from a
//                          week's menu when one is given;
//   hf_list_ratings      — read: the user's own recipe ratings on the v2 and/or
//                          v3 (5-star) scale, parsed defensively (unparseable
//                          items are skipped and counted);
//   hf_favorite_recipe /
//   hf_unfavorite_recipe — confirm-gated writes (each the other's inverse, so
//                          neither is destructive), verified by re-reading the
//                          favourites list.
//   hf_rate_recipe       — confirm-gated write: rate a DELIVERED recipe 1–5
//                          stars, with optional feedback (what was liked /
//                          disliked, a comment), verified by re-reading that
//                          recipe's rating. Verified live 2026-12-03.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { McpToolError, minifiedResult, toolAnnotations } from '@chrischall/mcp-utils';
import { addFavoriteRequest, rateRecipeRequest, removeFavoriteRequest, type HelloFreshClient } from '../client.js';
import {
  projectDelivery,
  projectFavorites,
  projectPastWeek,
  projectRecipeRating,
  type ProjectedMenu,
  type ProjectedRecipeRating,
  type RatingCategory,
  type RatingScaleName,
} from '../normalize.js';
import { foodMeta } from './hints.js';
import { RATING_SCALES, attempt, loadAccount, readMenu, readRatings, weekParam, type Account } from './shared.js';
import { CHANGE, registerGated, sendAndVerify, shown, type GateFields } from './writes/shared.js';
import type { ToolDeps } from './index.js';

const readOnly = (title: string) => toolAnnotations({ title, readOnly: true, idempotent: true, openWorld: true });

/** Every recipe on the menu (base courses and their protein swaps): recipe id → menu index + name. */
function recipesOf(menu: ProjectedMenu): Map<string, { index: number; name?: string }> {
  const recipes = new Map<string, { index: number; name?: string }>();
  for (const m of menu.meals) {
    if (m.recipeId) recipes.set(m.recipeId, { index: m.index, name: m.name });
    for (const v of m.variants) if (v.recipeId) recipes.set(v.recipeId, { index: v.index, name: v.name ?? v.title });
  }
  return recipes;
}

/** The week's menu, best effort: its recipes, or the reason it could not be read. */
async function weekRecipes(client: HelloFreshClient, week: string) {
  return attempt(async () => {
    const account = await loadAccount(client);
    const delivery = projectDelivery(await client.getDelivery(account.subscriptionId, week));
    return recipesOf(await readMenu(client, account, delivery, week));
  });
}

/** Name each item found on the week's menu (best effort); `menuError` when the menu could not be read. */
async function nameFromWeek<T extends { recipeId: string }>(client: HelloFreshClient, items: T[], week: string | undefined) {
  if (!week) return { items, extra: {} };
  const recipes = await weekRecipes(client, week);
  if (!recipes.ok) return { items, extra: { menuError: recipes.reason } };
  const named = items.map((item) => {
    const hit = recipes.value.get(item.recipeId);
    return hit ? { ...item, menuWeek: week, index: hit.index, ...(hit.name ? { name: hit.name } : {}) } : item;
  });
  return { items: named, extra: { onMenu: named.filter((i) => 'index' in i).length } };
}

const optionalWeek = weekParam
  .optional()
  .describe('A delivery week (ISO, e.g. 2026-W49): items on that week’s menu are named with their menu index.');

export function registerFavoriteTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;

  server.registerTool(
    'hf_list_favorites',
    {
      description:
        'List the recipes the user favourited on HelloFresh (recipe ids and when). Give a week to name the ones on ' +
        'that week’s menu with their menu index (hf_favorite_recipe / hf_unfavorite_recipe take that index). ' +
        'hf_suggest_meals and hf_weekly_plan already favour these recipes.',
      annotations: readOnly('HelloFresh: list favourite recipes'),
      _meta: foodMeta('lookup', { aliases: ['hellofresh favorites', 'favourite recipes', 'saved recipes'] }),
      inputSchema: z.object({ week: optionalWeek }),
    },
    async ({ week }) => {
      const { total, favorites } = projectFavorites(await client.listFavorites());
      const { items, extra } = await nameFromWeek(client, favorites, week);
      return minifiedResult({ ...(total !== undefined ? { total } : {}), favorites: items, ...extra });
    },
  );

  server.registerTool(
    'hf_list_ratings',
    {
      description:
        'List the user’s own HelloFresh recipe ratings (both rating scales by default: v3 = 5 stars, and v2, where ' +
        'the same rating reads on a 4-point scale — `outOf` says which). Give a week to name the rated recipes on ' +
        'that week’s menu. The planner never suggests a recipe rated 2 of 5 stars or lower. Rate one with ' +
        'hf_rate_recipe.',
      annotations: readOnly('HelloFresh: list recipe ratings'),
      _meta: foodMeta('lookup', { aliases: ['hellofresh ratings', 'rated recipes', 'my recipe ratings'] }),
      inputSchema: z.object({
        week: optionalWeek,
        scale: z.enum(['v2', 'v3']).optional().describe('One rating scale only (v3 = 5 stars). Default: both.'),
      }),
    },
    async ({ week, scale }) => {
      const scales: readonly RatingScaleName[] = scale ? [scale] : RATING_SCALES;
      const read = await readRatings(client, scales);
      if (read.unreadable.length === scales.length) {
        throw new McpToolError(
          `Could not read your HelloFresh ratings: ${read.unreadable.map((u) => `${u.source}: ${u.reason}`).join('; ')}`,
        );
      }
      const { items, extra } = await nameFromWeek(client, read.ratings, week);
      return minifiedResult({
        ratings: items,
        ...(read.skipped > 0 ? { skipped: read.skipped } : {}),
        ...(read.unreadable.length > 0 ? { unreadable: read.unreadable } : {}),
        ...extra,
      });
    },
  );

  // ---- hf_favorite_recipe / hf_unfavorite_recipe ----

  interface FavoriteState {
    recipeId: string;
    week: string;
  }

  const favoriteWrite = (add: boolean) => {
    const name = add ? 'hf_favorite_recipe' : 'hf_unfavorite_recipe';
    registerGated(server, {
      name,
      title: add ? 'HelloFresh: favourite a recipe' : 'HelloFresh: un-favourite a recipe',
      description: add
        ? 'Add a recipe from a week’s menu to the user’s HelloFresh favourites (the planner then favours it). Give ' +
          'the week and the menu index from hf_get_menu (a protein swap favourites the swap’s own recipe). Undo with ' +
          'hf_unfavorite_recipe. Re-reads the favourites to verify.'
        : 'Remove a recipe on a week’s menu from the user’s HelloFresh favourites. Give the week and the menu index ' +
          '(hf_list_favorites with the week shows which are favourites). Undo with hf_favorite_recipe. Re-reads the ' +
          'favourites to verify.',
      destructive: false,
      meta: CHANGE(add ? ['favorite hellofresh recipe', 'save recipe', 'like this recipe'] : ['unfavorite hellofresh recipe', 'remove favorite']),
      input: {
        week: weekParam,
        index: z.number().int().positive().describe('The recipe’s menu index for that week (from hf_get_menu).'),
      },
      async plan({ week, index }): Promise<{ gate: GateFields; state: FavoriteState }> {
        const account: Account = await loadAccount(client);
        const delivery = projectDelivery(await client.getDelivery(account.subscriptionId, week));
        const menu = await readMenu(client, account, delivery, week);
        const entry = [...recipesOf(menu)].find(([, r]) => r.index === index);
        if (!entry) {
          const listed = menu.meals.some((m) => m.index === index || m.variants.some((v) => v.index === index));
          throw new McpToolError(
            listed ? `HelloFresh returned no recipe id for meal ${index} on the ${week} menu.` : `Meal ${index} is not on the ${week} menu.`,
            { hint: `hf_get_menu {week: "${week}"} lists the indexes.` },
          );
        }
        const [recipeId, recipe] = entry;
        const favorites = projectFavorites(await client.listFavorites()).favorites;
        const isFavorite = favorites.some((f) => f.recipeId === recipeId);
        const label = `“${recipe.name ?? recipeId}” (menu #${index}, ${week})`;
        if (add && isFavorite) throw new McpToolError(`${label} is already one of your favorites.`);
        if (!add && !isFavorite) throw new McpToolError(`${label} is not one of your favorites.`);
        const request = add ? addFavoriteRequest(recipeId, week) : removeFavoriteRequest(recipeId);
        return {
          gate: {
            action: add ? 'hellofresh.recipe.favorite' : 'hellofresh.recipe.unfavorite',
            summary: add ? `Add ${label} to your HelloFresh favorites` : `Remove ${label} from your HelloFresh favorites`,
            account: account.subscriptionId,
            target: recipeId,
            request: shown(request),
            preview: { recipe: { index, name: recipe.name, recipeId }, favoritesNow: favorites.length },
          },
          state: { recipeId, week },
        };
      },
      execute: (s) =>
        sendAndVerify({
          send: () => (add ? client.addFavorite(s.recipeId, s.week) : client.removeFavorite(s.recipeId)),
          before: { favorite: !add },
          checkWith: `hf_list_favorites {week: "${s.week}"}`,
          mismatch: `HelloFresh accepted the request, but the re-read favourites ${add ? 'do not include' : 'still include'} the recipe.`,
          verify: async () => {
            const favorite = projectFavorites(await client.listFavorites()).favorites.some((f) => f.recipeId === s.recipeId);
            return { ok: favorite === add, after: { favorite } };
          },
        }),
    });
  };
  favoriteWrite(true);
  favoriteWrite(false);

  // ---- hf_rate_recipe ----

  interface RateState {
    recipeId: string;
    menuId: string;
    week: string;
    rating: number;
    feedback?: { comment: string; liked: string[]; disliked: string[]; likedIds: number[]; dislikedIds: number[] };
    before: ReturnType<typeof ratingView>;
  }

  const categoryList = z
    .array(z.string().min(1))
    .max(10)
    .optional();

  registerGated(server, {
    name: 'hf_rate_recipe',
    title: 'HelloFresh: rate a recipe',
    description:
      'Rate a recipe from a box the user already received, 1–5 stars, optionally with the feedback the HelloFresh ' +
      'website asks for: what they liked best (taste, ingredient quality, portion size, ease of cooking, value, ' +
      'other), what they liked least (the same plus delivery issues, missing ingredients) and a comment. Name the ' +
      'recipe by part of its name or its recipe id. Feedback left out keeps what is already there; give an empty ' +
      'list or "" to clear it. Rating again replaces the rating. Re-reads the rating to verify.',
    destructive: false,
    meta: CHANGE(['rate hellofresh recipe', 'review this meal', 'give stars', 'recipe feedback']),
    input: {
      week: weekParam.describe('The delivered week the recipe came in (ISO, e.g. 2026-W49).'),
      recipe: z.string().min(2).describe('Part of the recipe’s name (e.g. "shrimp linguine") or its recipe id.'),
      rating: z.number().int().min(1).max(5).describe('Stars, 1–5.'),
      liked: categoryList.describe(
        'What they liked best: taste, ingredient-quality, portion-size, ease-of-cooking, value, other. Replaces the current choice.',
      ),
      disliked: categoryList.describe(
        'What they liked least: taste, ingredient-quality, portion-size, ease-of-cooking, value, delivery-issues, ' +
          'missing-ingredients. Replaces the current choice.',
      ),
      comment: z.string().max(2000).optional().describe('A comment for HelloFresh’s kitchen. Replaces the current one.'),
    },
    async plan({ week, recipe, rating, liked, disliked, comment }): Promise<{ gate: GateFields; state: RateState }> {
      const account: Account = await loadAccount(client);
      const past = projectPastWeek(await client.getPastDeliveries(account.subscriptionId, week), week);
      if (!past) {
        throw new McpToolError(`There is no delivered HelloFresh box for ${week}, so there is nothing to rate there.`, {
          hint: 'Only recipes from a box already received can be rated.',
        });
      }
      const meal = pickMeal(past.meals, recipe, week);
      const current = projectRecipeRating(await client.getRecipeRating(meal.recipeId, week));
      const wantsFeedback = liked !== undefined || disliked !== undefined || comment !== undefined;
      let feedback: RateState['feedback'];
      if (wantsFeedback) {
        const likedCats = liked === undefined ? bySlug(current.categories.liked, current.liked) : resolve(liked, current.categories.liked, 'liked');
        const dislikedCats =
          disliked === undefined ? bySlug(current.categories.disliked, current.disliked) : resolve(disliked, current.categories.disliked, 'disliked');
        feedback = {
          comment: comment ?? current.comment,
          liked: likedCats.map((c) => c.slug),
          disliked: dislikedCats.map((c) => c.slug),
          likedIds: likedCats.map((c) => c.id),
          dislikedIds: dislikedCats.map((c) => c.id),
        };
      }
      const request = rateRecipeRequest({
        recipeId: meal.recipeId,
        menuId: past.menuId,
        week,
        rating,
        ...(feedback ? { feedback: { comment: feedback.comment, liked: feedback.likedIds, disliked: feedback.dislikedIds } } : {}),
      });
      const label = `“${meal.name ?? meal.recipeId}” (${week})`;
      const before = ratingView(current);
      return {
        gate: {
          action: 'hellofresh.recipe.rate',
          summary: `Rate ${label} ${rating} of 5 stars${feedback ? ', with feedback' : ''}`,
          account: account.subscriptionId,
          target: meal.recipeId,
          request: shown(request),
          preview: {
            recipe: { name: meal.name, recipeId: meal.recipeId, week },
            before,
            after: { rating, ...(feedback ? { comment: feedback.comment, liked: feedback.liked, disliked: feedback.disliked } : {}) },
          },
        },
        state: { recipeId: meal.recipeId, menuId: past.menuId, week, rating, ...(feedback ? { feedback } : {}), before },
      };
    },
    execute: (s) =>
      sendAndVerify({
        send: () =>
          client.rateRecipe({
            recipeId: s.recipeId,
            menuId: s.menuId,
            week: s.week,
            rating: s.rating,
            ...(s.feedback ? { feedback: { comment: s.feedback.comment, liked: s.feedback.likedIds, disliked: s.feedback.dislikedIds } } : {}),
          }),
        before: s.before,
        checkWith: `hf_list_ratings {week: "${s.week}"}`,
        mismatch: 'HelloFresh accepted the rating, but the re-read rating does not match it.',
        verify: async () => {
          const after = projectRecipeRating(await client.getRecipeRating(s.recipeId, s.week));
          const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
          const ok =
            after.rating === s.rating &&
            (!s.feedback ||
              (after.comment === s.feedback.comment && same(after.liked, s.feedback.liked) && same(after.disliked, s.feedback.disliked)));
          return { ok, after: ratingView(after) };
        },
      }),
  });
}

/** What a rating shows the user: stars, comment and the feedback chosen (never the customer uuid). */
function ratingView(r: ProjectedRecipeRating) {
  return { rating: r.rating, outOf: r.outOf, comment: r.comment, liked: r.liked, disliked: r.disliked };
}

/** The delivered meal a name fragment or recipe id names: exactly one, or an error listing the week's meals. */
function pickMeal(meals: Array<{ recipeId: string; name?: string }>, recipe: string, week: string) {
  const want = recipe.trim().toLowerCase();
  const byId = meals.find((m) => m.recipeId.toLowerCase() === want);
  if (byId) return byId;
  const hits = meals.filter((m) => m.name?.toLowerCase().includes(want));
  if (hits.length === 1) return hits[0]!;
  const names = meals.map((m) => m.name ?? m.recipeId).join('; ');
  throw new McpToolError(
    hits.length === 0
      ? `No recipe matching "${recipe}" came in the ${week} box. It had: ${names}.`
      : `"${recipe}" matches more than one recipe in the ${week} box: ${hits.map((m) => m.name).join('; ')}. Name it more fully.`,
  );
}

const normal = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, '-');

/** Category names → HelloFresh's categories (slug, label, or the start of either); unknown names are an error. */
function resolve(names: string[], choices: RatingCategory[], side: 'liked' | 'disliked'): RatingCategory[] {
  if (choices.length === 0 && names.length > 0) {
    throw new McpToolError(`HelloFresh did not list its ${side} feedback categories, so they cannot be set right now.`);
  }
  const out: RatingCategory[] = [];
  for (const name of names) {
    const n = normal(name);
    const hit =
      choices.find((c) => c.slug === n || (c.label && normal(c.label) === n)) ??
      choices.find((c) => c.slug.startsWith(n) || (c.label && normal(c.label).startsWith(n)));
    if (!hit) {
      throw new McpToolError(`"${name}" is not one of HelloFresh's ${side} choices: ${choices.map((c) => c.label ?? c.slug).join(', ')}.`);
    }
    if (!out.includes(hit)) out.push(hit);
  }
  return out;
}

const bySlug = (choices: RatingCategory[], slugs: string[]) => choices.filter((c) => slugs.includes(c.slug));
