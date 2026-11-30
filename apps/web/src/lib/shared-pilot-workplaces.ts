import { z } from 'zod';
import { LAKE_SPOTS, LAKE_ZONES, lakeZoneSchema, type LakeSpot, type LakeZone } from './north-lake';
import { COFFEE_MENU } from './shared-pilot-cafe';
import type { FishingVisits } from './shared-pilot-fishing';
import type { sharedTheatreView } from './shared-pilot-civic';

export const MARKET_ITEMS = {
  bread: { label: '面包', capacity: 6, initial: 2, demandMs: 70_000, recovery: 26, satiety: 45, price: 4 },
  fruit: { label: '时令水果', capacity: 5, initial: 0, demandMs: 110_000, recovery: 34, satiety: 34, price: 7 },
  postcards: { label: '城市明信片', capacity: 6, initial: 3, demandMs: 150_000 },
} as const;
const marketItem = z.enum(['bread', 'fruit', 'postcards']);
type Item = z.infer<typeof marketItem>;
export const foodSchema = z.enum(['bread', 'fruit']);
export type MarketFood = z.infer<typeof foodSchema>;
export type FoodDemand = Partial<Record<MarketFood, number>>;

export const workTaskSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('coffee'), orderId: z.string().regex(/^coffee-[1-9][0-9]{0,14}$/) }).strict(),
  z.object({ kind: z.literal('market'), item: marketItem }).strict(),
  z.object({ kind: z.literal('pier'), zone: lakeZoneSchema }).strict(),
  z.object({ kind: z.literal('theatre'), bulletin: z.string().regex(/^(available|negotiating|cancelled|scheduled|open|finished):[0-9]{1,16}$/) }).strict(),
]);
export type WorkTask = z.infer<typeof workTaskSchema>;
type Fishing = ReturnType<FishingVisits['view']>;
type Theatre = ReturnType<typeof sharedTheatreView>;
export type WorkplaceInput = { marketDemand?: FoodDemand; marketRequests?: FoodDemand;
  orders?: { id: string; drink: keyof typeof COFFEE_MENU }[]; fishing?: Fishing; theatre?: Theatre };
type PierReport = { observedAt: number; zone: LakeZone; spotId: LakeSpot; cue: string; occupied: boolean; queued: number; latestCatch?: string };
type TheatreReport = { publishedAt: number; bulletin: string; text: string; opensAt?: number; closesAt?: number; seated: number };
export type WorkplaceState = {
  stock?: Partial<Record<Item, number>>;
  foodStock?: Partial<Record<MarketFood, number>>;
  foodReserve?: Partial<Record<MarketFood, number>>;
  pier?: PierReport;
  theatre?: TheatreReport;
};

function legacyStock(state: WorkplaceState | undefined, item: Item, at: number) {
  const { capacity, initial, demandMs } = MARKET_ITEMS[item];
  const replenishedAt = state?.stock?.[item];
  return replenishedAt === undefined ? initial : Math.max(0, capacity - Math.floor(Math.max(0, at - replenishedAt) / demandMs));
}

export function migrateFoodStock(state: WorkplaceState | undefined, at: number) {
  if (!state?.stock) return false;
  let changed = false;
  for (const item of foodSchema.options) {
    if (state.stock[item] === undefined) continue;
    (state.foodStock ??= {})[item] ??= legacyStock(state, item, at);
    delete state.stock[item];
    changed = true;
  }
  return changed;
}

export function foodStock(state: WorkplaceState | undefined, item: MarketFood) {
  return state?.foodStock?.[item] ?? MARKET_ITEMS[item].initial;
}

export function foodReserve(state: WorkplaceState | undefined, item: MarketFood) {
  return state?.foodReserve?.[item] ?? MARKET_ITEMS[item].capacity;
}

export function receiveFoodDelivery(state: WorkplaceState, item: MarketFood) {
  const quantity = MARKET_ITEMS[item].capacity;
  (state.foodReserve ??= {})[item] = foodReserve(state, item) + quantity;
}

export function takeFood(state: WorkplaceState, item: MarketFood) {
  const stock = foodStock(state, item);
  if (stock < 1) return false;
  (state.foodStock ??= {})[item] = stock - 1;
  return true;
}

const marketStock = (state: WorkplaceState | undefined, at: number, demand: FoodDemand = {}) => marketItem.options.map(id => {
  const { capacity, label } = MARKET_ITEMS[id];
  const stock = id === 'postcards' ? legacyStock(state, id, at) : foodStock(state, id);
  const waiting = id === 'postcards' ? 0 : demand[id] ?? 0;
  const reserve = id === 'postcards' ? undefined : foodReserve(state, id);
  return { id, label, stock, capacity, waiting, reserve, price: id === 'postcards' ? undefined : MARKET_ITEMS[id].price };
});
const bulletinKey = (theatre: Theatre) => `${theatre.phase}:${theatre.booking?.opensAt ?? 0}`;
const score = (cue: string) => cue === '多道鱼影交错' ? 3 : cue === '出现较宽的水纹' ? 2 : cue === '有小鱼掠过' ? 1 : 0;
const pierSpot = (fishing: Fishing, zone: LakeZone) => fishing.water.spots.filter(spot => spot.zone === zone)
  .sort((a, b) => score(b.cue) - score(a.cue) || b.observedAt - a.observedAt)[0]!;

export function workTaskId(task: WorkTask) {
  switch (task.kind) {
    case 'coffee': return `coffee:${task.orderId}`;
    case 'market': return `market:${task.item}`;
    case 'pier': return `pier:${task.zone}`;
    case 'theatre': return `theatre:${task.bulletin}`;
  }
}

export function workTasks(job: string, state: WorkplaceState | undefined, at: number, input?: WorkplaceInput) {
  type Option = { task: WorkTask; label: string };
  const options: Option[] = [];
  if (job === 'cafe') {
    for (const order of input?.orders ?? []) options.push({ task: { kind: 'coffee', orderId: order.id }, label: `制作${COFFEE_MENU[order.drink]}` });
  } else if (job === 'market') {
    const requests = (item: Item) => item === 'postcards' ? 0 : input?.marketRequests?.[item] ?? 0;
    const shelves = marketStock(state, at, input?.marketDemand).sort((a,b) => b.waiting - a.waiting || requests(b.id) - requests(a.id));
    for (const item of shelves) {
      const count = requests(item.id);
      if (item.stock < item.capacity && item.reserve !== 0) options.push({ task: { kind: 'market', item: item.id },
        label: `补${item.label} · 剩 ${item.stock}/${item.capacity}` + (item.waiting ? ` · ${item.waiting} 位居民等候` : count ? ` · ${count} 位居民需要补给` : '') });
    }
  } else if (job === 'pier' && input?.fishing) {
    const fishing = input.fishing;
    for (const zone of lakeZoneSchema.options) {
      const spot = pierSpot(fishing, zone);
      options.push({ task: { kind: 'pier', zone }, label: `记录${LAKE_ZONES[zone].name} · ${spot.cue}` });
    }
  } else if (job === 'theatre' && input?.theatre) {
    const theatre = input.theatre;
    const label = theatre.phase === 'open' ? `发布到场简报 · ${theatre.attendees.length} 人` : theatre.phase === 'finished' ? '登记本场出席' : theatre.booking ? '发布演出排期' : '登记场地准备情况';
    options.push({ task: { kind: 'theatre', bulletin: bulletinKey(theatre) }, label });
  }
  return options;
}

export function recordWork(state: WorkplaceState, task: Exclude<WorkTask, { kind: 'coffee' }>, at: number, input?: WorkplaceInput) {
  switch (task.kind) {
    case 'market': {
      const item = task.item;
      const { capacity, label } = MARKET_ITEMS[item];
      if (item === 'postcards') {
        (state.stock ??= {})[item] = at;
        return '补满了市集的' + label;
      }
      const stocked = foodStock(state, item);
      const reserve = foodReserve(state, item);
      const moved = Math.min(capacity - stocked, reserve);
      (state.foodStock ??= {})[item] = stocked + moved;
      (state.foodReserve ??= {})[item] = reserve - moved;
      return stocked + moved === capacity ? '补满了市集的' + label : '给市集补了 ' + moved + ' 份' + label;
    }
    case 'pier': {
      const fishing = input!.fishing!;
      const spot = pierSpot(fishing, task.zone);
      const catchResult = fishing.visits.map(visit => visit.result).filter(result => result?.fish).at(-1);
      state.pier = { observedAt: at, zone: task.zone, spotId: spot.id, cue: spot.cue, occupied: fishing.occupied, queued: fishing.queued,
        latestCatch: catchResult && at - catchResult.recordedAt < 300_000 ? catchResult.text : undefined };
      return `巡查${LAKE_ZONES[task.zone].name}并记录了${spot.name}的水情`;
    }
    case 'theatre': {
      const theatre = input!.theatre!;
      const seated = theatre.attendees.length;
      const text = theatre.phase === 'finished' ? `演出已结束，本场实际到场 ${seated} 人。`
        : theatre.phase === 'open' ? `「${theatre.title}」正在演出，已有 ${seated} 人入座。`
          : theatre.booking ? `已确认${theatre.booking.name}，请提前到剧场入口。` : '场地已检查，演出时段待确认。';
      state.theatre = { publishedAt: at, text, bulletin: task.bulletin, opensAt: theatre.booking?.opensAt, closesAt: theatre.booking?.closesAt, seated };
      return `更新了剧场公告。${text}`;
    }
  }
}

export function workplaceView(state: WorkplaceState | undefined, at: number, demand?: FoodDemand) {
  const { pier, theatre } = state ?? {};
  return { market: marketStock(state, at, demand), theatre, pier: pier && { ...pier, spotName: LAKE_SPOTS[pier.spotId].name, fresh: at - pier.observedAt < 90_000 } };
}
