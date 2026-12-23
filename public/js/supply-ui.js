"use strict";
// Suprimentos: produtos que não são hélice, bruto nem bucha. Análise em server/supply-analysis.js; somente leitura.
const SUPPLY_PAGE = 100;
const supplyNumber = value => value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 2 });

async function renderSupplyAnalysis() {
  const { rows } = await request('/api/catalog/analysis/suprimentos');
  if (document.querySelector('nav button.active')?.dataset.page !== 'analysis-suprimentos') return;
  installInfoTips();
  $('page-actions').innerHTML = '<button class="secondary" id="sp-sync">Atualizar PCP</button>';
  $('sp-sync').onclick = () => openPcpUpdate();
  const made = row => row.has_bom || row.has_routing, short = row => row.sold > 0 && row.free !== null && row.free < 0, negative = row => row.physical !== null && row.physical < 0;
  const types = [...new Set(rows.map(row => row.type))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const tips = { free: 'Estoque físico menos o que já foi vendido.', made: 'Item com BOM ou roteiro no cadastro. Os demais são comprados, ou ainda falta cadastrar a estrutura.' };
  const stat = (label, value, tip) => '<div class="stock-stat"><small>' + label + (tip ? ' ' + infoIcon(tip, label) : '') + '</small><strong>' + value + '</strong></div>';
  $('content').innerHTML = '<section class="pb-summary ba-summary sp-summary" aria-label="Resumo dos suprimentos">'
    + stat('Itens', supplyNumber(rows.length)) + stat('Em falta', supplyNumber(rows.filter(short).length), 'Vendido acima do estoque físico.')
    + stat('Estoque negativo', supplyNumber(rows.filter(negative).length), 'O saldo veio negativo do Tiny: normalmente falta lançar entrada ou produção lá. Precisa de acerto antes de usar o número.') + stat('Com BOM ou roteiro', supplyNumber(rows.filter(made).length), tips.made) + '</section>'
    + '<section class="query-toolbar ba-toolbar sp-toolbar"><div class="ba-bar"><label class="ba-search">Buscar<input id="sp-search" type="search" placeholder="Descrição ou SKU" autocomplete="off"></label>'
    + '<label>Tipo<select id="sp-type"><option value="">Todos</option>' + types.map(type => '<option>' + escapeHtml(type) + '</option>').join('') + '</select></label>'
    + '<label>Mostrar<select id="sp-show"><option value="">Todos</option><option value="short">Em falta</option><option value="negative">Estoque negativo</option><option value="sold">Com venda em aberto</option><option value="made">Com BOM ou roteiro</option></select></label>'
    + '<span class="ba-count" id="sp-count" role="status" aria-live="polite"></span></div></section>'
    + '<div class="card table-wrap ba-table-wrap sp-table" role="region" aria-label="Itens de suprimentos" tabindex="0"><table class="ba-table"><thead><tr><th>Item</th><th>Tipo</th><th class="stock-number">Estoque</th><th class="stock-number">Vendido</th><th class="stock-number"><span class="ba-th">Livre' + infoIcon(tips.free, 'Livre') + '</span></th><th><span class="ba-th">Estrutura' + infoIcon(tips.made, 'Estrutura') + '</span></th></tr></thead><tbody id="sp-rows"></tbody></table></div><button type="button" class="secondary sp-more" id="sp-more" hidden>Mostrar mais</button>';
  let limit = SUPPLY_PAGE;
  const paint = () => {
    const words = $('sp-search').value.trim().toLocaleLowerCase('pt-BR').split(/\s+/).filter(Boolean), type = $('sp-type').value, show = $('sp-show').value;
    const found = rows.filter(row => (!type || row.type === type) && (!show || (show === 'short' ? short(row) : show === 'negative' ? negative(row) : show === 'sold' ? row.sold > 0 : made(row)))
      && words.every(word => (row.sku + ' ' + row.description).toLocaleLowerCase('pt-BR').includes(word)));
    $('sp-count').textContent = supplyNumber(found.length) + ' de ' + supplyNumber(rows.length);
    $('sp-rows').innerHTML = found.slice(0, limit).map(row => '<tr class="' + (short(row) || negative(row) ? 'sp-short' : '') + '"><td class="sp-item"><strong>' + escapeHtml(row.description) + '</strong><small>' + escapeHtml(row.sku) + '</small></td><td>' + escapeHtml(row.type) + '</td>'
      + '<td class="stock-number">' + supplyNumber(row.physical) + ' ' + escapeHtml(row.unit ?? '') + '</td><td class="stock-number">' + supplyNumber(row.sold) + '</td><td class="stock-number"><strong>' + supplyNumber(row.free) + '</strong></td>'
      + '<td>' + ([row.has_bom ? 'BOM' : '', row.has_routing ? 'Roteiro' : ''].filter(Boolean).join(' e ') || '—') + '</td></tr>').join('')
      || '<tr><td colspan="6"><div class="compact-empty"><strong>' + (rows.length ? 'Nenhum item para os filtros escolhidos.' : 'Nenhum item cadastrado fora da linha de hélices.') + '</strong></div></td></tr>';
    $('sp-more').hidden = found.length <= limit;
  };
  const reset = () => { limit = SUPPLY_PAGE; paint(); };
  $('sp-search').oninput = reset; $('sp-type').onchange = reset; $('sp-show').onchange = reset;
  $('sp-more').onclick = () => { limit += SUPPLY_PAGE; paint(); };
  paint();
}

function renderSupplyOrders() {
  $('content').innerHTML = '<div class="card compact-empty sp-orders"><strong>Ainda não há OP de suprimentos.</strong><p>Falta definir quais itens são produzidos aqui, as etapas de cada um e quando o material sai do estoque.</p><button type="button" class="secondary" id="sp-analysis">Ver itens de suprimentos</button></div>';
  $('sp-analysis').onclick = () => navigateErpPage('analysis-suprimentos');
}
