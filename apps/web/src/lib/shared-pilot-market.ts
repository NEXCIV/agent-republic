import { sharedPilotMoveRequestSchema, type SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { z } from 'zod';
import { foodSchema, foodReserve, foodStock, MARKET_ITEMS, type FoodDemand, type MarketFood, type WorkplaceState } from './shared-pilot-workplaces';

const requestId = sharedPilotMoveRequestSchema.shape.requestId;
export const marketActions = [
  z.object({ action: z.literal('goToMarket'), item: foodSchema, requestId }).strict(),
  z.object({ action: z.literal('marketSupply'), choice: z.enum(['take', 'switch', 'wait', 'leave']),
    visitId: z.string().uuid(), revision: z.number().int().positive(), requestId }).strict(),
] as const;
type Decision = Omit<z.infer<(typeof marketActions)[1]>, 'requestId'>;

export const MARKET_WAIT_MS = 55_000;
const DECISION_WAIT_MS = 18_000;
const VISIT_BREAK_MS = 90_000;
export type MarketVisit = {
  id: string; tripId: string; item: MarketFood; arrivesAt: number; deadline: number; revision: number;
  price?: number; paid?: number;
  waitUntil?: number; switched?: boolean; result?: 'supplied' | 'left' | 'expired';
  endedAt?: number; recovered?: number; hungerRecovered?: number; unfilled?: true;
};
export type MarketVisits = Partial<Record<Resident, MarketVisit>>;

export function marketOccupied(visit: MarketVisit | undefined, at: number) {
  return Boolean(visit && !visit.result && at < visit.deadline);
}

export function marketDemand(visits: MarketVisits | undefined, workplace: WorkplaceState | undefined, at: number) {
  const demand: FoodDemand = {};
  for (const visit of Object.values(visits ?? {})) {
    if (!visit || !marketOccupied(visit, at) || at < visit.arrivesAt || foodStock(workplace, visit.item) > 0) continue;
    demand[visit.item] = (demand[visit.item] ?? 0) + 1;
  }
  return demand;
}

export const alternateFood = (item: MarketFood) => item === 'bread' ? 'fruit' : 'bread';

export function marketView(visit: MarketVisit | undefined, workplace: WorkplaceState | undefined, at: number,
  needsFood: boolean, balance: number, free: boolean, staffArrival: Partial<Record<MarketFood, number>>) {
  const open = marketOccupied(visit, at);
  const replenished = visit?.unfilled && foodStock(workplace, visit.item) > 0;
  const readyAt = visit?.endedAt === undefined || replenished ? 0 : visit.endedAt + VISIT_BREAK_MS;
  const affordableFoods = foodSchema.options.filter(item => MARKET_ITEMS[item].price <= balance);
  const canRestock = (item: MarketFood, before: number) => (staffArrival[item] ?? Infinity) < before && foodReserve(workplace, item) > 0;
  const tripFoods = affordableFoods.filter(item => foodStock(workplace, item) > 0
    || (!(visit?.unfilled && visit.item === item) && canRestock(item, at + MARKET_WAIT_MS)));
  const canVisit = free && !open && needsFood && readyAt <= at && affordableFoods.length > 0;
  const choices: { label: string; command: Decision; reason?: string }[] = [];
  const stage = !open || !visit ? 'idle' : at < visit.arrivesAt ? 'travelling' : 'atMarket';
  const remaining = visit ? foodStock(workplace, visit.item) : 0;
  const alternate = visit ? alternateFood(visit.item) : 'bread';
  const price = visit?.price ?? 0;
  const canBuy = remaining > 0 && price <= balance;
  const canSwitch = visit && foodStock(workplace, alternate) > 0 && affordableFoods.includes(alternate) && !visit.switched;
  const mightRestock = visit !== undefined && canRestock(visit.item, visit.deadline);
  if (visit && stage === 'atMarket') {
    const offer = (choice: Decision['choice'], label: string, reason?: string) =>
      choices.push({ label, command: { action: 'marketSupply', choice, visitId: visit.id, revision: visit.revision }, reason });
    if (canBuy) offer('take', price ? '购买' + MARKET_ITEMS[visit.item].label + ' · ' + price + ' 张' : '领取' + MARKET_ITEMS[visit.item].label,
      '有货且有足够的生活券');
    if (remaining === 0 && !visit.waitUntil) offer('wait', '等一会儿', mightRestock ? '有店员可以补货' : '当前还没有可以补货的店员');
    if (!canBuy && canSwitch) offer('switch', '改买' + MARKET_ITEMS[alternate].label, '另一种补给有货，余额足够');
    offer('leave', '离开市集', '可以改去免费休息');
  }
  const decision = canBuy ? 'take' : mightRestock && !visit?.waitUntil ? 'wait'
    : mightRestock && (visit?.waitUntil ?? 0) > at ? undefined : canSwitch ? 'switch' : 'leave';
  return { visit, stage, choices, canVisit, needsFood, readyAt, affordableFoods, tripFoods,
    recommended: choices.find(option => option.command.choice === decision) };
}

export function endMarketVisit(visit: MarketVisit, result: NonNullable<MarketVisit['result']>, at: number) {
  visit.result = result;
  visit.endedAt = at;
  visit.revision++;
}

export function waitAtMarket(visit: MarketVisit, at: number) {
  visit.waitUntil = Math.min(visit.deadline, at + DECISION_WAIT_MS);
  visit.revision++;
}
