import type { SharedPilotPlaceId } from '@agent-republic/domain';
import west from '../../public/nexciv-walk/west-route.json';
import shore from '../../public/nexciv-walk/lakeshore-route.json';
import { CAFE_STALL, type CityPoint } from './cafe-geometry';
import { routeDistance } from './city-movement';

type PhotoSpot = { label: string; place: SharedPilotPlaceId; point: CityPoint; facing: CityPoint; guidePoint: CityPoint };

export const HOBBY_PHOTO_SPOTS = {
  plaza: { label: '中央广场地标', place: 'plaza', point: [-3.765, 0.207, 21.682], facing: [0, 0.207, 0],
    guidePoint: [-4.706, 0.207, 21.753] },
  cafe: { label: '咖啡街摊位', place: 'cafe', point: [10.95, 0.184, 70.05], facing: CAFE_STALL,
    guidePoint: [12.60, 0.184, 70.85] },
  pier: { label: '北岸码头湖景', place: 'pier', point: [71, 0.09, -184.5], facing: [71, 0.09, -230],
    guidePoint: [71, 0.09, -183.5] },
} satisfies Record<string, PhotoSpot>;

export const HOBBY_RUN_PLACE = 'plaza' satisfies SharedPilotPlaceId;

// This stretch of the west survey stays on the central plaza pedestrian apron.
const plazaRun = west.points.slice(0, 37).map(([x, y, z]): CityPoint => [x!, y!, z!]);
export const HOBBY_RUN_LOOP: CityPoint[] = [...plazaRun, ...plazaRun.slice(0, -1).reverse()];
export const HOBBY_RUN_METRES = HOBBY_RUN_LOOP.reduce((metres, point, index, points) =>
  metres + (index > 0 ? routeDistance(points[index - 1]!, point) : 0), 0);

export const HOBBY_GUIDE_ORIGIN: CityPoint = [-13.317, 0.18, 22.244];
export const HOBBY_GUIDE_RUN_START: CityPoint = [0.8, 0.207, 21.8];

const waterfront = shore.points.slice(-84, -22).map(([x,y,z]): CityPoint => [x!,y!,z!]);
const waterfrontLoop = [...waterfront, ...waterfront.slice(0,-1).reverse()];
export const RUN_ROUTES = {
  plaza: { label: '中央广场跑步', place: HOBBY_RUN_PLACE, points: HOBBY_RUN_LOOP, metres: HOBBY_RUN_METRES },
  shore: { label: '北岸滨水折返跑', place: 'pier', points: waterfrontLoop,
    metres: waterfrontLoop.slice(1).reduce((m, p, i) => m + routeDistance(waterfrontLoop[i]!, p), 0) },
} as const;
export type RunRoute = keyof typeof RUN_ROUTES;
export const OUTINGS = {
  'plaza-photo': { hobby: 'photo', site: 'plaza', label: HOBBY_PHOTO_SPOTS.plaza.label },
  'cafe-photo': { hobby: 'photo', site: 'cafe', label: HOBBY_PHOTO_SPOTS.cafe.label },
  'pier-photo': { hobby: 'photo', site: 'pier', label: HOBBY_PHOTO_SPOTS.pier.label },
  'plaza-run': { hobby: 'run', route: 'plaza', label: RUN_ROUTES.plaza.label },
  'shore-run': { hobby: 'run', route: 'shore', label: RUN_ROUTES.shore.label },
} as const;
export type Outing = keyof typeof OUTINGS;
