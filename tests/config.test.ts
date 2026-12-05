import { describe, expect, it } from 'vitest';
import { readWsPort } from '../src/config.js';

describe('readWsPort', () => {
  // Unset, the port is left to @fetchproxy/server, which applies
  // FETCHPROXY_WS_PORT ?? 37149. A hard-coded 37149 here would outrank that
  // fleet-wide override.
  it('is undefined when HELLOFRESH_WS_PORT is unset, so FETCHPROXY_WS_PORT still applies', () => {
    expect(readWsPort({})).toBeUndefined();
  });

  it('honours HELLOFRESH_WS_PORT', () => {
    expect(readWsPort({ HELLOFRESH_WS_PORT: '41000' })).toBe(41_000);
  });

  it('treats a junk or unsubstituted value as unset', () => {
    expect(readWsPort({ HELLOFRESH_WS_PORT: 'nope' })).toBeUndefined();
    expect(readWsPort({ HELLOFRESH_WS_PORT: '${user_config.hellofresh_ws_port}' })).toBeUndefined();
  });

  it('reads process.env by default', () => {
    const saved = process.env.HELLOFRESH_WS_PORT;
    delete process.env.HELLOFRESH_WS_PORT;
    try {
      expect(readWsPort()).toBeUndefined();
    } finally {
      if (saved !== undefined) process.env.HELLOFRESH_WS_PORT = saved;
    }
  });
});
