// HelloFresh customer-support chat ("FreshBot") — docs/HELLOFRESH-API.md
// "Support chat (Sierra)".
//
// The chat on www.hellofresh.com/contact-us is NOT a /gw endpoint: it is a
// Sierra AI agent (eu.sierra.chat) that a person can take over. Three calls:
//
//   1. POST {SIERRA_API}/graphql  embedChatRefreshWindowTokenQuery → a window
//      token for a client-chosen window id (no HelloFresh credential needed);
//   2. POST {SIERRA_API}/chat     one client event (`start` opens a
//      conversation, `message` sends text) → a stream of
//      `BOT_CHAT_EVENT_BEGIN{json}BOT_CHAT_EVENT_END` frames: the conversation
//      id and its encryption key (on start), streamed reply text, and `state`
//      snapshots of the whole transcript;
//   3. POST {SIERRA_API}/chat/live/poll — a long-poll the site runs only while
//      a human agent is involved; with none it answers 204 after ~48 s.
//
// The request carries `memory.secrets.CUSTOMER_JWT` = the HelloFresh access
// token (exactly as the site sends it — that is how FreshBot reads the
// account). It is never logged, returned or put in an error.
//
// Everything here is pure or takes an injected fetch: the tools own the
// conversation store and the token.

import { McpToolError, messageOf, truncateErrorMessage } from '@chrischall/mcp-utils';

export const SIERRA_API = 'https://eu.sierra.chat/-/api';
/** HelloFresh US's public chat-agent key (it is in the widget's script URL on every page). */
export const SIERRA_AGENT_KEY = 'rEVzK9YBnPzNiWEBnPzNic4p0Ya-JWIRjGNmiP8amMI';
export const SUPPORT_SERVICE = 'HelloFresh support chat';
/** The entry reason the site sends from its "Chat now" button (the one value observed). */
export const ENTRY_REASON = 'unknown-from_chat_now_button';
export const CHAT_LOCALE = 'en-US';
export const DEFAULT_TIME_ZONE = 'America/New_York';
/** Bound on a start / message turn (the reply streams in the same response). */
export const TURN_TIMEOUT_MS = 90_000;

const WINDOW_TOKEN_QUERY =
  'query embedChatRefreshWindowTokenQuery($token:String!$userIdentityToken:String$windowId:String){embedBotByToken(token:$token fullscreen:false userIdentityToken:$userIdentityToken windowId:$windowId){__typename ...on EmbedBot{windowToken}...on Node{__isNode:__typename id}}}';

export interface ChatMemory {
  variables: { MARKET_CODE: 'US'; MARKET_LOCALE: string; CUSTOMER_ID: string; ENTRY_REASON: string };
  secrets: { CUSTOMER_JWT: string };
}

export interface ConversationKeys {
  conversationID: string;
  encryptionKey: string;
}

export type ChatClientEvent = { type: 'start' } | { type: 'message'; text: string };

export type Speaker = 'user' | 'bot' | 'human_agent';

export interface ChatEvent {
  /** `message`, or the event's kind: agentTransfer, agentJoined, agentLeft, queueInfo, endConversation, … */
  kind: string;
  from?: Speaker;
  /** A human agent's display name, when the event carries one. */
  name?: string;
  text?: string;
  at?: string;
  id?: string;
  links?: Array<{ label?: string; url: string }>;
  detail?: unknown;
}

export interface ChatTurn {
  conversationID?: string;
  encryptionKey?: string;
  /** The transcript as of the LAST state frame, or undefined when the stream carried none. */
  events?: ChatEvent[];
}

export type PollResult = { status: 'nothing_new' } | { status: 'events'; events: ChatEvent[]; isDelta: boolean; stateCursor?: string };

// ---- the stream -----------------------------------------------------------------

/** Every frame of a chat answer, in order. A frame that is not JSON is skipped. */
export function parseChatStream(text: string): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  for (const m of text.matchAll(/BOT_CHAT_EVENT_BEGIN([\s\S]*?)BOT_CHAT_EVENT_END/g)) {
    try {
      const value: unknown = JSON.parse(m[1]);
      if (value && typeof value === 'object' && !Array.isArray(value)) frames.push(value as Record<string, unknown>);
    } catch {
      // A malformed frame is skipped: the state snapshots repeat the transcript.
    }
  }
  return frames;
}

const META_KEYS = new Set(['timestamp', 'idempotencyKey', 'tags', 'encryptedFullRedactionMode', 'eventId', 'agentInvocationId']);
const SPEAKER: Record<string, Speaker> = { USER: 'user', AGENT: 'bot', HUMAN_AGENT: 'human_agent' };
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function linksOf(attachments: unknown): ChatEvent['links'] {
  if (!Array.isArray(attachments)) return undefined;
  const links = attachments.flatMap((a) => {
    const data = (a as { data?: { label?: unknown; path?: unknown } } | null)?.data;
    const url = str(data?.path);
    return url && /^https:\/\//.test(url) ? [{ ...(str(data?.label) ? { label: str(data?.label) } : {}), url }] : [];
  });
  return links.length > 0 ? links : undefined;
}

const UI_ONLY_KINDS = new Set(['humanAgentTyping', 'fileUploadConfig']);

/** The state snapshot's events, projected: who said what and when. Unknown shapes are skipped, never guessed at. */
export function projectEvents(raw: unknown[]): ChatEvent[] {
  const out: ChatEvent[] = [];
  for (const e of raw) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
    const ev = e as Record<string, unknown>;
    const kind = Object.keys(ev).find((k) => !META_KEYS.has(k));
    if (!kind) continue;
    const base = { ...(str(ev.timestamp) ? { at: str(ev.timestamp) } : {}), ...(str(ev.eventId) ? { id: str(ev.eventId) } : {}) };
    if (kind === 'message') {
      const m = ev.message as Record<string, unknown> | undefined;
      const text = str(m?.text);
      if (!m || !text || m.isProgressIndicator === true) continue;
      const from = SPEAKER[String(m.author)];
      const links = linksOf(m.attachments);
      out.push({
        kind,
        ...(from ? { from } : {}),
        ...(from === 'human_agent' && str(m.displayName) ? { name: str(m.displayName) } : {}),
        text,
        ...base,
        ...(links ? { links } : {}),
      });
      continue;
    }
    if (kind === 'humanAgentParticipation') {
      const type = (ev.humanAgentParticipation as { type?: unknown } | undefined)?.type;
      out.push({ kind: type === 'JOIN' ? 'agentJoined' : type === 'LEAVE' ? 'agentLeft' : kind, ...base });
      continue;
    }
    // Transient UI state, not part of the record: typing indicators, and the widget's upload
    // settings (`fileUploadConfig`, streamed after a user message — seen live 2026-12-02).
    if (UI_ONLY_KINDS.has(kind)) continue;
    const detail = kind === 'queueInfo' ? ev.queueInfo : undefined;
    out.push({ kind, ...base, ...(detail !== undefined ? { detail } : {}) });
  }
  return out;
}

const stateEvents = (frame: Record<string, unknown>): unknown[] | undefined => {
  const events = (frame.state as { events?: unknown } | undefined)?.events;
  return Array.isArray(events) ? events : undefined;
};

/** The conversation id + key (sent on start) and the transcript of the last state frame. */
export function readTurn(frames: Record<string, unknown>[]): ChatTurn {
  const turn: ChatTurn = {};
  for (const f of frames) {
    if (typeof f.conversationID === 'string') turn.conversationID = f.conversationID;
    if (typeof f.encryptionKey === 'string') turn.encryptionKey = f.encryptionKey;
    if (f.type === 'state') {
      const events = stateEvents(f);
      if (events) turn.events = projectEvents(events);
    }
  }
  return turn;
}

// ---- request bodies (the site's own shapes) -------------------------------------------

export function chatRequestBody(r: {
  event: ChatClientEvent;
  conversation?: ConversationKeys;
  memory: ChatMemory;
  windowId: string;
  idempotencyKey: string;
  timeZone?: string;
}): Record<string, unknown> {
  const clientEvent =
    r.event.type === 'start'
      ? { type: 'start', idempotencyKey: r.idempotencyKey }
      : { type: 'message', message: { content: r.event.text }, idempotencyKey: r.idempotencyKey, idempotencyReplayResponse: true };
  return {
    token: SIERRA_AGENT_KEY,
    releaseHash: 'production',
    ...(r.conversation ? { conversationID: r.conversation.conversationID, encryptionKey: r.conversation.encryptionKey } : {}),
    clientEvent,
    userMessageText: r.event.type === 'message' ? r.event.text : '',
    memory: r.memory,
    locale: CHAT_LOCALE,
    timeZone: r.timeZone ?? DEFAULT_TIME_ZONE,
    userMessageIndex: 0,
    windowId: r.windowId,
  };
}

export function livePollBody(r: { conversation: ConversationKeys; memory: ChatMemory; windowId: string; timeZone?: string }): Record<string, unknown> {
  return {
    token: SIERRA_AGENT_KEY,
    releaseHash: 'production',
    conversationID: r.conversation.conversationID,
    encryptionKey: r.conversation.encryptionKey,
    memory: r.memory,
    locale: CHAT_LOCALE,
    timeZone: r.timeZone ?? DEFAULT_TIME_ZONE,
    windowId: r.windowId,
  };
}

// ---- the transport ------------------------------------------------------------------

export interface SierraChatOptions {
  fetchImpl: typeof fetch;
  /** Scrub secrets out of upstream text before it reaches an error message. */
  redact?: (text: string) => string;
  timeoutMs?: number;
}

export class SierraChat {
  private readonly fetchImpl: typeof fetch;
  private readonly redact: (text: string) => string;
  private readonly timeoutMs: number;

  constructor(opts: SierraChatOptions) {
    this.fetchImpl = opts.fetchImpl;
    this.redact = opts.redact ?? ((t) => t);
    this.timeoutMs = opts.timeoutMs ?? TURN_TIMEOUT_MS;
  }

  /** A window token for `windowId` (the `x-window-token` every chat call carries). */
  async windowToken(windowId: string): Promise<string> {
    const res = await this.post('/graphql', 'application/json', {
      query: WINDOW_TOKEN_QUERY,
      variables: { token: SIERRA_AGENT_KEY, userIdentityToken: null, windowId },
    });
    const text = await res.text();
    let token: unknown;
    try {
      token = (JSON.parse(text) as { data?: { embedBotByToken?: { windowToken?: unknown } } }).data?.embedBotByToken?.windowToken;
    } catch {
      // handled below
    }
    if (typeof token !== 'string' || token === '') {
      throw new McpToolError(`${SUPPORT_SERVICE} did not issue a window token (HTTP ${res.status}).`, { kind: 'http', status: res.status });
    }
    return token;
  }

  /** One client event; the reply streams back in the same response. */
  async turn(body: Record<string, unknown>, windowToken: string): Promise<ChatTurn> {
    const res = await this.post('/chat', 'text/plain', body, { 'x-window-token': windowToken });
    const text = await res.text();
    const frames = parseChatStream(text);
    if (frames.length === 0) {
      throw new McpToolError(`${SUPPORT_SERVICE} answered HTTP ${res.status} with no chat events.`, { kind: 'http', status: res.status });
    }
    return readTurn(frames);
  }

  /** Wait up to `waitMs` for new live-agent events. Running out of time is "nothing new". */
  async poll(body: Record<string, unknown>, windowToken: string, waitMs: number): Promise<PollResult> {
    let res: Response;
    try {
      res = await this.post('/chat/live/poll', 'text/plain', body, { 'x-window-token': windowToken }, waitMs, true);
    } catch (err) {
      if (err instanceof WaitElapsed) return { status: 'nothing_new' };
      throw err;
    }
    if (res.status === 204) return { status: 'nothing_new' };
    let parsed: { streamEvent?: { type?: unknown; isDelta?: unknown; stateCursor?: unknown; state?: { events?: unknown } } };
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      throw new McpToolError(`${SUPPORT_SERVICE}'s live poll answered something that is not JSON.`, { kind: 'http', status: res.status });
    }
    const se = parsed.streamEvent;
    const events = Array.isArray(se?.state?.events) ? projectEvents(se.state.events) : [];
    return {
      status: 'events',
      events,
      isDelta: se?.isDelta === true,
      ...(typeof se?.stateCursor === 'string' ? { stateCursor: se.stateCursor } : {}),
    };
  }

  private async post(
    path: string,
    contentType: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
    timeoutMs = this.timeoutMs,
    waitIsNormal = false,
  ): Promise<Response> {
    const signal = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${SIERRA_API}${path}`, {
        method: 'POST',
        headers: { 'content-type': contentType, accept: '*/*', ...extraHeaders },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal.aborted && waitIsNormal) throw new WaitElapsed();
      if (signal.aborted) {
        throw new McpToolError(`${SUPPORT_SERVICE} did not answer in time (${timeoutMs} ms).`, { kind: 'timeout', cause: err });
      }
      throw new McpToolError(`Could not reach ${SUPPORT_SERVICE}: ${truncateErrorMessage(this.redact(messageOf(err)), 200)}`, {
        kind: 'transport',
        cause: err,
      });
    }
    if (!res.ok && res.status !== 204) {
      const text = await res.text();
      throw new McpToolError(`${SUPPORT_SERVICE} answered HTTP ${res.status} on ${path}: ${truncateErrorMessage(this.redact(text), 200)}`, {
        kind: res.status === 401 || res.status === 403 ? 'credential_rejected' : 'http',
        status: res.status,
      });
    }
    return res;
  }
}

/** The long-poll's own wait ran out (internal: answered as "nothing new"). */
class WaitElapsed extends Error {}
