import { SHARED_CITY_RESIDENT_IDS } from '@agent-republic/domain';

export const CITY_NPC = {
  id: 'P31',
  name: '林遥',
  avatar: 'creator-female',
  asset: 'npc-07.glb',
  originalPath: 'plaza-north',
} as const;

export const SHARED_SIMULATION_RESIDENT_IDS = [...SHARED_CITY_RESIDENT_IDS, CITY_NPC.id];
