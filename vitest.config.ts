import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// Coverage-enforced: `npm run test:coverage` (wired into CI) fails the build on
// any regression below 100% over src/**/*.ts (src/index.ts, the stdio entry, is
// covered by tests/server-boot.test.ts instead). Genuinely-unreachable defensive
// branches are excluded inline with `/* v8 ignore next */`. The bare `npm test`
// stays coverage-free for fast local iteration.
export default defineFleetConfig({ coverage100: true });
