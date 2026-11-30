import type { DatabaseSync } from 'node:sqlite';
import { EXCHANGE_TABLES } from '../src/lib/shared-pilot-exchange';

export function dropExchangeTables(db: DatabaseSync) {
  for (const table of EXCHANGE_TABLES) db.exec('DROP TABLE ' + table);
}
