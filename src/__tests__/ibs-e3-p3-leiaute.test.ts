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
import fs from 'fs'
import path from 'path'
import { buildDpsId, buildDpsXml, buildCancelEventXml, parseNfseDeclaration, nfseDpsHasIbscbs } from '../authority/dps-builder'
import { layoutAt, LAYOUT_CALENDAR, NfseLayout } from '../authority/layout-calendar'
import type { CancelEventInput, DpsInput } from '../authority/types'
import { extractDanfseFields } from '../nfse/danfse'
import { nfseAdnAcervo } from './nfse-adn-acervo'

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
/** H em 20/12/2026: depois da troca — o pacote de 08/12/2026. */
const H_DEZ: Pick<DpsInput, 'environment' | 'dhEmi'> = { environment: 'H', dhEmi: '2026-12-20T10:15:30-03:00' }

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

// ---------------------------------------------------------------------------
// o leiaute NOVO de H — pacote de 08/12/2026 (NT 009 v1.02), `versao="1.02"`: o DPS
// ---------------------------------------------------------------------------

describe('calendário de H — o DPS troca de pacote em 07/12/2026, 00:00 de Brasília (03:00 UTC)', () => {
  it.each([
    ['2026-12-07T02:59:59Z', 'xsd-20261020', '1.01'],   // o último segundo do pacote de 20/10/2026
    ['2026-12-07T03:00:00Z', 'xsd-20261208', '1.02'],   // o instante da linha nova
    ['2026-12-07T20:46:55Z', 'xsd-20261208', '1.02'],   // a hora da recusa da nota 7899 (o DPS 1.01 levou E1235)
    ['2026-12-30T12:00:00Z', 'xsd-20261208', '1.02'],
    ['2027-06-01T00:00:00Z', 'xsd-20261208', '1.02'],
  ] as const)('em %s o DPS de H está no %s, versão %s', (instante, layout, version) => {
    expect(layoutAt('DPS', 'H', new Date(instante))).toEqual({ layout, version })
  })
  it('as linhas do pacote novo são DUAS, as duas de H e no MESMO instante (DPS e evento); nenhuma linha de P aponta o pacote de 08/12 nem a versão 1.02', () => {
    const novas = LAYOUT_CALENDAR.filter(l => l.layout === 'xsd-20261208' || l.version === '1.02')
    expect(novas).toEqual([
      { document: 'DPS', environment: 'H', validFrom: '2026-12-07T03:00:00Z', layout: 'xsd-20261208', version: '1.02' },
      { document: 'EVENT', environment: 'H', validFrom: '2026-12-07T03:00:00Z', layout: 'xsd-20261208', version: '1.02' },
    ])
    for (const l of LAYOUT_CALENDAR.filter(x => x.environment === 'P')) {
      expect([l.document, l.layout, l.version]).toEqual([l.document, 'xsd-20260209', '1.01'])
    }
  })
  it('pelo `dhEmi` ESCRITO (com fuso): 06/12 23:59:59-03:00 ainda sai no pacote de 20/10; 07/12 00:00:00-03:00 já sai no de 08/12', () => {
    const antes = buildDpsXml({ ...base, environment: 'H', dhEmi: '2026-12-06T23:59:59-03:00' }, DPS_ID)
    const depois = buildDpsXml({ ...base, environment: 'H', dhEmi: '2026-12-07T00:00:00-03:00' }, DPS_ID)
    expect(antes).toContain('versao="1.01"')
    expect(antes).toContain('</toma><serv>')
    expect(depois).toContain('versao="1.02"')
    expect(depois).toContain('</toma><indDest>0</indDest><serv>')
  })
  it('a versão de CADA linha do calendário é a que o XSD do pacote dela aceita (`TVerNFSe`) — a de 08/12/2026 só aceita 1.02', () => {
    const tVerNFSe = tVerNFSeOf
    expect(tVerNFSe('xsd-20261208').source).toBe('^(?:1\\.02)$')
    expect(tVerNFSe('xsd-20261208').test('1.01')).toBe(false)
    expect(tVerNFSe('xsd-20261020').test('1.02')).toBe(false)
    for (const l of LAYOUT_CALENDAR) {
      expect({ l, accepted: tVerNFSe(l.layout).test(l.version) }).toEqual({ l, accepted: true })
    }
  })
})

describe('DPS de H no pacote de 08/12/2026 — as costuras, exatas (RF-NFS-28, RF-NFS-30)', () => {
  const comGrupo = buildDpsXml({ ...base, ...H_DEZ }, DPS_ID)
  const soComNbs = buildDpsXml({ ...soNbs, ...H_DEZ }, DPS_ID)
  const semNada = buildDpsXml({ ...semNbs, ...H_DEZ }, DPS_ID)
  const semTomador = buildDpsXml({ ...soNbs, ...H_DEZ, toma: undefined }, DPS_ID)

  it('o XML INTEIRO: difere do DPS da janela de 20/10 (o retrato de novembro) só no `versao` e no `indDest`, que sai do grupo e entra depois do `toma` (e no dhEmi do dado)', () => {
    const esperado = RETRATO_H_NOV_DPS_COM_GRUPO
      .replace('versao="1.01"', 'versao="1.02"')
      .replace('<dhEmi>2026-11-10T10:15:30-03:00</dhEmi>', '<dhEmi>2026-12-20T10:15:30-03:00</dhEmi>')
      .replace('<cIndOp>100301</cIndOp><indDest>0</indDest>', '<cIndOp>100301</cIndOp>')
      .replace('</toma><serv>', '</toma><indDest>0</indDest><serv>')
    expect(esperado).not.toBe(RETRATO_H_NOV_DPS_COM_GRUPO)
    expect(comGrupo).toBe(esperado)
  })
  it.each([['com o grupo', comGrupo], ['só com a NBS', soComNbs], ['sem NBS nem grupo', semNada], ['sem tomador', semTomador]])(
    'DPS %s: `versao="1.02"`, o finNFSe e UM indDest, os dois no infDPS', (_nome, xml) => {
      expect(xml).toContain('<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infDPS Id="')
      expect(xml).toContain('<tpEmit>1</tpEmit><finNFSe>0</finNFSe><cLocEmi>4106902</cLocEmi>')
      expect(xml.match(/<finNFSe>/g)).toHaveLength(1)
      expect(xml.match(/<indDest>/g)).toHaveLength(1)
      expect(xml).toContain('<indDest>0</indDest><serv>')
      expect(xml).not.toMatch(/<IBSCBS>[\s\S]*<indDest>/)                  // nunca dentro do grupo
    })
  it('com tomador o indDest vem logo depois do `toma`; sem tomador, logo depois do `prest`', () => {
    expect(comGrupo).toContain('</toma><indDest>0</indDest><serv>')
    expect(semTomador).toContain('</prest><indDest>0</indDest><serv>')
    expect(semTomador).not.toContain('<toma>')
  })
  it('o grupo IBS/CBS: cIndOp + valores/trib{CST, cClassTrib, gIBSCBS vazio}, último filho do infDPS — sem finNFSe e sem indDest', () => {
    expect(comGrupo).toContain('<IBSCBS><cIndOp>100301</cIndOp><valores><trib><CST>000</CST><cClassTrib>000001</cClassTrib>'
      + '<gIBSCBS></gIBSCBS></trib></valores></IBSCBS></infDPS>')
    for (const xml of [soComNbs, semNada, semTomador]) expect(xml).not.toContain('<IBSCBS>')
  })
  it('o cServ segue a ordem do pacote de 20/10 (cNBS antes do xDescServ); sem NBS fica igual ao de sempre', () => {
    expect(comGrupo).toContain('<cServ><cTribNac>010201</cTribNac><cNBS>115021000</cNBS><xDescServ>Suporte mensal</xDescServ></cServ>')
    expect(semNada).toContain('<cServ><cTribNac>010201</cTribNac><xDescServ>Suporte mensal</xDescServ></cServ>')
  })
  it('nada fora do 1º release: nem `dest` (o indDest é sempre 0), nem os grupos novos da NT 009, nem tpRetPisCofins', () => {
    for (const no of ['indFinal', 'tpOper', 'tpEnteGov', 'dest', 'interm', 'imovel', 'bensMoveis', 'gReeRepRes', 'vAjusteBC', 'cCredPres', 'gTribRegular', 'gDif', 'tpRetPisCofins']) {
      expect({ no, present: comGrupo.includes(`<${no}>`) }).toEqual({ no, present: false })
    }
  })
})

describe('a declaração IBS/CBS do DPS de 08/12/2026 é lida de volta igual (ida e volta pela FORMA do documento)', () => {
  /** A NFS-e autorizada mínima que EMBUTE o DPS montado (o fisco devolve o nosso DPS dentro do infNFSe). */
  const nfseOf = (dpsXml: string): string => '<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">'
    + `<infNFSe Id="NFS${'4'.repeat(50)}"><nNFSe>1</nNFSe>${dpsXml.replace(/^<\?xml[^>]*\?>/, '')}</infNFSe></NFSe>`
  it('com o grupo: `parseNfseDeclaration`, `nfseDpsHasIbscbs` e o DANFSe devolvem o que o DPS escreveu', () => {
    const xml = nfseOf(buildDpsXml({ ...base, ...H_DEZ }, DPS_ID))
    expect(parseNfseDeclaration(xml)).toEqual({ cst: '000', classificationCode: '000001', placeIndicatorCode: '100301', nbs: '115021000' })
    expect(nfseDpsHasIbscbs(xml)).toBe(true)
    expect(extractDanfseFields(xml).ibscbs).toMatchObject({ cst: '000', cClassTrib: '000001', cIndOp: '100301', nbs: '115021000' })
  })
  it('sem o grupo (o indDest no infDPS NÃO é a declaração): null', () => {
    const xml = nfseOf(buildDpsXml({ ...soNbs, ...H_DEZ }, DPS_ID))
    expect(parseNfseDeclaration(xml)).toBeNull()
    expect(nfseDpsHasIbscbs(xml)).toBe(false)
  })
})

/** O padrão do `TVerNFSe` (o `versao` que o pacote aceita, no DPS e no pedido de evento) lido do `tiposSimples` do pacote, no acervo. */
function tVerNFSeOf(layout: NfseLayout): RegExp {
  const acervo = nfseAdnAcervo()
  const simples: Record<NfseLayout, string> = {
    'xsd-20260209': path.join(acervo, 'xsd', 'Schemas', '1.01', 'tiposSimples_v1.01.xsd'),
    'xsd-20261020': path.join(acervo, 'producao-restrita-20261020', 'xsd', 'tiposSimples_v1.01.xsd'),
    'xsd-20261208': path.join(acervo, 'producao-restrita-20261208', 'xsd', 'tiposSimples_v1.02.xsd'),
  }
  const type = /<xs:simpleType name="TVerNFSe">[\s\S]*?<\/xs:simpleType>/.exec(fs.readFileSync(simples[layout], 'utf8'))?.[0] ?? ''
  const pattern = /<xs:pattern value="([^"]+)"\/>/.exec(type)?.[1]
  if (!pattern) throw new Error(`TVerNFSe sem padrão no pacote ${layout}`)
  return new RegExp(`^(?:${pattern})$`)
}

// ---------------------------------------------------------------------------
// o leiaute NOVO de H — pacote de 08/12/2026, `versao="1.02"`: o pedido de evento (cancelamento)
// ---------------------------------------------------------------------------

describe('calendário de H — o pedido de evento troca de versão junto com o DPS, em 07/12/2026 03:00 UTC', () => {
  it('antes da troca a versão é 1.01 (o leiaute da janela de 20/10 a 07/12 não é afirmado aqui: o pedido é idêntico nos dois pacotes antigos)', () => {
    expect(layoutAt('EVENT', 'H', new Date('2026-10-15T12:00:00Z'))).toEqual({ layout: 'xsd-20260209', version: '1.01' })
    expect(layoutAt('EVENT', 'H', new Date('2026-11-10T13:00:00Z')).version).toBe('1.01')
    expect(layoutAt('EVENT', 'H', new Date('2026-12-07T02:59:59Z')).version).toBe('1.01')
  })
  it.each(['2026-12-07T03:00:00Z', '2026-12-07T20:46:55Z', '2026-12-30T12:00:00Z', '2027-06-01T00:00:00Z'])('em %s o evento de H está no pacote de 08/12/2026, versão 1.02', instante => {
    expect(layoutAt('EVENT', 'H', new Date(instante))).toEqual({ layout: 'xsd-20261208', version: '1.02' })
  })
  it('em TODO ambiente (H e P), em cada virada do calendário: a versão do pedido de evento é uma que o pacote do DPS daquele ambiente aceita (gates)', () => {
    // o fisco valida cada ambiente com UM pacote por vez: linha de DPS num pacote novo SEM a linha do evento deixa a NFS-e autorizada sem
    // poder ser cancelada. Vale para a virada de P também — por isso este teste não filtra o ambiente.
    for (const environment of ['H', 'P'] as const) {
      const viradas = LAYOUT_CALENDAR.filter(l => l.environment === environment).map(l => Date.parse(l.validFrom))
      const instantes = [...viradas.flatMap(v => [v - 1000, v, v + 1000]), Date.parse('2026-12-30T12:00:00Z'), Date.parse('2027-06-01T00:00:00Z')]
        .filter(t => t >= Date.parse('2000-01-01T00:00:00Z'))
      expect(instantes.length).toBeGreaterThanOrEqual(4)
      for (const t of instantes) {
        const instante = new Date(t)
        const dps = layoutAt('DPS', environment, instante)
        const evento = layoutAt('EVENT', environment, instante)
        const linha = { environment, t: instante.toISOString(), pacoteDoDps: dps.layout, versaoDoEvento: evento.version }
        expect({ ...linha, aceita: tVerNFSeOf(dps.layout).test(evento.version) }).toEqual({ ...linha, aceita: true })
      }
    }
  })
  it('em H o DPS e o evento levam SEMPRE a mesma versão (nunca um DPS 1.02 com o cancelamento dele em 1.01)', () => {
    const viradas = LAYOUT_CALENDAR.filter(l => l.environment === 'H').map(l => Date.parse(l.validFrom))
    for (const t of viradas.flatMap(v => [v - 1000, v, v + 1000]).filter(t => t >= Date.parse('2000-01-01T00:00:00Z'))) {
      const instante = new Date(t)
      expect({ t: instante.toISOString(), evento: layoutAt('EVENT', 'H', instante).version })
        .toEqual({ t: instante.toISOString(), evento: layoutAt('DPS', 'H', instante).version })
    }
  })
})

describe('pedido de cancelamento de H no pacote de 08/12/2026 — a mesma forma, `versao="1.02"`', () => {
  it('o XML INTEIRO: difere do pedido de novembro (o retrato) só no `versao` (e no dhEvento do dado)', () => {
    const esperado = RETRATO_H_NOV_CANCELAMENTO
      .replace('versao="1.01"', 'versao="1.02"')
      .replace('<dhEvento>2026-11-10T10:00:00-03:00</dhEvento>', '<dhEvento>2026-12-20T10:00:00-03:00</dhEvento>')
    expect(esperado).not.toBe(RETRATO_H_NOV_CANCELAMENTO)
    expect(cancel('H', '2026-12-20T10:00:00-03:00')).toBe(esperado)
  })
  it('só difere do pedido de P no tpAmb e no `versao`', () => {
    const h = cancel('H', '2026-12-20T10:00:00-03:00')
    expect(h.replace('<tpAmb>2</tpAmb>', '<tpAmb>1</tpAmb>').replace('versao="1.02"', 'versao="1.01"')).toBe(RETRATO_P_CANCELAMENTO)
  })
  it('pelo `dhEvento` ESCRITO (com fuso): 06/12 23:59:59-03:00 ainda sai 1.01; 07/12 00:00:00-03:00 já sai 1.02', () => {
    expect(cancel('H', '2026-12-06T23:59:59-03:00')).toContain('<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">')
    expect(cancel('H', '2026-12-07T00:00:00-03:00')).toContain('<pedRegEvento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">')
  })
})
