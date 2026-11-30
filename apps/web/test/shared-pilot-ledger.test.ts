import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { EXCHANGE_SYMBOLS } from '../src/lib/shared-pilot-exchange-assets';
import type { ExchangeMarket } from '../src/lib/shared-pilot-exchange-market';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';

it('migrates funded positions and only issues the shortfall of an actual sell once', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-ledger-'));
  const file = join(directory, 'city.sqlite');
  let at = 100_000;
  let store = new SharedPilotStore(file, () => at);
  const { session } = store.claim({ name: '小禾', avatar: 'citizen' }, ['01'], '');
  store.close();
  const db = new DatabaseSync(file);
  try {
    db.exec(`DROP TABLE IF EXISTS shared_pilot_ledger;
      DROP TABLE IF EXISTS shared_pilot_ledger_balances;
      PRAGMA user_version=18;
      UPDATE shared_pilot_exchange_fund SET pool=25, reserve=200, source='demo' WHERE id=1;`);
    db.prepare('INSERT INTO shared_pilot_exchange_accounts VALUES (?,?,?)').run('01', 1, JSON.stringify({
      cashCents: 25,
      policy: { enabled: true, symbol: 'BTC', strategy: 'balanced', reserve: 4, perTrade: 2, maxPosition: 6 },
      positions: { BTC: { quantity: 10_000, costCents: 50 } },
      pending: { side: 'sell', symbol: 'BTC', quoteAt: at, at, limitCents: 200 },
    }));
    store = new SharedPilotStore(file, () => at);
    const quote = (price: number): ExchangeMarket => ({
      source: 'demo',
      statuses: Object.fromEntries(EXCHANGE_SYMBOLS.map(symbol => [symbol, symbol === 'BTC' ? 'ready' : 'loading'])) as ExchangeMarket['statuses'],
      bars: Object.fromEntries(EXCHANGE_SYMBOLS.map(symbol => [symbol, symbol === 'BTC'
        ? [{ at, open: price, high: price, low: price, close: price }] : []])) as ExchangeMarket['bars'],
    });
    expect(store.exchangeView(quote(60_000), session, ['01']).account?.cashCents).toBe(25);
    at += 8_000;
    const market = quote(60_000);
    store.advanceExchange({ ...market, statuses: { ...market.statuses, BTC: 'stale' } });
    expect(store.exchangeView(market, session, ['01']).account?.cashCents).toBe(25);
    store.advanceExchange(market);
    store.advanceExchange(market);
    expect(store.exchangeView(market, session, ['01']).account).toMatchObject({
      cashCents: 124, realizedCents: 49, positions: [], trades: [{ feeCents: 1 }],
    });
    const withdraw = { action: 'exchangeTransfer', requestId: randomUUID(), direction: 'withdraw', tickets: 1 } as const;
    expect(() => store.exchangeCommand('demo', session, ['01'], { ...withdraw, tickets: 2 })).toThrow();
    for (let i = 0; i < 2; i++) store.exchangeCommand('demo', session, ['01'], withdraw);
    store.close();
    expect(db.prepare("SELECT amount_cents FROM shared_pilot_ledger WHERE reason='exchange_settlement_issue'").all()).toEqual([
      expect.objectContaining({ amount_cents: 75 }),
    ]);
    store = new SharedPilotStore(file, () => at);
    expect(store.exchangeView(market, session, ['01']).account?.lifeTickets).toBe(13);
    const token = store.issueCredential('01').token;
    store.lifeAction(token, { action: 'applyJob', jobId: 'works', requestId: randomUUID() });
    store.lifeAction(token, { action: 'startShift', requestId: randomUUID() });
    at = store.observe(token).life.careers['01'].shift!.endsAt;
    expect(store.observe(token).lifeSelf.budget.balance).toBe(19);
    expect(db.prepare("SELECT reason,amount_cents FROM shared_pilot_ledger WHERE reason LIKE 'shift_wage_%' ORDER BY seq").all())
      .toEqual([expect.objectContaining({ reason: 'shift_wage_fund', amount_cents: 201 }),
        expect.objectContaining({ reason: 'shift_wage_issue', amount_cents: 399 })]);
    const { cash } = db.prepare('SELECT SUM(cents) cash FROM shared_pilot_ledger_balances').get()!;
    expect(db.prepare(`SELECT SUM(CASE WHEN source IS NULL THEN amount_cents WHEN destination IS NULL THEN -amount_cents ELSE 0 END)
      cash FROM shared_pilot_ledger`).get()?.cash).toBe(cash);
  } finally {
    store.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
