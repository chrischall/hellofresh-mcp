import { describe, expect, it } from 'vitest';
import { HelloFreshClient, type ClientSession } from '../src/client.js';
import { deliveredAt, projectTracking, trackingPublicId } from '../src/normalize.js';
import type { RawTracking, RawTrackingStatus } from '../src/types.js';

// Synthetic values only (no live tracking code, box id or public id).
const PUBLIC_ID = '00000000-0000-4000-8000-000000000001';
const status = (o: RawTrackingStatus) => ({
  source: '',
  created_at: '2026-11-30T19:07:31Z',
  updated_at: null,
  est_delivery_time: null,
  sent: true,
  sent_at: '2026-11-30T19:07:32Z',
  processed_at: null,
  tracking_id: '',
  ...o,
});
const DELAYED = status({
  status: 'delayed',
  status_detail: 'shortage',
  internal_status: 'exception',
  internal_status_detail: 'missing',
  datetime: '2026-11-30T19:00:00Z',
  origin: 'us-dis',
  message: '(box trace scans) box is still in shipped status for more than 6 hours on delivery_date',
});
const LABEL = status({
  status: 'pre_transit',
  status_detail: 'label_created',
  internal_status: 'pre_transit',
  internal_status_detail: 'label_created',
  datetime: '2026-11-27T16:37:06Z',
  origin: 'tracking-create-endpoint',
  message: 'package created',
});

const RAW: RawTracking = {
  boxes: [
    {
      external_id: 'H0000000000',
      tracking_id: '',
      country: 'us',
      carrier: 'VEHO',
      delivery_date: '2026-11-30T12:00:00Z',
      packing_date: null,
      tracking_code: 'HF00000000000000',
      weight: 19,
      lane: 'TI_SYNTH',
      signed_by: 'A Person',
      public_url: 'https://track.example/#/trackingId/HF00000000000000',
      carrier_tracking_url: 'https://track.example/#/trackingId/HF00000000000000',
      hf_tracking_url: `https://www.hellofresh.com/delivery-tracking/${PUBLIC_ID}`,
      proof_of_delivery_photo_urls: null,
      internal_status: 'exception',
      internal_status_detail: 'missing',
      last_status: DELAYED,
      statuses: [DELAYED, LABEL],
    },
  ],
};

describe('trackingPublicId', () => {
  it('reads the public id off the delivery’s HelloFresh tracking link', () => {
    expect(trackingPublicId({ tracking_link: `https://www.hellofresh.com/delivery-tracking/${PUBLIC_ID}` })).toBe(PUBLIC_ID);
  });
  it('answers undefined for no link, another host or no id', () => {
    expect(trackingPublicId(undefined)).toBeUndefined();
    expect(trackingPublicId({ tracking_link: '' })).toBeUndefined();
    expect(trackingPublicId({ tracking_link: `https://evil.example/delivery-tracking/${PUBLIC_ID}` })).toBeUndefined();
    expect(trackingPublicId({ tracking_link: 'https://www.hellofresh.com/delivery-tracking/' })).toBeUndefined();
  });
});

describe('projectTracking', () => {
  it('keeps carrier, code, live status and history — never the signer, box id or lane', () => {
    const t = projectTracking(RAW);
    expect(t).toEqual({
      boxes: [
        {
          carrier: 'VEHO',
          trackingCode: 'HF00000000000000',
          status: 'delayed',
          statusDetail: 'shortage',
          internalStatus: 'exception',
          internalStatusDetail: 'missing',
          statusMessage: '(box trace scans) box is still in shipped status for more than 6 hours on delivery_date',
          statusAt: '2026-11-30T19:00:00Z',
          carrierTrackingUrl: 'https://track.example/#/trackingId/HF00000000000000',
          trackingUrl: `https://www.hellofresh.com/delivery-tracking/${PUBLIC_ID}`,
          deliveryDate: '2026-11-30T12:00:00Z',
          delivered: false,
          history: [
            { status: 'delayed', statusDetail: 'shortage', at: '2026-11-30T19:00:00Z', message: DELAYED.message },
            { status: 'pre_transit', statusDetail: 'label_created', at: '2026-11-27T16:37:06Z', message: 'package created' },
          ],
        },
      ],
    });
    const json = JSON.stringify(t);
    expect(json).not.toContain('A Person');
    expect(json).not.toContain('H0000000000');
    expect(json).not.toContain('TI_SYNTH');
  });

  it('marks a delivered box and counts proof-of-delivery photos without returning them', () => {
    const delivered = projectTracking({
      boxes: [{ carrier: 'VEHO', last_status: status({ status: 'delivered', datetime: 't' }), proof_of_delivery_photo_urls: ['https://p/1', 'https://p/2'] }],
    });
    expect(delivered.boxes[0]).toMatchObject({ status: 'delivered', delivered: true, proofOfDeliveryPhotos: 2 });
    expect(JSON.stringify(delivered)).not.toContain('https://p/1');
  });

  it('surfaces a carrier scan newer than last_status (which HelloFresh does not update for it)', () => {
    const scan = status({ status: 'package.droppedOffAtVeho', datetime: '2026-12-01T05:13:17Z', message: '' });
    const box = projectTracking({ boxes: [{ ...RAW.boxes![0], statuses: [scan, DELAYED, LABEL] }] }).boxes[0];
    expect(box).toMatchObject({ status: 'delayed', statusAt: '2026-11-30T19:00:00Z', delivered: false });
    expect(box.latestEvent).toEqual({ status: 'package.droppedOffAtVeho', at: '2026-12-01T05:13:17Z' });
    expect(box.history[0]).toEqual({ status: 'package.droppedOffAtVeho', at: '2026-12-01T05:13:17Z' });
  });

  it('marks delivered from a newer delivered event, and adds no latestEvent when last_status is newest', () => {
    const done = status({ status: 'delivered', datetime: '2026-12-01T20:00:00Z' });
    const box = projectTracking({ boxes: [{ last_status: DELAYED, statuses: [DELAYED, done, LABEL] }] }).boxes[0];
    expect(box).toMatchObject({ delivered: true, latestEvent: { status: 'delivered', at: '2026-12-01T20:00:00Z' } });
    expect(projectTracking(RAW).boxes[0].latestEvent).toBeUndefined();
  });

  it('a carrier `package.delivered` (or internal status delivered) marks the box delivered', () => {
    const done = status({ status: 'package.delivered', datetime: '2026-12-02T00:15:18Z', message: '' });
    const live = projectTracking({
      boxes: [{ internal_status: 'delivered', internal_status_detail: 'delivered', last_status: done, statuses: [done, DELAYED] }],
    }).boxes[0];
    expect(live).toMatchObject({ status: 'package.delivered', delivered: true });
    expect(projectTracking({ boxes: [{ last_status: DELAYED, statuses: [done, DELAYED] }] }).boxes[0].delivered).toBe(true);
    expect(projectTracking({ boxes: [{ internal_status: 'delivered', last_status: DELAYED }] }).boxes[0].delivered).toBe(true);
  });

  it('with no last_status, picks the newest dated event whatever the order', () => {
    const box = projectTracking({ boxes: [{ statuses: [LABEL, DELAYED, { status: 'undated' }] }] }).boxes[0];
    expect(box.latestEvent).toMatchObject({ status: 'delayed', at: '2026-11-30T19:00:00Z' });
  });

  it('tolerates an empty or odd answer', () => {
    expect(projectTracking({})).toEqual({ boxes: [] });
    expect(projectTracking({ boxes: [null as never, {}] })).toEqual({ boxes: [{ delivered: false, history: [] }] });
  });
});

describe('deliveredAt', () => {
  it('is the newest delivered event, else the status time when only the box says delivered; undefined until delivered', () => {
    const done = status({ status: 'package.delivered', datetime: '2026-12-02T00:15:18Z' });
    expect(deliveredAt(projectTracking({ boxes: [{ last_status: done, statuses: [done, DELAYED] }] }).boxes[0])).toBe('2026-12-02T00:15:18Z');
    expect(deliveredAt(projectTracking({ boxes: [{ internal_status: 'delivered', last_status: DELAYED }] }).boxes[0])).toBe('2026-11-30T19:00:00Z');
    expect(deliveredAt(projectTracking(RAW).boxes[0])).toBeUndefined();
  });
});

describe('HelloFreshClient.getTracking', () => {
  it('GETs /scm/tracking-ids/track/public-id/{id} with country + locale', async () => {
    const seen: string[] = [];
    const session: ClientSession = { withAuth: (call) => call('synthetic-token'), redact: (t) => t };
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return Response.json(RAW);
    }) as unknown as typeof fetch;
    const raw = await new HelloFreshClient({ session, fetchImpl }).getTracking(PUBLIC_ID);
    expect(raw.boxes?.[0]?.carrier).toBe('VEHO');
    expect(seen).toEqual([`https://www.hellofresh.com/gw/scm/tracking-ids/track/public-id/${PUBLIC_ID}?country=US&locale=en-US`]);
  });
});
