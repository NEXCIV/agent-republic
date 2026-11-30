import type { SharedPilotMoveRequest, SharedPilotPlaceId, SharedPilotResidentId } from '@agent-republic/domain';
import { SHARED_CITY_PLACES as CITY_PLACES, type CityDestination } from './city-movement';
import { hobbyDuration, makeHobbyActivity, type OwnHobbyView } from './shared-pilot-hobbies';

export const IDLE_PAUSE_MS = 12_000;
const FREE_TIME_PLACES = ['plaza', 'cafe', 'works', 'forum', 'governance', 'pier'] as const;
const BEFORE_WORK_MS = 8_000;
const MAX_LEISURE_TRIP_MS = 75_000;

type Walk = Pick<SharedPilotMoveRequest, 'action' | 'destination'>;
export function freeTimeChoices(actor: SharedPilotResidentId, hobby: OwnHobbyView, energy: number, hungry: boolean, place: SharedPilotPlaceId,
  remainingMs: number, travelTime: (target: CityDestination) => number | undefined) {
  const limit = Math.min(MAX_LEISURE_TRIP_MS, remainingMs - BEFORE_WORK_MS);
  if (limit <= 0) return [];
  const previous = hobby.records.at(-1);
  const hobbies = hobby.freeOptions.flatMap(({ label, command }) => {
    if (command.hobby === 'run' && (hungry || energy < 70)) return [];
    const activity = makeHobbyActivity(actor, command, 0, '');
    const [x, , z] = activity.point;
    const travel = travelTime({ x, z });
    if (travel === undefined || travel + hobbyDuration(activity) > limit) return [];
    const newPlace = command.site ? !hobby.progress.sites.includes(command.site) : !hobby.progress.routes.includes(command.route ?? 'plaza');
    const reason = newPlace ? '空档够用，想试试还没体验过的地点或路线' : '离这里不远，空档够做完再回来';
    return [{ label, reason, command, score: travel + (command.hobby === 'run' ? 6_000 : 0)
      + (newPlace ? 0 : 12_000) + (activity.label === previous?.label ? 24_000 : 0) }];
  });
  const walks = FREE_TIME_PLACES.flatMap(destination => {
    if (destination === place) return [];
    const travel = travelTime({ place: destination });
    if (travel === undefined || travel < 2_000 || travel > limit) return [];
    const command: Walk = { action: 'moveTo', destination: { place: destination } };
    return [{ label: '去' + CITY_PLACES[destination] + '走走',
      reason: '这段空档还能走到附近，想换个地方看看', command, score: travel + 18_000 }];
  });
  return [...hobbies, ...walks].sort((a, b) => a.score - b.score).map(({ label, reason, command }) => ({ label, reason, command }));
}
