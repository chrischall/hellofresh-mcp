// Environment config. Read lazily so the server always boots.

import { readPortEnv, type EnvSource } from '@chrischall/mcp-utils';

/**
 * `HELLOFRESH_WS_PORT`, or `undefined` when it is unset (or junk / an
 * unsubstituted placeholder). Unset, the bridge forwards no port and
 * `@fetchproxy/server` applies `FETCHPROXY_WS_PORT ?? 37149`
 * (`FETCHPROXY_DEFAULT_PORT`); a hard-coded 37149 here would defeat that
 * fleet-wide override.
 */
export function readWsPort(env: EnvSource = process.env): number | undefined {
  return readPortEnv('HELLOFRESH_WS_PORT', undefined, { env });
}
