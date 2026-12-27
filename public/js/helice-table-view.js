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
  // A hélice leva cerca de 1 mês para entrar no estoque (responsável, 22/12/2026): com menos que isso
  // em estoque e nenhuma peça em OP, vai faltar. Lote em espera conta como peça em produção.
  const leadMonths = 1;
  function needsUrgentOrder(item) {
    const balance = number(item.stock_one_quantity), average = number(item.monthly_average);
    if (balance === null || item.open_orders?.length) return false;
    return balance < 0 || (average > 0 && balance / average < leadMonths);
  }
  // Dias corridos (São Paulo) desde que o lote ficou em espera.
  const spDay = value => Date.parse(new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo'}).format(new Date(value)));
  function stalled(since, now = new Date()) {
    if (!since) return '';
    const days = Math.max(0, Math.round((spDay(now) - spDay(since)) / 86400000));
    return days ? `parado há ${days} ${days === 1 ? 'dia' : 'dias'}` : 'parado desde hoje';
  }
  // Em falta e com tudo o que está em produção parado: não pede OP nova, pede para liberar o lote.
  function stalledShortage(item, now) {
    const orders = item.open_orders ?? [];
    if (!orders.length || orders.some(order => order.status !== 'waiting') || !needsUrgentOrder({...item, open_orders: []})) return '';
    return 'Lote ' + stalled(orders.map(order => order.created_at).filter(Boolean).sort()[0], now);
  }
  // Onde a hélice está na produção: peças por etapa, da mais adiantada para a mais atrasada (coluna Localização da planilha PCP).
  function location(item) {
    const stages = new Map();
    for (const order of item.open_orders ?? []) {
      const step = order.completed_stage_count ?? 0, name = order.routing?.[step]?.name ?? order.current_stage?.name ?? 'Sem roteiro';
      const stage = stages.get(name) ?? {name, step, pieces: 0, waiting: 0}, quantity = number(order.remaining_quantity) ?? 0;
      stage.pieces += quantity; if (order.status === 'waiting') stage.waiting += quantity;
      stages.set(name, stage);
    }
    const list = [...stages.values()].sort((a, b) => b.step - a.step);
    return {
      name: list[0]?.name ?? null, step: list[0]?.step ?? null, others: Math.max(0, list.length - 1), pieces: list.reduce((sum, stage) => sum + stage.pieces, 0),
      detail: list.map(stage => `${stage.name}: ${pieces(stage.pieces)} pç${stage.waiting ? ` (${pieces(stage.waiting)} em espera)` : ''}`).join(' · ')
    };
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
  root.HeliceTableView = {stockStatus,needsUrgentOrder,stalled,stalledShortage,location,leadMonths,totals,visibleColumns,essential};
})(typeof window==='undefined'?globalThis:window);
