import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { foodReserve, foodSchema, foodStock, MARKET_ITEMS, type MarketFood, type WorkplaceState } from './shared-pilot-workplaces';

import { coverAssigned, coverProjection, stallBusyUntil, stallOperator, type StallCover, type StallCoverReceipt } from './shared-pilot-stall-cover';

export const BREAKFAST_LABEL = '早餐摊';
export const STALL_SITES = ['market', 'plaza'] as const;
export type StallSite = (typeof STALL_SITES)[number];
export const STALL_LABELS: Record<StallSite, string> = { market: BREAKFAST_LABEL, plaza: '广场摊位' };
export const STALL_COST: Record<MarketFood, number> = { bread: 2, fruit: 3 };
export const BREAKFAST_MAX_BATCH = 4;
export const BREAKFAST_PRICES = [2, 3, 4, 5, 6, 7, 8] as const;
export const BREAKFAST_MINUTES = [1, 2] as const;
export const BREAKFAST_REOPEN_MS = 90_000;
export const BREAKFAST_PURCHASE_RANGE = 1.3;

const requestId = sharedPilotMoveRequestSchema.shape.requestId;
const stallId = z.string().uuid();
const revision = z.number().int().positive();
const price = z.number().int().min(BREAKFAST_PRICES[0]).max(BREAKFAST_PRICES.at(-1)!);
const minutes = z.union([z.literal(BREAKFAST_MINUTES[0]), z.literal(BREAKFAST_MINUTES[1])]);

export const breakfastActions = [
  z.object({ action: z.literal('setStallAuto'), enabled: z.boolean(), requestId }).strict(),
  z.object({ action: z.literal('openStall'), quantity: z.number().int().min(1).max(BREAKFAST_MAX_BATCH),
    site: z.enum(STALL_SITES).optional(), item: foodSchema.optional(), price, minutes, requestId }).strict(),
  z.object({ action: z.literal('priceStall'), stallId, revision, price, requestId }).strict(),
  z.object({ action: z.literal('closeStall'), stallId, revision, requestId }).strict(),
  z.object({ action: z.literal('visitStall'), stallId, requestId }).strict(),
  z.object({ action: z.literal('buyStall'), stallId, revision, requestId }).strict(),
] as const;

type Intent<T = z.infer<(typeof breakfastActions)[number]>> = T extends { requestId: string } ? Omit<T, 'requestId'> : never;
type Open = Extract<Intent, { action: 'openStall' }> & { site: StallSite; item: MarketFood };
type Order = Extract<Intent, { action: 'visitStall' | 'buyStall' }>;
export type ActiveStall = {
  id: string; seller: Resident; tripId: string; opensAt: number; closesAt: number; arrived: boolean;
  revision: number; price: number; quantity: number; stock: number; cost: number; revenue: number;
  cover?: StallCover; wages?: number; deferredRevenue?: true; site?: StallSite; item?: MarketFood; returning?: Resident[];
};
type Report = {
  closedAt: number; quantity: number; leftover: number; sold: number; price: number;
  cost: number; revenue: number; balance: number; wages?: number; site?: StallSite; item?: MarketFood; returning?: number;
};
type Purchase = { at: number; paid: number; recovered: number; hungerRecovered?: number; site?: StallSite; item?: MarketFood };
export type BreakfastMarket = {
  active?: ActiveStall;
  plaza?: ActiveStall;
  customers?: Partial<Record<Resident, Partial<Record<Resident, string>>>>;
  reports?: Partial<Record<Resident, Report>>;
  purchases?: Partial<Record<Resident, Purchase>>;
  auto?: Partial<Record<Resident, true>>;
  coverResults?: Partial<Record<Resident, StallCoverReceipt>>;
};

export function activeStalls(market: BreakfastMarket | undefined) {
  return [market?.active, market?.plaza].filter((stall): stall is ActiveStall => Boolean(stall));
}

export function stallsBusyUntil(market: BreakfastMarket | undefined, actor: Resident) {
  return Math.max(0, ...activeStalls(market).map(stall => stallBusyUntil(stall, actor)));
}

function siteKey(site: StallSite) {
  return site === 'market' ? 'active' : 'plaza';
}

export function stallActive(market: BreakfastMarket | undefined, at: number, site: StallSite) {
  const stall = market?.[siteKey(site)];
  return stall && at < stall.closesAt ? stall : undefined;
}

export function findStall(market: BreakfastMarket | undefined, at: number, id: string) {
  return activeStalls(market).find(stall => stall.id === id && at < stall.closesAt);
}

export function startStall(market: BreakfastMarket, stall: ActiveStall) {
  market[siteKey(stall.site ?? 'market')] = stall;
}

export function publicStall(market: BreakfastMarket | undefined, at: number, site: StallSite, viewer?: Resident) {
  const stall = stallActive(market, at, site);
  if (!stall) return null;
  const { id, seller, opensAt, closesAt, price, stock, revision } = stall;
  const cover = stall.cover;
  const seesCover = !cover?.target || coverAssigned(cover) || viewer === seller || viewer === cover.target;
  return { id, seller, opensAt, closesAt, price, stock, revision, site, item: stall.item ?? 'bread', operator: stallOperator(stall), cover: seesCover ? coverProjection(cover) : undefined,
    status: stall.arrived ? 'open' as const : 'travelling' as const };
}

export function closeStall(market: BreakfastMarket, stall: ActiveStall, at: number) {
  const { quantity, stock, price, cost, revenue } = stall;
  const wages = stall.wages ?? 0;
  const site = stall.site ?? 'market';
  const report = { closedAt: at, quantity, leftover: stock, sold: quantity - stock, price, cost, revenue, wages,
    balance: revenue - cost - wages, site, item: stall.item ?? 'bread', returning: stall.returning?.length ?? 0 };
  (market.reports ??= {})[stall.seller] = report;
  delete market[siteKey(site)];
  return report;
}

export function recordStallCustomer(market: BreakfastMarket, stall: ActiveStall, buyer: Resident) {
  const customers = (market.customers ??= {})[stall.seller] ??= {};
  const previous = customers[buyer];
  if (previous && previous !== stall.id) (stall.returning ??= []).push(buyer);
  customers[buyer] = stall.id;
}

export function stallView(market: BreakfastMarket | undefined, workplace: WorkplaceState | undefined, actor: Resident,
  at: number, money: number, needsFood: boolean, free: boolean, distance: number, site: StallSite, visitArrival?: number,
  estimateWalk?: () => number | undefined) {
  const active = publicStall(market, at, site, actor);
  const isSeller = active?.seller === actor;
  const report = market?.reports?.[actor];
  const purchase = market?.purchases?.[actor];
  const maxBatchByItem = {
    bread: Math.min(BREAKFAST_MAX_BATCH, foodReserve(workplace, 'bread'), Math.floor(money / STALL_COST.bread)),
    fruit: Math.min(BREAKFAST_MAX_BATCH, foodReserve(workplace, 'fruit'), Math.floor(money / STALL_COST.fruit)),
  };
  const startIssue = active ? '摊位已有居民在使用。'
    : activeStalls(market).some(stall => at < stall.closesAt && stall.seller === actor) ? '请先收起自己的摊位。'
      : !free ? '请先完成当前安排。'
        : !maxBatchByItem.bread && !maxBatchByItem.fruit ? '需要后仓有货且生活券足够。' : undefined;
  const withinReach = distance <= BREAKFAST_PURCHASE_RANGE;
  const hasOffer = active?.status === 'open' && !isSeller && active.stock > 0;
  const shopping = free && hasOffer && needsFood && money >= active.price;
  const walkSeconds = shopping ? withinReach ? 0 : estimateWalk?.() : undefined;
  const order: Order | undefined = shopping && (withinReach || (walkSeconds !== undefined && at + walkSeconds * 1000 < active.closesAt))
    ? withinReach ? { action: 'buyStall', stallId: active.id, revision: active.revision } : { action: 'visitStall', stallId: active.id }
    : undefined;
  const auto = Boolean(market?.auto?.[actor]);
  const desired = report?.item ?? 'bread';
  const foods = [desired, desired === 'bread' ? 'fruit' : 'bread'] as const;
  const suggested = !startIssue ? foods.flatMap(item => maxBatchByItem[item]
    ? [suggestedOpening(report, site, item, maxBatchByItem[item])] : []) : [];
  const openingOptions = auto && (!report || at >= report.closedAt + BREAKFAST_REOPEN_MS)
    ? suggested.flatMap(command => {
      const safeBatch = Math.floor((money - MARKET_ITEMS.bread.price) / STALL_COST[command.item]);
      return safeBatch > 0 ? [{ ...command, quantity: Math.min(command.quantity, safeBatch) }] : [];
    }) : [];
  return { active, isSeller, report, purchase, auto, maxBatchByItem, startIssue, order, suggested: suggested[0],
    openingOptions, autonomousOpening: openingOptions[0],
    visitArrival: visitArrival && visitArrival > at ? visitArrival : undefined, walkSeconds,
    budgetFits: Boolean(active && money >= active.price), needsFood };
}

function suggestedOpening(last: Report | undefined, site: StallSite, item: MarketFood, maxBatch: number): Open {
  const report = last && (last.item ?? 'bread') === item ? last : undefined;
  const soldOut = report && report.sold === report.quantity;
  const ceiling = item === 'bread' ? 4 : 7;
  const cost = STALL_COST[item];
  const price = !report ? cost + (item === 'bread' ? 1 : 2) : soldOut ? Math.min(ceiling, report.price + 1)
    : report.sold ? Math.min(ceiling, Math.max(cost, report.price)) : Math.max(cost, Math.min(ceiling - 1, report.price - 1));
  return { action: 'openStall', site, item, quantity: Math.min(maxBatch, report ? report.sold + 1 : 3), price,
    minutes: soldOut ? 1 : 2 };
}

export function chooseStall<T extends ReturnType<typeof stallView>>(stores: readonly T[], workplace: WorkplaceState | undefined,
  at: number, energy: number, hunger: number, noMarketOption = false) {
  const stockPrice = foodStock(workplace, 'bread') > 0 ? MARKET_ITEMS.bread.price
    : foodStock(workplace, 'fruit') > 0 ? MARKET_ITEMS.fruit.price : Infinity;
  const quoted = stores.filter(store => store.active?.status === 'open');
  const score = (store: T) => {
    const food = MARKET_ITEMS[store.active!.item];
    const benefit = Math.min(hunger, food.satiety) / 70 + Math.min(100 - energy, food.recovery) / 80;
    return store.active!.price + (store.walkSeconds ?? Infinity) / 26 - benefit;
  };
  return quoted.filter(store => store.order && (noMarketOption || store.active!.price <= stockPrice)
    && at + (store.walkSeconds! + 2) * 1000 < store.active!.closesAt
    && (noMarketOption || quoted.length > 1 || store.active!.site !== 'market' || store.walkSeconds! <= 15))
    .sort((a, b) => score(a) - score(b))[0];
}
