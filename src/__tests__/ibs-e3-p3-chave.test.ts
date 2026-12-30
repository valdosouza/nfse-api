/// <reference types="jest" />
// IBS.E3.P3 (T8) — a CHAVE DE ACESSO da NFS-e na composição da NT 009 v1.02 (item 2.17; RF-NFS-31): a cauda da chave deixou de ser
// código(9, numérico) + DV(1) e passou a série da DPS(5) + código aleatório(4, ACEITA LETRA) + DV(1). Quem cunha a chave é o fisco; a
// nfse-api só a LÊ (voz A, consulta, `GET /dps/{id}`) e a ECOA (pedido de cancelamento). Antes desta mudança a forma geral só aceitava
// dígito depois da inscrição: uma NFS-e AUTORIZADA com letra nas posições 46–49 virava 502 "nfse-sem-chave" — autorizada no fisco, sem a
// voz A aqui. UMA forma para as duas composições e para os dois ambientes: a chave antiga (só dígitos na cauda) continua lida igual.
// Vetores SINTÉTICOS (nenhuma NFS-e nossa foi autorizada com a chave nova até 30/12/2026); o molde é o de `cnpj-alfa-onda0.test.ts`.
import { gzipSync } from 'zlib'
import { transport, AuthorityContext } from 'fiscal-api'
import { adnAdapter } from '../authority/adn'
import { buildCancelEventXml, buildEventId } from '../authority/dps-builder'
import { NFSE_ACCESS_KEY_FORM, asNfseAccessKey, findNfseAccessKeyIn, issuerOfAccessKey, sameEmbeddedIssuer } from '../authority/access-key'
import { nfseFileName, cancelEventFileName } from '../nfse/transmission'

const NUM = '12345678000195'
const ALFA = '00000000E08G12'                                   // 1º CNPJ alfanumérico (RFB) — o mesmo vetor da onda 0
/** Composição ANTIGA: cMun(7) + ambGer(1) + tpInsc(1) + inscrição(14) + nNFSe(13) + AAMM(4) + código(9) + DV(1). */
const oldKeyOf = (insc: string) => '4106902' + '2' + '2' + insc + '0000000000123' + '2610' + '000000001' + '7'
/** Composição da NT 009 v1.02: … + AAMM(4) + série da DPS(5) + código aleatório(4) + DV(1). */
const newKeyOf = (insc: string, code = 'A1B2') => '4106902' + '2' + '2' + insc + '0000000000123' + '2612' + '00001' + code + '7'
const dpsIdOf = (insc: string) => 'DPS' + '4106902' + '2' + insc + '00001' + '000000000000042'
const KEY_NEW = newKeyOf(NUM)
const KEY_NEW_ALFA = newKeyOf(ALFA)
const KEY_OLD = oldKeyOf(NUM)
/** Troca o caractere da posição [pos] (contada de 1) da chave. */
const withAt = (key: string, pos: number, ch: string) => key.slice(0, pos - 1) + ch + key.slice(pos)

describe('(a) a peça da chave — a composição nova entra pela forma geral e volta como veio', () => {
  it('os vetores têm 50 posições, o código aleatório nas 46–49 e a inscrição nas 10–23', () => {
    for (const k of [KEY_NEW, KEY_NEW_ALFA, KEY_OLD]) expect(k).toHaveLength(50)
    expect(KEY_NEW.slice(45, 49)).toBe('A1B2')
    expect(KEY_NEW.slice(40, 45)).toBe('00001')
    expect(KEY_NEW.slice(9, 23)).toBe(NUM)
    expect(KEY_NEW_ALFA.slice(9, 23)).toBe(ALFA)
  })
  it.each([
    ['emitente de CNPJ numérico', KEY_NEW],
    ['emitente de CNPJ alfanumérico', KEY_NEW_ALFA],
    ['código só de letras', newKeyOf(NUM, 'ZZZZ')],
    ['código só de dígitos', newKeyOf(NUM, '0000')],
  ])('chave nova, %s: é chave e volta igual', (_l, key) => {
    expect(asNfseAccessKey(key)).toBe(key)
    expect(NFSE_ACCESS_KEY_FORM.test(key)).toBe(true)
    expect(asNfseAccessKey(`  ${key}\n`)).toBe(key)                       // só as pontas são aparadas
  })
  it('a chave ANTIGA (só dígitos depois da inscrição) continua lida como hoje', () => {
    expect(asNfseAccessKey(KEY_OLD)).toBe(KEY_OLD)
    expect(asNfseAccessKey(oldKeyOf(ALFA))).toBe(oldKeyOf(ALFA))
  })
  it.each([
    ['letra no DV da chave (posição 50)', withAt(KEY_NEW, 50, 'A')],
    ['letra na série da DPS (posição 45, a última antes do código)', withAt(KEY_NEW, 45, 'A')],
    ['letra no AAMM (posição 40)', withAt(KEY_NEW, 40, 'A')],
    ['letra no nNFSe (posição 30)', withAt(KEY_NEW, 30, 'A')],
    ['minúscula no código aleatório (posições 46–49)', newKeyOf(NUM, 'a1b2')],
    ['letra no DV da inscrição (posição 22)', withAt(KEY_NEW, 22, 'A')],
    ['letra no DV da inscrição (posição 23)', withAt(KEY_NEW, 23, 'A')],
    ['49 posições', KEY_NEW.slice(1)],
    ['51 posições', KEY_NEW + '0'],
    ['código com caractere fora de [0-9A-Z]', newKeyOf(NUM, 'A-B2')],
  ])('não é chave: %s', (label, v) => {
    expect(v.length === 50 || /posições$/.test(label)).toBe(true)   // só os dois casos de tamanho mudam o tamanho
    expect(asNfseAccessKey(v)).toBeNull()
  })
  it('CONHECIMENTO NEGATIVO: o `TSChaveNFSe` do pacote de 08/12/2026 aceita letra no DV da inscrição (posições 22–23) — a peça NÃO o copia', () => {
    const xsd20261208 = /^[0-9]{9}[0-9A-Z]{14}[0-9]{22}[0-9A-Z]{4}[0-9]$/
    const letraNoDv = withAt(KEY_NEW, 23, 'A')
    expect(xsd20261208.test(letraNoDv)).toBe(true)
    expect(asNfseAccessKey(letraNoDv)).toBeNull()
    // e tudo o que a peça aceita o XSD de 08/12 também aceita (a peça é mais estreita, nunca mais larga)
    for (const k of [KEY_NEW, KEY_NEW_ALFA, KEY_OLD, oldKeyOf(ALFA)]) expect(xsd20261208.test(k)).toBe(true)
  })
})

describe('(b) a chave nova dentro de um texto (corpo fora do JSON do contrato)', () => {
  it('é achada pela forma geral, com limites de palavra', () => {
    expect(findNfseAccessKeyIn(`resposta: ${KEY_NEW}.`)).toBe(KEY_NEW)
    expect(findNfseAccessKeyIn(`{"outro":"${KEY_NEW_ALFA}"}`)).toBe(KEY_NEW_ALFA)
    expect(findNfseAccessKeyIn(`X${KEY_NEW}`)).toBeNull()
    expect(findNfseAccessKeyIn(`${KEY_NEW}9`)).toBeNull()
    expect(findNfseAccessKeyIn(`resposta: ${KEY_OLD}.`)).toBe(KEY_OLD)   // a antiga, como hoje
  })
  it('a busca em texto tem a MESMA forma da peça, nunca mais larga: o que a peça recusa, a busca não acha (gates)', () => {
    const quaseChaves = [
      newKeyOf(NUM, 'a1b2'), newKeyOf(NUM, 'A1b2'),                                  // minúscula no código aleatório
      withAt(KEY_NEW, 22, 'A'), withAt(KEY_NEW, 23, 'A'),                            // letra no DV do CNPJ (22–23): o XSD de 08/12 aceita, a peça não
      withAt(KEY_NEW, 9, 'A'), withAt(KEY_NEW, 24, 'A'), withAt(KEY_NEW, 40, 'A'), withAt(KEY_NEW, 45, 'A'), withAt(KEY_NEW, 50, 'A'),
      withAt(KEY_OLD, 22, 'A'), withAt(KEY_OLD, 40, 'A'), withAt(KEY_NEW_ALFA, 23, 'Z'),
      KEY_NEW.slice(0, 49), KEY_NEW + '0',                                           // 49 e 51 posições
    ]
    for (const quase of quaseChaves) {
      expect({ quase, peca: asNfseAccessKey(quase) }).toEqual({ quase, peca: null })
      for (const texto of [`resposta: ${quase}.`, `{"outro":"${quase}"}`, quase]) {
        expect({ texto, achada: findNfseAccessKeyIn(texto) }).toEqual({ texto, achada: null })
      }
    }
    // e o que a busca acha é o que a peça aceita, como veio
    for (const k of [KEY_NEW, KEY_NEW_ALFA, KEY_OLD, oldKeyOf(ALFA), newKeyOf(NUM, 'ZZZZ'), newKeyOf(NUM, '0000')]) {
      expect(asNfseAccessKey(k)).toBe(k)
      expect(findNfseAccessKeyIn(`{"outro":"${k}"}`)).toBe(k)
    }
  })
})

describe('(c) o emitente embutido na chave nova — nas MESMAS posições da antiga', () => {
  it('`issuerOfAccessKey` devolve o tipo e a inscrição; chave nova e chave antiga do mesmo emitente são do MESMO emitente', () => {
    expect(issuerOfAccessKey(KEY_NEW)).toEqual({ tpInsc: '2', inscricao: NUM })
    expect(issuerOfAccessKey(KEY_NEW_ALFA)).toEqual({ tpInsc: '2', inscricao: ALFA })
    expect(sameEmbeddedIssuer(issuerOfAccessKey(KEY_NEW), issuerOfAccessKey(KEY_OLD))).toBe(true)
    expect(sameEmbeddedIssuer(issuerOfAccessKey(KEY_NEW), issuerOfAccessKey(KEY_NEW_ALFA))).toBe(false)
  })
  it('o nome do arquivo fiscal leva a chave nova COMO É', () => {
    expect(nfseFileName(KEY_NEW)).toBe(`${KEY_NEW}-nfse.xml`)
    expect(cancelEventFileName(KEY_NEW)).toBe(`${KEY_NEW}-evt101101.xml`)
  })
})

// ---------------------------------------------------------------------------
// (d) adaptador ADN com transporte falso — a voz com a chave nova (nenhuma chamada ao fisco)
// ---------------------------------------------------------------------------
const mockHttp = jest.fn()
transport.request = mockHttp as any
const ctx: AuthorityContext = { environment: 'H', cert: Buffer.from('cert-pem'), key: Buffer.from('key-pem') }
const gz = (xml: string) => gzipSync(Buffer.from(xml, 'utf8')).toString('base64')
const ok = (obj: unknown, status = 200) => ({ status, headers: {}, text: obj == null ? '' : JSON.stringify(obj) })
const SEFIN = { dataHoraProcessamento: '2026-12-30T18:45:27.438738-03:00', tipoAmbiente: 2, versaoAplicativo: 'SefinNacional_1.6.0' }
const noEvent = () => ({ status: 404, headers: {}, text: JSON.stringify(SEFIN) })
const arquivoXml = (xml: string) => Buffer.from(gz(xml), 'utf8').toString('base64')

const nfseXmlOf = (key: string, dpsId: string) => '<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">'
  + `<infNFSe Id="NFS${key}"><xLocEmi>Curitiba</xLocEmi><nNFSe>123</nNFSe><ambGer>2</ambGer><tpEmis>1</tpEmis><cStat>100</cStat>`
  + `<dhProc>2026-12-30T13:16:01-03:00</dhProc><nDFSe>555</nDFSe><emit><CNPJ>${key.slice(9, 23)}</CNPJ><xNome>Empresa Nova</xNome></emit>`
  + `<DPS versao="1.02"><infDPS Id="${dpsId}"><tpAmb>2</tpAmb><dhEmi>2026-12-30T10:15:30-03:00</dhEmi><nDPS>42</nDPS></infDPS></DPS></infNFSe>`
  + '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/><SignatureValue>x</SignatureValue></Signature></NFSe>'
const eventXmlOf = (key: string) => '<?xml version="1.0" encoding="UTF-8"?><evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">'
  + `<infEvento Id="EVT${'0'.repeat(59)}"><verAplic>SNNFSE</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento><dhProc>2026-12-30T15:00:00-03:00</dhProc><nDFSe>556</nDFSe>`
  + `<pedRegEvento versao="1.02"><infPedReg Id="PRE${key}101101"><tpAmb>2</tpAmb><verAplic>v</verAplic><dhEvento>2026-12-30T14:59:00-03:00</dhEvento>`
  + `<CNPJAutor>${key.slice(9, 23)}</CNPJAutor><chNFSe>${key}</chNFSe>`
  + '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>Erro na emissão da nota fiscal</xMotivo></e101101></infPedReg></pedRegEvento></infEvento></evento>'
const eventsOf = (key: string, file: string) => ok({ ...SEFIN, eventos: [{ chaveAcesso: key, tipoEvento: 101101, numeroPedidoRegistroEvento: 1,
  dataHoraRecebimento: '2026-12-30T14:59:04.82', arquivoXml: file }] })

beforeEach(() => mockHttp.mockReset())

describe.each([
  ['CNPJ numérico', KEY_NEW, dpsIdOf(NUM)],
  ['CNPJ alfanumérico', KEY_NEW_ALFA, dpsIdOf(ALFA)],
])('(d) NFS-e AUTORIZADA com a chave nova, emitente de %s — vira voz A (antes: 502 "nfse-sem-chave")', (_l, key, dpsId) => {
  const sent = `<DPS><infDPS Id="${dpsId}"/></DPS>`
  it('transmitir: a chave do JSON e a do XML (Id sem "NFS") são lidas como vieram', async () => {
    mockHttp.mockResolvedValueOnce(ok({ chaveAcesso: key, nfseXmlGZipB64: gz(nfseXmlOf(key, dpsId)) }, 201))
    expect((await adnAdapter.transmit(ctx, sent)).accessKey).toBe(key)
  })
  it('transmitir: só a chave do XML (JSON sem `chaveAcesso`) também vira a voz', async () => {
    mockHttp.mockResolvedValueOnce(ok({ nfseXmlGZipB64: gz(nfseXmlOf(key, dpsId)) }, 201))
    expect((await adnAdapter.transmit(ctx, sent)).accessKey).toBe(key)
  })
  it('transmitir: chave do JSON ≠ chave do XML só numa LETRA do código continua resposta TROCADA (502) — a tolerância é à forma, nunca à divergência', async () => {
    const outra = withAt(key, 46, 'C')
    expect(asNfseAccessKey(outra)).toBe(outra)
    mockHttp.mockResolvedValueOnce(ok({ chaveAcesso: outra, nfseXmlGZipB64: gz(nfseXmlOf(key, dpsId)) }, 201))
    await expect(adnAdapter.transmit(ctx, sent)).rejects.toMatchObject({ statusCode: 502 })
  })
  it('consultar: a NFS-e da chave nova pedida é a autorizada; a de OUTRA chave (uma letra do código) é resposta trocada', async () => {
    mockHttp.mockResolvedValueOnce(ok({ nfseXmlGZipB64: gz(nfseXmlOf(key, dpsId)) }))
    for (let i = 0; i < 4; i++) mockHttp.mockResolvedValueOnce(noEvent())
    expect(await adnAdapter.queryNfse(ctx, key)).toMatchObject({ accessKey: key, status: 'authorized' })
    mockHttp.mockResolvedValueOnce(ok({ nfseXmlGZipB64: gz(nfseXmlOf(withAt(key, 46, 'C'), dpsId)) }))
    await expect(adnAdapter.queryNfse(ctx, key)).rejects.toMatchObject({ statusCode: 502 })
  })
  it('consultar: o cancelamento (e101101 com o <chNFSe> da chave nova) é reconhecido', async () => {
    mockHttp.mockResolvedValueOnce(ok({ nfseXmlGZipB64: gz(nfseXmlOf(key, dpsId)) }))
      .mockResolvedValueOnce(eventsOf(key, arquivoXml(eventXmlOf(key))))
    expect(await adnAdapter.queryNfse(ctx, key)).toMatchObject({ status: 'cancelled', cancelled: { eventCode: '101101' } })
  })
  it('`GET /dps/{id}`: o JSON `chaveAcesso` com a chave nova devolve a chave', async () => {
    mockHttp.mockResolvedValueOnce(ok({ chaveAcesso: key }))
    expect(await adnAdapter.queryDpsAccessKey(ctx, dpsId)).toBe(key)
  })
})

describe('(b) no adaptador — `GET /dps/{id}` com a chave nova só no TEXTO do corpo', () => {
  it('achada pela forma geral (o JSON não declara `chaveAcesso`)', async () => {
    mockHttp.mockResolvedValueOnce({ status: 200, headers: {}, text: `{"outro":"${KEY_NEW}"}` })
    expect(await adnAdapter.queryDpsAccessKey(ctx, dpsIdOf(NUM))).toBe(KEY_NEW)
  })
})

describe('(e) o pedido de cancelamento ECOA a chave nova como veio', () => {
  it.each([['CNPJ numérico', KEY_NEW], ['CNPJ alfanumérico', KEY_NEW_ALFA]])('emitente de %s: <chNFSe> e Id="PRE…" levam a chave igual', (_l, key) => {
    expect(buildEventId(key, '101101')).toBe(`PRE${key}101101`)
    const xml = buildCancelEventXml({ accessKey: key, dhEvento: '2026-12-30T11:00:00-03:00', cMotivo: '2', xMotivo: 'Serviço não prestado ao cliente',
      environment: 'H', verAplic: 'v', cnpjAutor: NUM })
    expect(xml).toContain(`<chNFSe>${key}</chNFSe>`)
    expect(xml).toContain(`Id="PRE${key}101101"`)
  })
  it('recusa o que não é chave (minúscula no código; nada aparado no escritor)', () => {
    expect(() => buildEventId(newKeyOf(NUM, 'a1b2'), '101101')).toThrow(/chave de acesso inválida/)
    expect(() => buildEventId(` ${KEY_NEW}`, '101101')).toThrow(/chave de acesso inválida/)
  })
})
