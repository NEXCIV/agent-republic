import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';
import { CityLedger, residentCash } from '../src/lib/shared-pilot-ledger';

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
    chooseFirstHomeGoal() {
      const { session } = store.claim({ name: '小禾', avatar: 'citizen' }, ['01'], '');
      store.lifeAction(session, { action: 'setLifeGoal', goal: 'firstHome', requestId: randomUUID() }, ['01']);
      store.lifeAction(session, { action: 'setRoutine', enabled: true, requestId: randomUUID() }, ['01']);
      return () => store.profileLife(session, ['01']).routine.next?.command;
    },
    time: (at: number) => { now = at; },
    setSavedBalance(tickets: number) {
      const db = new DatabaseSync(file);
      try {
        db.exec('BEGIN');
        const wallet = residentCash('01');
        const previous = db.prepare('SELECT cents FROM shared_pilot_ledger_balances WHERE account=?').get(wallet);
        const delta = tickets * 100 - Number(previous?.cents ?? 0);
        new CityLedger(db).move(delta < 0 ? wallet : null, delta < 0 ? null : wallet, Math.abs(delta), now, 'fixture_balance');
        const update = db.prepare(`UPDATE shared_pilot_social SET state=json_set(state, '$.life.tickets."01"', ?)
          WHERE id=1 AND json_type(state, '$.life.careers')='object'`).run(tickets);
        expect(update.changes).toBe(1);
        db.exec('COMMIT');
      } finally { db.close(); }
    },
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

it('keeps the first home out of reach after four shifts and preserves a fully paid deed on moving', () => {
  const p = pilot();
  try {
    p.act(p.host, 'applyJob', { jobId: 'works' });
    for (let shift = 0; shift < 4; shift++) {
      p.act(p.host, 'startShift');
      const end = p.view().life.careers['01'].shift!.endsAt;
      p.time(end + 35_000);
    }
    expect(p.view().lifeSelf.budget.balance).toBe(36);
    expect(() => p.act(p.host, 'buyHome', { homeId: 'garden' })).toThrow();
    expect(p.view().lifeSelf.budget.balance).toBe(36);
    p.setSavedBalance(6000);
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

it.each([['garden', 3, 6000], ['north', 5, 18000], ['skyline', 9, 60000]] as const)(
  'offers %s at its period rent and allows any wallet with the full purchase price', (homeId, rent, price) => {
    const p = pilot();
    try {
      p.act(p.host, 'applyJob', { jobId: 'works' });
      const housing = () => p.view().lifeSelf.housing;
      expect(housing().homes.find(home => home.id === homeId)).toMatchObject({ rent, price });
      p.setSavedBalance(price - 1);
      expect(housing().options.some(({ command }) => command.action === 'buyHome' && command.homeId === homeId)).toBe(false);
      expect(() => p.act(p.host, 'buyHome', { homeId })).toThrow();
      expect(p.view().lifeSelf.budget.balance).toBe(price - 1);
      p.setSavedBalance(price);
      const offer = housing().options.find(({ command }) => command.action === 'buyHome' && command.homeId === homeId);
      expect(offer).toBeDefined();
      p.act(p.host, 'buyHome', { homeId });
      expect(p.view().lifeSelf.budget.balance).toBe(0);
      expect(housing().residence).toBe(homeId);
    } finally { p.close(); }
  });

it('keeps two hot meals in reserve when autonomously buying at the new price', () => {
  const p = pilot();
  try {
    const next = p.chooseFirstHomeGoal();
    p.setSavedBalance(6009);
    expect(next()?.action).not.toBe('buyHome');
    p.setSavedBalance(6010);
    expect(next()).toMatchObject({ action: 'buyHome', homeId: 'garden' });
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
