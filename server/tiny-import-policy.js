// Colunas atualizadas pelas planilhas do PCP: vendido (relatório de vendas) e físico (Tiny). Desde 22/12/2026 média mensal e
// saídas do período não são mais importadas: ficam com o último valor. Cadastros antigos com elas marcadas continuam válidos.
export const TINY_IMPORT_FIELDS=['expected_outgoing_quantity','physical_quantity'];
export const LEGACY_TINY_FIELDS=['period_outgoing_quantity','monthly_average'];
export function tinyImportFields(product){const configured=product?.source_metadata?.tinyImportFields;return Array.isArray(configured)?configured.filter(key=>TINY_IMPORT_FIELDS.includes(key)):(product?.tiny_import_enabled?[...TINY_IMPORT_FIELDS]:[]);}
