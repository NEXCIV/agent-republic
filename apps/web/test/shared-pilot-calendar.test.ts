import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CITY_DAY_MS, CITY_HOUR_MS, cityClockLabel } from '../src/lib/shared-pilot-clock';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';

const monday = Date.UTC(2026, 0, 5);
const dayAt = (day: number, hour: number) => monday + day * CITY_DAY_MS + hour * CITY_HOUR_MS;

function city() {
  vi.stubEnv('NEXCIV_TEST_SHORT_LIFE', '0');
  const folder = mkdtempSync(join(tmpdir(), 'nexciv-calendar-'));
  const file = join(folder, 'city.sqlite');
  let now = monday;
  let store = new SharedPilotStore(file, () => now);
  let token = store.issueCredential('01', 2 * CITY_DAY_MS).token;
  let guest = store.issueCredential('02', 2 * CITY_DAY_MS).token;
  const view = () => store.observe(token);
  const act = (action: string, fields = {}) => store.lifeAction(token, { action, requestId: randomUUID(), ...fields });
  const moveArrival = () => view().residents.find(resident => resident.residentId === '01')?.movement?.arrivesAt;
  return {
    act, view,
    at: (at: number) => { now = at; },
    reopen: () => {
      store.close();
      store = new SharedPilotStore(file, () => now);
      token = store.issueCredential('01', 2 * CITY_DAY_MS).token;
      guest = store.issueCredential('02', 2 * CITY_DAY_MS).token;
    },
    accept: (offerId: string) => store.lifeAction(guest, { action: 'socialReply', requestId: randomUUID(), decision: 'accept', offerId }),
    guestBalance: () => store.observe(guest).lifeSelf.budget.balance,
    orderMeal(meal: 'snack' | 'lunch' | 'supper') {
      act('orderMeal', { meal });
      now = moveArrival() ?? now;
      return view();
    },
    close() {
      store.close();
      rmSync(folder, { recursive: true, force: true });
      vi.unstubAllEnvs();
    },
  };
}

it('closes seven days of rent and meals against exactly five weekday shifts', () => {
  const p = city();
  try {
    expect(cityClockLabel(dayAt(0, 8))).toBe('周一 08:00');
    expect(cityClockLabel(dayAt(6, 23) + 10_000)).toBe('周日 23:01');
    expect(cityClockLabel(dayAt(7, 0))).toBe('周一 00:00');
    expect(p.view().lifeSelf.housing.homes.map(home => home.rent)).toEqual([5, 15, 60]);
    expect(p.view().lifeSelf.dining.menu.map(meal => meal.price)).toEqual([2, 5, 12]);
    expect(() => p.act('rentHome', { homeId: 'skyline' })).toThrow();
    p.act('applyJob', { jobId: 'works' });
    expect(() => p.act('startShift')).toThrow();

    for (let day = 0; day < 7; day++) {
      p.at(dayAt(day, day === 0 ? 7 : 6.5));
      p.reopen();
      const beforeRent = p.view().lifeSelf.budget.balance;
      p.act('rentHome', { homeId: 'garden' });
      expect(p.view().lifeSelf.housing.lease?.paidThrough).toBe(dayAt(day + 1, 7));
      expect(p.view().lifeSelf.budget.balance).toBe(beforeRent - 5);
      p.at(dayAt(day, 7.5));
      p.orderMeal('snack');

      p.at(dayAt(day, 8));
      if (day < 5) {
        const beforeShift = p.view().lifeSelf.budget.balance;
        p.act('startShift');
        const shift = p.view().life.careers['01'].shift!;
        expect(shift.endsAt - shift.arrivesAt).toBe(80 * 60_000);
        p.at(shift.endsAt - 1);
        expect(p.view().lifeSelf.budget.balance).toBe(beforeShift);
        p.reopen();
        p.at(shift.endsAt);
        expect(p.view().lifeSelf.budget.balance).toBe(beforeShift + 30);
        expect(p.view().lifeSelf.budget.balance).toBe(beforeShift + 30);
        p.act('quitJob');
        p.act('applyJob', { jobId: 'works' });
        expect(() => p.act('startShift')).toThrow();
      } else {
        expect(() => p.act('startShift')).toThrow();
      }
      p.at(dayAt(day, 17));
      p.orderMeal('lunch');
      p.at(dayAt(day, 21));
      p.orderMeal('lunch');
    }

    const final = p.view();
    expect(final.life.careers['01'].experience).toBe(5);
    expect(final.lifeSelf.budget.balance).toBe(12 + 150 - 84 - 35);
    p.reopen();
    p.at(dayAt(7, 9));
    const returned = p.view();
    expect(returned.lifeSelf.housing.lease).toBeUndefined();
    expect(returned.lifeSelf.budget.balance).toBe(43);
  } finally { p.close(); }
});

it('honors the amount owed for an invitation accepted across a restart', () => {
  const p = city();
  try {
    p.act('applyJob', { jobId: 'works' });
    p.at(dayAt(0, 8));
    p.act('startShift');
    p.at(p.view().life.careers['01'].shift!.endsAt);
    const { offerId } = p.act('socialOffer', { target: '02', verb: 'date' });
    expect(offerId).toBeDefined();
    expect(p.view().lifeSelf.outbox.at(-1)?.bill).toBe(24);
    p.accept(offerId!);
    const settlesAt = p.view().life.outing!.endsAt;
    p.reopen();
    expect(p.view().lifeSelf.budget.balance).toBe(42);
    p.at(settlesAt);
    expect(p.view().lifeSelf.budget.balance).toBe(18);
    expect(p.guestBalance()).toBe(12);
  } finally { p.close(); }
});

it('carries a prepaid lease and the accepted wage through the calendar rollout', () => {
  const p = city();
  try {
    vi.stubEnv('NEXCIV_TEST_SHORT_LIFE', '1');
    p.at(dayAt(0, 8));
    p.act('rentHome', { homeId: 'garden' });
    const { lease } = p.view().lifeSelf.housing;
    expect(lease?.paidThrough).toBe(dayAt(0, 8) + 360_000);
    p.at(p.view().residents.find(resident => resident.residentId === '01')?.movement?.arrivesAt ?? dayAt(0, 8));
    p.act('applyJob', { jobId: 'works' });
    p.act('startShift');
    const endsAt = p.view().life.careers['01'].shift!.endsAt;
    vi.stubEnv('NEXCIV_TEST_SHORT_LIFE', '0');
    p.reopen();
    expect(p.view().lifeSelf.housing.lease).toEqual(lease);
    expect(p.view().life.careers['01'].shift?.endsAt).toBe(endsAt);
    p.at(endsAt);
    expect(p.view().lifeSelf.budget.balance).toBe(15);
  } finally { p.close(); }
});
