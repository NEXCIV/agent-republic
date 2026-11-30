import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET, POST } from '../src/app/api/nexciv-preview/shared/route';
import type { SharedPilotRuntime } from '../src/lib/shared-pilot-runtime';
import { SharedExchangeFeed } from '../src/lib/shared-pilot-exchange-market';

const origin = 'http://127.0.0.1:3142';
const endpoint = origin + '/api/nexciv-preview/shared';
const engine = globalThis as typeof globalThis & { nexcivSharedPilot?: { runtime: SharedPilotRuntime } };

it('keeps the last closed quote and visibly expires it during a feed outage', async () => {
  const at = 1_800_000_000_000;
  const market = new SharedExchangeFeed('binance', async () => new Response(JSON.stringify([
    [at - 60_000, '40', '45', '40', '44', '12', at - 1],
    [at, '44', '50', '42', '49', '12', at + 59_999],
  ])));
  expect(market.view(at).status).toBe('loading');
  market.refresh(at);
  await vi.waitFor(() => expect(market.view(at).status).toBe('ready'));
  expect(market.view(at).bars.BTC.map(bar => bar.close)).toEqual([44]);
  expect(market.view(at + 90_000)).toMatchObject({ status: 'stale', bars: { BTC: [{ close: 44 }] } });
});

it.skipIf(!process.getBuiltinModule?.('node:sqlite'))('keeps an autonomous simulated exchange and its recaps private and durable', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexciv-exchange-'));
  let now = 1_800_000_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const restart = () => { engine.nexcivSharedPilot?.runtime.close(); delete engine.nexcivSharedPilot; };
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('NEXCIV_SHARED_PILOT_DB', join(folder, 'demo.sqlite'));
  vi.stubEnv('NEXCIV_EXCHANGE_FEED', '');
  for (const name of ['NEXCIV_SHARED_AGENT_KEY', 'NEXCIV_SHARED_AGENT_01_KEY', 'NEXCIV_SHARED_AGENT_02_KEY']) vi.stubEnv(name, '');
  const read = async (cookie = '') => (await GET(new NextRequest(endpoint + '?exchange=1', { headers: { host: '127.0.0.1:3142', cookie } }))).json();
  const send = (body: object, cookie = '', from = origin) => POST(new NextRequest(endpoint + '?profile=1', {
    method: 'POST', headers: { host: '127.0.0.1:3142', cookie, origin: from, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  const claim = async (name: string) => {
    const reply = await send({ action: 'claim', name, avatar: 'citizen' });
    expect(reply.status).toBe(201);
    return reply.headers.get('set-cookie')!.split(';')[0]!;
  };
  try {
    const starter = await read();
    expect(starter.account).toBeNull();
    expect(starter.market.source).toBe('demo');
    expect(Object.keys(starter.market.bars)).toEqual(['BTC', 'ETH']);
    const alice = await claim('林川');
    const bob = await claim('阿穗');
    const transfer = { action: 'exchangeTransfer', requestId: randomUUID(), direction: 'deposit', tickets: 6 };
    expect((await send(transfer)).status).toBe(401);
    expect((await send(transfer, alice, 'https://example.org')).status).toBe(403);
    expect((await send({ ...transfer, residentId: '02' }, alice)).status).toBe(400);
    expect((await send({ ...transfer, tickets: 13 }, alice)).status).toBe(409);
    expect((await send(transfer, alice)).status).toBe(200);
    expect((await send(transfer, alice)).status).toBe(200);
    expect((await send({ ...transfer, tickets: 5 }, alice)).status).toBe(409);
    expect((await read(alice)).account).toMatchObject({ cashCents: 600, lifeTickets: 6 });
    const policy = { action: 'exchangePolicy', requestId: randomUUID(), enabled: true, strategy: 'balanced', symbol: 'BTC', reserve: 4, perTrade: 3, maxPosition: 6 };
    expect((await send(policy, alice)).status).toBe(200);
    for (let step = 0; step < 75; step++) {
      now += 8_000;
      engine.nexcivSharedPilot?.runtime.tick();
      const view = await read(alice);
      if (view.account.trades.some(trade => trade.side === 'sell')) break;
    }
    const active = await read(alice);
    const buy = active.account.trades.find(trade => trade.side === 'buy');
    const sale = active.account.trades.find(trade => trade.side === 'sell');
    expect(buy).toBeDefined();
    expect(sale).toBeDefined();
    expect(buy.fillAt).toBeGreaterThan(buy.observedAt);
    expect(buy.reason).toBeTruthy();
    expect(buy.feeCents).toBe(Math.round(buy.grossCents / 100));
    expect(typeof sale.pnlCents).toBe('number');
    expect(active.fund.feesCents).toBeGreaterThanOrEqual(buy.feeCents + sale.feeCents);
    expect((await read(bob)).account.trades).toEqual([]);
    expect((await read()).account).toBeNull();
    expect((await send({ ...policy, enabled: false, requestId: randomUUID() }, alice)).status).toBe(200);
    const payroll = (await read()).fund;
    expect((await send({ action: 'applyJob', jobId: 'cafe', requestId: randomUUID() }, alice)).status).toBe(200);
    expect((await send({ action: 'startShift', requestId: randomUUID() }, alice)).status).toBe(200);
    now += 180_000;
    engine.nexcivSharedPilot?.runtime.tick();
    const paid = await read(alice);
    expect(paid.fund.wagesCents).toBe(payroll.wagesCents + 600);
    expect(paid.fund.balanceCents).toBe(payroll.balanceCents - 600);
    expect(paid.account.lifeTickets).toBe(12);
    const before = (await read(alice)).account.trades;
    restart();
    now += 40_000;
    engine.nexcivSharedPilot?.runtime.tick();
    const after = (await read(alice)).account;
    expect(after.trades).toEqual(before);
    expect(after.policy.enabled).toBe(false);
  } finally { restart(); clock.mockRestore(); vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); }
});
