/// <reference types="jest" />
// Onda 3 — peça @shared/danfse (D-N13: DANFSe é PDF NOSSO do XML autorizado).
// O que se fixa: o PDF nasce (magic "%PDF-"), a chave de acesso e os campos do
// DPS embutido entram no conteúdo (texto do fluxo do pdfkit), e a extração dos
// campos lê emit/prest/toma/serv/valores sem parser XML novo.
import { inflateSync } from 'zlib'
import { renderDanfse, extractDanfseFields, NFSE_PUBLIC_QUERY_URL, ibscbsNotSummedInTotal } from '../nfse/danfse'
import { cnpjCheckDigits } from 'fiscal-api'

/** Infla os fluxos FlateDecode do PDF (pdfkit comprime as páginas) para procurar texto. O fluxo é recortado pelo `/Length` do próprio
 *  dicionário (IBS.E5.P1): o recorte por regex até `endstream` perdia o último byte quando o comprimido terminava em `\r`, a inflação falhava
 *  calada e a página inteira sumia do texto. */
function zlibSync(pdf: Buffer): string {
  const out: string[] = []
  const src = pdf.toString('latin1')                     // latin1: 1 caractere = 1 byte, o índice do texto é o do Buffer
  const re = /\/Length (\d+)[^>]*>>\s*stream\r?\n/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const start = m.index + m[0].length
    const raw = pdf.subarray(start, start + Number(m[1]))
    try { out.push(inflateSync(raw).toString('latin1')) } catch { out.push(raw.toString('latin1')) }
  }
  // o pdfkit escreve `[<hex> kern <hex>] TJ`: junta os chunks hex de cada array em texto
  return out.join('\n').replace(/\[((?:<[0-9a-fA-F]*>|[\s\-\d.])+)\]\s*TJ/g, (_, arr: string) =>
    (arr.match(/<([0-9a-fA-F]*)>/g) ?? []).map(h => Buffer.from(h.slice(1, -1), 'hex').toString('latin1')).join(''))
}

const KEY = '41069021212345678000195000000000012320260921000012345'.slice(0, 50)
const NFSE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infNFSe Id="NFS${KEY}">
<xLocEmi>Curitiba</xLocEmi><nNFSe>123</nNFSe><cStat>100</cStat><dhProc>2026-09-21T10:15:30-03:00</dhProc>
<emit><CNPJ>12345678000195</CNPJ><IM>777</IM><xNome>SETES SISTEMAS LTDA</xNome></emit>
<valores><vLiq>1230.00</vLiq><vISSQN>24.69</vISSQN><pAliqAplic>2.00</pAliqAplic></valores>
<DPS><infDPS Id="DPS4106902212345678000195000010000000000000042"><tpAmb>2</tpAmb><serie>1</serie><nDPS>42</nDPS><dCompet>2026-09-21</dCompet>
<prest><CNPJ>12345678000195</CNPJ><IM>777</IM></prest>
<toma><CNPJ>98765432000198</CNPJ><xNome>Cliente &amp; Filhos</xNome><end><endNac><cMun>4106902</cMun><CEP>80010000</CEP></endNac><xLgr>Rua A</xLgr><nro>10</nro><xBairro>Centro</xBairro></end></toma>
<serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ><cTribNac>010201</cTribNac><xDescServ>Licença mensal ERP</xDescServ></cServ></serv>
<valores><vServPrest><vServ>1234.50</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN><pAliq>2.00</pAliq></tribMun></trib></valores>
</infDPS></DPS></infNFSe></NFSe>`

describe('extractDanfseFields', () => {
  it('lê chave, número, prestador (emit + prest), tomador com endereço, serviço e valores', () => {
    const f = extractDanfseFields(NFSE_XML)
    expect(f.accessKey).toBe(KEY)
    expect(f.nNFSe).toBe('123')
    expect(f.prest).toEqual({ cnpj: '12345678000195', im: '777', xNome: 'SETES SISTEMAS LTDA' })
    expect(f.toma.doc).toBe('98765432000198')
    expect(f.toma.xNome).toBe('Cliente & Filhos')
    expect(f.toma.address).toBe('Rua A, 10, Centro, 4106902, 80010000')
    expect(f.serv.cTribNac).toBe('010201')
    expect(f.valores).toEqual({ vServ: '1234.50', pAliq: '2.00', vISSQN: '24.69', tpRetISSQN: '1', vLiq: '1230.00' })
    expect(f.cancelled).toBe(false)
  })
})

describe('renderDanfse', () => {
  it('PDF nasce (%PDF-) e traz a chave, o título e a URL de consulta pública no conteúdo', async () => {
    const pdf = await renderDanfse(NFSE_XML, { issuerName: 'SETES' })
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect(pdf.length).toBeGreaterThan(1000)
    // o pdfkit comprime os fluxos de página: inflar para procurar o texto
    const text = zlibSync(pdf)
    expect(text).toContain('DANFSe')
    expect(text).toContain(KEY.replace(/(\d{4})(?=\d)/g, '$1 '))
    expect(text).toContain(NFSE_PUBLIC_QUERY_URL.slice(0, 30))
  })

  // D-CJ25 (= Q-CJ25 (a), frente do CNPJ alfanumérico — 2026-10-16): o "Município gerador" é o do DOCUMENTO (`infNFSe/xLocEmi`), nunca o
  // endereço de HOJE do cadastro (que pode ter mudado depois da emissão); XML sem o campo = o recurso que quem chama passa
  // gates da rodada 4: + a UF do emitente (NT 008 §2.4.5 — "Município: CCCC / CC"); o documento que não diz sai "—" (nunca o cadastro)
  it('D-CJ25: "Município gerador" vem do documento (xLocEmi / UF do emitente); sem o campo, "—"', async () => {
    const xml = NFSE_XML.replace('<xLocEmi>Curitiba</xLocEmi>', '<xLocEmi>Pinhais</xLocEmi>')
    const doc = zlibSync(await renderDanfse(xml, { issuerName: 'SETES' }))
    expect(doc).toContain('Pinhais')
    expect(doc).not.toContain('Ponta Grossa')
    const withUf = zlibSync(await renderDanfse(xml.replace('<xNome>SETES SISTEMAS LTDA</xNome></emit>',
      '<xNome>SETES SISTEMAS LTDA</xNome><enderNac><UF>PR</UF></enderNac></emit>'), { issuerName: 'SETES' }))
    expect(withUf).toContain('Pinhais / PR')
    const missing = zlibSync(await renderDanfse(xml.replace('<xLocEmi>Pinhais</xLocEmi>', ''), { issuerName: 'SETES' }))
    expect(missing).not.toContain('Pinhais')                      // "—" (o em dash sai em WinAnsi no PDF; a opção do cadastro nem existe mais)
  })

  it('NFS-e com e101101 no XML → selo CANCELADA', async () => {
    const xml = NFSE_XML.replace('</infNFSe>', '<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>1</cMotivo><xMotivo>erro na emissão do documento</xMotivo></e101101></infNFSe>')
    expect(extractDanfseFields(xml).cancelled).toBe(true)
    const text = zlibSync(await renderDanfse(xml, { issuerName: 'SETES' }))
    expect(text).toContain('CANCELADA')
  })
})

// D-CJ7 (S7 do inventário, frente do CNPJ alfanumérico): o tipo da inscrição vem do ELEMENTO (<CNPJ>/<CPF>), nunca do comprimento depois de
// tirar o que não é dígito — um CNPJ com 3 letras sobrava com 11 dígitos e saía com máscara de CPF; a chave agrupa de 4 em 4 também com letra
describe('DANFSe — inscrição pelo elemento (D-CJ7)', () => {
  const THREE = (() => { const base = 'ABC123450001'; return base + cnpjCheckDigits(base)! })()
  const render = async (xml: string) => zlibSync(await renderDanfse(xml, { issuerName: 'SETES' }))
  it('tomador com CNPJ alfanumérico de 3 letras → máscara de CNPJ (nunca a de CPF); os campos extraídos seguem como vieram (paridade N17)', async () => {
    const xml = NFSE_XML.replace('<toma><CNPJ>98765432000198</CNPJ>', `<toma><CNPJ>${THREE}</CNPJ>`)
    expect(extractDanfseFields(xml).toma.doc).toBe(THREE)
    const text = await render(xml)
    expect(text).toContain(`${THREE.slice(0, 2)}.${THREE.slice(2, 5)}.${THREE.slice(5, 8)}/${THREE.slice(8, 12)}-${THREE.slice(12)}`)
    expect(text).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/)
  })
  it('tomador com CPF → máscara de CPF; CNPJ com DV errado sai como veio (exibir nunca esconde o dado)', async () => {
    expect(await render(NFSE_XML.replace('<toma><CNPJ>98765432000198</CNPJ>', '<toma><CPF>52998224725</CPF>'))).toContain('529.982.247-25')
    expect(await render(NFSE_XML.replace('<toma><CNPJ>98765432000198</CNPJ>', '<toma><CNPJ>98765432000199</CNPJ>'))).toContain('98765432000199')
  })
  it('chave alfanumérica: grupos de 4 também com letra', async () => {
    const alfaKey = KEY.slice(0, 9) + '00000000E08G12' + KEY.slice(23)
    expect(await render(NFSE_XML.split(KEY).join(alfaKey))).toContain(alfaKey.replace(/([0-9A-Z]{4})(?=[0-9A-Z])/g, '$1 '))
  })
})

// IBS.E5.P1 (PM-14; NFSE-API#4 — Valdo 2026-12-04, "Oficial + aviso"): a linha do `vTotNF` leva o rótulo OFICIAL da NT 008 v1.02 (item 2.1.11,
// RF-NFS-14) e, quando o PRÓPRIO XML mostra que o fisco não somou o IBS/CBS (`vTotNF` = `vLiq` com IBS/CBS acima de zero — RF-PRC-08: assim
// em 2026), sai o aviso logo abaixo. Decide pelos valores, nunca pelo ano (RF-PRC-10: o ano da E1555 não tem campo escrito).
// O caso (a) é a NFS-e 768 de produção (competência 11/2026) com os valores do fisco e do serviço como vieram; tomador, dados do emitente,
// código aleatório e DV da chave e número do fisco (`nDFSe`) trocados por fictícios (repositório público, D-GP66: a chave real abre a nota
// na consulta pública). (b) = VTN-005 e (c) = VTN-007 + forma da RF-SN-11 (nfse-vtotnf.json), com as datas
// de 2027 também em dhEmi/dhProc (E0015: dCompet ≤ dhEmi). O XML não leva `regApIBSCBSSN` (nenhum XSD publicado o tem — RF-SN-09).
describe('IBS.E5.P1 — rótulo do vTotNF (NFSE-API#4, RF-PRC-08, RF-NFS-14)', () => {
  const KEY_768 = '41069022207742094000113000000000076826110000000010'   // a da 768 com o código aleatório e o DV INVENTADOS
  const TOMA = (() => { const base = '112223330001'; return base + cnpjCheckDigits(base)! })()
  type Tot = { vTotNF: string; vIBSUF?: string; vIBSMun?: string; vIBSTot?: string; vCBS?: string }
  const nfse = (o: { day: string; vServ: string; vLiq: string; vBC: string; tot: Tot }) => {
    const opt = (tag: string, v?: string) => (v === undefined ? '' : `<${tag}>${v}</${tag}>`)
    const gIBS = o.tot.vIBSTot === undefined ? ''
      : `<gIBS>${opt('vIBSTot', o.tot.vIBSTot)}<gIBSUFTot>${opt('vIBSUF', o.tot.vIBSUF)}</gIBSUFTot><gIBSMunTot>${opt('vIBSMun', o.tot.vIBSMun)}</gIBSMunTot></gIBS>`
    const gCBS = o.tot.vCBS === undefined ? '' : `<gCBS><vCBS>${o.tot.vCBS}</vCBS></gCBS>`
    return `<?xml version="1.0" encoding="utf-8"?><NFSe versao="1.01" xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${KEY_768}">`
      + '<xLocEmi>Curitiba</xLocEmi><xLocPrestacao>Curitiba</xLocPrestacao><nNFSe>768</nNFSe><cLocIncid>4106902</cLocIncid><xLocIncid>Curitiba</xLocIncid>'
      + `<verAplic>SefinNacional_1.6.0</verAplic><ambGer>2</ambGer><tpEmis>1</tpEmis><procEmi>1</procEmi><cStat>100</cStat><dhProc>${o.day}T16:47:54-03:00</dhProc><nDFSe>1</nDFSe>`
      + '<emit><CNPJ>07742094000113</CNPJ><xNome>PRESTADOR FICTICIO</xNome></emit>'
      + `<valores><vLiq>${o.vLiq}</vLiq></valores>`
      + '<IBSCBS><cLocalidadeIncid>4106902</cLocalidadeIncid><xLocalidadeIncid>Curitiba</xLocalidadeIncid>'
      + `<valores><vBC>${o.vBC}</vBC><vCalcReeRepRes>0.00</vCalcReeRepRes><uf><pIBSUF>0.10</pIBSUF><pAliqEfetUF>0.10</pAliqEfetUF></uf><mun><pIBSMun>0.00</pIBSMun><pAliqEfetMun>0.00</pAliqEfetMun></mun><fed><pCBS>0.90</pCBS><pAliqEfetCBS>0.90</pAliqEfetCBS></fed></valores>`
      + `<totCIBS><vTotNF>${o.tot.vTotNF}</vTotNF>${gIBS}${gCBS}</totCIBS></IBSCBS>`
      + '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infDPS Id="DPS410690220774209400011300001000000000000009">'
      + `<tpAmb>1</tpAmb><dhEmi>${o.day}T16:47:52-03:00</dhEmi><verAplic>SETES-NFSE-API-1.0</verAplic><serie>1</serie><nDPS>9</nDPS><dCompet>${o.day}</dCompet><tpEmit>1</tpEmit><cLocEmi>4106902</cLocEmi>`
      + '<prest><CNPJ>07742094000113</CNPJ><regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>'
      + `<toma><CNPJ>${TOMA}</CNPJ><xNome>TOMADOR FICTICIO LTDA</xNome><end><endNac><cMun>4106902</cMun><CEP>80010000</CEP></endNac><xLgr>RUA FICTICIA</xLgr><nro>1</nro><xBairro>CENTRO</xBairro></end></toma>`
      + '<serv><locPrest><cLocPrestacao>4106902</cLocPrestacao></locPrest><cServ><cTribNac>010201</cTribNac><xDescServ>DESENVOLVIMENTO</xDescServ><cNBS>115022000</cNBS></cServ></serv>'
      + `<valores><vServPrest><vServ>${o.vServ}</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun><totTrib><pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores>`
      + '<IBSCBS><finNFSe>0</finNFSe><cIndOp>100301</cIndOp><indDest>0</indDest><valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib></gIBSCBS></trib></valores></IBSCBS>'
      + '</infDPS></DPS></infNFSe></NFSe>'
  }
  /** a NFS-e 768 de produção (os valores do arquivo do dev, 2026-11-17) */
  const NFSE_768 = nfse({ day: '2026-11-17', vServ: '180.00', vLiq: '180.00', vBC: '180.00',
    tot: { vTotNF: '180.00', vIBSUF: '0.18', vIBSMun: '0.00', vIBSTot: '0.18', vCBS: '1.62' } })
  /** VTN-005: ME/EPP com IBS e CBS no regime regular, 2027 — 1000 + 90 + 10 */
  const NFSE_2027_POR_FORA = nfse({ day: '2027-01-15', vServ: '1000.00', vLiq: '1000.00', vBC: '1000.00',
    tot: { vTotNF: '1100.00', vIBSUF: '5.00', vIBSMun: '5.00', vIBSTot: '10.00', vCBS: '90.00' } })
  /** VTN-007: IBS e CBS no Simples, 2027 — vTotNF = vLiq; (c1) com "0.00" (o vetor), (c2) ausentes (RF-SN-11) */
  const NFSE_2027_SIMPLES_ZERO = nfse({ day: '2027-01-15', vServ: '1000.00', vLiq: '1000.00', vBC: '1000.00',
    tot: { vTotNF: '1000.00', vIBSUF: '0.00', vIBSMun: '0.00', vIBSTot: '0.00', vCBS: '0.00' } })
  const NFSE_2027_SIMPLES_AUSENTE = nfse({ day: '2027-01-15', vServ: '1000.00', vLiq: '1000.00', vBC: '1000.00', tot: { vTotNF: '1000.00' } })

  const OFICIAL = 'Valor Líquido da NFS-e + IBS/CBS (R$):'
  const AVISO = 'O IBS/CBS não está somado neste total'
  const render = async (xml: string) => zlibSync(await renderDanfse(xml, { issuerName: 'SETES' }))
  /** o 1º valor em reais impresso DEPOIS do rótulo (no fluxo do PDF, o valor é o texto seguinte ao rótulo da mesma linha) — "180,00"
   *  aparece em várias linhas da 768, então o valor é ligado ao rótulo, nunca procurado solto no texto. */
  const valueAfter = (text: string, label: string): string | null => {
    const i = text.indexOf(label)
    if (i < 0) return null
    const m = text.slice(i + label.length).match(/\d{1,3}(?:\.\d{3})*,\d{2}|\x97/)   // "—" sai em WinAnsi (0x97)
    return m ? m[0] : null
  }

  it('(a) NFS-e 768 (2026, vTotNF = vLiq): rótulo oficial com 180,00, Total do IBS/CBS 1,80 e o AVISO logo depois; o rótulo antigo sumiu', async () => {
    const text = await render(NFSE_768)
    expect(valueAfter(text, OFICIAL)).toBe('180,00')
    expect(valueAfter(text, 'Total do IBS/CBS (R$):')).toBe('1,80')
    expect(text).toContain(AVISO)
    expect(text.indexOf(AVISO)).toBeGreaterThan(text.indexOf(OFICIAL))
    expect(text.indexOf(AVISO)).toBeLessThan(text.indexOf('CONSULTA PÚBLICA'))
    expect(text).not.toContain('Valor Líquido + IBS/CBS (R$):')
  })

  it('(b) por fora, 2027 (VTN-005): rótulo oficial com 1.100,00 e SEM o aviso — o fisco somou', async () => {
    const text = await render(NFSE_2027_POR_FORA)
    expect(valueAfter(text, OFICIAL)).toBe('1.100,00')
    expect(valueAfter(text, 'Total do IBS/CBS (R$):')).toBe('100,00')
    expect(text).not.toContain(AVISO)
  })

  it.each([
    ['(c1) com vCBS/vIBSTot "0.00" (o vetor)', NFSE_2027_SIMPLES_ZERO],
    ['(c2) com vCBS/vIBSTot ausentes (RF-SN-11)', NFSE_2027_SIMPLES_AUSENTE],
  ])('%s — tudo no Simples, 2027 (VTN-007): rótulo oficial com 1.000,00 e sem o aviso (nada a somar)', async (_n, xml) => {
    const text = await render(xml)
    expect(valueAfter(text, OFICIAL)).toBe('1.000,00')
    expect(text).not.toContain(AVISO)
  })
  it('ibscbsNotSummedInTotal decide pelos VALORES: a 768 sim; por fora, Simples (zero ou ausente), fora da forma e sem grupo, não', () => {
    const fiscal = (xml: string) => extractDanfseFields(xml).ibscbs!.fiscal
    const vLiq = (xml: string) => extractDanfseFields(xml).valores.vLiq
    expect(ibscbsNotSummedInTotal(fiscal(NFSE_768), vLiq(NFSE_768))).toBe(true)
    for (const xml of [NFSE_2027_POR_FORA, NFSE_2027_SIMPLES_ZERO, NFSE_2027_SIMPLES_AUSENTE]) expect(ibscbsNotSummedInTotal(fiscal(xml), vLiq(xml))).toBe(false)
    const v = { vTotNF: '180.00', vIBSTot: '0.18', vCBS: '1.62' }
    expect(ibscbsNotSummedInTotal(v, '180.0')).toBe(true)                            // mesma quantia, outra escrita: centavos
    expect(ibscbsNotSummedInTotal({ ...v, vIBSTot: null }, '180.00')).toBe(true)      // só a CBS > 0 (parcela ausente = nada a somar)
    expect(ibscbsNotSummedInTotal({ ...v, vCBS: '1,62' }, '180.00')).toBe(false)      // fora da forma: nunca aviso falso
    expect(ibscbsNotSummedInTotal({ ...v, vTotNF: 'NaN' }, '180.00')).toBe(false)
    expect(ibscbsNotSummedInTotal(v, null)).toBe(false)                               // sem vLiq não há como afirmar
    expect(ibscbsNotSummedInTotal(v, '179.99')).toBe(false)                           // total diferente do líquido: o fisco somou algo
    expect(ibscbsNotSummedInTotal(null, '180.00')).toBe(false)                        // o fisco não devolveu o grupo
    // regApIBSCBSSN 2 (CBS no Simples): VTN-008 (2026, vTotNF = vLiq, IBS 10 não somado → aviso) e VTN-009 (2027, vTotNF = vLiq + vIBSTot → sem)
    expect(ibscbsNotSummedInTotal({ vTotNF: '1000.00', vIBSTot: '10.00', vCBS: '0.00' }, '1000.00')).toBe(true)
    expect(ibscbsNotSummedInTotal({ vTotNF: '1010.00', vIBSTot: '10.00', vCBS: '0.00' }, '1000.00')).toBe(false)
  })
})
