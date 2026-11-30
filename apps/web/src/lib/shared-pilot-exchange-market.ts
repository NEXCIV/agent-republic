import { z } from 'zod';
import { EXCHANGE_ASSETS, EXCHANGE_SYMBOLS, type ExchangeSymbol } from './shared-pilot-exchange-assets';

export type Candle = { at: number; open: number; high: number; low: number; close: number };
type AssetStatus = 'ready' | 'loading' | 'stale';
export type ExchangeMarket = {
  // 'binance' is the persisted key for the live-price mode.
  source: 'demo' | 'binance';
  statuses: Record<ExchangeSymbol, AssetStatus>;
  bars: Record<ExchangeSymbol, Candle[]>;
};

function bySymbol<T>(create: (symbol: ExchangeSymbol) => T): Record<ExchangeSymbol, T> {
  return Object.fromEntries(EXCHANGE_SYMBOLS.map(symbol => [symbol, create(symbol)])) as Record<ExchangeSymbol, T>;
}

const demoPrice = (frame: number, symbol: ExchangeSymbol) => {
  const { anchor } = EXCHANGE_ASSETS[symbol];
  const precision = anchor < 10 ? 10_000 : 100;
  const i = frame + EXCHANGE_SYMBOLS.indexOf(symbol) * 5;
  return Math.round(precision * anchor * (1 + .045 * Math.sin(i / 4) + .008 * Math.sin(i * 1.4))) / precision;
};

export function unitPriceCents(symbol: ExchangeSymbol, price: number) {
  return Math.max(1, Math.round(price / EXCHANGE_ASSETS[symbol].anchor * 10_000));
}

function demoBars(symbol: ExchangeSymbol, at: number) {
  const frame = Math.floor(at / 8_000);
  return Array.from({ length: 48 }, (_, i) => {
    const n = frame - 47 + i;
    const close = demoPrice(n, symbol);
    const open = demoPrice(n - 1, symbol);
    return { at: n * 8_000, open, close, high: Math.max(open, close) * 1.002, low: Math.min(open, close) * .998 };
  });
}

const priceSchema = z.string().transform(Number).pipe(z.number().finite().positive().max(1_000_000_000));
const klineSchema = z.array(z.tuple([z.number().int(), priceSchema, priceSchema, priceSchema, priceSchema, z.string(), z.number().int()]).rest(z.unknown()));
function parseSpotBars(input: unknown, at: number): Candle[] {
  return klineSchema.parse(input)
    .filter(([, , , , , , end]) => end <= at)
    .map(([, open, high, low, close, , end]) => ({ at: end, open, high, low, close }));
}

const krakenResponse = z.object({ error: z.array(z.string()).length(0), result: z.record(z.string(), z.unknown()) });
const krakenRows = z.array(z.tuple([z.number().int(), priceSchema, priceSchema, priceSchema, priceSchema,
  z.string(), z.string(), z.number().int().nonnegative()]));
function parseKrakenBars(input: unknown, pair: string, at: number): Candle[] {
  const rows = krakenRows.parse(krakenResponse.parse(input).result[pair]);
  // Kraken includes its open bucket and carries prices forward on minutes with zero trades.
  const closed = rows.slice(0, -1).filter(([start]) => (start + 60) * 1000 - 1 <= at);
  const lastTraded = closed.map(row => row[7] > 0).lastIndexOf(true);
  if (lastTraded < 0) return [];
  return closed.slice(Math.max(0, lastTraded - 48), lastTraded + 1)
    .map(([start, open, high, low, close]) => ({ at: (start + 60) * 1000 - 1, open, high, low, close }));
}

const REFRESH_MS = 15_000;
const MAX_QUOTE_AGE_MS = 85_000;

export class SharedExchangeFeed {
  private bars = bySymbol<Candle[]>(() => []);
  private nextFetchAt = 0;
  private loading = false;

  constructor(readonly source: ExchangeMarket['source'] = 'demo', private readonly get = fetch) {}

  refresh(at: number) {
    if (this.source !== 'binance' || this.loading || at < this.nextFetchAt) return;
    this.loading = true;
    this.nextFetchAt = at + REFRESH_MS;
    void Promise.allSettled(EXCHANGE_SYMBOLS.map(symbol => this.download(symbol, at)))
      .finally(() => { this.loading = false; });
  }

  private async download(symbol: ExchangeSymbol, at: number) {
    const { pair, provider } = EXCHANGE_ASSETS[symbol];
    const url = provider === 'binance'
      ? `https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=1m&limit=50`
      : `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1&asset_class=tokenized_asset&since=${Math.floor(at / 1000) - 7200}`;
    const response = await this.get(url, { signal: AbortSignal.timeout(4500), cache: 'no-store' });
    if (!response.ok) throw new Error('Spot market response unavailable');
    const input: unknown = await response.json();
    const bars = provider === 'binance' ? parseSpotBars(input, at) : parseKrakenBars(input, pair, at);
    const last = bars.at(-1);
    if (last && last.at >= (this.bars[symbol].at(-1)?.at ?? 0)) this.bars[symbol] = bars;
  }

  view(at: number): ExchangeMarket {
    const bars = this.source === 'demo' ? bySymbol(symbol => demoBars(symbol, at)) : this.bars;
    const statuses = bySymbol<AssetStatus>(symbol => {
      const last = bars[symbol].at(-1);
      if (!last) return 'loading';
      return at - last.at > MAX_QUOTE_AGE_MS ? 'stale' : 'ready';
    });
    return { source: this.source, statuses, bars };
  }
}
