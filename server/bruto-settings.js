import { transaction } from './database.js';
import { CatalogError } from './product-catalog.js';

// Meses de cobertura desejados para os brutos (aba BRUTO, célula C1). Meta informada pelo responsável: 2 meses.
export const BRUTO_SETTINGS_KEY = 'hrn_bruto_coverage_v1';
export const BRUTO_SETTINGS_DEFAULTS = Object.freeze({ targetMonths: 2 });

export function validateBrutoSettings(input) {
  const value = input?.targetMonths;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 120) {
    throw new CatalogError('Informe os meses de cobertura: maior que zero e até 120.');
  }
  return { targetMonths: Math.round(value * 100) / 100 };
}

export async function readBrutoSettings(client) {
  const row = (await client.query('SELECT value,version,updated_at FROM public.app_state WHERE key=$1', [BRUTO_SETTINGS_KEY])).rows[0];
  if (!row) return { parameters: { ...BRUTO_SETTINGS_DEFAULTS }, version: 0, updatedAt: null, updatedBy: null };
  const value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
  return { parameters: validateBrutoSettings(value.parameters), version: Number(row.version), updatedAt: row.updated_at, updatedBy: value.updatedBy ?? null };
}

export async function saveBrutoSettings(input, actor) {
  const parameters = validateBrutoSettings(input?.parameters), expected = input?.version;
  if (!Number.isInteger(expected) || expected < 0) throw new CatalogError('Versão dos parâmetros inválida.');
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 100) throw new CatalogError('Usuário inválido.');
  return transaction(async client => {
    const value = JSON.stringify({ parameters, updatedBy: actor });
    const changed = expected === 0
      ? await client.query('INSERT INTO public.app_state(key,value,version,updated_at) VALUES($1,$2,1,clock_timestamp()) ON CONFLICT(key) DO NOTHING RETURNING version', [BRUTO_SETTINGS_KEY, value])
      : await client.query('UPDATE public.app_state SET value=$2,version=version+1,updated_at=clock_timestamp() WHERE key=$1 AND version=$3 RETURNING version', [BRUTO_SETTINGS_KEY, value, expected]);
    if (!changed.rowCount) throw new CatalogError('Os meses de cobertura foram alterados por outro usuário. Recarregue a tela.', 'BRUTO_SETTINGS_CONFLICT', 409);
    await client.query('INSERT INTO public.audit_log(state_key,action,version,payload,actor,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp())',
      [BRUTO_SETTINGS_KEY, 'UPSERT', changed.rows[0].version, value, actor]);
    return readBrutoSettings(client);
  });
}
