import type { DatabaseSync } from 'node:sqlite';
import { EXCHANGE_TABLES } from '../src/lib/shared-pilot-exchange';
import { LEDGER_TABLES } from '../src/lib/shared-pilot-ledger';

export function dropExchangeTables(db: DatabaseSync) {
  for (const table of [...LEDGER_TABLES, ...EXCHANGE_TABLES]) db.exec('DROP TABLE ' + table);
}
