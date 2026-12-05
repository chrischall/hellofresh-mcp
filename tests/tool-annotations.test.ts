/**
 * Truthful annotations on every tool, read off the REGISTERED config (the
 * wire), not a hand-kept list: the fleet rules from the mcp-utils kit, plus
 * this server's own. Context-group hints: tests/hints.test.ts.
 */

import { describe, expect, it } from 'vitest';
import { annotationProblems } from '@chrischall/mcp-utils/test';
import { registeredTools } from './helpers.js';

describe('tool annotations', () => {
  it('meet the fleet annotation rules', async () => {
    expect(annotationProblems(await registeredTools())).toEqual([]);
  });

  it('every tool: hf_ prefix, a title, and a searchable description', async () => {
    for (const t of await registeredTools()) {
      expect(t.name).toMatch(/^hf_[a-z_]+$/);
      expect(typeof t.annotations?.title, t.name).toBe('string');
      expect(t.description?.length ?? 0, t.name).toBeGreaterThan(40);
    }
  });

  it('only the local tools are closed-world', async () => {
    // The healthcheck probe aside, hf_list_profiles reads local config only.
    for (const t of await registeredTools()) {
      if (t.name === 'hf_list_profiles') expect(t.annotations?.openWorldHint).toBe(false);
      else if (t.name !== 'hf_healthcheck') expect(t.annotations?.openWorldHint, t.name).toBe(true);
    }
  });
});
