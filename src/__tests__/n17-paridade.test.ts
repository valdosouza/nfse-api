/// <reference types="jest" />
// N17 (parte 2 da NE-1a, passo 7 — D-NE72 = Q-NE72 (a), Valdo 2026-10-12): o leitor de XML da NFS-e por PARSER (núcleo `xml/reader.ts`) ×
// o leitor por regex COMO ESTAVA PUBLICADO (oráculo congelado em `legacy-xml-oracle.ts`).
//  - CORPUS REAL do dev — os XML da FAMÍLIA NFS-e (raiz no namespace da NFS-e) em setes-api/storage (produção, e homologação em `<cnpj>/H/`)
//    e em nfse-api/storage-smoke (homologação): saída IDÊNTICA — nada do conteúdo é impresso. NFSE.E7.P4 (2026-12-07): a nfe-api grava no
//    MESMO arquivo fiscal e os documentos dela ficam FORA; o campo `ibscbs` do DANFSe (IB-3), que o oráculo não conhece, não entra na comparação;
//  - fixtures BEM-FORMADAS (sintéticas): IDÊNTICA;
//  - os casos ESTRANHOS: o leitor RECUSA (CDATA, filho ou comentário no valor, XML ilegível, referência inválida) e o adaptador transforma a
//    recusa no ambíguo pela causa que já existe — a divergência é INTENCIONAL e fica fixada aqui ([DECIDIDO — D-NE72]).
// Medição do passo 7 (instrumentação temporária, revertida): 1014 leituras da suíte inteira, 0 divergência fora dos casos estranhos.
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { parseXml, firstElement, attrOf, elementsOf, XmlUnreadableError } from 'fiscal-api'
import { parseNfseXml, parseEventXml, firstText, NFSE_XML, NFSE_NS } from '../authority/dps-builder'
import { extractDanfseFields } from '../nfse/danfse'
import { asNfseAccessKey } from '../authority/access-key'
import {
  legacy_parseNfseXml, legacy_parseEventXml, legacy_firstText, legacy_extractDanfseFields, legacy_sentDpsIdOf, legacy_eventSignature,
} from './legacy-xml-oracle'

const WORKSPACE = path.resolve(__dirname, '..', '..', '..')
const walkXml = (dir: string): string[] => (!fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
  d.isDirectory() ? walkXml(path.join(dir, d.name)) : d.name.endsWith('.xml') ? [path.join(dir, d.name)] : []))
const label = (f: string) => path.basename(f).replace(/\d{20,}/, '<k>')
/** A chave na FORMA GERAL de 50 posições e como veio (IBS.E3.P3: desde a NT 009 v1.02 a chave pode ter letra no código aleatório — já não é `^\d{50}$`). */
const isAccessKey = (k: string | null | undefined): boolean => typeof k === 'string' && asNfseAccessKey(k) === k
/** A FAMÍLIA do documento = o namespace da RAIZ (NFSE.E7.P4): o arquivo fiscal do dev guarda mais de uma família (a nfe-api grava na mesma
 *  pasta) e a paridade do N17 é do leitor da NFS-e. Documento ilegível ou de raiz sem namespace NÃO tem família: o teste o acusa, nunca o pula. */
const familyOf = (xml: string): string => { try { return parseXml(xml).documentElement?.namespaceURI || 'sem-namespace' } catch { return 'ilegível' } }
/** O DANFSe SEM o campo `ibscbs` (IB-3): o oráculo foi congelado antes dele e não o conhece (NFSE.E7.P4). As outras chaves ficam, na ordem. */
const withoutIbscbs = (fields: object) => Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'ibscbs'))
/** A declaração IBS/CBS como o DPS embutido a ESCREVEU, pelo TEXTO — sem passar pelo leitor em teste: `CST`, `cClassTrib` e `cIndOp` do grupo
 *  `IBSCBS` de dentro do `infDPS`; null = o DPS não levou o grupo. Serve só para COMPARAR (verdadeiro/falso): o valor nunca é impresso. */
const declaredInText = (xml: string): (string | null)[] | null => {
  const group = /<infDPS\b(?:(?!<\/infDPS>)[\s\S])*?(<IBSCBS\b[\s\S]*?<\/IBSCBS>)/.exec(xml)?.[1]
  return group ? ['CST', 'cClassTrib', 'cIndOp'].map(n => new RegExp(`<${n}>([^<]*)</${n}>`).exec(group)?.[1] ?? null) : null
}
/** O Id do DPS enviado pelo leitor (a mesma busca do `sentDpsIdOf` do adaptador). */
const sentDpsId = (xml: string) => { const el = firstElement(parseXml(xml), 'infDPS', NFSE_XML, e => attrOf(e, 'Id') !== null); return el ? attrOf(el, 'Id') : null }
/** A assinatura do evento (D-F89/D-F93/D-F96) pelo leitor novo — a MESMA fórmula do adaptador. */
const eventSignature = (xml: string) => {
  const e = parseEventXml(xml)
  return JSON.stringify([e.eventCode, e.eventId, e.dhProc, e.dhEvento, e.nSeqEvento, e.cMotivo, e.xMotivo, e.substituteKey ?? null,
    firstText(xml, 'nDFSe'), firstText(xml, 'CNPJAutor') ?? firstText(xml, 'CPFAutor'), firstText(xml, 'ambGer'), firstText(xml, 'tpAmb')])
}
/** Os nomes das FOLHAS COM CONTEÚDO do documento (sem filho elemento e com texto) — onde o `firstText` é leitura de VALOR. As folhas VAZIAS
 *  ficam de fora: valor vazio = AUSENTE (D-NE85 — fixado abaixo). */
const leafNames = (xml: string) => [...new Set(elementsOf(parseXml(xml)).filter(e => !elementsOf(e).length && e.childNodes.length > 0).map(e => e.nodeName))]
/** As folhas VAZIAS do documento. */
const emptyLeafNames = (xml: string) => [...new Set(elementsOf(parseXml(xml)).filter(e => !elementsOf(e).length && e.childNodes.length === 0).map(e => e.nodeName))]
const refuses = (fn: () => unknown) => { try { fn(); return false } catch (e) { return e instanceof XmlUnreadableError } }

/** Compara o leitor novo com o oráculo em TUDO o que o leitor publicado lia de um documento (o campo `ibscbs` do DANFSe, que ele não conhece,
 *  fica fora ONDE existe). Devolve as divergências (rótulo do campo). */
function divergences(xml: string): string[] {
  const out: string[] = []
  const same = (field: string, a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) out.push(field) }
  same('parseNfseXml', parseNfseXml(xml), legacy_parseNfseXml(xml))
  same('parseEventXml', parseEventXml(xml), legacy_parseEventXml(xml))
  same('assinatura do evento', eventSignature(xml), legacy_eventSignature(legacy_parseEventXml(xml), xml))
  same('sentDpsIdOf', sentDpsId(xml), legacy_sentDpsIdOf(xml))
  for (const n of leafNames(xml)) same(`firstText(${n})`, firstText(xml, n), legacy_firstText(xml, n))
  // O `ibscbs` só existe na NFS-e que traz um grupo `IBSCBS` (o da declaração, no DPS embutido, ou o do fisco) e só NESSA nota sai da
  // comparação — fica o que o leitor publicado LIA: todas as outras chaves, na ordem. Na nota SEM o grupo o DANFSe é comparado INTEIRO: o
  // campo aparecer ali é divergência. O que o campo CARREGA não tem oráculo: as três folhas da declaração (`cst`, `cClassTrib`, `cIndOp`)
  // são comparadas no acervo com o TEXTO do DPS em "o corpus é lido de verdade" (abaixo); o LEITOR da declaração, na forma de 20/10/2026,
  // tem `adv-nt009-borda.test.ts`; do grupo do fisco, o total e as duas parcelas estão em `danfse.test.ts`; a recusa, o valor hostil e a
  // ausência em `adv-ib3-xml.test.ts`. O campo inteiro, de uma vez, só é afirmado em `ibscbs-ib3.test.ts`
  if (/<infNFSe\b/.test(xml)) {
    const fields = extractDanfseFields(xml)
    same('extractDanfseFields', /<IBSCBS\b/.test(xml) ? withoutIbscbs(fields) : fields, legacy_extractDanfseFields(xml))
  }
  return out
}

describe('N17 — o ORÁCULO é o leitor publicado, congelado (gate socrático do delta)', () => {
  it('o arquivo do oráculo não muda: sha256 do texto (fins de linha normalizados) = o extraído do git 38980bb', () => {
    const text = fs.readFileSync(path.join(__dirname, 'legacy-xml-oracle.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(createHash('sha256').update(text, 'utf8').digest('hex')).toBe('16be3da87a580de0cbec4daacfc4e647723047447941c605eab79387cb2c5b24')
  })
})

describe('N17 — paridade no CORPUS REAL do dev (D-NE72)', () => {
  const stored = [...walkXml(path.join(WORKSPACE, 'setes-api', 'storage')), ...walkXml(path.join(WORKSPACE, 'nfse-api', 'storage-smoke'))]
  const families = stored.map(f => [f, familyOf(fs.readFileSync(f, 'utf8'))] as const)
  const files = families.filter(([, family]) => family === NFSE_NS).map(([f]) => f)   // a paridade é da família NFS-e (NFSE.E7.P4)
  it('a FAMÍLIA do documento é o namespace da raiz (sintético): a NFS-e fica, outra família sai, e o que não tem família (ilegível, raiz sem namespace) é ACUSADO', () => {
    expect([familyOf(NFSE()), familyOf(EVENT('101101', '<cMotivo>1</cMotivo>'))]).toEqual([NFSE_NS, NFSE_NS])
    expect(familyOf('<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe/></NFe>')).toBe('http://www.portalfiscal.inf.br/nfe')
    expect(familyOf(NFSE().replace(` xmlns="${NFSE_NS}"`, ''))).toBe('sem-namespace')
    expect(familyOf(NFSE().slice(0, 200))).toBe('ilegível')
  })
  it('a declaração IBS/CBS pelo TEXTO (sintético): sem o grupo, nada; com o grupo no DPS embutido, as três folhas; só com o grupo do FISCO (fora do infDPS), nada', () => {
    const group = '<IBSCBS><cIndOp>100301</cIndOp><valores><trib><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS/></trib></valores></IBSCBS>'
    expect(declaredInText(NFSE())).toBeNull()
    expect(declaredInText(NFSE().replace('</infDPS>', `${group}</infDPS>`))).toEqual(['000', '000001', '100301'])
    expect(declaredInText(NFSE().replace('<DPS ', '<IBSCBS><valores><vBC>10.00</vBC></valores></IBSCBS><DPS '))).toBeNull()
  })
  it('o arquivo fiscal do dev guarda MAIS de uma família (a nfe-api grava na mesma pasta): fora da paridade só fica documento LEGÍVEL de OUTRA família — nenhum ilegível, nenhum de raiz sem namespace', () => {
    expect(families.filter(([, family]) => family === 'ilegível' || family === 'sem-namespace').map(([f, family]) => [label(f), family])).toEqual([])
  })
  it('saída IDÊNTICA ao leitor publicado em TUDO o que o leitor publicado lia — NFS-e, eventos e DPS de produção e de homologação (piso de 28 no dev: 14 + 14 medidos em 2026-12-07; o arquivo fiscal é vivo)', () => {
    if (!stored.length) return                                      // fora do dev (sem o arquivo fiscal) não há o que comparar;
    expect(files.length).toBeGreaterThanOrEqual(28)                 // havendo arquivo, o piso da FAMÍLIA vale (nunca passa calado sem ela)
    expect(files.map(f => [label(f), divergences(fs.readFileSync(f, 'utf8'))])).toEqual(files.map(f => [label(f), []]))
    // as folhas VAZIAS do corpus: os algoritmos da ASSINATURA (auto-fechados — nunca lidos pela família: o auto-fechado não toca dado) e o
    // `gIBSCBS` do leiaute de 20/10/2026 (D-IB112) — GRUPO sem filho obrigatório, declarado vazio ao lado de `CST`/`cClassTrib`: não é VALOR
    // (a D-NE85 segue igual) e o leitor só procura FILHOS nele (`parseNfseDeclaration`). Aceito na lista pela NFSE-API#5 (Valdo, 2026-12-07).
    // A lista é de NOMES: ONDE o `gIBSCBS` vazio aparece não é conferido aqui (achado do NFSE.E7.P4 — espera a regra do leiaute no catálogo)
    const empties = [...new Set(files.flatMap(f => emptyLeafNames(fs.readFileSync(f, 'utf8'))))].sort()
    expect(empties).toEqual(['CanonicalizationMethod', 'DigestMethod', 'SignatureMethod', 'Transform', 'gIBSCBS'])
  })
  it('o corpus é lido de verdade (não empata em nulo): toda NFS-e tem chave de 50 posições (forma geral) e Id do DPS — e a declaração IBS/CBS igual à que o DPS escreveu, quando ele levou o grupo; todo evento é 101101 GERADO com chave', () => {
    if (!stored.length) return
    for (const f of files.filter(x => x.endsWith('-nfse.xml'))) {
      const p = parseNfseXml(fs.readFileSync(f, 'utf8'))
      expect([label(f), isAccessKey(p.accessKey), /^DPS\d{42}$/.test(p.dpsId ?? ''), !!p.nNFSe, !!p.dhProc]).toEqual([label(f), true, true, true, true])
    }
    // o `ibscbs` do DANFSe não é comparado com o oráculo (acima): aqui as três folhas da declaração são comparadas com o que o DPS embutido
    // ESCREVEU (pelo texto) — só verdadeiro/falso sai impresso. O piso não deixa a comparação passar VAZIA: em 2026-12-07 o dev tem 1 nota
    // de produção na forma de 09/02 e 2 de homologação na de 20/10
    const declared = files.filter(x => x.endsWith('-nfse.xml')).map(f => [f, fs.readFileSync(f, 'utf8')] as const).filter(([, xml]) => declaredInText(xml) !== null)
    expect(declared.length).toBeGreaterThanOrEqual(3)
    expect(declared.map(([f, xml]) => {
      const b = extractDanfseFields(xml).ibscbs, t = declaredInText(xml)!
      return [label(f), t.every(v => v !== null), b?.cst === t[0], b?.cClassTrib === t[1], b?.cIndOp === t[2]]
    })).toEqual(declared.map(([f]) => [label(f), true, true, true, true]))
    for (const f of files.filter(x => x.includes('-evt'))) {
      const e = parseEventXml(fs.readFileSync(f, 'utf8'))
      expect([label(f), e.eventCode, /^EVT/.test(e.eventId ?? ''), isAccessKey(e.accessKey)]).toEqual([label(f), '101101', true, true])
    }
  })
})

// --- fixtures SINTÉTICAS bem-formadas (nenhum dado real) ---
const KEY = '41069022212345678000195000000000012326090000123451'
const NFSE = (header = '<nNFSe>12</nNFSe><cStat>100</cStat><dhProc>2026-10-10T18:43:05-03:00</dhProc><nDFSe>7</nDFSe><ambGer>2</ambGer>', emit = '<emit>') =>
  `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${KEY}">` +
  `<xLocEmi>Curitiba &amp; Região</xLocEmi>${header}${emit}<CNPJ>12345678000195</CNPJ><xNome>Setes &#38; Cia</xNome></emit>` +
  `<valores><vLiq>10.00</vLiq><vISSQN>0.20</vISSQN></valores><DPS versao="1.01"><infDPS Id="DPS410690221234567800019500001000000000000042">` +
  `<nDPS>42</nDPS><serie>1</serie><dCompet>2026-10-01</dCompet><prest><CNPJ>12345678000195</CNPJ></prest><toma><CNPJ>98765432000198</CNPJ>` +
  `<xNome>Cliente "A"</xNome><end><endNac><cMun>4106902</cMun><CEP>80010000</CEP></endNac><xLgr>Rua &lt;X&gt;</xLgr><nro>1</nro></end></toma>` +
  `<serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ><cTribNac>010201</cTribNac><xDescServ>Licença &#x2014; mês</xDescServ></cServ></serv>` +
  `<valores><vServPrest><vServ>10.00</vServ></vServPrest><trib><tribMun><tpRetISSQN>1</tpRetISSQN></tribMun></trib></valores><nNFSe>999</nNFSe></infDPS></DPS></infNFSe></NFSe>`
const EVENT = (code: string, inner: string, id = `EVT${KEY}${code}001`) =>
  `<evento xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infEvento Id="${id}"><verAplic>SEFIN</verAplic><ambGer>2</ambGer><nSeqEvento>1</nSeqEvento>` +
  `<dhProc>2026-10-10T18:43:05-03:00</dhProc><nDFSe>1</nDFSe><pedRegEvento versao="1.01"><infPedReg Id="PRE${KEY}${code}"><tpAmb>2</tpAmb>` +
  `<verAplic>X</verAplic><dhEvento>2026-10-10T18:43:00-03:00</dhEvento><CNPJAutor>12345678000195</CNPJAutor><chNFSe>${KEY}</chNFSe>` +
  `<nPedRegEvento>1</nPedRegEvento><e${code}>${inner}</e${code}></infPedReg></pedRegEvento></infEvento></evento>`

describe('N17 — paridade nas fixtures BEM-FORMADAS (D-NE72)', () => {
  const WELL_FORMED: [string, string][] = [
    ['NFS-e típica (entidades predefinidas, de caractere e decimal; o cabeçalho antes do <emit> não pega o nNFSe do DPS)', NFSE()],
    ['NFS-e com <emit> COM atributo (o cabeçalho segue até o próximo <emit> sem atributo, ou o documento inteiro)', NFSE(undefined, '<emit versao="1">')],
    ['NFS-e sem cStat no cabeçalho (o do DPS embutido não vale)', NFSE('<nNFSe>12</nNFSe><dhProc>2026-10-10T18:43:05-03:00</dhProc>')],
    ['NFS-e com espaço nas pontas dos valores e quebra de linha', NFSE('<nNFSe>\n  12  \n</nNFSe><cStat> 100 </cStat>')],
    ['cancelamento e101101 (motivo com entidades)', EVENT('101101', '<xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>Erro &amp; correção &#x2014; ok</xMotivo>')],
    ['substituição e105102 (chave substituta)', EVENT('105102', `<xDesc>Cancelamento por Substituição</xDesc><cMotivo>01</cMotivo><chSubstituta>${KEY.replace(/1$/, '2')}</chSubstituta>`)],
    ['pedido ECOADO (sem Id EVT, sem dhProc no evento)', EVENT('101101', '<cMotivo>1</cMotivo><xMotivo>x</xMotivo>', '').replace(' Id=""', '').replace('<dhProc>2026-10-10T18:43:05-03:00</dhProc>', '')],
    ['tipo de evento fora do domínio de cancelamento (e101103)', EVENT('101103', '<xDesc>Outro</xDesc>')],
    ['autor por CPF', EVENT('101101', '<cMotivo>1</cMotivo>').replace('<CNPJAutor>12345678000195</CNPJAutor>', '<CPFAutor>12345678909</CPFAutor>')],
    ['prefixo de namespace num campo (o nome QUALIFICADO não casa — os dois ignoram)', EVENT('101101', '<cMotivo>1</cMotivo>').replace(`<chNFSe>${KEY}</chNFSe>`, `<n:chNFSe xmlns:n="urn:x">${KEY}</n:chNFSe>`)],
  ]
  it.each(WELL_FORMED)('IDÊNTICA: %s', (_l, xml) => {
    expect(refuses(() => parseXml(xml))).toBe(false)
    expect(divergences(xml)).toEqual([])
  })
})

describe('N17 — os casos ESTRANHOS: o leitor RECUSA (a divergência é intencional — D-NE72)', () => {
  const ev = EVENT('105102', `<cMotivo>01</cMotivo><chSubstituta>${KEY}</chSubstituta>`)
  const STRANGE: [string, string, () => unknown][] = [
    ['CDATA no valor lido (o recorte devolvia o texto com a marcação)', ev.replace(`<chSubstituta>${KEY}</chSubstituta>`, `<chSubstituta><![CDATA[${KEY}]]></chSubstituta>`), () => undefined],
    ['elemento dentro do valor lido (o recorte devolvia a marcação crua)', ev.replace(`<chSubstituta>${KEY}</chSubstituta>`, `<chSubstituta><x>${KEY}</x></chSubstituta>`), () => undefined],
    ['comentário dentro do valor lido', ev.replace('<cMotivo>01</cMotivo>', '<cMotivo>0<!-- c -->1</cMotivo>'), () => undefined],
    ['referência de caractere fora do Unicode (o recorte LANÇAVA RangeError só ao ler aquele campo)', ev.replace('<nDFSe>1</nDFSe>', '<nDFSe>&#x110000;</nDFSe>'), () => undefined],
    ['entidade não predefinida (o recorte a devolvia LITERAL)', ev.replace('<cMotivo>01</cMotivo>', '<cMotivo>&foo;</cMotivo>'), () => undefined],
    ['`&` solto', ev.replace('<cMotivo>01</cMotivo>', '<cMotivo>a & b</cMotivo>'), () => undefined],
    ['DOCTYPE', '<!DOCTYPE evento>' + ev, () => undefined],
    ['texto em UTF-16 lido como UTF-8 (o recorte não achava NADA e respondia "nada")', Buffer.from('﻿' + ev, 'utf16le').toString('latin1'), () => undefined],
    ['lixo depois da raiz', ev + '<lixo/>', () => undefined],
  ]
  it.each(STRANGE)('[DECIDIDO — D-NE72] %s → o leitor novo RECUSA (o adaptador responde ambíguo pela causa existente)', (_l, xml) => {
    expect(refuses(() => { parseEventXml(xml); eventSignature(xml) })).toBe(true)
  })
  it('[DECIDIDO — D-NE85] auto-fechado: valor vazio = AUSENTE — o parser PULA `<x/>` e lê o próximo `<x>…</x>`, como o recorte (paridade)', () => {
    const xml = NFSE('<nNFSe/><cStat>100</cStat><nNFSe>12</nNFSe>')
    expect([parseNfseXml(xml).nNFSe, legacy_parseNfseXml(xml).nNFSe]).toEqual(['12', '12'])
  })
  it('[DECIDIDO — D-NE85] valor vazio EXPLÍCITO (`<xMotivo></xMotivo>`): o recorte devolvia ""; o parser devolve AUSENTE (null) — divergência intencional', () => {
    const xml = EVENT('101101', '<cMotivo>1</cMotivo><xMotivo></xMotivo>')
    expect([parseEventXml(xml).xMotivo, legacy_parseEventXml(xml).xMotivo]).toEqual([null, ''])
  })
  it('[DECIDIDO — D-NE85] GRUPO que decide voz VAZIO (`<e101101/>`, `<e101101></e101101>`, `<e105102/>`) — no evento e embutido na NFS-e — é RECUSA (`grupo-vazio`), nunca cancelamento', () => {
    const reasonOf = (fn: () => unknown) => { try { fn(); return 'leu' } catch (e) { return e instanceof XmlUnreadableError ? e.reason : String(e) } }
    expect(reasonOf(() => parseEventXml(EVENT('101101', '').replace('<e101101></e101101>', '<e101101/>')))).toBe('grupo-vazio')
    expect(reasonOf(() => parseEventXml(EVENT('101101', '')))).toBe('grupo-vazio')
    expect(reasonOf(() => parseEventXml(EVENT('105102', '')))).toBe('grupo-vazio')
    expect(reasonOf(() => parseNfseXml(NFSE().replace('</infNFSe>', '</infNFSe><e101101/>')))).toBe('grupo-vazio')
  })
  it('[DECIDIDO — D-NE72, ratificado na D-NE85] atributo entre aspas SIMPLES: o recorte só via aspas duplas (devolvia nulo); o parser lê o valor — a resposta trocada segue barrada pela conferência da chave/Id (adaptador)', () => {
    const xml = NFSE().replace(`<infNFSe Id="NFS${KEY}">`, `<infNFSe Id='NFS${KEY}'>`)
    expect([parseNfseXml(xml).accessKey, legacy_parseNfseXml(xml).accessKey]).toEqual([KEY, null])
  })
})
