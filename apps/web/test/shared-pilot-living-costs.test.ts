import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';

function pilot() {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-living-costs-'));
  const file = join(directory, 'world.sqlite');
  let now = 100_000;
  let store = new SharedPilotStore(file, () => now);
  const host = store.issueCredential('01').token;
  const guest = store.issueCredential('02').token;
  return {
    host, guest, view: (token = host) => store.observe(token),
    act: (token: string, action: string, fields = {}) => store.lifeAction(token, { action, requestId: randomUUID(), ...fields }),
    time: (at: number) => { now = at; },
    reopen: () => { store.close(); store = new SharedPilotStore(file, () => now); },
    close: () => { store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

it('offers three addresses and refuses an unaffordable purchase without losing the lease', () => {
  const p = pilot();
  try {
    expect(p.view().lifeSelf.housing.homes).toHaveLength(3);
    p.act(p.host, 'rentHome', { homeId: 'skyline' });
    expect(p.view().lifeSelf.budget.balance).toBe(3);
    p.time(p.view().residents[0]!.movement!.arrivesAt);
    expect(() => p.act(p.host, 'buyHome', { homeId: 'skyline' })).toThrow();
    p.reopen();
    expect(p.view().lifeSelf.housing.lease?.homeId).toBe('skyline');
    expect(p.view().lifeSelf.budget.balance).toBe(3);
  } finally { p.close(); }
});

it('buys a home from shift earnings, retains the deed and can return after renting elsewhere', () => {
  const p = pilot();
  try {
    p.act(p.host, 'applyJob', { jobId: 'works' });
    for (let shift = 0; shift < 4; shift++) {
      p.act(p.host, 'startShift');
      const end = p.view().life.careers['01'].shift!.endsAt;
      p.time(end + 35_000);
    }
    expect(p.view().lifeSelf.budget.balance).toBe(36);
    const fields = { homeId: 'garden', requestId: randomUUID() };
    p.act(p.host, 'buyHome', fields);
    p.act(p.host, 'buyHome', fields);
    expect(p.view().lifeSelf.budget.balance).toBe(0);
    p.reopen();
    p.time(p.view().residents[0]!.movement!.arrivesAt + 360_001);
    expect(p.view().lifeSelf.housing).toMatchObject({ residence: 'garden' });
    expect(p.view(p.guest).lifeSelf.housing.homes.some(home => home.owned)).toBe(false);
    expect(() => p.act(p.host, 'buyHome', { homeId: 'garden' })).toThrow();
    p.act(p.host, 'restAtHome');
    p.time(p.view().lifeSelf.housing.rest!.endsAt);
    expect(p.view().lifeSelf.routine.energy).toBe(65);
    p.act(p.host, 'startShift');
    p.time(p.view().life.careers['01'].shift!.endsAt);
    p.act(p.host, 'rentHome', { homeId: 'north' });
    p.time(p.view().residents[0]!.movement!.arrivesAt);
    p.act(p.host, 'moveHome', { homeId: 'garden' });
    expect(p.view().lifeSelf.housing.residence).toBe('garden');
    expect(p.view().lifeSelf.budget.balance).toBe(1);
  } finally { p.close(); }
});

it('settles a solo restaurant meal only on arrival, including after restart', () => {
  const p = pilot();
  try {
    expect(() => p.act(p.host, 'orderMeal', { meal: 'supper', price: 0 })).toThrow();
    const fields = { meal: 'lunch', requestId: randomUUID() };
    p.act(p.host, 'orderMeal', fields);
    const arrival = p.view().residents[0]!.movement!.arrivesAt;
    expect(p.view().lifeSelf.budget.balance).toBe(12);
    p.reopen();
    p.time(arrival);
    p.act(p.host, 'orderMeal', fields);
    const own = p.view().lifeSelf;
    expect(own.budget.balance).toBe(7);
    expect(own.routine.hunger).toBe(0);
    expect(own.routine.entries.at(-1)?.ticketChange).toBe(-5);
  } finally { p.close(); }
});

it.each([['treat', 10], ['date', 12]] as const)('only charges the host for an accepted %s after both residents arrive', (verb, price) => {
  const p = pilot();
  try {
    const { offerId } = p.act(p.host, 'socialOffer', { target: '02', verb });
    expect(() => p.act(p.host, 'socialReply', { offerId, decision: 'accept' })).toThrow();
    expect(p.view().lifeSelf.budget.balance).toBe(12);
    p.act(p.guest, 'socialReply', { offerId, decision: 'decline' });
    expect(p.view().lifeSelf.budget.balance).toBe(12);
    p.time(200_000);
    const second = p.act(p.host, 'socialOffer', { target: '02', verb });
    p.act(p.guest, 'socialReply', { offerId: second.offerId, decision: 'accept' });
    const end = p.view().life.outing!.endsAt;
    p.time(end - 1);
    expect(p.view().lifeSelf.relationship.trust).toBe(0);
    p.reopen();
    p.time(end);
    expect(p.view().lifeSelf.budget.balance).toBe(12 - price);
    expect(p.view(p.guest).lifeSelf.budget.balance).toBe(12);
    expect(p.view(p.guest).lifeSelf.routine.mood?.kind).toBe('pleased');
    expect(p.view(p.guest).lifeSelf.relationship.trust).toBeGreaterThan(0);
    expect(p.view().lifeSelf.budget.balance).toBe(12 - price);
  } finally { p.close(); }
});
