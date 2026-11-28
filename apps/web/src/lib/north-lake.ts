import { z } from 'zod';
import type { CityPoint } from './cafe-geometry';

export const LAKE_ZONES = {
  reeds: { name: '芦苇浅滩', stand: [73.30, 0.09, -191.05] },
  dock: { name: '木码头', stand: [73.65, 0.09, -190] },
  deep: { name: '深水外沿', stand: [73.30, 0.09, -188.95] },
} satisfies Record<string, { name: string; stand: CityPoint }>;
export const lakeZoneSchema = z.enum(['reeds', 'dock', 'deep']);
export type LakeZone = z.infer<typeof lakeZoneSchema>;
export const LAKE_SPOTS = {
  'reed-edge': { zone: 'reeds', name: '苇丛外缘', target: [75.45, -1.31, -193.05], depth: 0.9 },
  'reed-gap': { zone: 'reeds', name: '草间缺口', target: [79.1, -1.31, -193.15], depth: 1.2 },
  'reed-bay': { zone: 'reeds', name: '背风浅湾', target: [78.0, -1.31, -192.55], depth: 1.4 },
  'dock-shade': { zone: 'dock', name: '桥桩阴影', target: [74.95, -1.31, -190.4], depth: 1.8 },
  'dock-edge': { zone: 'dock', name: '木台外缘', target: [77.15, -1.31, -191.18], depth: 2.0 },
  'dock-mooring': { zone: 'dock', name: '泊船外侧', target: [78.65, -1.31, -188.7], depth: 2.4 },
  'deep-ledge': { zone: 'deep', name: '坡折上沿', target: [79.1, -1.31, -187.05], depth: 2.8 },
  'deep-base': { zone: 'deep', name: '坡脚', target: [80.4, -1.31, -186.0], depth: 3.6 },
  'deep-open': { zone: 'deep', name: '开阔水面', target: [82.2, -1.31, -189.3], depth: 4.8 },
} satisfies Record<string, { zone: LakeZone; name: string; target: CityPoint; depth: number }>;
export const lakeSpotSchema = z.enum(['reed-edge', 'reed-gap', 'reed-bay', 'dock-shade', 'dock-edge', 'dock-mooring',
  'deep-ledge', 'deep-base', 'deep-open']);
export type LakeSpot = z.infer<typeof lakeSpotSchema>;

export const LAKE_FISH = {
  bleak: { name: '白条', size: [9, 23], nominal: 17, route: ['reed-edge', 'reed-gap', 'dock-edge'], pull: 15 },
  gudgeon: { name: '麦穗鱼', size: [6, 16], nominal: 12, route: ['reed-gap', 'reed-edge', 'reed-bay'], pull: 9 },
  crucian: { name: '鲫鱼', size: [13, 33], nominal: 24, route: ['reed-bay', 'dock-shade', 'reed-gap'], pull: 22 },
  carp: { name: '鲤鱼', size: [25, 63], nominal: 43, route: ['dock-edge', 'deep-ledge', 'dock-mooring'], pull: 36 },
  koi: { name: '锦鲤', size: [30, 72], nominal: 49, route: ['dock-mooring', 'dock-shade', 'reed-bay'], pull: 30 },
  perch: { name: '河鲈', size: [17, 42], nominal: 30, route: ['dock-shade', 'dock-edge', 'deep-ledge'], pull: 34 },
  catfish: { name: '鲶鱼', size: [28, 78], nominal: 52, route: ['deep-base', 'deep-open', 'dock-mooring'], pull: 42 },
  mandarin: { name: '鳜鱼', size: [22, 58], nominal: 38, route: ['deep-ledge', 'deep-base', 'deep-open'], pull: 40 },
} satisfies Record<string, { name: string; size: [number, number]; nominal: number; route: LakeSpot[]; pull: number }>;
export type FishSpecies = keyof typeof LAKE_FISH;
export type LakeCatch = { species: FishSpecies; lengthCm: number; escaped: boolean };
export const LAKE_FISH_IDS = Object.keys(LAKE_FISH) as FishSpecies[];
export const LAKE_SPOT_IDS = Object.keys(LAKE_SPOTS) as LakeSpot[];

const cityClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const lakeClockLabel = (at: number) => cityClock.format(at);

export function lakeFishAt(species: FishSpecies, at: number) {
  const index = LAKE_FISH_IDS.indexOf(species);
  const interval = 76000 + index * 4700;
  const offset = (index + 1) * 18971;
  const leg = Math.floor((at + offset) / interval);
  const progress = ((at + offset) % interval) / interval;
  const path = LAKE_FISH[species].route;
  const spot = path[leg % path.length]!;
  const next = path[(leg + 1) % path.length]!;
  const start = LAKE_SPOTS[spot].target;
  const end = LAKE_SPOTS[next].target;
  const transit = Math.min(1, Math.max(0, (progress - 0.89) / 0.11));
  const phase = ((at + offset) % 12000) * Math.PI / 6000;
  const radius = LAKE_SPOTS[spot].zone === 'reeds' ? 0.32 : 0.57;
  const x = start[0] + (end[0] - start[0]) * transit + Math.cos(phase) * radius;
  const z = start[2] + (end[2] - start[2]) * transit + Math.sin(phase) * radius;
  const observedAt = at - ((at + offset) % 8500);
  return { species, spot, position: [x, -1.52 - 0.05 * (index % 3), z] as CityPoint,
    nearby: transit < 0.2, observedAt };
}

export function lakeWater(at: number) {
  const schools = LAKE_FISH_IDS.map(species => lakeFishAt(species, at));
  const spots = LAKE_SPOT_IDS.map(id => {
    const seen = schools.filter(fish => fish.spot === id && fish.nearby);
    const observedAt = seen.length ? Math.max(...seen.map(fish => fish.observedAt)) : at - (at % 8500);
    return { id, ...LAKE_SPOTS[id], observedAt,
      cue: seen.length >= 2 ? '多道鱼影交错' : seen.some(fish => LAKE_FISH[fish.species].nominal >= 35) ? '出现较宽的水纹'
        : seen.length ? '有小鱼掠过' : '水面平静' };
  });
  return { observedAt: at, cityClock: lakeClockLabel(at), spots };
}

export function lakeEncounter(spot: LakeSpot, from: number, until: number, seed: number) {
  for (let at = from; at < until; at += 1000) {
    const hits = LAKE_FISH_IDS.filter(species => {
      const fish = lakeFishAt(species, at);
      return fish.nearby && fish.spot === spot;
    });
    const roll = Math.imul(Math.floor(at / 1000) ^ seed, 0x45d9f3b) >>> 0;
    if (hits.length && (roll % 17) < Math.min(6, hits.length * 3)) return { at, species: hits[roll % hits.length]! };
  }
}
