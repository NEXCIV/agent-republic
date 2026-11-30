import type { SharedPilotPlaceId, SharedPilotResidentId as Resident } from '@agent-republic/domain';
import { SHARED_CITY_PLACES as CITY_PLACES } from './city-movement';
import { dialogueKey } from './shared-pilot-dialogue';
import { HOMES, type HomeId } from './shared-pilot-housing';

export type EncounterPlace = SharedPilotPlaceId | HomeId;
type Encounter = { place: EncounterPlace; at: number };
type NeighborPair = {
  first?: Encounter;
  greeted?: true;
  talkedAt?: number;
  activity?: { label: string; at: number };
  covers?: Partial<Record<Resident, number>>;
};
export type Neighborhood = Record<string, NeighborPair>;

export function neighborPair(state: Neighborhood, a: Resident, b: Resident) {
  return state[dialogueKey(a, b)] ??= {};
}

export function recordEncounter(state: Neighborhood, a: Resident, b: Resident, place: EncounterPlace, at: number) {
  const pair = neighborPair(state, a, b);
  if (pair.first) return false;
  pair.first = { place, at };
  return true;
}

export function encounterLabel(place: EncounterPlace) {
  if (place === 'garden' || place === 'north' || place === 'skyline') return HOMES[place].label;
  return CITY_PLACES[place];
}

export function forgetNeighbors(state: Neighborhood, actor: Resident, peers: readonly Resident[]) {
  for (const peer of peers) delete state[dialogueKey(actor, peer)];
}

export function neighborView(state: Neighborhood | undefined, actor: Resident, peer: Resident) {
  const pair = state?.[dialogueKey(actor, peer)];
  if (!pair) return;
  return {
    first: pair.first, greeted: pair.greeted ?? false, talkedAt: pair.talkedAt, activity: pair.activity,
    coveredForMe: pair.covers?.[peer] ?? 0, coveredForThem: pair.covers?.[actor] ?? 0,
  };
}

export function neighborsOf(state: Neighborhood | undefined, actor: Resident, peers: readonly Resident[]) {
  return Object.fromEntries(peers.filter(peer => peer !== actor).flatMap(peer => {
    const known = neighborView(state, actor, peer);
    return known ? [[peer, known]] : [];
  })) as Partial<Record<Resident, NonNullable<ReturnType<typeof neighborView>>>>;
}
