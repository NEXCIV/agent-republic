import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { foodReserve, foodStock, MARKET_ITEMS, type WorkplaceState } from './shared-pilot-workplaces';

import { coverAssigned, coverProjection, stallOperator, type StallCover, type StallCoverReceipt } from './shared-pilot-stall-cover';

export const BREAKFAST_LABEL = '早餐摊';
export const BREAKFAST_UNIT_COST = 2;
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
  z.object({ action: z.literal('openStall'), quantity: z.number().int().min(1).max(BREAKFAST_MAX_BATCH), price, minutes, requestId }).strict(),
  z.object({ action: z.literal('priceStall'), stallId, revision, price, requestId }).strict(),
  z.object({ action: z.literal('closeStall'), stallId, revision, requestId }).strict(),
  z.object({ action: z.literal('visitStall'), stallId, requestId }).strict(),
  z.object({ action: z.literal('buyStall'), stallId, revision, requestId }).strict(),
] as const;

type Intent<T = z.infer<(typeof breakfastActions)[number]>> = T extends { requestId: string } ? Omit<T, 'requestId'> : never;
type Open = Extract<Intent, { action: 'openStall' }>;
type Order = Extract<Intent, { action: 'visitStall' | 'buyStall' }>;
export type ActiveStall = {
  id: string; seller: Resident; tripId: string; opensAt: number; closesAt: number; arrived: boolean;
  revision: number; price: number; quantity: number; stock: number; cost: number; revenue: number;
  cover?: StallCover; wages?: number; deferredRevenue?: true;
};
type Report = {
  closedAt: number; quantity: number; leftover: number; sold: number; price: number;
  cost: number; revenue: number; balance: number; wages?: number;
};
type Purchase = { at: number; paid: number; recovered: number; hungerRecovered?: number };
export type BreakfastMarket = {
  active?: ActiveStall;
  reports?: Partial<Record<Resident, Report>>;
  purchases?: Partial<Record<Resident, Purchase>>;
  auto?: Partial<Record<Resident, true>>;
  coverResults?: Partial<Record<Resident, StallCoverReceipt>>;
};

export function stallActive(market: BreakfastMarket | undefined, at: number) {
  return market?.active && at < market.active.closesAt ? market.active : undefined;
}

export function publicStall(market: BreakfastMarket | undefined, at: number, viewer?: Resident) {
  const stall = stallActive(market, at);
  if (!stall) return null;
  const { id, seller, opensAt, closesAt, price, stock, revision } = stall;
  const cover = stall.cover;
  const seesCover = !cover?.target || coverAssigned(cover) || viewer === seller || viewer === cover.target;
  return { id, seller, opensAt, closesAt, price, stock, revision, operator: stallOperator(stall), cover: seesCover ? coverProjection(cover) : undefined,
    status: stall.arrived ? 'open' as const : 'travelling' as const };
}

export function closeStall(market: BreakfastMarket, stall: ActiveStall, at: number) {
  const { quantity, stock, price, cost, revenue } = stall;
  const wages = stall.wages ?? 0;
  const report = { closedAt: at, quantity, leftover: stock, sold: quantity - stock, price, cost, revenue, wages, balance: revenue - cost - wages };
  (market.reports ??= {})[stall.seller] = report;
  delete market.active;
  return report;
}

export function stallView(market: BreakfastMarket | undefined, workplace: WorkplaceState | undefined, actor: Resident,
  at: number, money: number, needsFood: boolean, free: boolean, distance: number, visitArrival?: number) {
  const active = publicStall(market, at, actor);
  const isSeller = active?.seller === actor;
  const report = market?.reports?.[actor];
  const purchase = market?.purchases?.[actor];
  const maxBatch = Math.min(BREAKFAST_MAX_BATCH, foodReserve(workplace, 'bread'), Math.floor(money / BREAKFAST_UNIT_COST));
  const startIssue = active ? '摊位已有居民在使用。' : !free ? '请先完成当前安排。'
    : maxBatch < 1 ? '需要有后仓面包和至少 2 张生活券。' : undefined;
  const withinReach = distance <= BREAKFAST_PURCHASE_RANGE;
  const hasOffer = active?.status === 'open' && !isSeller && active.stock > 0;
  const shopping = free && hasOffer && needsFood && money >= active.price;
  const order: Order | undefined = shopping ? withinReach
    ? { action: 'buyStall', stallId: active.id, revision: active.revision }
    : { action: 'visitStall', stallId: active.id } : undefined;
  const auto = Boolean(market?.auto?.[actor]);
  const suggested = startIssue ? undefined : suggestedOpening(report, maxBatch);
  const safeBatch = Math.floor((money - MARKET_ITEMS.bread.price) / BREAKFAST_UNIT_COST);
  const autonomousOpening = auto && suggested && safeBatch > 0 && (!report || at >= report.closedAt + BREAKFAST_REOPEN_MS)
    ? { ...suggested, quantity: Math.min(suggested.quantity, safeBatch) } : undefined;
  return { active, isSeller, report, purchase, auto, maxBatch, startIssue, order, suggested, autonomousOpening,
    visitArrival: visitArrival && visitArrival > at ? visitArrival : undefined,
    budgetFits: Boolean(active && money >= active.price), needsFood };
}

function suggestedOpening(report: Report | undefined, maxBatch: number): Open {
  const soldOut = report && report.sold === report.quantity;
  const price = !report ? 3 : soldOut ? Math.min(4, report.price + 1)
    : report.sold ? Math.min(4, report.price) : Math.max(2, Math.min(3, report.price - 1));
  return { action: 'openStall', quantity: Math.min(maxBatch, report ? report.sold + 1 : 3), price,
    minutes: soldOut ? 1 : 2 };
}

export function preferStall(view: ReturnType<typeof stallView>, workplace: WorkplaceState | undefined, distance: number, at: number) {
  if (!view.order || !view.active) return false;
  const price = view.active.price;
  const cheaperBread = foodStock(workplace, 'bread') > 0 && MARKET_ITEMS.bread.price < price;
  const cheaperFruit = foodStock(workplace, 'fruit') > 0 && MARKET_ITEMS.fruit.price <= price;
  return !cheaperBread && !cheaperFruit && distance <= 55 && at + Math.ceil(distance / 4) * 1000 + 2000 < view.active.closesAt;
}
