import { z } from 'zod';
import { LAKE_SPOTS, LAKE_ZONES, lakeZoneSchema, type LakeSpot, type LakeZone } from './north-lake';
import { COFFEE_MENU } from './shared-pilot-cafe';
import type { FishingVisits } from './shared-pilot-fishing';
import type { sharedTheatreView } from './shared-pilot-civic';

export const MARKET_ITEMS = {
  bread: { label: '面包', capacity: 6, initial: 2, demandMs: 70_000 },
  fruit: { label: '时令水果', capacity: 5, initial: 0, demandMs: 110_000 },
  postcards: { label: '城市明信片', capacity: 6, initial: 3, demandMs: 150_000 },
} as const;
const marketItem = z.enum(['bread', 'fruit', 'postcards']);
type Item = z.infer<typeof marketItem>;

export const workTaskSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('coffee'), orderId: z.string().regex(/^coffee-[1-9][0-9]{0,14}$/) }).strict(),
  z.object({ kind: z.literal('market'), item: marketItem }).strict(),
  z.object({ kind: z.literal('pier'), zone: lakeZoneSchema }).strict(),
  z.object({ kind: z.literal('theatre'), bulletin: z.string().regex(/^(available|negotiating|cancelled|scheduled|open|finished):[0-9]{1,16}$/) }).strict(),
]);
export type WorkTask = z.infer<typeof workTaskSchema>;
type Fishing = ReturnType<FishingVisits['view']>;
type Theatre = ReturnType<typeof sharedTheatreView>;
export type WorkplaceInput = { orders?: { id: string; drink: keyof typeof COFFEE_MENU }[]; fishing?: Fishing; theatre?: Theatre };
type PierReport = { observedAt: number; zone: LakeZone; spotId: LakeSpot; cue: string; occupied: boolean; queued: number; latestCatch?: string };
type TheatreReport = { publishedAt: number; bulletin: string; text: string; opensAt?: number; closesAt?: number; seated: number };
export type WorkplaceState = {
  stock?: Partial<Record<Item, number>>;
  pier?: PierReport;
  theatre?: TheatreReport;
};

const marketStock = (state: WorkplaceState | undefined, at: number) => marketItem.options.map(id => {
  const { capacity, initial, demandMs, label } = MARKET_ITEMS[id];
  const replenishedAt = state?.stock?.[id];
  const stock = replenishedAt === undefined ? initial : Math.max(0, capacity - Math.floor((at - replenishedAt) / demandMs));
  return { id, label, stock, capacity, demandMs };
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
    for (const item of marketStock(state, at)) {
      if (item.stock < item.capacity) options.push({ task: { kind: 'market', item: item.id },
        label: `补${item.label} · 剩 ${item.stock}/${item.capacity}` });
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
    case 'market':
      (state.stock ??= {})[task.item] = at;
      return `补满了市集的${MARKET_ITEMS[task.item].label}`;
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

export function workplaceView(state: WorkplaceState | undefined, at: number) {
  const { pier, theatre } = state ?? {};
  return { market: marketStock(state, at), theatre, pier: pier && { ...pier, spotName: LAKE_SPOTS[pier.spotId].name, fresh: at - pier.observedAt < 90_000 } };
}
