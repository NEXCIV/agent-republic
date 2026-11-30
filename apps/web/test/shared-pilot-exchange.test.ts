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

it('keeps provider failures separate and only uses closed quotes with stock trades', async () => {
  const at = 1_800_000_000_000;
  let outage = false;
  const market = new SharedExchangeFeed('binance', async input => {
    const url = new URL(String(input));
    if (outage) return new Response(null, { status: 503 });
    if (url.hostname === 'api.kraken.com') {
      const pair = url.searchParams.get('pair')!;
      if (pair !== 'NVDAxUSD') return Response.json({ error: ['Unknown asset pair'] });
      return Response.json({ error: [], result: { [pair]: [
        [at / 1000 - 120, '120', '124', '119', '123', '122', '12', 2],
        [at / 1000 - 60, '123', '123', '123', '123', '0', '0', 0],
        [at / 1000, '123', '150', '122', '149', '128', '14', 3],
      ], last: at / 1000 } });
    }
    return Response.json([
      [at - 60_000, '40', '45', '40', '44', '12', at - 1],
      [at, '44', '50', '42', '49', '12', at + 59_999],
    ]);
  });
  expect(market.view(at).statuses.BTC).toBe('loading');
  market.refresh(at);
  await vi.waitFor(() => expect(market.view(at).statuses).toMatchObject({ BTC: 'ready', SOL: 'ready', NVDAX: 'ready', AAPLX: 'loading' }));
  expect(market.view(at).bars.BTC.map(bar => bar.close)).toEqual([44]);
  expect(market.view(at).bars.NVDAX).toEqual([{ at: at - 60_001, open: 120, high: 124, low: 119, close: 123 }]);
  outage = true;
  market.refresh(at + 90_000);
  expect(market.view(at + 90_000)).toMatchObject({ statuses: { BTC: 'stale', NVDAX: 'stale' }, bars: { BTC: [{ close: 44 }] } });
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
    expect(Object.keys(starter.market.bars)).toEqual(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'LINK', 'AAPLX', 'NVDAX', 'TSLAX', 'SPYX', 'QQQX']);
    const alice = await claim('林川');
    const bob = await claim('阿穗');
    expect((await send({ action: 'readCouncilNotice', requestId: randomUUID() }, alice)).status).toBe(400);
    const transfer = { action: 'exchangeTransfer', requestId: randomUUID(), direction: 'deposit', tickets: 6 };
    expect((await send(transfer)).status).toBe(401);
    expect((await send(transfer, alice, 'https://example.org')).status).toBe(403);
    expect((await send({ ...transfer, residentId: '02' }, alice)).status).toBe(400);
    expect((await send({ ...transfer, tickets: 13 }, alice)).status).toBe(409);
    const receipt = await send(transfer, alice);
    expect(receipt.status).toBe(200);
    await expect(receipt.json()).resolves.toMatchObject({ accepted: true, account: { cashCents: 600, lifeTickets: 6 } });
    const retry = await send(transfer, alice);
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({ accepted: true, account: { cashCents: 600, lifeTickets: 6 } });
    expect((await send({ ...transfer, tickets: 5 }, alice)).status).toBe(409);
    expect((await read(alice)).account).toMatchObject({ cashCents: 600, lifeTickets: 6 });
    const policy = { action: 'exchangePolicy', requestId: randomUUID(), enabled: true, strategy: 'balanced', symbol: 'BTC', reserve: 4, perTrade: 3, maxPosition: 6 };
    expect((await send({ ...policy, symbol: 'UNKNOWN' }, alice)).status).toBe(400);
    const saved = await send(policy, alice);
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toMatchObject({ account: { policy: { enabled: true, symbol: 'BTC' }, pending: false } });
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
    expect((await send({ ...policy, symbol: 'NVDAX' }, bob)).status).toBe(200);
    expect((await send({ ...transfer, requestId: randomUUID() }, bob)).status).toBe(200);
    for (let step = 0; step < 75; step++) {
      now += 8_000;
      engine.nexcivSharedPilot?.runtime.tick();
      if ((await read(bob)).account.trades.length) break;
    }
    expect((await read(bob)).account.trades[0]).toMatchObject({ symbol: 'NVDAX', side: 'buy' });
    expect((await read(alice)).account.trades.every(trade => trade.symbol === 'BTC')).toBe(true);
    expect((await send({ ...policy, symbol: 'NVDAX', enabled: false, requestId: randomUUID() }, bob)).status).toBe(200);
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
