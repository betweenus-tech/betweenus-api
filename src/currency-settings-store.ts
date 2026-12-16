import { transaction } from "./transaction.js";
import { currencySettingsInput, type CurrencySettings } from "./currency.js";
import type { Identity } from "./domain.js";
import type { SqlPool } from "./store.js";

export interface CurrencySettingsStore {
  get(user: Identity): Promise<CurrencySettings>;
  put(user: Identity, input: CurrencySettings): Promise<CurrencySettings>;
}

function defaults(): CurrencySettings {
  return { mainCurrency: "USD", rates: [] };
}

export class MemoryCurrencySettings implements CurrencySettingsStore {
  private settings = new Map<string, CurrencySettings>();

  async get(user: Identity) {
    return structuredClone(this.settings.get(user.id) ?? defaults());
  }

  async put(user: Identity, input: CurrencySettings) {
    const settings = currencySettingsInput.parse(input);
    this.settings.set(user.id, settings);
    return structuredClone(settings);
  }
}

export class PostgresCurrencySettings implements CurrencySettingsStore {
  constructor(private pool: SqlPool) {}

  async get(user: Identity) {
    const { rows } = await this.pool.query<CurrencySettings>(
      'SELECT main_currency AS "mainCurrency", rates FROM betweenus_private.settings WHERE owner_id=$1',
      [user.id],
    );
    return rows[0] ?? defaults();
  }

  async put(user: Identity, input: CurrencySettings) {
    const settings = currencySettingsInput.parse(input);
    return transaction(this.pool, async (db) => {
      // Lock the owner row before replacing that owner's complete quote set.
      await db.query(
        `INSERT INTO currency_settings(owner_id,main_currency) VALUES($1,$2)
         ON CONFLICT(owner_id) DO UPDATE SET main_currency=excluded.main_currency`,
        [user.id, settings.mainCurrency],
      );
      await db.query("DELETE FROM private_exchange_rates WHERE owner_id=$1", [
        user.id,
      ]);
      if (settings.rates.length)
        await db.query(
          `INSERT INTO private_exchange_rates(owner_id,position,base_currency,quote_currency,rate,source,as_of)
         SELECT $1,n,r->>'baseCurrency',r->>'quoteCurrency',(r->>'rate')::numeric,r->>'source',r->>'asOf'
         FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS quotes(r,n)`,
          [user.id, JSON.stringify(settings.rates)],
        );
      return settings;
    });
  }
}
