import { z } from 'zod';

export const EXCHANGE_SYMBOLS = ['BTC', 'ETH'] as const;
export type ExchangeSymbol = typeof EXCHANGE_SYMBOLS[number];
export type Candle = { at: number; open: number; high: number; low: number; close: number };
export type ExchangeMarket = { source: 'demo' | 'binance'; status: 'ready' | 'loading' | 'stale'; bars: Record<ExchangeSymbol, Candle[]> };
const anchors: Record<ExchangeSymbol, number> = { BTC: 60_000, ETH: 3_000 };
const demoPrice = (frame: number, symbol: ExchangeSymbol) => {
  const i = frame + (symbol === 'ETH' ? 5 : 0);
  return Math.round(100 * anchors[symbol] * (1 + .045 * Math.sin(i / 4) + .008 * Math.sin(i * 1.4))) / 100;
};

export function unitPriceCents(symbol: ExchangeSymbol, price: number) {
  return Math.max(1, Math.round(price / anchors[symbol] * 10_000));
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
export function parseSpotBars(input: unknown, at: number): Candle[] {
  return klineSchema.parse(input)
    .filter(([, , , , , , end]) => end <= at)
    .map(([, open, high, low, close, , end]) => ({ at: end, open, high, low, close }));
}

const REFRESH_MS = 15_000;
const MAX_QUOTE_AGE_MS = 85_000;

export class SharedExchangeFeed {
  private bars: ExchangeMarket['bars'] = { BTC: [], ETH: [] };
  private nextFetchAt = 0;
  private loading = false;

  constructor(readonly source: ExchangeMarket['source'] = 'demo', private readonly get = fetch) {}

  refresh(at: number) {
    if (this.source !== 'binance' || this.loading || at < this.nextFetchAt) return;
    this.loading = true;
    this.nextFetchAt = at + REFRESH_MS;
    const download = async (symbol: ExchangeSymbol) => {
      const response = await this.get(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}USDT&interval=1m&limit=50`,
        { signal: AbortSignal.timeout(4500), cache: 'no-store' });
      if (!response.ok) throw new Error('Spot market response unavailable');
      return parseSpotBars(await response.json(), at);
    };
    void Promise.all([download('BTC'), download('ETH')]).then(([BTC, ETH]) => {
      if (BTC.length && ETH.length) this.bars = { BTC, ETH };
    }).catch(() => {
      // Preserve timestamps so the caller can mark the last successful quote stale.
    }).finally(() => { this.loading = false; });
  }

  view(at: number): ExchangeMarket {
    if (this.source === 'demo') return { source: 'demo', status: 'ready', bars: { BTC: demoBars('BTC', at), ETH: demoBars('ETH', at) } };
    const empty = !this.bars.BTC.length || !this.bars.ETH.length;
    const current = EXCHANGE_SYMBOLS.every(symbol => at - (this.bars[symbol].at(-1)?.at ?? 0) <= MAX_QUOTE_AGE_MS);
    return { source: 'binance', status: empty ? 'loading' : current ? 'ready' : 'stale', bars: this.bars };
  }
}
