// XML de NF-e de teste. items = { code, name, unit, quantity, value, extra (tags do produto), tax (tags do imposto) }.
export function nfeXml({ key = '3'.repeat(44), number = '900', items, mod = '55', head = '<?xml version="1.0" encoding="UTF-8"?>' }) {
  return Buffer.from(`${head}<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${key}" versao="4.00"><ide><mod>${mod}</mod><nNF>${number}</nNF><dhEmi>2027-01-05T10:00:00-03:00</dhEmi></ide><emit><xNome>METAIS A &amp; B</xNome></emit>`
    + items.map(({ code = '1', name, unit = 'KG', quantity, value, extra = '', tax = '' }, index) => `<det nItem="${index + 1}"><prod><cProd>${code}</cProd><xProd>${name}</xProd><uCom>${unit}</uCom><qCom>${quantity}</qCom><vProd>${value}</vProd>${extra}<indTot>1</indTot></prod><imposto>${tax}</imposto></det>`).join('') + '</infNFe></NFe></nfeProc>');
}
