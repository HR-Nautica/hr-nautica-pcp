(function(root){
  const number = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  const pieces = value => value.toLocaleString('pt-BR', {maximumFractionDigits:2});
  // Cores pelo que há em estoque (físico − vendido), a mesma base da prioridade; OP em aberto não conta.
  // Vermelho: vendido acima do estoque. Laranja: abaixo da meta de meses. Verde: na meta ou acima.
  function stockStatus(item, targetMonths) {
    const physical = number(item.physical_quantity), balance = number(item.stock_one_quantity), average = number(item.monthly_average);
    if (physical === null) return {key:'unknown',tone:'neutral',label:'Saldo não informado'};
    if (balance !== null && balance < 0) return {key:'missing',tone:'danger',label:`Faltam ${pieces(-balance)} pç`};
    if (physical < 0) return {key:'missing',tone:'danger',label:'Estoque negativo'};
    if (average === null || balance === null) return {key:'unknown',tone:'neutral',label:'Cobertura não informada'};
    if (average <= 0) return {key:'no-demand',tone:'neutral',label:'Sem venda média'};
    const months = balance / average, shown = Math.trunc(months * 10) / 10;
    const label = balance === 0 ? 'Sem estoque livre' : shown === 0 ? 'Menos de 0,1 mês em estoque' : `${pieces(shown)} ${shown < 2 ? 'mês' : 'meses'} em estoque`;
    return months < targetMonths ? {key:'low',tone:'warning',label} : {key:'covered',tone:'success',label};
  }
  const essential = ['general_priority','description','physical_quantity','stock_one_quantity','virtual_quantity','monthly_average','coverage_months','suggested_op','target_stock_quantity'];
  function visibleColumns(allowed, value) {
    const selected = value === null ? essential : String(value).split(',');
    return allowed.filter(key => ['general_priority','description'].includes(key) || selected.includes(key));
  }
  // Totais do topo. Produção soma o mesmo valor da coluna; dado ausente não vira zero.
  function totals(items) {
    const sum = values => values.reduce((total, value) => total + value, 0);
    const known = key => items.map(item => number(item[key])).filter(value => value !== null);
    const sold = known('expected_outgoing_quantity'), entry = known('target_stock_quantity'), suggested = known('suggested_op');
    return {
      production: sum(items.map(item => number(item.incoming_quantity) ?? 0)),
      waiting: sum(items.flatMap(item => item.open_orders ?? []).filter(order => order.status === 'waiting').map(order => number(order.remaining_quantity) ?? 0)),
      sold: sold.length ? sum(sold) : null, withoutSold: items.length - sold.length,
      entry: entry.length ? sum(entry) : null, withoutEntry: items.length - entry.length,
      suggested: suggested.length ? sum(suggested) : null, withoutSuggested: items.length - suggested.length, toOpen: suggested.filter(value => value > 0).length
    };
  }
  root.HeliceTableView = {stockStatus,totals,visibleColumns,essential};
})(typeof window==='undefined'?globalThis:window);
