/// <reference types="jest" />
// Frente do CNPJ alfanumérico — ONDA 1 na nfse-api (D-CJ7/D-CJ15, Valdo 2026-10-16): o ESCRITOR segue o LEIAUTE vigente do ambiente. O
// calendário identifica o PACOTE XSD publicado (produção restrita × produção têm a MESMA 1.01 com gramáticas diferentes) e o fato "aceita
// CNPJ com letra" vem do XSD arquivado — por id do pacote (D-CJ37, 2026-12-12: H aceita desde a troca para o pacote de 20/10/2026 21:10 UTC). A recusa legível antes da reserva está em `transmission.test.ts` ("D-CJ7 — …"); aqui, os FATOS e os
// CINTOS do montador (o que chega até ele fora do leiaute LANÇA — nunca vai ao fisco nem mutilado).
import { LAYOUT_ALPHANUMERIC_CNPJ, LAYOUT_CALENDAR, assertLayoutCalendar, cnpjAlphanumericAccepted, layoutAt } from '../authority/layout-calendar'
import { buildCancelEventXml, buildDpsId, buildDpsXml } from '../authority/dps-builder'
import { cnpjOfAccessKey } from '../authority/access-key'
import type { DpsInput } from '../authority/types'

const ALFA = 'PC3D315K000193'
const NUM = '12345678000195'
const NOW = new Date('2026-12-12T12:00:00Z')

describe('D-CJ7 — o calendário por LEIAUTE (pacote XSD), não só por versão', () => {
  it('produção restrita aceita CNPJ com letra desde a troca para o pacote de 20/10/2026 (D-CJ37); produção ainda não', () => {
    for (const doc of ['DPS', 'EVENT'] as const) {
      expect(cnpjAlphanumericAccepted(doc, 'H', NOW)).toBe(true)
      expect(cnpjAlphanumericAccepted(doc, 'P', NOW)).toBe(false)
      expect(cnpjAlphanumericAccepted(doc, 'H', new Date('2026-10-20T21:09:59Z'))).toBe(false)
      expect(layoutAt(doc, 'H', NOW).version).toBe(layoutAt(doc, 'P', NOW).version)   // mesma versão, pacotes diferentes
      expect(layoutAt(doc, 'H', NOW).layout).not.toBe(layoutAt(doc, 'P', NOW).layout)
    }
  })
  it('todo pacote do calendário tem o FATO registrado; os fatos são congelados', () => {
    for (const l of LAYOUT_CALENDAR) expect(typeof LAYOUT_ALPHANUMERIC_CNPJ[l.layout]).toBe('boolean')
    expect(Object.isFrozen(LAYOUT_ALPHANUMERIC_CNPJ)).toBe(true)
    expect(() => { (LAYOUT_ALPHANUMERIC_CNPJ as any)['xsd-20260209'] = true }).toThrow()
  })
  // gate socrático da onda 1: uma linha NOVA nunca pode ser MENOS permissiva que a anterior do mesmo documento × ambiente — senão a nota
  // autorizada com letra (DPS) não teria mais leiaute para o PEDIDO DE CANCELAMENTO dela (EVENT), e o "aceita letra" voltaria atrás em
  // silêncio. Se o fisco algum dia recuar, é DECISÃO (questão ao Valdo), não uma linha a mais no calendário.
  it('MONOTONIA: por documento × ambiente, aceitar CNPJ com letra nunca volta atrás; e o EVENT aceita sempre que o DPS aceita', () => {
    const groups = new Map<string, typeof LAYOUT_CALENDAR[number][]>()
    for (const l of LAYOUT_CALENDAR) groups.set(`${l.document}/${l.environment}`, [...(groups.get(`${l.document}/${l.environment}`) ?? []), l])
    for (const [key, lines] of groups) {
      const sorted = [...lines].sort((a, b) => Date.parse(a.validFrom) - Date.parse(b.validFrom))
      for (let i = 1; i < sorted.length; i++) {
        const before = LAYOUT_ALPHANUMERIC_CNPJ[sorted[i - 1].layout]
        const after = LAYOUT_ALPHANUMERIC_CNPJ[sorted[i].layout]
        expect([key, sorted[i].validFrom, before && !after]).toEqual([key, sorted[i].validFrom, false])
      }
    }
    // em CADA virada do calendário (e um instante depois de todas), quem aceita no DPS aceita no EVENT do mesmo ambiente
    const instants = [...new Set(LAYOUT_CALENDAR.map(l => Date.parse(l.validFrom)))].map(t => new Date(t)).concat(NOW)
    for (const env of ['H', 'P'] as const) {
      for (const t of instants) {
        if (cnpjAlphanumericAccepted('DPS', env, t)) expect([env, t.toISOString(), cnpjAlphanumericAccepted('EVENT', env, t)]).toEqual([env, t.toISOString(), true])
      }
    }
  })
})

const base = (env: 'H' | 'P', prest: string, toma: string): DpsInput => ({
  environment: env, dhEmi: '2026-12-12T09:00:00-03:00', verAplic: 'nfse-api', serie: 1, nDps: 42, dCompet: '2026-12-12', tpEmit: '1',
  cLocEmi: '4106902',
  prest: { cnpj: prest, regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' } },
  toma: { cnpj: toma, xNome: 'Cliente' },
  serv: { locPrest: { cLocPrestacao: '4106902' }, cServ: { cTribNac: '010201', xDescServ: 'Licença' } },
  valores: { vServ: 100, vDescIncond: 0, trib: { tribMun: { tribISSQN: '1', tpRetISSQN: '1' }, totTrib: { pTotTribSN: 6 } } },
} as any)

describe('D-CJ7/D-CJ15 — os cintos do montador (forma canônica + leiaute; nunca `digits()` sobre inscrição)', () => {
  it('HOMOLOGAÇÃO: prestador, tomador e Id alfanuméricos vão como são', () => {
    const id = buildDpsId('4106902', '2', ALFA, 1, 42)
    const xml = buildDpsXml(base('H', ALFA, '00000000E08G12'), id)
    expect(xml).toContain(`<prest><CNPJ>${ALFA}</CNPJ>`)
    expect(xml).toContain('<toma><CNPJ>00000000E08G12</CNPJ>')
    expect(xml).toContain(`Id="${id}"`)
  })
  it('PRODUÇÃO: Id, prestador ou tomador com letra LANÇAM (a fonte de fatos já recusou legível antes — isto é o cinto)', () => {
    expect(() => buildDpsXml(base('P', ALFA, NUM), buildDpsId('4106902', '2', ALFA, 1, 42))).toThrow(/não aceita CNPJ com letras/)
    expect(() => buildDpsXml(base('P', ALFA, NUM), buildDpsId('4106902', '2', NUM, 1, 42))).toThrow(/CNPJ do prestador alfanumérico/)
    expect(() => buildDpsXml(base('P', NUM, ALFA), buildDpsId('4106902', '2', NUM, 1, 42))).toThrow(/CNPJ do tomador alfanumérico/)
    expect(buildDpsXml(base('P', NUM, '98765432000198'), buildDpsId('4106902', '2', NUM, 1, 42))).toContain(`<prest><CNPJ>${NUM}</CNPJ>`)
  })
  it('fora da forma canônica (máscara, minúscula) LANÇA em qualquer ambiente — nada é removido no escritor', () => {
    for (const bad of ['12.345.678/0001-95', 'pc3d315k000193']) {
      expect(() => buildDpsXml(base('H', bad, NUM), buildDpsId('4106902', '2', NUM, 1, 42))).toThrow(/fora da forma canônica/)
    }
    expect(() => buildDpsXml({ ...base('H', NUM, NUM), toma: { cpf: '529.982.247-25', xNome: 'X' } } as any, buildDpsId('4106902', '2', NUM, 1, 42)))
      .toThrow(/CPF do tomador fora da forma/)
  })
  it('pedido de cancelamento: CNPJAutor alfanumérico em H vai como é; em P LANÇA (o leiaute do EVENTO é o dele)', () => {
    const key = '4106902' + '2' + '2' + ALFA + '0000000000123' + '2610' + '000000001' + '7'
    const ev = (env: 'H' | 'P') => buildCancelEventXml({ accessKey: key, dhEvento: '2026-12-12T10:00:00-03:00', cMotivo: '2',
      xMotivo: 'Serviço não prestado ao cliente', environment: env, verAplic: 'v', cnpjAutor: ALFA })
    expect(ev('H')).toContain(`<CNPJAutor>${ALFA}</CNPJAutor>`)
    expect(() => ev('P')).toThrow(/CNPJ do autor alfanumérico/)
  })
})

// D-CJ19 (= Q-CJ19 (a), Valdo 2026-10-16): o CNPJ do emitente de documento JÁ autorizado sai da CHAVE (pasta + CNPJAutor)
describe('D-CJ19 — cnpjOfAccessKey: o emitente embutido na chave, como veio', () => {
  // chave de 50: cMun(7) + ambGer(1) + tpInsc(1) + inscrição(14) + nNFSe(13) + AAMM(4) + código(9) + DV(1)
  const key = (tpInsc: string, insc: string) => `4106902` + `2` + tpInsc + insc + `0000000000123` + `2608` + `000012345` + `6`
  it('tpInsc 2 + forma canônica (numérica ou alfanumérica) → as 14 posições exatamente; o DV da inscrição é do fisco (não conferido)', () => {
    expect(cnpjOfAccessKey(key('2', NUM))).toBe(NUM)
    expect(cnpjOfAccessKey(key('2', ALFA))).toBe(ALFA)
    expect(cnpjOfAccessKey(key('2', '12345678000199'))).toBe('12345678000199')       // voz do fisco: forma, não DV
  })
  it('emitente CPF, letra no DV da inscrição, chave fora da forma → null (quem chama usa o recurso)', () => {
    expect(cnpjOfAccessKey(key('1', '00052998224725'))).toBeNull()
    expect(cnpjOfAccessKey(key('2', 'PC3D315K0001AB'))).toBeNull()                    // fora da forma geral da chave
    expect(cnpjOfAccessKey(key('2', ALFA.toLowerCase()))).toBeNull()                  // minúscula: a chave não tem a forma (nada é "subido")
    expect(cnpjOfAccessKey('lixo')).toBeNull()
  })
})

// CNPJ.E4.P1 T2 (D-CJ37, RF-NFS-27 — Valdo 2026-12-12): o calendário e o leiaute por ambiente CONVIVEM depois do rebase sobre o calendário
// por pacote (D-IB110). Casos espelham os vetores propostos ao fiscal-api (LAY-007 a LAY-009). Fonte do padrão do Id: `TSIdDPS` do
// `tiposSimples_v1.01.xsd` do pacote da produção restrita de 20/10/2026 — `DPS[0-9]{7}(1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}` (literal aqui; o
// teste não lê o acervo).
describe('CNPJ.E4.P1 T2 — calendário × leiaute por ambiente (D-CJ37, RF-NFS-27)', () => {
  const H_AFTER = new Date('2026-10-21T12:00:00Z')
  const P_TODAY = new Date('2026-12-12T12:00:00Z')
  const TS_ID_DPS_20261020 = /^DPS[0-9]{7}(1[0-9]{14}|2[0-9A-Z]{14})[0-9]{20}$/
  it('LAY-007: DPS em H depois de 20/10/2026 21:10 UTC → pacote xsd-20261020, aceita letra', () => {
    expect(layoutAt('DPS', 'H', H_AFTER)).toEqual({ layout: 'xsd-20261020', version: '1.01' })
    expect(cnpjAlphanumericAccepted('DPS', 'H', H_AFTER)).toBe(true)
  })
  it('LAY-008: DPS em P hoje → pacote xsd-20260209, não aceita letra', () => {
    expect(layoutAt('DPS', 'P', P_TODAY)).toEqual({ layout: 'xsd-20260209', version: '1.01' })
    expect(cnpjAlphanumericAccepted('DPS', 'P', P_TODAY)).toBe(false)
  })
  it('LAY-009: EVENTO em H depois da troca → pacote xsd-20261020, aceita letra (antes da D-CJ37 o evento de H seguia no 09/02)', () => {
    expect(layoutAt('EVENT', 'H', H_AFTER)).toEqual({ layout: 'xsd-20261020', version: '1.01' })
    expect(cnpjAlphanumericAccepted('EVENT', 'H', H_AFTER)).toBe(true)
  })
  it('EVENTO em P hoje → pacote xsd-20260209, não aceita letra', () => {
    expect(layoutAt('EVENT', 'P', P_TODAY)).toEqual({ layout: 'xsd-20260209', version: '1.01' })
    expect(cnpjAlphanumericAccepted('EVENT', 'P', P_TODAY)).toBe(false)
  })
  it('H monta o DPS com CNPJ alfanumérico e o Id casa o TSIdDPS do pacote de 20/10; P lança ANTES de montar', () => {
    const id = buildDpsId('4106902', '2', ALFA, 1, 42)
    expect(id).toMatch(TS_ID_DPS_20261020)
    const input = (env: 'H' | 'P') => ({ ...base(env, ALFA, NUM), dhEmi: '2026-10-21T09:00:00-03:00', dCompet: '2026-10-21' } as DpsInput)
    const xml = buildDpsXml(input('H'), id)
    expect(xml).toContain(`Id="${id}"`)
    expect(xml).toContain(`<prest><CNPJ>${ALFA}</CNPJ>`)
    expect(() => buildDpsXml(input('P'), id)).toThrow(/não aceita CNPJ com letras/)
  })
  it('gate adversarial (LOW-2): a cerca do BOOT recusa linha nova que deixa de aceitar letra (P passa ao 20/10 e volta ao 09/02)', () => {
    const recuo = [...LAYOUT_CALENDAR,
      { document: 'DPS' as const, environment: 'P' as const, validFrom: '2027-01-01T00:00:00Z', layout: 'xsd-20261020' as const, version: '1.01' },
      { document: 'DPS' as const, environment: 'P' as const, validFrom: '2027-02-01T00:00:00Z', layout: 'xsd-20260209' as const, version: '1.01' }]
    expect(() => assertLayoutCalendar(recuo)).toThrow(/deixa de aceitar CNPJ com letra em 2027-02-01T00:00:00Z/)
    expect(() => assertLayoutCalendar(recuo.slice(0, -1))).not.toThrow()
    expect(() => assertLayoutCalendar(LAYOUT_CALENDAR)).not.toThrow()
  })
})
