import { describe, expect, it } from 'vitest';
import {
  SIERRA_API,
  SIERRA_AGENT_KEY,
  SierraChat,
  chatRequestBody,
  livePollBody,
  parseChatStream,
  projectEvents,
  readTurn,
  type ChatMemory,
} from '../src/support.js';

// Synthetic values only: never a live token, conversation id or customer uuid.
const MEMORY: ChatMemory = {
  variables: { MARKET_CODE: 'US', MARKET_LOCALE: 'en-US', CUSTOMER_ID: 'synthetic-customer-uuid', ENTRY_REASON: 'unknown-from_chat_now_button' },
  secrets: { CUSTOMER_JWT: 'synthetic.jwt.value' },
};

const frame = (o: unknown) => `BOT_CHAT_EVENT_BEGIN${JSON.stringify(o)}BOT_CHAT_EVENT_END\n\n`;
const msg = (author: string, text: string, timestamp: string, extra: Record<string, unknown> = {}) => ({
  message: { author, text, displayName: '', attachments: [], ...extra },
  timestamp,
  idempotencyKey: '',
  tags: [],
  encryptedFullRedactionMode: false,
  eventId: `ev-${timestamp}`,
  agentInvocationId: '',
});

describe('parseChatStream', () => {
  it('reads every BOT_CHAT_EVENT frame and skips one that is not JSON', () => {
    const text = frame({ conversationID: 'audit-SYNTH' }) + 'BOT_CHAT_EVENT_BEGIN{oops}BOT_CHAT_EVENT_END\n\n' + frame({ type: 'trace' });
    expect(parseChatStream(text)).toEqual([{ conversationID: 'audit-SYNTH' }, { type: 'trace' }]);
  });

  it('answers no frames for an empty or frameless body', () => {
    expect(parseChatStream('')).toEqual([]);
    expect(parseChatStream('<html>blocked</html>')).toEqual([]);
  });
});

describe('projectEvents', () => {
  it('labels authors user / bot / human_agent and keeps the text and time', () => {
    const events = projectEvents([
      msg('AGENT', 'Hi, I am FreshBot.', '2026-11-30T23:04:42Z'),
      msg('USER', 'Where is my box?', '2026-11-30T23:06:01Z'),
      msg('HUMAN_AGENT', 'Hi, this is Sam.', '2026-11-30T23:09:00Z', { displayName: 'Sam' }),
    ]);
    expect(events).toEqual([
      { kind: 'message', from: 'bot', text: 'Hi, I am FreshBot.', at: '2026-11-30T23:04:42Z', id: 'ev-2026-11-30T23:04:42Z' },
      { kind: 'message', from: 'user', text: 'Where is my box?', at: '2026-11-30T23:06:01Z', id: 'ev-2026-11-30T23:06:01Z' },
      { kind: 'message', from: 'human_agent', name: 'Sam', text: 'Hi, this is Sam.', at: '2026-11-30T23:09:00Z', id: 'ev-2026-11-30T23:09:00Z' },
    ]);
  });

  it('drops progress indicators and empty messages, and keeps the link buttons', () => {
    const events = projectEvents([
      msg('AGENT', 'Checking…', 't1', { isProgressIndicator: true }),
      msg('AGENT', '', 't2'),
      msg('AGENT', 'See here.', 't3', {
        attachments: [{ type: 'custom', data: { id: 'tracking', label: 'Track delivery', path: 'https://www.hellofresh.com/delivery-tracking/x', type: 'deep-link' } }],
      }),
    ]);
    expect(events).toEqual([
      { kind: 'message', from: 'bot', text: 'See here.', at: 't3', id: 'ev-t3', links: [{ label: 'Track delivery', url: 'https://www.hellofresh.com/delivery-tracking/x' }] },
    ]);
  });

  it('names non-message events by kind (transfer, agent join/leave, queue, end)', () => {
    const events = projectEvents([
      { agentTransfer: { isSynchronous: true }, timestamp: 't1', eventId: 'e1' },
      { humanAgentParticipation: { type: 'JOIN', displayName: 'Sam' }, timestamp: 't2', eventId: 'e2' },
      { queueInfo: { position: 3 }, timestamp: 't3', eventId: 'e3' },
      { humanAgentParticipation: { type: 'LEAVE' }, timestamp: 't4', eventId: 'e4' },
      { endConversation: {}, timestamp: 't5', eventId: 'e5' },
    ]);
    expect(events.map((e) => [e.kind, e.detail])).toEqual([
      ['agentTransfer', undefined],
      ['agentJoined', undefined],
      ['queueInfo', { position: 3 }],
      ['agentLeft', undefined],
      ['endConversation', undefined],
    ]);
  });

  it('edge shapes: no attachments, a non-https link, an unlabelled link, no time/id, an unknown author', () => {
    const events = projectEvents([
      { message: { author: 'AGENT', text: 'a', attachments: 'nope' } },
      { message: { author: 'AGENT', text: 'b', attachments: [{ data: { path: 'http://insecure.example' } }, { data: { path: 'https://ok.example' } }, null] } },
      { message: { author: 'SYSTEM', text: 'c' } },
    ]);
    expect(events).toEqual([
      { kind: 'message', from: 'bot', text: 'a' },
      { kind: 'message', from: 'bot', text: 'b', links: [{ url: 'https://ok.example' }] },
      { kind: 'message', text: 'c' },
    ]);
  });

  it('typing indicators are not events; an unknown participation type keeps its kind', () => {
    expect(projectEvents([{ humanAgentTyping: { typing: true } }, { humanAgentParticipation: { type: 'MUTE' } }])).toEqual([
      { kind: 'humanAgentParticipation' },
    ]);
  });

  it('widget set-up events (fileUploadConfig, seen live after a message) are not part of the transcript', () => {
    expect(projectEvents([{ fileUploadConfig: { enabled: false }, timestamp: '2026-12-02T16:55:28Z' }])).toEqual([]);
  });

  it('skips malformed events instead of failing', () => {
    expect(projectEvents([null, 'x', 3, { timestamp: 't' }] as unknown[])).toEqual([]);
  });
});

describe('readTurn', () => {
  it('collects the conversation id, key and the LAST full state', () => {
    const frames = parseChatStream(
      frame({ conversationID: 'audit-SYNTH' }) +
        frame({ encryptionKey: 'synthetic-key' }) +
        frame({ type: 'state', state: { events: [] } }) +
        frame({ type: 'message', text: 'Hi' }) +
        frame({ type: 'state', state: { events: [msg('AGENT', 'Hi', 't1')] } }),
    );
    const turn = readTurn(frames);
    expect(turn.conversationID).toBe('audit-SYNTH');
    expect(turn.encryptionKey).toBe('synthetic-key');
    expect(turn.events?.map((e) => e.text)).toEqual(['Hi']);
  });

  it('answers no state when the stream carried none (or a state without events)', () => {
    expect(readTurn([{ type: 'trace' }]).events).toBeUndefined();
    expect(readTurn([{ type: 'state', state: {} }]).events).toBeUndefined();
  });
});

describe('request bodies', () => {
  it('a start event carries no conversation yet', () => {
    const body = chatRequestBody({ event: { type: 'start' }, memory: MEMORY, windowId: 'w-1', idempotencyKey: 'k-1' });
    expect(body).toEqual({
      token: SIERRA_AGENT_KEY,
      releaseHash: 'production',
      clientEvent: { type: 'start', idempotencyKey: 'k-1' },
      userMessageText: '',
      memory: MEMORY,
      locale: 'en-US',
      timeZone: 'America/New_York',
      userMessageIndex: 0,
      windowId: 'w-1',
    });
  });

  it('a message event carries the conversation, key and text twice (as the site sends it)', () => {
    const body = chatRequestBody({
      event: { type: 'message', text: 'Where is my box?' },
      conversation: { conversationID: 'audit-SYNTH', encryptionKey: 'synthetic-key' },
      memory: MEMORY,
      windowId: 'w-1',
      idempotencyKey: 'k-2',
      timeZone: 'America/Chicago',
    });
    expect(body).toMatchObject({
      conversationID: 'audit-SYNTH',
      encryptionKey: 'synthetic-key',
      clientEvent: { type: 'message', message: { content: 'Where is my box?' }, idempotencyKey: 'k-2', idempotencyReplayResponse: true },
      userMessageText: 'Where is my box?',
      timeZone: 'America/Chicago',
    });
  });

  it('the live poll names the conversation and no client event', () => {
    expect(livePollBody({ conversation: { conversationID: 'audit-SYNTH', encryptionKey: 'synthetic-key' }, memory: MEMORY, windowId: 'w-1' })).toEqual({
      token: SIERRA_AGENT_KEY,
      releaseHash: 'production',
      conversationID: 'audit-SYNTH',
      encryptionKey: 'synthetic-key',
      memory: MEMORY,
      locale: 'en-US',
      timeZone: 'America/New_York',
      windowId: 'w-1',
    });
  });
});

describe('SierraChat', () => {
  type Call = { url: string; init: RequestInit };
  const mockFetch = (answer: (url: string, init: RequestInit) => Response) => {
    const calls: Call[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer(url, init);
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  it('windowToken: the embed GraphQL query, keyed by the window id', async () => {
    const { calls, fetchImpl } = mockFetch(() => Response.json({ data: { embedBotByToken: { __typename: 'EmbedBot', windowToken: 'wt-1' } } }));
    const token = await new SierraChat({ fetchImpl }).windowToken('w-1');
    expect(token).toBe('wt-1');
    expect(calls[0].url).toBe(`${SIERRA_API}/graphql`);
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent.query).toMatch(/^query embedChatRefreshWindowTokenQuery/);
    expect(sent.variables).toEqual({ token: SIERRA_AGENT_KEY, userIdentityToken: null, windowId: 'w-1' });
  });

  it('windowToken: a GraphQL answer without one is an error', async () => {
    const { fetchImpl } = mockFetch(() => Response.json({ errors: [{ message: 'bad token' }] }));
    await expect(new SierraChat({ fetchImpl }).windowToken('w-1')).rejects.toThrow(/window token/i);
  });

  it('turn: posts text/plain with the window token header and parses the stream', async () => {
    const { calls, fetchImpl } = mockFetch(
      () => new Response(frame({ conversationID: 'audit-SYNTH' }) + frame({ type: 'state', state: { events: [msg('AGENT', 'Hi', 't1')] } }), { status: 200 }),
    );
    const turn = await new SierraChat({ fetchImpl }).turn({ token: 'x' }, 'wt-1');
    expect(calls[0].url).toBe(`${SIERRA_API}/chat`);
    expect(calls[0].init.method).toBe('POST');
    expect(new Headers(calls[0].init.headers).get('x-window-token')).toBe('wt-1');
    expect(new Headers(calls[0].init.headers).get('content-type')).toBe('text/plain');
    expect(turn.conversationID).toBe('audit-SYNTH');
    expect(turn.events?.[0]).toMatchObject({ from: 'bot', text: 'Hi' });
  });

  it('turn: an HTTP error names the status, and a 2xx with no frames is a format error', async () => {
    const failing = mockFetch(() => new Response('nope', { status: 403 }));
    await expect(new SierraChat({ fetchImpl: failing.fetchImpl }).turn({}, 'wt')).rejects.toThrow(/403/);
    const empty = mockFetch(() => new Response('<html></html>', { status: 200 }));
    await expect(new SierraChat({ fetchImpl: empty.fetchImpl }).turn({}, 'wt')).rejects.toThrow(/no chat events/i);
  });

  it('poll: 204 is "nothing new"; a state answer is projected; delta flagged', async () => {
    const none = mockFetch(() => new Response(null, { status: 204 }));
    expect(await new SierraChat({ fetchImpl: none.fetchImpl }).poll({}, 'wt', 1000)).toEqual({ status: 'nothing_new' });
    const some = mockFetch(() =>
      Response.json({ timestamp: 't9', streamEvent: { type: 'state', isDelta: true, stateCursor: 'c-2', state: { events: [msg('HUMAN_AGENT', 'Hello', 't9')] } } }),
    );
    const got = await new SierraChat({ fetchImpl: some.fetchImpl }).poll({}, 'wt', 1000);
    expect(got).toMatchObject({ status: 'events', isDelta: true, stateCursor: 'c-2' });
    expect(got.status === 'events' && got.events[0]).toMatchObject({ from: 'human_agent', text: 'Hello' });
  });

  it('poll: a non-JSON answer is an error; an answer without events or cursor is tolerated', async () => {
    const bad = mockFetch(() => new Response('<html>', { status: 200 }));
    await expect(new SierraChat({ fetchImpl: bad.fetchImpl }).poll({}, 'wt', 1000)).rejects.toThrow(/not JSON/);
    const odd = mockFetch(() => Response.json({ streamEvent: { type: 'state' } }));
    expect(await new SierraChat({ fetchImpl: odd.fetchImpl }).poll({}, 'wt', 1000)).toEqual({ status: 'events', events: [], isDelta: false });
  });

  it('poll: a connection failure is an error (only the wait running out is "nothing new")', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(new SierraChat({ fetchImpl, redact: (t) => t }).poll({}, 'wt', 1000)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('turn: running out of time is a timeout error; 401 is a rejected credential, redacted', async () => {
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as unknown as typeof fetch;
    await expect(new SierraChat({ fetchImpl: hang, timeoutMs: 20 }).turn({}, 'wt')).rejects.toMatchObject({ kind: 'timeout' });
    const denied = mockFetch(() => new Response('bad SECRET', { status: 401 }));
    const err = await new SierraChat({ fetchImpl: denied.fetchImpl, redact: (t) => t.replace('SECRET', '[redacted]') }).turn({}, 'wt').catch((e) => e);
    expect(err).toMatchObject({ kind: 'credential_rejected', status: 401 });
    expect(err.message).toContain('[redacted]');
    expect(err.message).not.toContain('SECRET');
  });

  it('poll: the wait running out is "nothing new", not an error', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    expect(await new SierraChat({ fetchImpl }).poll({}, 'wt', 20)).toEqual({ status: 'nothing_new' });
  });
});
