import { listRegisteredTools, type ListedTool } from '@chrischall/mcp-utils/test';
import { HelloFreshClient } from '../src/client.js';
import { HelloFreshSession } from '../src/session.js';
import { TOOL_REGISTRARS, type ToolDeps } from '../src/tools/index.js';

export type { ListedTool };

/** Registration-only deps: a bridge that refuses everything, so nothing can reach the network. */
export function offlineDeps(): ToolDeps {
  const offline = () => Promise.reject(new Error('offline'));
  const bridge = {
    start: offline,
    close: async () => {},
    readAuthCookie: offline,
    writeAuthCookie: offline,
    fetchInTab: offline,
    healthTransport: offline,
  };
  const fetchImpl = offline as unknown as typeof fetch;
  const session = new HelloFreshSession({ bridge, fetchImpl });
  return { bridge, session, fetchImpl, client: new HelloFreshClient({ session, fetchImpl }) };
}

/**
 * The full `tools/list` (annotations, input schemas, `_meta`) the REAL
 * registrar list serves — the same list src/index.ts registers.
 */
export async function registeredTools(): Promise<ListedTool[]> {
  const deps = offlineDeps();
  return listRegisteredTools(TOOL_REGISTRARS.map((register) => (server) => register(server, deps)));
}
