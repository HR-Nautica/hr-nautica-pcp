import XLSX from 'xlsx';
import { normalizeIdentifier } from './production-board.js';
import { readSkuNames } from './sku-links.js';

// Tubo de alumínio (anel) e caixa de cada hélice: [SKU, tubo, comprimento do anel em mm, caixa]. É a Matriz do catálogo, a mesma de
// public/js/catalogo_data.js. A aba MATRIZ da planilha PCP, enviada em Análise → Buchas, passa a valer no lugar desta lista.
const CATALOG = [
  ["HR 30F-06.00.01.00","HR TA 002",24,"HR CXA 005"],
  ["HR HH 001","HR TA 002",21,"HR CXA 004"],
  ["HR HHI 001","HR TA 002",21,"HR CXA 004"],
  ["HR HHI 002","HR TA 002",21,"HR CXA 005"],
  ["HR HJ 003","HR TA 002",21,"HR CXA 004"],
  ["HR HJ 005","HR TA 002",21,"HR CXA 004"],
  ["HR HJ 006","HR TA 009",26,"HR CXA 005"],
  ["HR HJ 014","HR TA 009",26,"HR CXA 005"],
  ["HR HM 002","HR TA 002",21,"HR CXA 004"],
  ["HR HM 004","HR TA 002",21,"HR CXA 013"],
  ["HR HM 005","HR TA 002",21,"HR CXA 013"],
  ["HR HM 008","HR TA 003",26,"HR CXA 005"],
  ["HR HM 009","HR TA 003",26,"HR CXA 005"],
  ["HR HM 010","HR TA 003",26,"HR CXA 002"],
  ["HR HM 012 (1)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 012 (2)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 013 (1)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 013 (2)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 014","HR TA 003",26,"HR CXA 002"],
  ["HR HM 015 (1)","HR TA 003",26,"HR CXA 002"],
  ["HR HM 015 (2)","HR TA 003",26,"HR CXA 002"],
  ["HR HM 021","HR TA 003",26,"HR CXA 005"],
  ["HR HM 023","HR TA 003",26,"HR CXA 005"],
  ["HR HM 025","HR TA 010",30,"HR CXA 001"],
  ["HR HM 026 (1)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 026 (2)","HR TA 005",23,"HR CXA 001"],
  ["HR HM 027","HR TA 002",21,"HR CXA 004"],
  ["HR HM 035","HR TA 010",30,"HR CXA 001"],
  ["HR HM 036","HR TA 010",30,"HR CXA 001"],
  ["HR HM 037","HR TA 003",26,"HR CXA 002"],
  ["HR HM 038","HR TA 003",26,"HR CXA 002"],
  ["HR HM 804","HR TA 002",21,null],
  ["HR HM 810","HR TA 003",26,null],
  ["HR HM 836","HR TA 010",30,null],
  ["HR HM 837","HR TA 003",26,null],
  ["HR HM 838","HR TA 003",26,null],
  ["HR HR 024","HR TA 010",30,"HR CXA 001"],
  ["HR HS 001","HR TA 002",21,"HR CXA 004"],
  ["HR HS 002","HR TA 002",21,"HR CXA 004"],
  ["HR HS 003","HR TA 003",26,"HR CXA 005"],
  ["HR HS 005","HR TA 003",26,"HR CXA 002"],
  ["HR HS 006","HR TA 003",26,"HR CXA 002"],
  ["HR HS 007","HR TA 005",23,"HR CXA 002"],
  ["HR HS 008","HR TA 005",23,"HR CXA 002"],
  ["HR HS 012","HR TA 003",26,"HR CXA 005"],
  ["HR HS 014","HR TA 005",23,"HR CXA 002"],
  ["HR HS 015","HR TA 005",23,"HR CXA 002"],
  ["HR HS 016","HR TA 003",26,"HR CXA 002"],
  ["HR HS 020","HR TA 005",23,"HR CXA 002"],
  ["HR HS 022","HR TA 003",26,"HR CXA 002"],
  ["HR HSF 099","HR TA 002",21,"HR CXA 004"],
  ["HR HY 001",null,null,"HR CXA 004"],
  ["HR HY 002",null,null,"HR CXA 004"],
  ["HR HY 008","HR TA 002",21,"HR CXA 003"],
  ["HR HY 009","HR TA 002",21,"HR CXA 004"],
  ["HR HY 011","HR TA 002",21,"HR CXA 004"],
  ["HR HY 012","HR TA 002",21,"HR CXA 004"],
  ["HR HY 018","HR TA 002",24,"HR CXA 005"],
  ["HR HY 022","HR TA 003",26,"HR CXA 002"],
  ["HR HY 023","HR TA 003",26,"HR CXA 002"],
  ["HR HY 024","HR TA 003",26,"HR CXA 002"],
  ["HR HY 025","HR TA 003",26,"HR CXA 002"],
  ["HR HY 027","HR TA 003",26,"HR CXA 002"],
  ["HR HY 029","HR TA 005",23,"HR CXA 001"],
  ["HR HY 030","HR TA 005",23,"HR CXA 001"],
  ["HR HY 031","HR TA 005",23,"HR CXA 001"],
  ["HR HY 032","HR TA 005",23,"HR CXA 001"],
  ["HR HY 033","HR TA 009",24,"HR CXA 005"],
  ["HR HY 035","HR TA 003",26,"HR CXA 002"],
  ["HR HY 036","HR TA 003",26,"HR CXA 002"],
  ["HR HY 037","HR TA 004",20,"HR CXA 004"],
  ["HR HY 039","HR TA 010",23,"HR CXA 001"],
  ["HR HY 040","HR TA 010",23,"HR CXA 001"],
  ["HR HY 041","HR TA 010",23,"HR CXA 001"],
  ["HR HY 043","HR TA 003",26,"HR CXA 002"],
  ["HR HY 044","HR TA 003",26,"HR CXA 002"],
  ["HR HY 045","HR TA 003",26,"HR CXA 002"],
  ["HR HY 097","HR TA 002",24,"HR CXA 005"],
  ["HR HY 808","HR TA 002",21,null],
  ["HR HY 836","HR TA 003",26,null],
  ["HR HY 843","HR TA 003",26,null],
  ["HR HY 844","HR TA 003",26,null],
  ["HR HY 845","HR TA 003",26,null],
  ["JE1751",null,null,"HR CXA 004"],
  ["JE1752",null,null,"HR CXA 004"],
  ["YH1772","HR TA 003",26,"HR CXA 002"]
];
const PLANILHA_KEY = 'hrn_bucha_planilha_v1';
// Sobra do corte: 4 mm por anel, como na aba ANEL da planilha PCP.
export const RING_ALLOWANCE_MM = 4;

const plain = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const number = value => { const parsed = typeof value === 'number' ? value : Number(String(value ?? '').trim().replace(',', '.') || NaN); return Number.isFinite(parsed) && parsed > 0 ? parsed : null; };
const code = value => { const text = String(value ?? '').trim(); return /^(n\/?[at]|-)?$/i.test(text) ? null : text; };

// null = arquivo sem a aba MATRIZ: a lista anterior continua valendo.
export function parseHeliceMaterials(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: false, cellHTML: false, bookVBA: false });
  const name = workbook.SheetNames.find(sheet => plain(sheet) === 'matriz');
  if (!name) return null;
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null, raw: true });
  const head = (rows[0] ?? []).map(plain), at = label => head.indexOf(label);
  const [sku, tube, length, box] = [at('codigo (sku)'), at('codigo (sku) tiny tubo al.'), at('comp. anel'), at('codigo sku caixa')];
  if ([sku, tube, length, box].includes(-1)) return null;
  const found = rows.slice(1).filter(row => code(row[sku])).map(row => {
    const mm = number(row[length]), ring = code(row[tube]) && mm;
    return [String(row[sku]).trim(), ring ? code(row[tube]) : null, ring ? mm : null, code(row[box])];
  });
  return found.length ? found : null;
}

const sheetMaterials = async client => {
  const row = (await client.query('SELECT value FROM public.app_state WHERE key=$1', [PLANILHA_KEY])).rows[0];
  return (row ? JSON.parse(row.value).materials : null) ?? [];
};
// SKUs de tubo e de caixa que alguma hélice usa.
export async function heliceMaterialSkus(client) {
  return new Set([...CATALOG, ...await sheetMaterials(client)].flatMap(([, tube, , box]) => [tube, box]).filter(Boolean).map(normalizeIdentifier));
}

// Hélice (SKU de hoje) → { tube, mm, box }. SKU trocado depois da planilha é levado ao cadastro atual.
export async function readHeliceMaterials(client, skus = []) {
  const sheet = await sheetMaterials(client), names = await readSkuNames(client, [...skus, ...CATALOG.map(line => line[0]), ...sheet.map(line => line[0])]), found = new Map();
  for (const [sku, tube, mm, box] of [...CATALOG, ...sheet]) {
    const entry = { tube, mm, box };
    found.set(normalizeIdentifier(names.current(sku)), entry);
    // O catálogo separa modelos iguais como "HR HM 012 (1)"; a planilha, não.
    const base = sku.replace(/\s*\(\d+\)$/, '');
    if (base !== sku && !found.has(normalizeIdentifier(base))) found.set(normalizeIdentifier(base), entry);
  }
  return sku => found.get(normalizeIdentifier(names.current(sku))) ?? null;
}
