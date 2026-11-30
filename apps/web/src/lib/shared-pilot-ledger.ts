import type { DatabaseSync } from 'node:sqlite';

export const LEDGER_TABLES = ['shared_pilot_ledger', 'shared_pilot_ledger_balances'];
export const LEDGER_SQL = `
  CREATE TABLE shared_pilot_ledger_balances (
    account TEXT PRIMARY KEY, cents INTEGER NOT NULL CHECK(cents>=0)
  );
  CREATE TABLE shared_pilot_ledger (
    seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, source TEXT, destination TEXT,
    amount_cents INTEGER NOT NULL CHECK(amount_cents>0), reason TEXT NOT NULL, ref TEXT,
    CHECK(source IS NOT destination)
  );
`;

export const residentCash = (id: string) => `resident:${id}`;
export const exchangeCash = (id: string) => `exchange:${id}`;
export const rentEscrow = (id: string) => `rent:${id}`;
export const salesEscrow = (id: string) => `sales:${id}`;
export const coverEscrow = (id: string) => `cover:${id}`;
export const WAGE_FUND = 'fund:wages';
export const EXCHANGE_POOL = 'fund:exchange';

/** Cash journal and balances are written inside the caller's SQLite transaction. */
export class CityLedger {
  revision = 0;

  constructor(private readonly db: DatabaseSync) {}

  move(source: string | null, destination: string | null, cents: number, at: number, reason: string, ref?: string) {
    if (cents === 0) return;
    if (!Number.isSafeInteger(cents) || cents < 0 || source === destination) throw new Error('Invalid city ledger entry.');
    if (source) {
      const result = this.db.prepare('UPDATE shared_pilot_ledger_balances SET cents=cents-? WHERE account=? AND cents>=?').run(cents, source, cents);
      if (!result.changes) throw new Error('City ledger debit exceeds available cash.');
    }
    if (destination) {
      this.db.prepare(`INSERT INTO shared_pilot_ledger_balances VALUES (?,?)
        ON CONFLICT(account) DO UPDATE SET cents=cents+excluded.cents`).run(destination, cents);
    }
    this.db.prepare(`INSERT INTO shared_pilot_ledger(at,source,destination,amount_cents,reason,ref)
      VALUES (?,?,?,?,?,?)`).run(at, source, destination, cents, reason, ref ?? null);
    this.revision++;
  }

  verify(expected: ReadonlyMap<string, number>) {
    const funded = this.db.prepare('SELECT account, cents FROM shared_pilot_ledger_balances WHERE cents<>0').all();
    const actual = new Map(funded.map(row => [String(row.account), Number(row.cents)]));
    for (const account of new Set([...expected.keys(), ...actual.keys()])) {
      if ((expected.get(account) ?? 0) !== (actual.get(account) ?? 0)) {
        throw new Error('City ledger cash does not match the saved economy.');
      }
    }
  }
}
