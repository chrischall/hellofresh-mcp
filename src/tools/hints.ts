// Context-group hints, published on each tool as `_meta.mint` (the mcp-host
// context-groups contract), built with the shared `@chrischall/mcp-utils/mint`
// vocabulary. Every tool but hf_healthcheck sits in the `food` domain.

import { mintMeta } from '@chrischall/mcp-utils/mint';

/** `_meta` for a HelloFresh tool. */
export const foodMeta = mintMeta('food');

/** A read of one record or a reference list. */
export const LOOKUP = foodMeta('lookup');
