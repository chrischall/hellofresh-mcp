/**
 * End-to-end boot guard (the mcp-utils kit): the npm bin boots with
 * node_modules, and dist/bundle.js — copied ALONE into a temp dir, as a .mcpb
 * install unpacks it — boots WITHOUT them. Both answer `initialize` with the
 * server instructions and `tools/list`, with no HelloFresh session (the
 * deferred-config-error pattern end to end).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';

// A throwaway HOME, so a boot never reads or writes the developer's real
// fetchproxy identity / pairing or HelloFresh session file.
const home = mkdtempSync(join(tmpdir(), 'hellofresh-boot-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  // A LOWER BOUND, never an exact count (the manifest roster test owns the list).
  minTools: 30,
  mustInclude: ['hf_healthcheck', 'hf_list_deliveries'],
  instructions: SERVER_INSTRUCTIONS,
  env: { HOME: home, MCP_DATA_DIR: '' },
});
