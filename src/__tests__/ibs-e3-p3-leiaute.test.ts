/// <reference types="jest" />
// IBS.E3.P3 — a produção restrita (H) valida desde 07/12/2026 o pacote XSD de 08/12/2026 (NT 009 v1.02, `versao="1.02"`); a produção (P)
// segue no pacote de 09/02/2026 com `versao="1.01"`. Ficha: Vault, `projetos/nfse-api/SUBJECT/IBS/ficha-ibs-e3-p3-dps-de-h-leiaute-nt009-v1-02.md`.
//
// RETRATOS (gravados ANTES de qualquer mudança de produto do passo, do código do commit 3cc1bff): o XML INTEIRO que o montador devolve,
// guardado como TEXTO LITERAL e comparado por igualdade — nenhum pedaço é calculado pelo código sob teste.
//   - P: os três DPS (com o grupo IBS/CBS, só com a NBS, sem NBS nem grupo) e o pedido de cancelamento. O que a produção escreve NÃO muda
//     neste passo: retrato vermelho = o passo mexeu em P.
//   - H ANTES da troca (10/11/2026, janela do pacote de 20/10/2026): o DPS e o pedido de cancelamento. Linha nova no calendário não muda o
//     que já foi escrito no passado.
// CONHECIMENTO NEGATIVO: nunca regravar um retrato para "fazer passar". Ele só muda por DECISÃO (linha nova de P no calendário — D-IB111),
// com o retrato novo gravado do mesmo jeito: antes da mudança de produto.
import { buildDpsId, buildDpsXml, buildCancelEventXml } from '../authority/dps-builder'
import { layoutAt } from '../authority/layout-calendar'
import type { CancelEventInput, DpsInput } from '../authority/types'

// o mesmo dado de `leiaute-nt009.test.ts` (base, soNbs, semNbs)
const base: DpsInput = {
  environment: 'H', dhEmi: '2026-12-20T10:15:30-03:00', verAplic: 'nfse-api', serie: 900, nDps: 42, dCompet: '2026-12-20',
  tpEmit: '1', cLocEmi: '4106902',
  prest: { cnpj: '12345678000195', regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' } },
  toma: { cnpj: '98765432000198', xNome: 'Cliente' },
  serv: { locPrest: { cLocPrestacao: '4106902' }, cServ: { cTribNac: '010201', xDescServ: 'Suporte mensal', cNBS: '115021000' } },
  valores: { vServ: 250, trib: { tribMun: { tribISSQN: '1', tpRetISSQN: '1' }, totTrib: { pTotTribSN: 6 } } },
  ibscbs: { cIndOp: '100301', cClassTrib: '000001' },
}
const DPS_ID = buildDpsId('4106902', '2', '12345678000195', 900, 42)
const { ibscbs: _semGrupo, ...semGrupo } = base
const soNbs: DpsInput = semGrupo
const semNbs: DpsInput = { ...semGrupo, serv: { ...base.serv, cServ: { cTribNac: '010201', xDescServ: 'Suporte mensal' } } }

/** P em 20/12/2026 (depois da troca de H) e H em 10/11/2026 (na janela do pacote de 20/10/2026, antes da troca de 07/12). */
const P_DEZ: Pick<DpsInput, 'environment' | 'dhEmi'> = { environment: 'P', dhEmi: '2026-12-20T10:15:30-03:00' }
const H_NOV: Pick<DpsInput, 'environment' | 'dhEmi'> = { environment: 'H', dhEmi: '2026-11-10T10:15:30-03:00' }

const cancel = (environment: CancelEventInput['environment'], dhEvento: string): string => buildCancelEventXml({
  accessKey: '4'.repeat(50), dhEvento, cMotivo: '1', xMotivo: 'Erro na emissao da nota',
  environment, verAplic: 'nfse-api', cnpjAutor: '12345678000195',
})

// ---------------------------------------------------------------------------
// os retratos (texto literal; partido só entre uma tag e a seguinte, para caber na linha)
// ---------------------------------------------------------------------------

const RETRATO_P_DPS_COM_GRUPO =
  '<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infDPS Id="DPS410690221234567800019500900000000000000042"><tpAmb>1</tpAmb><dhEmi>2026-12-20T10:15:30-03:00</dhEmi>'
  + '<verAplic>nfse-api</verAplic><serie>900</serie><nDPS>42</nDPS><dCompet>2026-12-20</dCompet><tpEmit>1</tpEmit>'
  + '<cLocEmi>4106902</cLocEmi><prest><CNPJ>12345678000195</CNPJ><regTrib><opSimpNac>3</opSimpNac>'
  + '<regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest><toma><CNPJ>98765432000198</CNPJ>'
  + '<xNome>Cliente</xNome></toma><serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ>'
  + '<cTribNac>010201</cTribNac><xDescServ>Suporte mensal</xDescServ><cNBS>115021000</cNBS></cServ></serv><valores>'
  + '<vServPrest><vServ>250.00</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN>'
  + '</tribMun><totTrib><pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores><IBSCBS><finNFSe>0</finNFSe>'
  + '<cIndOp>100301</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib>'
  + '</gIBSCBS></trib></valores></IBSCBS></infDPS></DPS>'

const RETRATO_P_DPS_SO_NBS =
  '<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infDPS Id="DPS410690221234567800019500900000000000000042"><tpAmb>1</tpAmb><dhEmi>2026-12-20T10:15:30-03:00</dhEmi>'
  + '<verAplic>nfse-api</verAplic><serie>900</serie><nDPS>42</nDPS><dCompet>2026-12-20</dCompet><tpEmit>1</tpEmit>'
  + '<cLocEmi>4106902</cLocEmi><prest><CNPJ>12345678000195</CNPJ><regTrib><opSimpNac>3</opSimpNac>'
  + '<regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest><toma><CNPJ>98765432000198</CNPJ>'
  + '<xNome>Cliente</xNome></toma><serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ>'
  + '<cTribNac>010201</cTribNac><xDescServ>Suporte mensal</xDescServ><cNBS>115021000</cNBS></cServ></serv><valores>'
  + '<vServPrest><vServ>250.00</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN>'
  + '</tribMun><totTrib><pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores></infDPS></DPS>'

const RETRATO_P_DPS_SEM_NBS =
  '<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infDPS Id="DPS410690221234567800019500900000000000000042"><tpAmb>1</tpAmb><dhEmi>2026-12-20T10:15:30-03:00</dhEmi>'
  + '<verAplic>nfse-api</verAplic><serie>900</serie><nDPS>42</nDPS><dCompet>2026-12-20</dCompet><tpEmit>1</tpEmit>'
  + '<cLocEmi>4106902</cLocEmi><prest><CNPJ>12345678000195</CNPJ><regTrib><opSimpNac>3</opSimpNac>'
  + '<regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest><toma><CNPJ>98765432000198</CNPJ>'
  + '<xNome>Cliente</xNome></toma><serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ>'
  + '<cTribNac>010201</cTribNac><xDescServ>Suporte mensal</xDescServ></cServ></serv><valores><vServPrest>'
  + '<vServ>250.00</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun><totTrib>'
  + '<pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores></infDPS></DPS>'

const RETRATO_P_CANCELAMENTO =
  '<?xml version="1.0" encoding="UTF-8"?><pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infPedReg Id="PRE44444444444444444444444444444444444444444444444444101101"><tpAmb>1</tpAmb>'
  + '<verAplic>nfse-api</verAplic><dhEvento>2026-12-20T10:00:00-03:00</dhEvento><CNPJAutor>12345678000195</CNPJAutor>'
  + '<chNFSe>44444444444444444444444444444444444444444444444444</chNFSe><e101101><xDesc>Cancelamento de NFS-e</xDesc>'
  + '<cMotivo>1</cMotivo><xMotivo>Erro na emissao da nota</xMotivo></e101101></infPedReg></pedRegEvento>'

const RETRATO_H_NOV_DPS_COM_GRUPO =
  '<?xml version="1.0" encoding="UTF-8"?><DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infDPS Id="DPS410690221234567800019500900000000000000042"><tpAmb>2</tpAmb><dhEmi>2026-11-10T10:15:30-03:00</dhEmi>'
  + '<verAplic>nfse-api</verAplic><serie>900</serie><nDPS>42</nDPS><dCompet>2026-12-20</dCompet><tpEmit>1</tpEmit>'
  + '<finNFSe>0</finNFSe><cLocEmi>4106902</cLocEmi><prest><CNPJ>12345678000195</CNPJ><regTrib><opSimpNac>3</opSimpNac>'
  + '<regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest><toma><CNPJ>98765432000198</CNPJ>'
  + '<xNome>Cliente</xNome></toma><serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ>'
  + '<cTribNac>010201</cTribNac><cNBS>115021000</cNBS><xDescServ>Suporte mensal</xDescServ></cServ></serv><valores>'
  + '<vServPrest><vServ>250.00</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN>'
  + '</tribMun><totTrib><pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores><IBSCBS><cIndOp>100301</cIndOp>'
  + '<indDest>0</indDest><valores><trib><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS></gIBSCBS></trib></valores>'
  + '</IBSCBS></infDPS></DPS>'

const RETRATO_H_NOV_CANCELAMENTO =
  '<?xml version="1.0" encoding="UTF-8"?><pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">'
  + '<infPedReg Id="PRE44444444444444444444444444444444444444444444444444101101"><tpAmb>2</tpAmb>'
  + '<verAplic>nfse-api</verAplic><dhEvento>2026-11-10T10:00:00-03:00</dhEvento><CNPJAutor>12345678000195</CNPJAutor>'
  + '<chNFSe>44444444444444444444444444444444444444444444444444</chNFSe><e101101><xDesc>Cancelamento de NFS-e</xDesc>'
  + '<cMotivo>1</cMotivo><xMotivo>Erro na emissao da nota</xMotivo></e101101></infPedReg></pedRegEvento>'

describe('RETRATO de P — o que a produção escreve não muda neste passo (IBS.E3.P3)', () => {
  it('o Id do DPS dos retratos é o do dado', () => {
    expect(DPS_ID).toBe('DPS410690221234567800019500900000000000000042')
  })
  it.each([
    ['com o grupo IBS/CBS', base, RETRATO_P_DPS_COM_GRUPO],
    ['só com a NBS (sem o grupo)', soNbs, RETRATO_P_DPS_SO_NBS],
    ['sem NBS nem grupo', semNbs, RETRATO_P_DPS_SEM_NBS],
  ] as const)('DPS de P %s: igual, byte a byte, ao da base', (_nome, input, retrato) => {
    expect(buildDpsXml({ ...input, ...P_DEZ }, DPS_ID)).toBe(retrato)
  })
  it('pedido de cancelamento de P: igual, byte a byte, ao da base', () => {
    expect(cancel('P', '2026-12-20T10:00:00-03:00')).toBe(RETRATO_P_CANCELAMENTO)
  })
  it.each([
    '2026-12-06T12:00:00Z',   // véspera da troca de H
    '2026-12-07T03:00:00Z',   // o instante da troca de H
    '2026-12-30T12:00:00Z',
    '2027-06-01T00:00:00Z',
  ])('o calendário de P em %s: pacote de 09/02/2026 e versão 1.01, no DPS e no evento', instante => {
    expect(layoutAt('DPS', 'P', new Date(instante))).toEqual({ layout: 'xsd-20260209', version: '1.01' })
    expect(layoutAt('EVENT', 'P', new Date(instante))).toEqual({ layout: 'xsd-20260209', version: '1.01' })
  })
})

describe('RETRATO de H ANTES da troca de 07/12/2026 — o que H escreveu na janela do pacote de 20/10/2026 segue igual', () => {
  it('DPS de H em 10/11/2026 com o grupo IBS/CBS: igual, byte a byte, ao da base', () => {
    expect(buildDpsXml({ ...base, ...H_NOV }, DPS_ID)).toBe(RETRATO_H_NOV_DPS_COM_GRUPO)
  })
  it('pedido de cancelamento de H em 10/11/2026: igual, byte a byte, ao da base', () => {
    expect(cancel('H', '2026-11-10T10:00:00-03:00')).toBe(RETRATO_H_NOV_CANCELAMENTO)
  })
})
