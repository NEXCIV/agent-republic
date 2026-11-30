import type { DatabaseSync } from 'node:sqlite';
import type { SharedPilotResidentId } from '@agent-republic/domain';
import { z } from 'zod';
import { EXCHANGE_ASSETS, EXCHANGE_SYMBOLS, type ExchangeSymbol } from './shared-pilot-exchange-assets';
import { unitPriceCents, type Candle, type ExchangeMarket } from './shared-pilot-exchange-market';
import { exchangeCash, EXCHANGE_POOL, residentCash, WAGE_FUND, type CityLedger } from './shared-pilot-ledger';

export const EXCHANGE_TABLES = ['shared_pilot_exchange_accounts', 'shared_pilot_exchange_log', 'shared_pilot_exchange_fund'];
export const EXCHANGE_SQL = `
  CREATE TABLE shared_pilot_exchange_accounts (
    resident_id TEXT PRIMARY KEY REFERENCES shared_pilot_residents(id), enabled INTEGER NOT NULL, state TEXT NOT NULL
  );
  CREATE TABLE shared_pilot_exchange_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, resident_id TEXT NOT NULL REFERENCES shared_pilot_residents(id),
    request_id TEXT, payload TEXT NOT NULL, UNIQUE(resident_id, request_id)
  );
  CREATE INDEX shared_pilot_exchange_recent ON shared_pilot_exchange_log(resident_id, seq DESC) WHERE request_id IS NULL;
  CREATE TABLE shared_pilot_exchange_fund (
    id INTEGER PRIMARY KEY CHECK(id=1), reserve INTEGER NOT NULL CHECK(reserve>=0), fees INTEGER NOT NULL,
    wages INTEGER NOT NULL, pool INTEGER NOT NULL CHECK(pool>=0), source TEXT
  );
  INSERT INTO shared_pilot_exchange_fund VALUES (1, 24000, 0, 0, 1000000, NULL);
`;

const tickets = z.number().int().min(1).max(1000);
const requestId = z.string().uuid();
export const exchangeActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('exchangeTransfer'), requestId, direction: z.enum(['deposit', 'withdraw']), tickets }),
  z.strictObject({ action: z.literal('exchangePolicy'), requestId, enabled: z.boolean(), symbol: z.enum(EXCHANGE_SYMBOLS),
    strategy: z.enum(['cautious', 'balanced']), reserve: z.number().int().min(0).max(1000), perTrade: tickets, maxPosition: tickets }),
]);
export type ExchangeAction = z.infer<typeof exchangeActionSchema>;
type Policy = Omit<Extract<ExchangeAction, { action: 'exchangePolicy' }>, 'action' | 'requestId'>;
type Resident = SharedPilotResidentId;
type Position = { quantity: number; costCents: number };
type Side = 'buy' | 'sell';
type Decision = { at: number; quoteAt: number; symbol: ExchangeSymbol; side: Side | 'hold'; reason: string };
type Pending = Decision & { side: Side; quotePrice: number; lifeTickets: number; cashCents: number; positionCents: number; limitCents: number };
export type ExchangeTrade = Pending & {
  id: number; observedAt: number; fillAt: number; fillQuoteAt: number; fillPrice: number;
  quantity: number; grossCents: number; feeCents: number; pnlCents?: number; context: Candle[];
};
type Account = {
  cashCents: number; policy: Policy; positions: Partial<Record<ExchangeSymbol, Position>>;
  pending?: Pending; decision?: Decision; lastQuoteAt?: number; realizedCents?: number;
};
function accountSummary(account: Account, lifeTickets: number) {
  return { lifeTickets, cashCents: account.cashCents, policy: account.policy, realizedCents: account.realizedCents ?? 0,
    decision: account.decision ?? null, pending: Boolean(account.pending) };
}

export type ExchangeReceipt = { accepted: true; account: ReturnType<typeof accountSummary> };
const QUANTITY_UNIT = 1_000_000;
const MIN_BUY_CENTS = 100;
const empty = (): Account => ({ cashCents: 0, policy: { enabled: false, symbol: 'BTC', strategy: 'balanced', reserve: 4, perTrade: 2, maxPosition: 6 }, positions: {} });
const valueOf = (quantity: number, cents: number) => Math.round(quantity * cents / QUANTITY_UNIT);
const feeOf = (gross: number) => Math.round(gross / 100);
export class ExchangeConflict extends Error {}

function positionTotal(account: Account, market: ExchangeMarket) {
  return EXCHANGE_SYMBOLS.reduce((sum, symbol) => {
    const position = account.positions[symbol];
    if (!position) return sum;
    const latest = market.bars[symbol].at(-1);
    return sum + (latest ? valueOf(position.quantity, unitPriceCents(symbol, latest.close)) : position.costCents);
  }, 0);
}

function decide(account: Account, symbol: ExchangeSymbol, bars: Candle[], lifeTickets: number, hungry: boolean, market: ExchangeMarket, at: number): Decision {
  const quote = bars.at(-1)!;
  const prior = bars.at(-3) ?? quote;
  const { ticker } = EXCHANGE_ASSETS[symbol];
  const position = account.positions[symbol];
  const value = valueOf(position?.quantity ?? 0, unitPriceCents(symbol, quote.close));
  const recovery = quote.close / prior.close - 1;
  const cautious = account.policy.strategy === 'cautious';
  const decision = (side: Decision['side'], reason: string) => ({ at, quoteAt: quote.at, symbol, side, reason });
  const lifeMinimum = Math.max(account.policy.reserve, hungry ? 4 : 0);
  const needsCash = lifeTickets < lifeMinimum;
  const lifeReason = `生活账户剩 ${lifeTickets} 券，低于 ${lifeMinimum} 券的生活费预留。`;
  if (position && needsCash) return decision('sell', lifeReason + '决定减仓，给之后转回生活费做准备。');
  if (position) {
    const gain = (value / Math.max(1, position.costCents) - 1) * 100;
    if (gain <= (cautious ? -2.5 : -4)) return decision('sell', `${ticker} 持仓市值较成本低 ${(-gain).toFixed(2)}%，达到策略的减仓条件。`);
    if (gain >= (cautious ? 2.5 : 3.5)) return decision('sell', `${ticker} 持仓市值较成本高 ${gain.toFixed(2)}%，达到策略的止盈条件。`);
  }
  if (needsCash) return decision('hold', lifeReason + '这次先观望。');
  if (account.cashCents < MIN_BUY_CENTS) return decision('hold', '交易账户可用余额不足，继续观察。');
  const remaining = account.policy.maxPosition * 100 - positionTotal(account, market);
  if (remaining <= 0) return decision('hold', '持仓已达到预算设定的上限。');
  const limit = Math.min(account.cashCents, account.policy.perTrade * 100, remaining);
  const entrySignal = (cautious ? .02 : .007) * (market.source === 'binance' ? .1 : 1);
  if (limit >= MIN_BUY_CENTS && recovery >= entrySignal) {
    return decision('buy', `${ticker} 较两根 K 线前上涨 ${(recovery * 100).toFixed(2)}%。生活费已留足，单笔最多用 ${(limit / 100).toFixed(2)} 券试仓。`);
  }
  return decision('hold', '这段价格走势尚未达到当前策略的买卖条件。');
}

/** All mutations are called from the shared city's SQLite transaction. */
export class ExchangeBook {
  constructor(private readonly db: DatabaseSync, private readonly ledger: CityLedger) {}

  private account(id: Resident): Account {
    const row = this.db.prepare('SELECT state FROM shared_pilot_exchange_accounts WHERE resident_id=?').get(id);
    return row ? JSON.parse(String(row.state)) as Account : empty();
  }

  private save(id: Resident, account: Account) {
    this.db.prepare(`INSERT INTO shared_pilot_exchange_accounts VALUES (?,?,?)
      ON CONFLICT(resident_id) DO UPDATE SET enabled=excluded.enabled,state=excluded.state`).run(id, Number(account.policy.enabled), JSON.stringify(account));
  }

  receipt(id: Resident, lifeTickets: number): ExchangeReceipt {
    return { accepted: true, account: accountSummary(this.account(id), lifeTickets) };
  }

  command(id: Resident, command: ExchangeAction, lifeTickets: number, source: ExchangeMarket['source'], at: number) {
    const payload = JSON.stringify(command);
    const existing = this.db.prepare('SELECT payload FROM shared_pilot_exchange_log WHERE resident_id=? AND request_id=?').get(id, command.requestId);
    if (existing) {
      if (existing.payload !== payload) throw new ExchangeConflict('请求编号已经用于另一个交易所操作。');
      return 0;
    }
    const account = this.account(id);
    let change = 0;
    const fund = this.fund();
    if (fund.source && fund.source !== source) throw new ExchangeConflict('交易所行情来源与存档不一致。');
    if (command.action === 'exchangePolicy') {
      const { enabled, strategy, symbol, reserve, perTrade, maxPosition } = command;
      if (perTrade > maxPosition) throw new ExchangeConflict('单笔上限需要小于或等于仓位上限。');
      if (symbol !== account.policy.symbol) account.decision = undefined;
      account.policy = { enabled, strategy, symbol, reserve, perTrade, maxPosition };
      account.pending = undefined;
      account.lastQuoteAt = undefined;
    } else {
      const depositing = command.direction === 'deposit';
      if (depositing && lifeTickets - command.tickets < account.policy.reserve) throw new ExchangeConflict('划入后将低于当前生活费预留。');
      if (!depositing && account.cashCents < command.tickets * 100) throw new ExchangeConflict('可转回的生活券不足。');
      change = depositing ? -command.tickets : command.tickets;
      account.cashCents -= change * 100;
      this.ledger.move(depositing ? residentCash(id) : exchangeCash(id), depositing ? exchangeCash(id) : residentCash(id),
        command.tickets * 100, at, depositing ? 'exchange_deposit' : 'exchange_withdrawal', command.requestId);
    }
    this.db.prepare('UPDATE shared_pilot_exchange_fund SET source=? WHERE id=1 AND source IS NULL').run(source);
    this.db.prepare('INSERT INTO shared_pilot_exchange_log(resident_id, request_id, payload) VALUES (?,?,?)').run(id, command.requestId, payload);
    this.save(id, account);
    return change;
  }

  fund() {
    const row = this.db.prepare('SELECT reserve,fees,wages,pool,source FROM shared_pilot_exchange_fund WHERE id=1').get()!;
    return { balanceCents: Number(row.reserve), feesCents: Number(row.fees), wagesCents: Number(row.wages),
      poolCents: Number(row.pool), source: row.source as ExchangeMarket['source'] | null };
  }

  cashBalances() {
    const fund = this.fund();
    const balances = new Map([[WAGE_FUND, fund.balanceCents], [EXCHANGE_POOL, fund.poolCents]]);
    for (const row of this.db.prepare('SELECT resident_id,state FROM shared_pilot_exchange_accounts').all()) {
      const { cashCents } = JSON.parse(String(row.state)) as Account;
      balances.set(exchangeCash(String(row.resident_id)), cashCents);
    }
    return balances;
  }

  payWage(resident: Resident, tickets: number, at: number) {
    const cents = tickets * 100;
    const funded = Math.min(this.fund().balanceCents, cents);
    const ref = `${resident}:${at}`;
    this.ledger.move(WAGE_FUND, residentCash(resident), funded, at, 'shift_wage_fund', ref);
    this.ledger.move(null, residentCash(resident), cents - funded, at, 'shift_wage_issue', ref);
    this.db.prepare('UPDATE shared_pilot_exchange_fund SET wages=wages+?,reserve=reserve-? WHERE id=1').run(funded, funded);
  }

  private fill(id: Resident, account: Account, pending: Pending, quote: Candle, market: ExchangeMarket, at: number) {
    const { symbol, side } = pending;
    const unit = unitPriceCents(symbol, quote.close);
    const position = account.positions[symbol];
    const limit = Math.min(account.cashCents, pending.limitCents, account.policy.maxPosition * 100 - positionTotal(account, market));
    const budget = Math.floor(limit * 100 / 101);
    const quantity = side === 'buy' ? Math.floor(budget * QUANTITY_UNIT / unit)
      : Math.min(position?.quantity ?? 0, Math.floor(pending.limitCents * QUANTITY_UNIT / unit));
    const grossCents = valueOf(quantity, unit);
    const feeCents = feeOf(grossCents);
    if (quantity <= 0 || grossCents <= 0 || (side === 'buy' && grossCents + feeCents > limit)) return false;
    const shortfall = side === 'sell' ? Math.max(0, grossCents - this.fund().poolCents) : 0;
    let pnlCents: number | undefined;
    if (side === 'buy') {
      account.cashCents -= grossCents + feeCents;
      account.positions[symbol] = { quantity: (position?.quantity ?? 0) + quantity, costCents: (position?.costCents ?? 0) + grossCents + feeCents };
    } else {
      if (!position) return false;
      const cost = Math.round(position.costCents * quantity / position.quantity);
      const net = grossCents - feeCents;
      account.cashCents += net;
      pnlCents = net - cost;
      account.realizedCents = (account.realizedCents ?? 0) + pnlCents;
      if (position.quantity === quantity) delete account.positions[symbol];
      else account.positions[symbol] = { quantity: position.quantity - quantity, costCents: position.costCents - cost };
    }
    const trade = this.db.prepare('INSERT INTO shared_pilot_exchange_log(resident_id,payload) VALUES (?,?)').run(id,
      JSON.stringify({ ...pending, observedAt: pending.quoteAt, fillAt: at, fillQuoteAt: quote.at, fillPrice: quote.close,
        quantity, grossCents, feeCents, pnlCents, context: market.bars[symbol].slice(-24) }));
    const ref = String(trade.lastInsertRowid);
    const wallet = exchangeCash(id);
    if (side === 'buy') {
      this.ledger.move(wallet, EXCHANGE_POOL, grossCents, at, 'exchange_buy', ref);
      this.ledger.move(wallet, WAGE_FUND, feeCents, at, 'exchange_fee', ref);
    } else {
      this.ledger.move(null, EXCHANGE_POOL, shortfall, at, 'exchange_settlement_issue', ref);
      this.ledger.move(EXCHANGE_POOL, wallet, grossCents - feeCents, at, 'exchange_sell', ref);
      this.ledger.move(EXCHANGE_POOL, WAGE_FUND, feeCents, at, 'exchange_fee', ref);
    }
    this.db.prepare('UPDATE shared_pilot_exchange_fund SET fees=fees+?,reserve=reserve+?,pool=pool+? WHERE id=1')
      .run(feeCents, feeCents, side === 'buy' ? grossCents : shortfall - grossCents);
    return true;
  }

  advance(market: ExchangeMarket, at: number, conditions: (id: Resident) => { lifeTickets: number; hungry: boolean }) {
    if (this.fund().source !== market.source) return;
    const rows = this.db.prepare('SELECT resident_id,state FROM shared_pilot_exchange_accounts WHERE enabled=1 ORDER BY resident_id').all();
    for (const row of rows) {
      const id = row.resident_id as Resident;
      const account = JSON.parse(String(row.state)) as Account;
      const symbol = account.policy.symbol;
      if (market.statuses[symbol] !== 'ready') continue;
      const bars = market.bars[symbol];
      const quote = bars.at(-1);
      if (!quote || (account.lastQuoteAt ?? -1) >= quote.at) continue;
      account.lastQuoteAt = quote.at;
      const { lifeTickets, hungry } = conditions(id);
      if (account.pending) {
        const pending = account.pending;
        account.pending = undefined;
        const valid = quote.at > pending.quoteAt && quote.at - pending.quoteAt <= (market.source === 'demo' ? 32_000 : 180_000)
          && (pending.side === 'sell' || (lifeTickets >= account.policy.reserve && (!hungry || lifeTickets >= 4)));
        if (!valid || !this.fill(id, account, pending, quote, market, at)) {
          account.decision = { at, quoteAt: quote.at, symbol, side: 'hold', reason: '报价有效期或可用资金发生变化，本次计划已结束。' };
        }
        this.save(id, account);
        continue;
      }
      const decision = decide(account, symbol, bars, lifeTickets, hungry, market, at);
      account.decision = decision;
      if (decision.side !== 'hold') {
        const positionCents = valueOf(account.positions[symbol]?.quantity ?? 0, unitPriceCents(symbol, quote.close));
        account.pending = { ...decision, side: decision.side, quotePrice: quote.close, lifeTickets, cashCents: account.cashCents,
          positionCents, limitCents: account.policy.perTrade * 100 };
      }
      this.save(id, account);
    }
  }

  view(market: ExchangeMarket, id?: Resident, lifeTickets = 0, before = Number.MAX_SAFE_INTEGER) {
    const { balanceCents, feesCents, wagesCents, source } = this.fund();
    const fund = { balanceCents, feesCents, wagesCents };
    const sourceMismatch = source !== null && source !== market.source;
    if (!id) return { market, fund, sourceMismatch, account: null };
    const account = this.account(id);
    const trades = this.db.prepare(`SELECT seq,payload FROM shared_pilot_exchange_log
      WHERE resident_id=? AND request_id IS NULL AND seq<? ORDER BY seq DESC LIMIT 21`).all(id, before);
    const positions = EXCHANGE_SYMBOLS.flatMap(symbol => {
      const position = account.positions[symbol];
      if (!position) return [];
      const last = market.bars[symbol].at(-1);
      const valueCents = last && !sourceMismatch ? valueOf(position.quantity, unitPriceCents(symbol, last.close)) : null;
      return [{ symbol, ...position, valueCents }];
    });
    const items = trades.slice(0, 20).map(row => ({ ...JSON.parse(String(row.payload)), id: Number(row.seq) } as ExchangeTrade));
    return { market, fund, sourceMismatch, account: { ...accountSummary(account, lifeTickets), positions, trades: items,
      nextBefore: trades.length > 20 ? items.at(-1)!.id : null } };
  }
}

export type ExchangeView = ReturnType<ExchangeBook['view']>;
