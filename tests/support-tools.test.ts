import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestHarness, parseToolResult, type TestHarness } from '@chrischall/mcp-utils/test';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { HelloFreshClient, type ClientSession } from '../src/client.js';
import { SIERRA_API, SierraChat } from '../src/support.js';
import { registerSupportTools } from '../src/tools/support.js';
import type { ToolDeps } from '../src/tools/index.js';
import { offlineDeps } from './helpers.js';

// Synthetic fixtures only: no live token, conversation id, key or customer uuid.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const fixture = (name: string): Any => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const SUB = fixture('subscription');
const W49 = fixture('deliveries').items[0];
const TOKEN = 'synthetic-access-token';
const CONV = 'audit-SYNTHETIC0001';
const KEY = 'synthetic-encryption-key';
const PUBLIC_ID = '00000000-0000-4000-8000-000000000001';

const frame = (o: unknown) => `BOT_CHAT_EVENT_BEGIN${JSON.stringify(o)}BOT_CHAT_EVENT_END\n\n`;
const msg = (author: string, text: string, timestamp: string, extra: Record<string, unknown> = {}) => ({
  message: { author, text, attachments: [], ...extra },
  timestamp,
  eventId: `ev-${timestamp}`,
});
const GREETING = msg('AGENT', 'Good evening, I am FreshBot. How can I help?', '2026-11-30T23:04:42Z');
const stream = (...frames: unknown[]) => new Response(frames.map(frame).join(''), { status: 200, headers: { 'content-type': 'text/plain' } });

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body?: Any;
}

type Answer = (body: Any, sent: Sent[]) => Response | Promise<Response>;

let harness: TestHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function setup(opts: { chat?: Answer; poll?: Answer; delivery?: Any; tracking?: Any; windowToken?: Answer; subscription?: Any } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const raw = typeof init.body === 'string' ? init.body : undefined;
    const entry: Sent = { url, method, headers: new Headers(init.headers), body: raw ? JSON.parse(raw) : undefined };
    sent.push(entry);
    const path = new URL(url).pathname;
    if (url.startsWith(`${SIERRA_API}/graphql`)) {
      return opts.windowToken ? opts.windowToken(entry.body, sent) : Response.json({ data: { embedBotByToken: { __typename: 'EmbedBot', windowToken: 'wt-synthetic' } } });
    }
    if (url.startsWith(`${SIERRA_API}/chat/live/poll`)) return opts.poll ? opts.poll(entry.body, sent) : new Response(null, { status: 204 });
    if (url.startsWith(`${SIERRA_API}/chat`)) {
      if (opts.chat) return opts.chat(entry.body, sent);
      if (entry.body.clientEvent.type === 'start') {
        return stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } });
      }
      const text = entry.body.clientEvent.message.content;
      return stream(
        { type: 'message', text: 'Reply' },
        { type: 'state', state: { events: [GREETING, msg('USER', text, '2026-11-30T23:06:01Z'), msg('AGENT', 'Please allow until 8pm.', '2026-11-30T23:06:09Z')] } },
      );
    }
    if (/\/api\/customers\/me\/subscriptions$/.test(path)) return Response.json({ count: 1, items: [opts.subscription ?? SUB] });
    if (/\/delivery_dates\/2026-W49$/.test(path)) return Response.json(opts.delivery ?? W49);
    if (/\/scm\/tracking-ids\/track\/public-id\//.test(path)) return Response.json(opts.tracking ?? { boxes: [] });
    return Response.json({ error: 'not found' }, { status: 404 });
  }) as unknown as typeof fetch;
  const session: ClientSession = { withAuth: (c) => c(TOKEN), redact: (t) => t.split(TOKEN).join('[redacted]') };
  const deps: ToolDeps = {
    ...offlineDeps(),
    fetchImpl,
    client: new HelloFreshClient({ session, fetchImpl }),
    support: { chat: new SierraChat({ fetchImpl, redact: session.redact }), token: async () => TOKEN, timeZone: 'America/New_York' },
  };
  harness = await createTestHarness((server) => registerSupportTools(server, deps));
  const h = harness;
  return {
    sent,
    chatCalls: () => sent.filter((s) => s.url === `${SIERRA_API}/chat`),
    call: (name: string, args: Record<string, unknown>) => h.callTool(name, args),
    async twoPhase(name: string, args: Record<string, unknown>) {
      const first = await h.callTool(name, args);
      const preview = parseToolResult<Any>(first);
      const before = sent.filter((s) => s.url === `${SIERRA_API}/chat`).length;
      const result = await h.callTool(name, { ...args, confirmToken: preview.confirmToken });
      return { preview, chatsDuringPreview: before, result };
    },
  };
}

const textOf = (r: CallToolResult) => (r.content as { text: string }[]).map((c) => c.text).join('\n');
const out = (r: CallToolResult): Any => parseToolResult<Any>(r);

describe('support tools: registration', () => {
  it('start (not read-only, not gated), send (gated, not idempotent), read (read-only)', async () => {
    harness = await createTestHarness((server) => registerSupportTools(server, offlineDeps()));
    const tools = Object.fromEntries((await harness.client.listTools()).tools.map((t) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual(['hf_support_read', 'hf_support_send', 'hf_support_start']);
    expect(tools.hf_support_start.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    expect(tools.hf_support_start.inputSchema.properties).not.toHaveProperty('confirmToken');
    expect(tools.hf_support_send.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(tools.hf_support_send.inputSchema.properties).toHaveProperty('confirmToken');
    expect(tools.hf_support_read.annotations).toMatchObject({ readOnlyHint: true });
    for (const t of Object.values(tools)) expect(t.description).toMatch(/untrusted/i);
  });
});

describe('hf_support_start', () => {
  it('opens a conversation with the HelloFresh token as the site does, and returns the greeting fenced', async () => {
    const t = await setup();
    const result = await t.call('hf_support_start', { week: '2026-W49', topic: 'delivery_issue' });
    expect(result.isError).toBeFalsy();
    const o = out(result);
    expect(o.untrusted_content).toBe(true);
    expect(o.conversation_id).toBe(CONV);
    expect(o.replies).toEqual([{ kind: 'message', from: 'bot', text: GREETING.message.text, at: GREETING.timestamp, id: GREETING.eventId }]);
    expect(o.context).toMatchObject({ week: '2026-W49', deliveryDate: '2026-11-30', meals: 2, people: 6, status: 'running' });
    expect(o.draft).toMatch(/2026-11-30/);
    expect(o.draft).toMatch(/2 meals for 6/);
    expect(o.sent).toBe(false);

    const [chat] = t.chatCalls();
    expect(chat.headers.get('x-window-token')).toBe('wt-synthetic');
    expect(chat.body.clientEvent.type).toBe('start');
    expect(chat.body.memory).toEqual({
      variables: { MARKET_CODE: 'US', MARKET_LOCALE: 'en-US', CUSTOMER_ID: SUB.customer.uuid, ENTRY_REASON: 'unknown-from_chat_now_button' },
      secrets: { CUSTOMER_JWT: TOKEN },
    });
    // Neither the token nor the conversation's key is ever returned.
    expect(textOf(result)).not.toContain(TOKEN);
    expect(textOf(result)).not.toContain(KEY);
  });

  it('adds the box’s tracking (code + live status) to the context when there is a tracking link', async () => {
    const delivery = { ...W49, tracking: { tracking_link: `https://www.hellofresh.com/delivery-tracking/${PUBLIC_ID}`, tracking_code: 'HF00000000000000' } };
    const tracking = { boxes: [{ carrier: 'VEHO', tracking_code: 'HF00000000000000', last_status: { status: 'delayed', status_detail: 'shortage', datetime: 't' } }] };
    const t = await setup({ delivery, tracking });
    const o = out(await t.call('hf_support_start', { week: '2026-W49', topic: 'delivery_issue' }));
    expect(o.context).toMatchObject({ carrier: 'VEHO', trackingCode: 'HF00000000000000', trackingStatus: 'delayed (shortage)' });
    expect(o.draft).toContain('HF00000000000000');
  });

  it('a stream without a conversation id is an error, and nothing is stored', async () => {
    const t = await setup({ chat: () => stream({ type: 'state', state: { events: [GREETING] } }) });
    const result = await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/conversation/i);
  });
});

describe('hf_support_send', () => {
  it('previews the exact text, sends nothing until confirmed, then verifies it and returns the replies', async () => {
    const t = await setup();
    await t.call('hf_support_start', { week: '2026-W49', topic: 'delivery_issue' });
    const text = 'My box has not arrived. Is it still coming tonight?';
    const { preview, chatsDuringPreview, result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text });
    expect(chatsDuringPreview).toBe(1); // only the start
    expect(JSON.stringify(preview)).toContain(text);
    expect(JSON.stringify(preview)).not.toContain(TOKEN);
    expect(JSON.stringify(preview)).not.toContain(KEY);
    expect(result.isError).toBeFalsy();
    const o = out(result);
    expect(o.untrusted_content).toBe(true);
    expect(o.status).toBe('verified');
    expect(o.replies.map((r: Any) => [r.from, r.text])).toEqual([['bot', 'Please allow until 8pm.']]);
    const sentMsg = t.chatCalls()[1];
    expect(sentMsg.body).toMatchObject({ conversationID: CONV, encryptionKey: KEY, clientEvent: { type: 'message', message: { content: text } }, userMessageText: text });
    expect(textOf(result)).not.toContain(KEY);
  });

  it('unverified when the returned transcript does not show the message', async () => {
    const t = await setup({
      chat: (body) =>
        body.clientEvent.type === 'start'
          ? stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } })
          : stream({ type: 'state', state: { events: [GREETING] } }),
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(out(result)).toMatchObject({ status: 'unverified' });
    expect(out(result).warning).toMatch(/hf_support_read/);
  });

  it('a dropped connection after sending answers status unknown (check before repeating), not an error', async () => {
    const t = await setup({
      chat: (body) => {
        if (body.clientEvent.type === 'start') return stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } });
        throw new TypeError('fetch failed');
      },
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(result.isError).toBeFalsy();
    expect(out(result)).toMatchObject({ status: 'unknown' });
    expect(out(result).warning).toMatch(/do not repeat/i);
  });

  it('an expired window token (403) is refreshed once and the message sent', async () => {
    let rejected = false;
    const t = await setup({
      chat: (body, sent) => {
        if (body.clientEvent.type === 'start') return stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } });
        if (!rejected) {
          rejected = true;
          return new Response('expired', { status: 403 });
        }
        expect(sent.filter((s) => s.url.endsWith('/graphql')).length).toBe(2);
        return stream({ type: 'state', state: { events: [GREETING, msg('USER', body.clientEvent.message.content, 't2')] } });
      },
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(out(result)).toMatchObject({ status: 'verified' });
  });

  it('an unknown conversation id is refused before any preview', async () => {
    const t = await setup();
    const result = await t.call('hf_support_send', { conversation_id: 'audit-NOPE', text: 'Hi' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/hf_support_start/);
    expect(t.chatCalls()).toEqual([]);
  });
});

describe('hf_support_read', () => {
  it('returns the stored transcript, filtered by since, fenced as untrusted', async () => {
    const t = await setup();
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hi there' });
    const all = out(await t.call('hf_support_read', { conversation_id: CONV }));
    expect(all.untrusted_content).toBe(true);
    expect(all.events.map((e: Any) => e.from)).toEqual(['bot', 'user', 'bot']);
    expect(all.humanAgent).toBe(false);
    const since = out(await t.call('hf_support_read', { conversation_id: CONV, since: '2026-11-30T23:06:01Z' }));
    expect(since.events.map((e: Any) => e.text)).toEqual(['Please allow until 8pm.']);
  });

  it('with wait_seconds: long-polls for live-agent messages and merges a delta', async () => {
    const t = await setup({
      poll: () =>
        Response.json({
          timestamp: 't9',
          streamEvent: {
            type: 'state',
            isDelta: true,
            stateCursor: 'c-1',
            state: { events: [{ humanAgentParticipation: { type: 'JOIN' }, timestamp: '2026-11-30T23:10:00Z', eventId: 'j' }, msg('HUMAN_AGENT', 'Hi, Sam here.', '2026-11-30T23:10:05Z', { displayName: 'Sam' })] },
          },
        }),
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const o = out(await t.call('hf_support_read', { conversation_id: CONV, wait_seconds: 5 }));
    expect(o.events.slice(-2)).toEqual([
      { kind: 'agentJoined', at: '2026-11-30T23:10:00Z', id: 'j' },
      { kind: 'message', from: 'human_agent', name: 'Sam', text: 'Hi, Sam here.', at: '2026-11-30T23:10:05Z', id: 'ev-2026-11-30T23:10:05Z' },
    ]);
    expect(o.humanAgent).toBe(true);
    const poll = t.sent.find((s) => s.url.endsWith('/chat/live/poll'))!;
    expect(poll.body).toMatchObject({ conversationID: CONV, encryptionKey: KEY });
  });

  it('nothing new from the poll is said plainly', async () => {
    const t = await setup();
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const o = out(await t.call('hf_support_read', { conversation_id: CONV, wait_seconds: 1 }));
    expect(o.polled).toBe('nothing_new');
  });
});

describe('support tools: edges', () => {
  const startWith = (...events: unknown[]) => (body: Any) =>
    body.clientEvent.type === 'start'
      ? stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events } })
      : stream({ type: 'state', state: { events: [...events, msg('USER', body.clientEvent.message.content, '2026-11-30T23:07:00Z')] } });

  it('drafts per topic, and without a date or box size falls back to the week and "my box"', async () => {
    const bare = { ...W49, deliveryDate: undefined, product: {} };
    const t = await setup({ delivery: bare });
    const billing = out(await t.call('hf_support_start', { week: '2026-W49', topic: 'billing' }));
    expect(billing.draft).toBe('Hi, I have a billing question about my HelloFresh box for 2026-W49 (2026-W49, my box). ');
    const food = out(await t.call('hf_support_start', { week: '2026-W49', topic: 'ingredient_issue' }));
    expect(food.draft).toMatch(/^Hi, I have a problem with the ingredients in /);
    const other = out(await t.call('hf_support_start', { week: '2026-W49', topic: 'other' }));
    expect(other.draft).toMatch(/^Hi, I have a question about /);
  });

  it('a subscription without a customer id is refused before the chat is touched', async () => {
    const t = await setup({ subscription: { ...SUB, customer: { id: SUB.customer.id } } });
    const result = await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/customer id/);
    expect(t.chatCalls()).toEqual([]);
  });

  it('a start without a state frame has no replies yet; a status without detail is shown plain', async () => {
    const delivery = { ...W49, tracking: { tracking_link: `https://www.hellofresh.com/delivery-tracking/${PUBLIC_ID}`, tracking_code: '' } };
    const tracking = { boxes: [{ carrier: 'VEHO', last_status: { status: 'in_transit', datetime: 't' } }] };
    const t = await setup({ delivery, tracking, chat: () => stream({ conversationID: CONV }, { encryptionKey: KEY }) });
    const o = out(await t.call('hf_support_start', { week: '2026-W49', topic: 'delivery_issue' }));
    expect(o.replies).toEqual([]);
    expect(o.context.trackingStatus).toBe('in_transit');
    expect(o.context.trackingCode).toBeUndefined();
  });

  it('an ended conversation refuses a send, and reads say it ended', async () => {
    const t = await setup({ chat: startWith(GREETING, { endConversation: {}, timestamp: '2026-11-30T23:05:00Z', eventId: 'end' }) });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const refused = await t.call('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/ended/);
    expect(out(await t.call('hf_support_read', { conversation_id: CONV })).ended).toBe(true);
  });

  it('a send into a conversation that ends with it says so', async () => {
    const t = await setup({
      chat: (body) =>
        body.clientEvent.type === 'start'
          ? stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } })
          : stream({ type: 'state', state: { events: [GREETING, msg('USER', 'Bye', 't2'), { endConversation: {}, timestamp: 't3', eventId: 'end' }] } }),
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Bye' });
    expect(out(result)).toMatchObject({ status: 'verified', ended: true, humanAgent: false });
  });

  it('a 4xx on send is an error (nothing was accepted), and a 5xx is "unknown"', async () => {
    for (const [status, expectError] of [[400, true], [502, false]] as const) {
      const t = await setup({
        chat: (body) =>
          body.clientEvent.type === 'start'
            ? stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } })
            : new Response('no', { status }),
      });
      await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
      const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
      expect(result.isError ?? false, String(status)).toBe(expectError);
      if (!expectError) expect(out(result).status).toBe('unknown');
    }
  });

  it('read: a human agent who left is no longer "in"; since takes an event id; untimed events are dropped by a time', async () => {
    const t = await setup({
      chat: startWith(
        GREETING,
        { agentTransfer: { isSynchronous: true }, timestamp: '2026-11-30T23:05:00Z', eventId: 'tr' },
        msg('HUMAN_AGENT', 'Hi', '2026-11-30T23:05:30Z'),
        { humanAgentParticipation: { type: 'LEAVE' }, timestamp: '2026-11-30T23:06:00Z', eventId: 'left' },
        { message: { author: 'AGENT', text: 'untimed' } },
      ),
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const all = out(await t.call('hf_support_read', { conversation_id: CONV }));
    expect(all.humanAgent).toBe(false);
    const afterId = out(await t.call('hf_support_read', { conversation_id: CONV, since: 'tr' }));
    expect(afterId.events.map((e: Any) => e.kind)).toEqual(['message', 'agentLeft', 'message']);
    const afterTime = out(await t.call('hf_support_read', { conversation_id: CONV, since: '2026-11-30T23:05:45Z' }));
    expect(afterTime.events.map((e: Any) => e.kind)).toEqual(['agentLeft']);
  });

  it('read: a full (non-delta) poll replaces the transcript, and the cursor is sent next time', async () => {
    let polls = 0;
    const t = await setup({
      poll: (body) => {
        polls += 1;
        if (polls === 2) expect(body.stateCursor).toBe('c-7');
        return Response.json({ streamEvent: { type: 'state', isDelta: false, stateCursor: 'c-7', state: { events: [msg('HUMAN_AGENT', 'Only me', 't1')] } } });
      },
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const first = out(await t.call('hf_support_read', { conversation_id: CONV, wait_seconds: 1 }));
    expect(first.events.map((e: Any) => e.text)).toEqual(['Only me']);
    await t.call('hf_support_read', { conversation_id: CONV, wait_seconds: 1 });
    expect(polls).toBe(2);
  });
});

describe('defaultSupportDeps', () => {
  it('uses the server fetch, the session token and redaction, and this machine’s time zone', async () => {
    const { defaultSupportDeps } = await import('../src/tools/support.js');
    const fetchImpl = (async () => new Response('bad SECRET', { status: 500 })) as unknown as typeof fetch;
    const session = { getToken: async () => 'tok-1', redact: (t: string) => t.replace('SECRET', '[redacted]') };
    const d = defaultSupportDeps({ fetchImpl, session: session as never });
    expect(await d.token()).toBe('tok-1');
    expect(d.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    await expect(d.chat.turn({}, 'wt')).rejects.toThrow(/\[redacted\]/);
  });
});

describe('support tools: send outcomes', () => {
  const started = () => stream({ conversationID: CONV }, { encryptionKey: KEY }, { type: 'state', state: { events: [GREETING] } });

  it('a 2xx without readable chat events after sending is "unknown" (it was probably accepted)', async () => {
    const t = await setup({ chat: (body) => (body.clientEvent.type === 'start' ? started() : new Response('<html></html>', { status: 200 })) });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(out(result).status).toBe('unknown');
  });

  it('a stream without a state frame is "unverified" and keeps the transcript it had', async () => {
    const t = await setup({ chat: (body) => (body.clientEvent.type === 'start' ? started() : stream({ type: 'message', text: 'ok' })) });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'Hello?' });
    expect(out(result)).toMatchObject({ status: 'unverified', replies: [] });
    expect(out(await t.call('hf_support_read', { conversation_id: CONV })).events).toHaveLength(1);
  });

  it('a repeated message is verified only by a NEW copy, never by the earlier one', async () => {
    const yes1 = msg('USER', 'yes', 't2');
    const bot1 = msg('AGENT', 'Anything else?', 't3');
    let sends = 0;
    const t = await setup({
      chat: (body) => {
        if (body.clientEvent.type === 'start') return started();
        sends++;
        // First send echoes "yes"; the second answers the same transcript without a new copy.
        return stream({ type: 'state', state: { events: [GREETING, yes1, bot1] } });
      },
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    expect(out((await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'yes' })).result).status).toBe('verified');
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'yes' });
    expect(sends).toBe(2);
    expect(out(result)).toMatchObject({ status: 'unverified', replies: [] });
  });

  it('a stream without a state frame is "unverified" even when the old transcript holds the same text', async () => {
    let first = true;
    const t = await setup({
      chat: (body) => {
        if (body.clientEvent.type === 'start') return started();
        if (first) {
          first = false;
          return stream({ type: 'state', state: { events: [GREETING, msg('USER', 'yes', 't2')] } });
        }
        return stream({ type: 'message', text: 'ok' });
      },
    });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'yes' });
    const { result } = await t.twoPhase('hf_support_send', { conversation_id: CONV, text: 'yes' });
    expect(out(result)).toMatchObject({ status: 'unverified', replies: [] });
  });

  it('no HelloFresh token at send time is an error, never "unknown" — nothing was sent', async () => {
    const t = await setup();
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    // Swap the token source after start: the second harness shares nothing, so rebuild with a failing token.
    await harness?.close();
    const { McpToolError } = await import('@chrischall/mcp-utils');
    let calls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/graphql')) return Response.json({ data: { embedBotByToken: { windowToken: 'wt' } } });
      if (url.endsWith('/chat')) {
        calls += 1;
        return started();
      }
      if (url.includes('/subscriptions')) return Response.json({ count: 1, items: [SUB] });
      return Response.json(W49);
    }) as unknown as typeof fetch;
    let tokenFailure: Error | undefined;
    const session: ClientSession = { withAuth: (c) => c(TOKEN), redact: (s) => s };
    const deps: ToolDeps = {
      ...offlineDeps(),
      fetchImpl,
      client: new HelloFreshClient({ session, fetchImpl }),
      // No timeZone: the default zone is used.
      support: {
        chat: new SierraChat({ fetchImpl }),
        token: async () => {
          if (tokenFailure) throw tokenFailure;
          return TOKEN;
        },
      },
    };
    harness = await createTestHarness((server) => registerSupportTools(server, deps));
    expect(out(await harness.callTool('hf_support_start', { week: '2026-W49', topic: 'other' })).conversation_id).toBe(CONV);
    expect(calls).toBe(1);
    for (const failure of [new McpToolError('Not signed in to HelloFresh.'), new Error('Not signed in (bridge closed).')]) {
      tokenFailure = failure;
      const preview = out(await harness.callTool('hf_support_send', { conversation_id: CONV, text: 'Hi' }));
      const result = await harness.callTool('hf_support_send', { conversation_id: CONV, text: 'Hi', confirmToken: preview.confirmToken });
      expect(result.isError, failure.message).toBe(true);
      expect(textOf(result)).toMatch(/Not signed in/);
    }
    expect(calls).toBe(1);
  });

  it('a poll answer without a cursor leaves the cursor unset', async () => {
    const t = await setup({ poll: () => Response.json({ streamEvent: { type: 'state', isDelta: true, state: { events: [] } } }) });
    await t.call('hf_support_start', { week: '2026-W49', topic: 'other' });
    expect(out(await t.call('hf_support_read', { conversation_id: CONV, wait_seconds: 1 })).polled).toBe('events');
  });
});
