import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';
import { VERSION } from '../src/version.js';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const readText = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// These only fail once a tag exists (npm provenance validates repository.url,
// the registry validates the scoped name, mcpb pack validates the manifest),
// so assert them up front with the mcp-utils kit, plus this repo's own rules.
describe('packaging', () => {
  const pkg = read('package.json');

  it('meets the fleet publish invariants (package.json, plugin, .mcp.json, server.json, manifest.json)', () => {
    expect(checkPackaging({ root: ROOT, requireFiles: ['.claude-plugin', '.mcp.json', 'manifest.json', 'server.json'] })).toEqual([]);
  });

  it('release-please bumps every version-bearing file, and they all agree with package.json', () => {
    expect(checkReleaseFiles({ root: ROOT, versionFiles: ['src/version.ts'] })).toEqual([]);
    expect(VERSION).toBe(pkg.version);
  });

  it('publishes under the @chrischall scope with one unscoped bin', () => {
    expect(pkg.name).toBe('@chrischall/hellofresh-mcp');
    expect(pkg.bin).toEqual({ 'hellofresh-mcp': 'dist/index.js' });
  });

  it('denies install scripts for esbuild and fsevents', () => {
    expect(pkg.allowScripts).toEqual({ esbuild: false, fsevents: false });
  });

  it('mint.yaml is bridge-based: no per-user credential fields', () => {
    expect(readText('mint.yaml')).not.toMatch(/perUserChild/);
  });

  it('plugin.json ships the skills', () => {
    expect(read('.claude-plugin/plugin.json').skills).toBe('./skills/');
  });

  it('a brand-new package starts at 0.1.0, not 1.0.0, and stays 0.x on breaking changes', () => {
    // Config only — never pin the manifest version here: release PRs bump it.
    const cfg = read('release-please-config.json').packages['.'];
    expect(cfg['initial-version']).toBe('0.1.0');
    expect(cfg['bump-minor-pre-major']).toBe(true);
  });

  it('mint.yaml keeps the bridge identity across restarts and declares the env it reads', () => {
    const mint = readText('mint.yaml');
    expect(mint).toMatch(/slug: hellofresh\n/);
    expect(mint).toMatch(/dataDir:\s*true/);
    for (const name of ['HELLOFRESH_WS_PORT', 'HELLOFRESH_DEBUG', 'MCP_CONFIRM_MODE', 'MCP_CONFIRM_ELICITATION']) {
      expect(mint, name).toMatch(new RegExp(`- name: ${name}\\n`));
    }
    // The process dials only the HelloFresh API host (www.hellofresh.com).
    expect(mint).toMatch(/^egress:\n\s+allow:\n\s+- www\.hellofresh\.com\n/m);
  });

  it('the .mcpb exposes every env var mint.yaml declares as an optional user_config setting', () => {
    const manifest = read('manifest.json');
    const env = manifest.server.mcp_config.env as Record<string, string>;
    const declared = [...readText('mint.yaml').matchAll(/^ {2}- name: (\w+)$/gm)].map((m) => m[1]!);
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(env).sort()).toEqual([...declared].sort());
    for (const [name, value] of Object.entries(env)) {
      const key = /^\$\{user_config\.(\w+)\}$/.exec(value)?.[1];
      expect(key, name).toBeDefined();
      const setting = manifest.user_config[key!];
      expect(setting, `${name} → user_config.${key}`).toBeDefined();
      expect(setting.required, name).toBe(false);
      expect(String(setting.description), name).toMatch(/\S/);
    }
  });

  it('mint.yaml summary fits the catalog limit (200 UTF-16 units) and ends a sentence', () => {
    // `summary: >-` is a folded scalar: its indented lines join with spaces.
    const block = readText('mint.yaml').match(/^summary: >-\n((?: {2}.*\n)+)/m);
    expect(block, 'summary must be a folded >- scalar').not.toBeNull();
    const summary = block![1]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ');
    expect(summary.length).toBeLessThanOrEqual(200);
    expect(summary).toMatch(/[.!?]$/);
  });

  it('the vitest pair is grouped first in dependabot so a major never splits it', () => {
    const dependabot = readText('.github/dependabot.yml');
    const groups = dependabot.slice(dependabot.indexOf('groups:'));
    expect(groups.indexOf('vitest:')).toBeGreaterThan(-1);
    expect(groups.indexOf('vitest:')).toBeLessThan(groups.indexOf('dev-dependencies:'));
    expect(groups).toMatch(/- "@vitest\/coverage-v8"/);
  });
});
