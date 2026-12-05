/**
 * `manifest.json`'s `tools` array is what an `.mcpb` host shows the user — and
 * nothing else reads it, so a tool missing from it is callable by name, boots
 * fine, and is simply never offered. The mcp-utils kit checks the roster in
 * BOTH directions against the REAL registrars, and the README's tools table.
 */

import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkManifestRoster } from '@chrischall/mcp-utils/test';
import { registeredTools } from './helpers.js';

describe('manifest.json tool roster and README tools table', () => {
  it('name exactly the registered tools', async () => {
    const problems = checkManifestRoster({
      root: join(import.meta.dirname, '..'),
      registered: await registeredTools(),
      readme: true,
      prefix: 'hf',
    });
    expect(problems).toEqual([]);
  });
});
