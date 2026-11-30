// At this rate one city minute takes ten seconds on the server.
export const CITY_MINUTE_MS = 10_000;
export const CITY_HOUR_MS = 60 * CITY_MINUTE_MS;
export const CITY_DAY_MS = 24 * CITY_HOUR_MS;
const CITY_EPOCH = Date.UTC(2026, 0, 5); // Monday, city day 1.
const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function cityDay(at: number) {
  return Math.floor((at - CITY_EPOCH) / CITY_DAY_MS);
}

function weekday(day: number) {
  return ((day % 7) + 7) % 7;
}

export function cityClockLabel(at: number) {
  const day = cityDay(at);
  const minutes = Math.floor((at - (CITY_EPOCH + day * CITY_DAY_MS)) / CITY_MINUTE_MS);
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return WEEKDAYS[weekday(day)] + ' ' + hours + ':' + String(minutes % 60).padStart(2, '0');
}

export function nextCityWorkStart(at: number, earliest: number) {
  const candidate = Math.max(at, earliest);
  let day = cityDay(candidate);
  const index = weekday(day);
  if (index >= 5) day += 7 - index;
  return Math.max(candidate, CITY_EPOCH + day * CITY_DAY_MS + 8 * CITY_HOUR_MS);
}

export function nextCityWorkDay(at: number) {
  return nextCityWorkStart(CITY_EPOCH + (cityDay(at) + 1) * CITY_DAY_MS, 0);
}

// The existing scenario fixtures replay the original short actions. The shared
// city uses the public clock unless a test explicitly selects that fixture.
export function shortLifeFixture() {
  return process.env.VITEST === 'true' && process.env.NEXCIV_TEST_SHORT_LIFE === '1';
}
