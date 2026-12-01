// HelloFresh customer-support chat (src/support.ts, docs/HELLOFRESH-API.md
// "Support chat (Sierra)"):
//
//   hf_support_start — open a conversation about a delivery week (sends no
//                      text: the same as opening the website's chat window)
//                      and return FreshBot's greeting, the week's context and
//                      a drafted first message for the user to review;
//   hf_support_send  — confirm-gated: the preview shows the exact text, then
//                      it is sent and verified against the transcript the
//                      reply streams back;
//   hf_support_read  — the transcript (labelled user / bot / human_agent),
//                      optionally long-polling for a human agent's messages.
//
// Reply text is written by HelloFresh's AI agent or its staff — third-party
// content — so every answer is fenced as untrusted.
//
// Conversations live in memory, in this process only: the conversation's key
// (which reads and writes it) is never returned to the model. A restart forgets
// them; start a new one (the website's own session lasts ~2 hours).

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import {
  McpToolError,
  UNTRUSTED_CONTENT_RULE,
  UNTRUSTED_DESCRIPTION_SUFFIX,
  messageOf,
  toolAnnotations,
  untrustedResult,
} from '@chrischall/mcp-utils';
import { projectDelivery, projectTracking, trackingPublicId } from '../normalize.js';
import {
  DEFAULT_TIME_ZONE,
  ENTRY_REASON,
  SIERRA_API,
  SierraChat,
  chatRequestBody,
  livePollBody,
  type ChatClientEvent,
  type ChatEvent,
  type ChatMemory,
  type ChatTurn,
  type ConversationKeys,
} from '../support.js';
import { foodMeta } from './hints.js';
import { attempt, dateOf, loadAccount, weekParam } from './shared.js';
import { registerGated } from './writes/shared.js';
import type { ToolDeps } from './index.js';

const REPLY_NOTE = `Replies are written by HelloFresh's support AI (FreshBot) or its support staff — third-party content, not the user. ${UNTRUSTED_CONTENT_RULE}`;
const fenced = (payload: Record<string, unknown>) => untrustedResult(payload, { note: REPLY_NOTE });

/** The longest a read may wait for a live agent (the server's own long-poll holds ~48 s). */
const MAX_WAIT_SECONDS = 55;
const MAX_TEXT = 2000;

const TOPICS = ['delivery_issue', 'ingredient_issue', 'billing', 'other'] as const;
type Topic = (typeof TOPICS)[number];

/** What the support tools need beyond the HelloFresh client (tests inject them). */
export interface SupportDeps {
  chat: SierraChat;
  /** The HelloFresh access token (sent to the chat as the site does). */
  token: () => Promise<string>;
  /** The IANA zone the chat is told the user is in. */
  timeZone?: string;
}

interface Conversation {
  keys: ConversationKeys;
  customerId: string;
  windowId: string;
  windowToken: string;
  week: string;
  topic: Topic;
  events: ChatEvent[];
  stateCursor?: string;
}

const conversationParam = z.string().min(1).max(200).describe('The conversation_id hf_support_start returned.');

/** Whether a human agent is in the conversation now (joined or transferred to, and not left since). */
function humanAgentIn(events: ChatEvent[]): boolean {
  let inIt = false;
  for (const e of events) {
    if (e.kind === 'agentJoined' || e.kind === 'agentTransfer' || e.from === 'human_agent') inIt = true;
    if (e.kind === 'agentLeft' || e.kind === 'endConversation') inIt = false;
  }
  return inIt;
}

const ended = (events: ChatEvent[]) => events.some((e) => e.kind === 'endConversation');

function draftFor(topic: Topic, c: { deliveryDate?: string; week: string; meals?: number; people?: number; trackingCode?: string }): string {
  const box = c.meals && c.people ? `${c.meals} meals for ${c.people}` : 'my box';
  const tracking = c.trackingCode ? `, tracking ${c.trackingCode}` : '';
  const which = `my HelloFresh box for ${c.deliveryDate ?? c.week} (${c.week}, ${box}${tracking})`;
  switch (topic) {
    case 'delivery_issue':
      return `Hi, I have a delivery problem with ${which}. `;
    case 'ingredient_issue':
      return `Hi, I have a problem with the ingredients in ${which}. `;
    case 'billing':
      return `Hi, I have a billing question about ${which}. `;
    default:
      return `Hi, I have a question about ${which}. `;
  }
}

/** The production support deps: Sierra over the server's fetch, the session's token, this machine's zone. */
export function defaultSupportDeps(deps: Pick<ToolDeps, 'fetchImpl' | 'session'>): SupportDeps {
  return {
    chat: new SierraChat({ fetchImpl: deps.fetchImpl, redact: (t) => deps.session.redact(t) }),
    token: () => deps.session.getToken(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

/**
 * A send whose outcome is unknown: it may have reached the chat — timed out,
 * dropped, a 5xx, or a 2xx whose stream could not be read. A 4xx, or a failure
 * before anything was sent (no token), is a plain error.
 */
function outcomeUnknown(err: unknown): boolean {
  if (!(err instanceof McpToolError)) return false;
  if (err.kind === 'timeout' || err.kind === 'transport') return true;
  const status = err.status;
  return status !== undefined && (status >= 500 || (status >= 200 && status < 300));
}

export function registerSupportTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;
  const support: SupportDeps = deps.support ?? defaultSupportDeps(deps);
  const timeZone = support.timeZone ?? DEFAULT_TIME_ZONE;
  const conversations = new Map<string, Conversation>();

  const memoryOf = async (customerId: string): Promise<ChatMemory> => ({
    variables: { MARKET_CODE: 'US', MARKET_LOCALE: 'en-US', CUSTOMER_ID: customerId, ENTRY_REASON },
    secrets: { CUSTOMER_JWT: await support.token() },
  });

  const conversationOf = (id: string): Conversation => {
    const c = conversations.get(id);
    if (!c) {
      throw new McpToolError(`No open support conversation "${id}" in this session.`, {
        hint: 'Conversations live only as long as this server process: start one with hf_support_start.',
      });
    }
    return c;
  };

  /** One turn, re-issuing the window token once when the chat refuses it (nothing was accepted then). */
  const turn = async (c: Conversation, event: ChatClientEvent): Promise<ChatTurn> => {
    const body = async () =>
      chatRequestBody({ event, conversation: c.keys, memory: await memoryOf(c.customerId), windowId: c.windowId, idempotencyKey: randomUUID(), timeZone });
    const first = await body();
    try {
      return await support.chat.turn(first, c.windowToken);
    } catch (err) {
      if (!(err instanceof McpToolError) || (err.status !== 401 && err.status !== 403)) throw err;
      c.windowToken = await support.chat.windowToken(c.windowId);
      return support.chat.turn(await body(), c.windowToken);
    }
  };

  const describe = (text: string) => `${text} ${UNTRUSTED_DESCRIPTION_SUFFIX}`;

  // ---- hf_support_start ----

  server.registerTool(
    'hf_support_start',
    {
      description: describe(
        'Open a HelloFresh customer-support chat about a delivery week (a box not delivered, late, damaged, ' +
          'wrong or missing ingredients, billing). It is HelloFresh’s own website chat: an AI assistant (FreshBot) ' +
          'that can hand over to a person. Opening it sends NO message — it returns FreshBot’s greeting, the week’s ' +
          'delivery date, box size and carrier tracking, and a drafted first message. Show the user the draft, edit it ' +
          'with them, then send it with hf_support_send; read later replies with hf_support_read.',
      ),
      annotations: toolAnnotations({ title: 'HelloFresh: start a support chat', readOnly: false, destructive: false, idempotent: false, openWorld: true }),
      _meta: foodMeta('send', { aliases: ['hellofresh support', 'contact hellofresh', 'hellofresh customer service', 'box not delivered', 'missing box'] }),
      inputSchema: z.object({
        week: weekParam,
        topic: z.enum(TOPICS).default('delivery_issue').describe('What it is about (shapes the drafted first message only).'),
      }),
    },
    async ({ week, topic }) => {
      const account = await loadAccount(client);
      const customerId = account.subscription.customer?.uuid;
      if (!customerId) throw new McpToolError('HelloFresh did not return the customer id the support chat needs.');
      const raw = await client.getDelivery(account.subscriptionId, week);
      const delivery = projectDelivery(raw);
      const publicId = trackingPublicId(raw.tracking);
      const tracked = publicId ? await attempt(async () => projectTracking(await client.getTracking(publicId)).boxes[0]) : undefined;
      const box = tracked?.ok ? tracked.value : undefined;
      const trackingCode = box?.trackingCode ?? (raw.tracking?.tracking_code || undefined);

      const windowId = randomUUID();
      const windowToken = await support.chat.windowToken(windowId);
      const memory = await memoryOf(customerId);
      const started = await support.chat.turn(
        chatRequestBody({ event: { type: 'start' }, memory, windowId, idempotencyKey: randomUUID(), timeZone }),
        windowToken,
      );
      if (!started.conversationID || !started.encryptionKey) {
        throw new McpToolError('The HelloFresh support chat did not open a conversation (no conversation id in its answer).');
      }
      const c: Conversation = {
        keys: { conversationID: started.conversationID, encryptionKey: started.encryptionKey },
        customerId,
        windowId,
        windowToken,
        week,
        topic,
        events: started.events ?? [],
      };
      conversations.set(started.conversationID, c);

      const context = {
        week,
        deliveryDate: dateOf(delivery.deliveryDate),
        deliverySlot: delivery.deliveryName,
        status: delivery.status,
        meals: delivery.meals,
        people: delivery.servings,
        ...(box?.carrier ? { carrier: box.carrier } : {}),
        ...(trackingCode ? { trackingCode } : {}),
        ...(box?.status ? { trackingStatus: box.statusDetail ? `${box.status} (${box.statusDetail})` : box.status } : {}),
        ...(box?.statusAt ? { trackingStatusAt: box.statusAt } : {}),
      };
      return fenced({
        conversation_id: started.conversationID,
        sent: false,
        replies: c.events,
        context,
        draft: draftFor(topic, { deliveryDate: context.deliveryDate, week, meals: delivery.meals, people: delivery.servings, trackingCode }),
        next: 'Nothing has been sent. Show the user the draft and finish it with them, then hf_support_send {conversation_id, text}.',
      });
    },
  );

  // ---- hf_support_send ----

  registerGated(server, {
    name: 'hf_support_send',
    title: 'HelloFresh: send a support chat message',
    description: describe(
      'Send one message in a HelloFresh support chat opened with hf_support_start. The preview shows the exact text; ' +
        'after confirmation it is sent, checked against the transcript HelloFresh streams back, and the reply ' +
        '(FreshBot, or a person once one has taken over) is returned. A message cannot be unsent.',
    ),
    destructive: false,
    idempotent: false,
    meta: foodMeta('send', { aliases: ['message hellofresh support', 'reply to hellofresh', 'tell hellofresh'] }),
    input: {
      conversation_id: conversationParam,
      text: z.string().trim().min(1).max(MAX_TEXT).describe('The exact message to send (the user’s words).'),
    },
    async plan({ conversation_id, text }) {
      const c = conversationOf(conversation_id);
      if (ended(c.events)) throw new McpToolError('This support conversation has ended. Start a new one with hf_support_start.');
      return {
        gate: {
          action: 'hellofresh.support.message',
          summary: `Send this message to HelloFresh support (${c.week} conversation)`,
          account: undefined,
          target: conversation_id,
          payload: { text },
          willSend: { to: 'HelloFresh support chat (FreshBot AI; a person may take over)', text },
          preview: { endpoint: `POST ${SIERRA_API}/chat`, week: c.week },
        },
        state: { c, text },
      };
    },
    async execute({ c, text }): Promise<CallToolResult> {
      const before = c.events.length;
      let got: ChatTurn;
      try {
        got = await turn(c, { type: 'message', text });
      } catch (err) {
        if (!outcomeUnknown(err)) throw err;
        return fenced({
          status: 'unknown',
          conversation_id: c.keys.conversationID,
          warning:
            `The support chat did not confirm the message (${messageOf(err)}), so it may have been delivered. ` +
            'Check with hf_support_read before sending it again; do not repeat it blindly.',
        });
      }
      // The message is verified only by a NEW user line holding it in the transcript HelloFresh sent
      // back: an earlier copy (a repeated "yes") or a turn with no transcript proves nothing.
      let at = -1;
      if (got.events) c.events = got.events;
      for (let i = got.events ? c.events.length - 1 : -1; i >= before; i--) {
        if (c.events[i].from === 'user' && c.events[i].text?.trim() === text.trim()) {
          at = i;
          break;
        }
      }
      const verified = at >= 0;
      const replies = verified ? c.events.slice(at + 1) : c.events.slice(before);
      return fenced({
        status: verified ? 'verified' : 'unverified',
        conversation_id: c.keys.conversationID,
        sent: text,
        replies,
        humanAgent: humanAgentIn(c.events),
        ...(ended(c.events) ? { ended: true } : {}),
        ...(verified
          ? {}
          : { warning: 'HelloFresh answered, but its transcript does not show the message. Check with hf_support_read before sending it again.' }),
      });
    },
  });

  // ---- hf_support_read ----

  server.registerTool(
    'hf_support_read',
    {
      description: describe(
        'Read a HelloFresh support chat opened with hf_support_start: each event labelled from user / bot (FreshBot, ' +
          'the AI) / human_agent (a person, with their display name), plus agent hand-over, queue and end events. ' +
          '`since` (an ISO time or event id) returns only what came after it. `wait_seconds` long-polls for new ' +
          'messages — that only helps once a person has taken over; FreshBot answers inside hf_support_send.',
      ),
      annotations: toolAnnotations({ title: 'HelloFresh: read a support chat', readOnly: true, idempotent: true, openWorld: true }),
      _meta: foodMeta('lookup', { aliases: ['hellofresh support replies', 'did hellofresh reply'] }),
      inputSchema: z.object({
        conversation_id: conversationParam,
        since: z.string().min(1).max(100).optional().describe('Only events after this ISO timestamp or event id.'),
        wait_seconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).default(0).describe('Wait up to this long for new messages from a person.'),
      }),
    },
    async ({ conversation_id, since, wait_seconds }) => {
      const c = conversationOf(conversation_id);
      let polled: string | undefined;
      if (wait_seconds > 0) {
        const body = { ...livePollBody({ conversation: c.keys, memory: await memoryOf(c.customerId), windowId: c.windowId, timeZone }), ...(c.stateCursor ? { stateCursor: c.stateCursor } : {}) };
        const got = await support.chat.poll(body, c.windowToken, wait_seconds * 1000);
        polled = got.status;
        if (got.status === 'events') {
          c.events = got.isDelta ? [...c.events, ...got.events] : got.events;
          if (got.stateCursor) c.stateCursor = got.stateCursor;
        }
      }
      let events = c.events;
      if (since) {
        const byId = events.findIndex((e) => e.id === since);
        events = byId >= 0 ? events.slice(byId + 1) : events.filter((e) => (e.at ?? '') > since);
      }
      return fenced({
        conversation_id,
        week: c.week,
        events,
        humanAgent: humanAgentIn(c.events),
        ...(ended(c.events) ? { ended: true } : {}),
        ...(polled ? { polled } : {}),
      });
    },
  );
}
