"use strict";
// Tiny automático em modo comparação, dentro de Atualizar PCP. Regras em server/tiny-auto.js: nada aqui grava estoque nem vendido.
const TINY_API = '/api/tiny', tinyReturn = () => location.origin + '/tiny';
const tinyTriggers = { diario: 'Das 7h', planilha: 'Depois da planilha', manual: 'Manual' };
const tinyPost = (path, body = {}) => request(TINY_API + path, { method: 'POST', body: JSON.stringify(body) });

// Volta do login do Tiny: /tiny?code=…&state=…
async function finishTinyLogin() {
  const params = new URLSearchParams(location.search), code = params.get('code'), state = params.get('state');
  history.replaceState(null, '', '/');
  openPcpUpdate();
  if (!code) { notify('O Tiny não autorizou o acesso.', true); return; }
  try { await tinyPost('/callback', { code, state }); notify('Tiny conectado.'); await tinyPost('/compare'); } catch (error) { notify(error.message, true); }
  openPcpUpdate();
}

async function renderTinyAuto(host) {
  let status;
  try { status = await request(TINY_API); } catch (error) { if (host.isConnected) host.innerHTML = '<p class="muted">' + escapeHtml(error.message) + '</p>'; return; }
  if (!host.isConnected) return;
  const opened = new Set([...host.querySelectorAll('details[open]')].map(item => item.dataset.tiny));
  host.innerHTML = '<div class="ta-head"><h3>Tiny automático</h3><span class="badge warn">Modo comparação: não grava nada</span></div>' + (status.connected ? tinyResultMarkup(status) : tinySetupMarkup(status));
  host.querySelectorAll('details').forEach(item => { if (opened.has(item.dataset.tiny)) item.open = true; });
  if (!status.connected) {
    $('ta-copy').onclick = () => { const field = $('ta-return'); field.select(); document.execCommand('copy'); notify('Endereço copiado.'); };
    $('ta-form').onsubmit = async event => {
      event.preventDefault();
      const button = $('ta-connect'); button.disabled = true;
      try { location.href = (await tinyPost('/connect', { clientId: $('ta-id').value, clientSecret: $('ta-secret').value, redirectUri: tinyReturn() })).url; }
      catch (error) { notify(error.message, true); button.disabled = false; }
    };
    return;
  }
  $('ta-compare').onclick = async event => { event.target.disabled = true; try { await tinyPost('/compare'); } catch (error) { notify(error.message, true); } renderTinyAuto(host); };
  $('ta-off').onclick = () => openModal('Desconectar o Tiny', 'TINY AUTOMÁTICO', '<p>A busca das 7h para. As planilhas continuam funcionando como hoje.</p>', async () => { await tinyPost('/disconnect'); renderTinyAuto(host); });
  if (status.running) setTimeout(() => { if (host.isConnected) renderTinyAuto(host); }, 5000);
}

const tinySetupMarkup = status => (status.expired ? '<p class="ta-bad">A autorização do Tiny venceu. Conecte de novo.</p>' : '')
  + (status.internet === false ? '<p class="ta-bad">O servidor não está conseguindo acessar o Tiny pela internet. Resolva isso antes de conectar.</p>' : '')
  + '<ol class="ta-steps"><li>No Tiny, abra <b>Configurações → Geral → Aplicativos</b> e crie um <b>novo aplicativo</b>.</li>'
  + '<li>Em <b>URL de redirecionamento</b>, cole: <span class="ta-copy"><input id="ta-return" readonly aria-label="URL de redirecionamento" value="' + escapeHtml(tinyReturn()) + '"><button type="button" class="secondary" id="ta-copy">Copiar</button></span></li>'
  + '<li>Nas permissões, marque só <b>Leitura</b> em <b>Produtos</b>, <b>Estoque</b> e <b>Pedidos</b>.</li>'
  + '<li>Copie aqui as chaves de acesso e conecte:</li></ol>'
  + '<form id="ta-form" class="ta-form" autocomplete="off"><label>Client ID<input id="ta-id" required maxlength="300" autocomplete="off"></label><label>Client Secret<input id="ta-secret" type="password" required maxlength="300" autocomplete="new-password"></label><button id="ta-connect">Conectar no Tiny</button></form>';

function tinyResultMarkup({ running, runs, result, connected_by: by, hour }) {
  const failed = runs[0] && !runs[0].ok ? runs[0] : null, rate = (right, total) => pcpNumber(right) + ' <em>de ' + pcpNumber(total) + '</em>';
  const tile = (label, value, note, bad) => '<div class="dr-tile' + (bad ? ' dr-tile--bad' : '') + '"><span>' + label + '</span><strong>' + value + '</strong><small>' + note + '</small></div>';
  const group = (key, label, rows, markup) => rows.length ? '<details class="sync-group" data-tiny="' + key + '"><summary><span>' + label + '</span><span class="badge">' + pcpNumber(rows.length) + '</span></summary><div class="sync-group-body table-wrap">' + markup(rows) + '</div></details>' : '';
  const product = row => '<td><strong>' + escapeHtml(row.sku) + '</strong><small>' + escapeHtml(row.description ?? '') + '</small></td>', simple = (title, field) => rows => '<table class="pcp-table"><thead><tr><th>Produto</th>' + (field ? '<th class="stock-number">' + title + '</th>' : '') + '</tr></thead><tbody>'
    + rows.map(row => '<tr>' + product(row) + (field ? '<td class="stock-number">' + pcpNumber(row[field]) + '</td>' : '') + '</tr>').join('') + '</tbody></table>';
  let body = running ? '<p class="ta-wait" role="status">Buscando no Tiny desde ' + pcpDateTime(running.at) + '. Leva alguns minutos; pode sair desta tela.</p>' : '';
  if (failed) body += '<p class="ta-bad">A última busca falhou (' + pcpDateTime(failed.at) + '): ' + escapeHtml(failed.error) + '</p>';
  if (result) {
    const { count } = result, stockGap = count.stock - count.stock_equal, soldGap = count.sold - count.sold_equal, hours = result.sheet ? Math.round(Math.abs(Date.parse(result.read_at) - Date.parse(result.sheet.at)) / 3600000) : null;
    body += '<div class="dr-tiles ta-tiles">' + tile('Estoque igual', rate(count.stock_equal, count.stock), stockGap ? pcpNumber(stockGap) + ' com diferença' : 'tudo igual', stockGap > 0)
      + tile('Vendido igual', rate(count.sold_equal, count.sold), soldGap ? pcpNumber(soldGap) + ' com diferença' : 'tudo igual', soldGap > 0)
      + tile('Pedidos lidos', pcpNumber(result.orders), 'com o marcador hrnautica') + '</div>'
      + '<p class="muted">Tiny lido em ' + pcpDateTime(result.read_at) + (result.sheet ? ' · planilha de ' + pcpDateTime(result.sheet.at) : ' · nenhuma planilha enviada ainda') + '.</p>'
      + (hours >= 2 ? '<p class="ta-wait">São ' + pcpNumber(hours) + ' horas entre os dois: parte da diferença pode ser venda ou entrada desse período. A comparação mais justa é a que roda logo depois de enviar as planilhas.</p>' : '')
      + '<div class="card sync-groups">' + group('gap', 'Itens com diferença' + (result.differences > result.rows.length ? ' (os ' + pcpNumber(result.rows.length) + ' maiores)' : ''), result.rows, tinyGapTable)
      + group('missing', 'Com saldo no PCP, sem saldo no depósito Geral da API', result.missing, simple('Estoque no PCP', 'physical'))
      + group('untagged', 'Fora da planilha (sem a tag HR?), mas existem no Tiny', result.untagged, simple())
      + group('unregistered', 'Vendidos no Tiny, sem cadastro no PCP', result.unregistered, simple('Vendido', 'quantity'))
      + group('runs', 'Últimas buscas', runs, rows => '<table class="pcp-table"><thead><tr><th>Quando</th><th>Tipo</th><th>Resultado</th></tr></thead><tbody>' + rows.map(run => '<tr><td>' + pcpDateTime(run.at) + '</td><td>' + tinyTriggers[run.trigger] + '</td><td>' + (run.ok ? (run.differences ? pcpNumber(run.differences) + ' com diferença' : 'Tudo igual') : escapeHtml(run.error)) + '</td></tr>').join('') + '</tbody></table>') + '</div>';
  } else if (!running && !failed) body += '<p class="muted">Nenhuma comparação ainda.</p>';
  return body + '<div class="sync-footer"><p class="muted">Conectado por ' + escapeHtml(by ?? '—') + '. Busca todo dia às ' + hour + 'h e depois de cada envio das planilhas.</p><div class="sync-buttons"><button class="secondary" id="ta-off">Desconectar</button><button id="ta-compare"' + (running ? ' disabled' : '') + '>Comparar agora</button></div></div>';
}
function tinyGapTable(rows) {
  const pair = (sheet, tiny) => sheet === null ? '—' : sheet === tiny || tiny === null ? pcpNumber(sheet) : pcpNumber(sheet) + ' → <strong class="pcp-short">' + pcpNumber(tiny) + '</strong>';
  const natures = row => row.sold === row.tiny_sold ? '' : Object.entries(row.natures).map(([name, quantity]) => escapeHtml(name) + ': ' + pcpNumber(quantity)).join(' · ');
  return '<table class="pcp-table"><thead><tr><th>Produto</th><th class="stock-number">Estoque: planilha → API</th><th class="stock-number">Vendido: planilha → API</th></tr></thead><tbody>' + rows.map(row => '<tr><td><strong>' + escapeHtml(row.sku) + '</strong><small>' + escapeHtml(row.description ?? '') + '</small></td><td class="stock-number">' + pair(row.physical, row.tiny_physical) + '</td><td class="stock-number">' + pair(row.sold, row.tiny_sold) + (natures(row) ? '<small>' + natures(row) + '</small>' : '') + '</td></tr>').join('') + '</tbody></table>';
}
