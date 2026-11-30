import { SHARED_CITY_RESIDENT_IDS } from '@agent-republic/domain';

export const CITY_NPC = {
  id: 'P31',
  name: '林遥',
  avatar: 'creator-female',
  asset: 'npc-07.glb',
  originalPath: 'plaza-north',
  start: 'plaza',
  job: 'market',
  hobby: 'photo',
  style: 'social',
  firstShiftDelay: 0,
} as const;

export const CAFE_OWNER = {
  id: 'P32', name: '阿棠', avatar: 'service', asset: 'agent-06.glb', start: 'plaza',
  job: 'cafe', hobby: 'run', style: 'solo', firstShiftDelay: 0,
} as const;

export const PIER_FISHER = {
  id: 'P33', name: '阿澄', avatar: 'creator-male', asset: 'npc-04.glb', start: 'pier',
  job: 'pier', hobby: null, style: 'solo', firstShiftDelay: 95_000,
} as const;

export const CITY_NPCS = [CITY_NPC, CAFE_OWNER, PIER_FISHER];
export const SHARED_SIMULATION_RESIDENT_IDS = [...SHARED_CITY_RESIDENT_IDS, ...CITY_NPCS.map(npc => npc.id)];

export function cityNpc(id: string) {
  return CITY_NPCS.find(npc => npc.id === id);
}

export function cityNpcNames(text: string) {
  return text.replace(/\b(P3[1-3]) 号/g, (label, id: string) => cityNpc(id)?.name ?? label);
}
