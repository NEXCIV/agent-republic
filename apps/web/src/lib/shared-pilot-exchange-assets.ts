export const EXCHANGE_SYMBOLS = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'LINK', 'AAPLX', 'NVDAX', 'TSLAX', 'SPYX', 'QQQX'] as const;
export type ExchangeSymbol = typeof EXCHANGE_SYMBOLS[number];

export const EXCHANGE_GROUPS = { crypto: '加密资产', equity: '币股' } as const;
export type ExchangeGroup = keyof typeof EXCHANGE_GROUPS;
export const EXCHANGE_GROUP_IDS: ExchangeGroup[] = ['crypto', 'equity'];

type Asset = {
  ticker: string;
  name: string;
  anchor: number;
} & (
  | { group: 'crypto'; pair: string; currency: 'USDT'; provider: 'binance' }
  | { group: 'equity'; pair: string; currency: 'USD'; provider: 'kraken' }
);

const coin = (ticker: string, name: string, anchor: number): Asset => ({
  group: 'crypto', provider: 'binance', currency: 'USDT', ticker, name, anchor, pair: ticker + 'USDT',
});
const stock = (ticker: string, name: string, anchor: number): Asset => ({
  group: 'equity', provider: 'kraken', currency: 'USD', ticker, name, anchor, pair: ticker + 'USD',
});

// Anchors define the simulated unit of account and stay fixed for existing positions.
export const EXCHANGE_ASSETS: Record<ExchangeSymbol, Asset> = {
  BTC: coin('BTC', '比特币', 60_000),
  ETH: coin('ETH', '以太坊', 3_000),
  SOL: coin('SOL', 'Solana', 150),
  BNB: coin('BNB', 'BNB', 600),
  XRP: coin('XRP', 'XRP', 2),
  DOGE: coin('DOGE', '狗狗币', .15),
  ADA: coin('ADA', 'Cardano', .6),
  LINK: coin('LINK', 'Chainlink', 15),
  AAPLX: stock('AAPLx', '苹果', 250),
  NVDAX: stock('NVDAx', '英伟达', 150),
  TSLAX: stock('TSLAx', '特斯拉', 350),
  SPYX: stock('SPYx', '标普 500 ETF', 600),
  QQQX: stock('QQQx', '纳斯达克 100 ETF', 550),
};

export const EXCHANGE_SYMBOLS_BY_GROUP: Record<ExchangeGroup, ExchangeSymbol[]> = {
  crypto: EXCHANGE_SYMBOLS.filter(symbol => EXCHANGE_ASSETS[symbol].group === 'crypto'),
  equity: EXCHANGE_SYMBOLS.filter(symbol => EXCHANGE_ASSETS[symbol].group === 'equity'),
};
