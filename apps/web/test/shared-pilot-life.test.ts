import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { modelChoices } from '../src/lib/shared-pilot-model';
import { SharedPilotStore } from '../src/lib/shared-pilot-store';
import { foodStock, migrateFoodStock, type WorkplaceState } from '../src/lib/shared-pilot-workplaces';

it('converts the remaining food in a legacy shelf without refilling on subsequent loads', () => {
  const saved: WorkplaceState = { stock: { bread: 100_000, fruit: 100_000, postcards: 100_000 } };
  expect(migrateFoodStock(saved, 320_000)).toBe(true);
  expect(foodStock(saved, 'bread')).toBe(3);
  expect(foodStock(saved, 'fruit')).toBe(3);
  expect(saved.stock).toEqual({ postcards: 100_000 });
  expect(migrateFoodStock(saved, 1_000_000)).toBe(false);
  expect(foodStock(saved, 'fruit')).toBe(3);
});

it('validates jobs, reaches the workplace, settles experience once, and can take leave or change jobs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-job-'));
  const file = join(directory, 'pilot.sqlite');
  let now = 100_000;
  let store = new SharedPilotStore(file, () => now);
  try {
    const actor = store.issueCredential('01').token;
    const act = (action: string, fields = {}) => store.lifeAction(actor, { action, requestId: randomUUID(), ...fields });
    expect(() => act('startShift')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => act('applyJob', { jobId: 'cafe', residentId: '02' })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(() => store.lifeAction('wrong', { action: 'applyJob', jobId: 'cafe', requestId: randomUUID() })).toThrow(expect.objectContaining({ code: 'AUTH_REQUIRED' }));
    expect(modelChoices(store.observe(actor)).find(choice => choice.id === 'life:applyJob:cafe')?.command)
      .toMatchObject({ action: 'applyJob', jobId: 'cafe' });
    act('applyJob', { jobId: 'cafe' });
    const command = { action: 'startShift', requestId: randomUUID() };
    const receipt = store.lifeAction(actor, command);
    expect(store.lifeAction(actor, command)).toEqual(receipt);
    const shift = store.observe(actor).life.careers['01'].shift!;
    expect(shift.stage).toBe('travelling');
    expect(() => act('workStep', { step: 0 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => act('quitJob')).toThrow(expect.objectContaining({ code: 'BUSY' }));
    now = shift.arrivesAt;
    expect(store.observe(actor).life.careers['01'].shift?.stage).toBe('working');
    expect(modelChoices(store.observe(actor)).find(choice => choice.id === 'life:work:0')?.command)
      .toMatchObject({ action: 'workStep', step: 0 });
    expect(() => act('workStep', { step: 1 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    act('workStep', { step: 0 });
    expect(() => act('workStep', { step: 0 })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => store.moveTo(actor, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } })).toThrow(expect.objectContaining({ code: 'BUSY' }));
    store.close();
    store = new SharedPilotStore(file, () => now);
    now = shift.endsAt;
    expect(store.observe(actor).life.careers['01']).toMatchObject({ jobId: 'cafe', experience: 1, completedTasks: 1, shift: { stage: 'completed' } });
    expect(store.observe(actor).life.events.filter(event => event.kind === 'SHIFT_FINISHED')).toHaveLength(1);
    act('takeJobLeave');
    expect(() => act('startShift')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    act('quitJob');
    act('applyJob', { jobId: 'works' });
    expect(store.observe(actor).lifeSelf).toMatchObject({ experience: { cafe: 1, works: 0 } });
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('turns an accepted social invitation into two real arrivals before it improves the relationship', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-outing-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const a = store.issueCredential('01').token;
    const b = store.issueCredential('02').token;
    const invite = store.lifeAction(a, { action: 'socialOffer', target: '02', verb: 'invite', requestId: randomUUID() });
    const command = { action: 'socialReply', decision: 'accept', offerId: invite.offerId, requestId: randomUUID() };
    store.lifeAction(b, command);
    const crossing = store.observe(a);
    expect(crossing.lifeSelf.relationship.trust).toBe(0);
    expect(crossing.residents.map(person => person.movement?.destination.place)).toEqual(['cafe', 'cafe']);
    now = crossing.life.outing!.endsAt - 1;
    expect(store.observe(b).life.outing).toBeDefined();
    now++;
    expect(store.observe(a).lifeSelf.relationship.trust).toBeGreaterThan(0);
    expect(store.observe(a).life.outing).toBeUndefined();
    expect(store.observe(b).life.events.filter(item => item.verb === 'invite')).toHaveLength(1);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('changes shared stock from an on-site market shift and keeps the change across a restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-market-job-'));
  const file = join(directory, 'pilot.sqlite');
  let now = 100_000;
  let store = new SharedPilotStore(file, () => now);
  try {
    const token = store.issueCredential('01').token;
    const peer = store.issueCredential('02').token;
    const restock = { action: 'workShift', task: { kind: 'market', item: 'fruit' }, requestId: randomUUID() };
    const act = (action: string, args = {}) => store.lifeAction(token, { action, requestId: randomUUID(), ...args });
    act('applyJob', { jobId: 'market' });
    act('startShift');
    expect(() => store.lifeAction(token, restock)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const view = store.observe(token);
    expect(view.residents[0]?.movement?.name).toContain('市集');
    expect(view.events.at(-1)?.locationLabel).toBe('街角市集');
    now = view.life.careers['01'].shift!.arrivesAt;
    expect(store.observe(peer).life.workplaces.market.find(({ id }) => id === 'fruit')?.stock).toBe(0);
    expect(modelChoices(store.observe(token)).some(choice => choice.id === 'life:work:market:fruit')).toBe(true);
    expect(() => store.lifeAction(peer, restock)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const receipt = store.lifeAction(token, restock);
    expect(store.lifeAction(token, restock)).toEqual(receipt);
    expect(() => act('workShift', { task: { kind: 'market', item: 'bread' } })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const stock = store.observe(peer).life.workplaces.market.find(({ id }) => id === 'fruit')!;
    expect(stock.stock).toBe(stock.capacity);
    store.close();
    store = new SharedPilotStore(file, () => now);
    expect(store.observe(peer).life.workplaces.market.find(({ id }) => id === 'fruit')).toEqual(stock);
    now += 120_000;
    expect(store.observe(peer).life.workplaces.market.find(({ id }) => id === 'fruit')).toEqual(stock);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('assigns an actual coffee order to the worker once and shows the earlier pickup to the customer', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-coffee-job-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const worker = store.issueCredential('02').token;
    const customer = store.issueCredential('01').token;
    const act = (action: string, args = {}) => store.lifeAction(worker, { action, requestId: randomUUID(), ...args });
    act('applyJob', { jobId: 'cafe' });
    const order = store.orderCoffee(customer, { action: 'orderCoffee', drink: 'americano', requestId: randomUUID() });
    now = order.arrivesAt - 1000;
    act('startShift');
    now = Math.max(order.arrivesAt, store.observe(worker).life.careers['02'].shift!.arrivesAt);
    const waiting = store.observe(customer).cafe.orders[0]!;
    expect(() => act('workShift', { task: { kind: 'coffee', orderId: 'coffee-333' } })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    act('workShift', { task: { kind: 'coffee', orderId: waiting.id } });
    const served = store.observe(customer).cafe.orders[0]!;
    expect(served.preparedBy).toBe('02');
    expect(served.readyAt).toBeLessThan(waiting.readyAt!);
    expect(() => act('workShift', { task: { kind: 'coffee', orderId: waiting.id } })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('publishes a pier report using water and fishing state at the time of the shift', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-pier-job-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const worker = store.issueCredential('01').token;
    const peer = store.issueCredential('02').token;
    const act = (action: string, args = {}) => store.lifeAction(worker, { action, requestId: randomUUID(), ...args });
    act('applyJob', { jobId: 'pier' });
    act('startShift');
    now = store.observe(worker).life.careers['01'].shift!.arrivesAt;
    const water = store.observe(peer).fishing.water;
    expect(() => act('workShift', { task: { kind: 'pier', zone: 'open-ocean' } })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    act('workShift', { task: { kind: 'pier', zone: 'dock' } });
    const report = store.observe(peer).life.workplaces.pier!;
    expect(report).toMatchObject({ zone: 'dock', observedAt: now, occupied: false, fresh: true });
    expect(water.spots).toContainEqual(expect.objectContaining({ id: report.spotId, cue: report.cue, zone: 'dock' }));
    now += 180_000;
    expect(store.observe(peer).life.workplaces.pier?.fresh).toBe(false);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('rejects stale theatre bulletins and publishes the actual booked slot', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-theatre-job-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const worker = store.issueCredential('01').token;
    const visitor = store.issueCredential('02').token;
    const act = (action: string, args = {}) => store.lifeAction(worker, { action, requestId: randomUUID(), ...args });
    const task = () => store.observe(worker).lifeSelf.careerActions.find(option => option.command.action === 'workShift')!.command;
    act('applyJob', { jobId: 'theatre' });
    act('startShift');
    now = store.observe(worker).life.careers['01'].shift!.arrivesAt;
    const stale = task();
    store.theatreAction(visitor, { action: 'respondTheatre', decision: 'propose', slot: 'early', revision: 0, requestId: randomUUID() });
    const agreed = store.theatreAction(worker, { action: 'respondTheatre', decision: 'accept', revision: 1, requestId: randomUUID() });
    expect(() => store.lifeAction(worker, { ...stale, requestId: randomUUID() })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    store.lifeAction(worker, { ...task(), requestId: randomUUID() });
    expect(store.observe(visitor).life.workplaces.theatre).toMatchObject({ opensAt: agreed.booking!.opensAt, seated: 0 });
    expect(store.observe(visitor).life.events.at(-1)?.text).toContain(agreed.booking!.name);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('requires proximity, protects offers, changes relationships only for the real interaction, and rejects repeat replies', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexciv-relationship-'));
  let now = 100_000;
  const store = new SharedPilotStore(join(directory, 'pilot.sqlite'), () => now);
  try {
    const a = store.issueCredential('01').token;
    const b = store.issueCredential('02').token;
    const send = (verb: string) => store.lifeAction(a, { action: 'socialOffer', verb, target: '02', requestId: randomUUID() });
    expect(() => send('greet')).toThrow(expect.objectContaining({ code: 'UNREACHABLE' }));
    now = store.moveTo(b, { action: 'moveTo', requestId: randomUUID(), destination: { place: 'plaza' } }).arrivesAt;
    send('greet');
    expect(() => send('greet')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const gift = send('gift');
    expect(store.observe(a).life.events.some(event => event.kind === 'SOCIAL_ACCEPTED')).toBe(false);
    expect(store.observe(b).lifeSelf.inbox[0]).toMatchObject({ id: gift.offerId, verb: 'gift' });
    const reply = { action: 'socialReply', requestId: randomUUID(), offerId: gift.offerId, decision: 'accept' };
    expect(() => store.lifeAction(a, reply)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => store.lifeAction(b, { ...reply, trust: 100 })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    const accepted = store.lifeAction(b, reply);
    expect(store.lifeAction(b, reply)).toEqual(accepted);
    expect(() => store.lifeAction(b, { ...reply, requestId: randomUUID() })).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const av = store.observe(a);
    expect(av.lifeSelf.relationship.trust).toBeGreaterThan(0);
    expect(store.observe(b).lifeSelf.relationship.trust).toBeGreaterThan(av.lifeSelf.relationship.trust);
    expect(av.life).not.toHaveProperty('offers');
    expect(av.life.events.filter(event => event.kind === 'SOCIAL_ACCEPTED')).toHaveLength(1);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
