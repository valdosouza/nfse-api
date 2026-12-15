/// <reference types="jest" />
// DEPLOY.E1.P12 (PM-32, D-F241, 2026-12-14 — ficha `projetos/nfse-api/GERAL/ficha-deploy-e1-p12-arquivo-fiscal-compartilhado.md` no
// Vault): a raiz do arquivo fiscal é COMPARTILHADA com a nfe-api (`<cnpj>/[H/]<nfse|nfe|nfce>/…`, D-F241). Os XML da NF-e e da NFC-e já
// estão no layout novo: a varredura do layout antigo não os conta, a migração termina com "0 ficam" e o item "XML no layout D-F241" do
// pre-deploy passa. A NFS-e no layout antigo segue contada (migra; o pre-deploy bloqueia) e o arquivo solto fora de qualquer layout segue
// "fica" (gate adversarial do DEPLOY.E1.P3: nada fica para trás calado). A migração nunca toca XML de outra família (RF-NFE-73).
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { FISCAL_DOCUMENT_KINDS, FsFiscalStorage } from 'fiscal-api'
import { migrateXmlLayout, scanOldLayout, XmlFacts, XmlFactsResolver } from '../nfse/xml-layout-migration'
import { preDeployConfigItems } from '../pre-deploy'

const A = '11222333000181'   // só NF-e/NFC-e (como o 12519458000130 do dev)
const B = '12345678000195'   // NFS-e já no layout novo e NF-e
const C = '98765432000198'   // só o lixo do caso (d)
const D = '22333444000192'   // só a junção do caso (d) — num CNPJ próprio (em C ela bateria com `C/NFe` no disco que não diferencia)
const E = '33444555000103'   // o que o NÚCLEO grava para a NF-e e a NFC-e (caso (g))
const ZONE = 'America/Sao_Paulo'

const nfe = (cnpj: string, mod: '55' | '65', serie: string, n: number) =>
  `412611${cnpj}${mod}${serie.padStart(3, '0')}${String(n).padStart(9, '0')}141326165${n % 10}`
/** Chave de 50 posições no molde da do `xml-layout-migration.test.ts` (a varredura só olha o sufixo do nome). */
const nfse = (n: number) => `4106902${B}000000000000${String(n).padStart(3, '0')}26091234567890`
const N1 = nfse(1)            // já no layout novo, P
const N2 = nfse(2)            // já no layout novo, H (só no `.once`)
const V = nfse(3)             // a NFS-e no layout ANTIGO do caso (c) — chave própria (com N1 o `find` acharia o nome na série)

/** As NF-e e NFC-e no layout da D-F241, nos dois ambientes, com o `.once` delas (e o `.ready` do índice). */
const OTHER_FAMILIES = [
  `${A}/nfe/1/2026/11/30/${nfe(A, '55', '1', 1)}-nfe.xml`,
  `${A}/nfe/1/.once/${nfe(A, '55', '1', 1)}-nfe.xml`,
  `${A}/nfe/1/.once/.ready`,
  `${A}/H/nfe/1/2026/12/07/${nfe(A, '55', '1', 2)}-procNFe.xml`,
  `${A}/H/nfe/1/2026/12/07/${nfe(A, '55', '1', 2)}-evt110111-1-proc.xml`,
  `${A}/H/nfe/1/2026/12/07/ID${nfe(A, '55', '1', 3).slice(0, 41)}-inut.xml`,
  `${A}/H/nfe/1/.once/${nfe(A, '55', '1', 2)}-procNFe.xml`,
  `${A}/H/nfe/1/.once/.ready`,
  `${A}/nfce/2/2026/11/30/${nfe(A, '65', '2', 1)}-nfe.xml`,
  `${A}/nfce/2/.once/${nfe(A, '65', '2', 1)}-nfe.xml`,
  `${A}/H/nfce/2/2026/12/01/${nfe(A, '65', '2', 2)}-procNFe.xml`,
  `${A}/H/nfce/2/.once/${nfe(A, '65', '2', 2)}-procNFe.xml`,
  `${A}/H/nfce/2/.once/.ready`,
  `${B}/nfe/1/2026/11/30/${nfe(B, '55', '1', 4)}-nfe.xml`,
  `${B}/nfe/1/.once/${nfe(B, '55', '1', 4)}-nfe.xml`,
]
const NFSE_NEW = [
  `${B}/nfse/1/2026/09/15/${N1}-nfse.xml`,
  `${B}/H/nfse/1/.once/${N2}-nfse.xml`,
]
const OLD_NFSE = `${B}/2026/09/${V}-nfse.xml`
/**
 * Fora de qualquer layout: solto, tipo fora da D-F241, outra caixa no tipo e no `H` (num CNPJ sem `nfe` nem `H` — o disco do Windows não
 * diferencia), tipo fora do 1º nível (também debaixo de `H`), nome que só começa pelo tipo, `.once` fora da série, arquivo com nome de tipo
 * (gates do passo, 2026-12-14: cada um pega um conserto errado).
 */
const ODD = [
  `${A}/solto.xml`,
  `${A}/H/fora.xml`,
  `${C}/nfce`,
  `${A}/cte/1/2026/11/30/x.xml`,
  `${C}/NFe/1/2026/11/30/x.xml`,
  `${C}/h/nfe/1/2026/11/30/x.xml`,
  `${A}/2026/nfe/x.xml`,
  `${A}/H/2026/nfe/x.xml`,
  `${A}/nfe-antigo/x.xml`,
  `${A}/.once/x.xml`,
]

const FACTS: Record<string, XmlFacts> = { [V]: { serie: '00001', instants: ['2026-09-15 13:00:00'], zone: ZONE } }
const resolver: XmlFactsResolver = {
  byAccessKey: async (cnpj, k) => (cnpj === B ? FACTS[k] ?? null : null),
  byDpsId: async () => null,
}

let root: string
const put = (rel: string, body = `<x>${rel}</x>`) => {
  const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p
}
const rel = (p: string) => path.relative(root, p).replace(/\\/g, '/')
/** Caminho + sha256 de cada arquivo debaixo de `sub` (a árvore inteira se vazio). */
const tree = (...sub: string[]) => {
  const base = path.join(root, ...sub)
  if (!fs.existsSync(base)) return []
  return (fs.readdirSync(base, { recursive: true } as any) as string[]).map(String).sort()
    .map(r => [r.replace(/\\/g, '/'), fs.statSync(path.join(base, r)).isFile() ? crypto.createHash('sha256').update(fs.readFileSync(path.join(base, r))).digest('hex') : 'dir'])
}
const otherFamilies = () => [A, B].flatMap(c => ['nfe', 'nfce', 'H/nfe', 'H/nfce'].map(k => [c, k, tree(c, ...k.split('/'))]))
const run = (apply: boolean) => migrateXmlLayout({ root, storage: new FsFiscalStorage(root), resolver, apply })
const xmlItem = () => preDeployConfigItems({ NODE_ENV: 'production', STORAGE_PATH: root }).find(i => i.item === 'XML no layout D-F241')!

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-deploy-e1-p12-'))
  for (const r of [...OTHER_FAMILIES, ...NFSE_NEW]) put(r)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('DEPLOY.E1.P12 — a raiz compartilhada com a nfe-api (PM-32, D-F241)', () => {
  it('(a) NF-e e NFC-e no layout da D-F241 (P e H, com o .once) não entram na varredura do layout antigo', () => {
    expect(scanOldLayout(root)).toEqual({ files: [], unknown: [] })
  })

  it('(b) a migração, em ensaio e aplicada, termina com 0 a mover e 0 ficam, e não toca nada', async () => {
    const before = tree()
    for (const apply of [false, true]) {
      const r = await run(apply)
      expect({ apply, ...r }).toEqual({ apply, moved: [], alreadyThere: [], kept: [] })
      expect(tree()).toEqual(before)
    }
  })

  it('(c) a NFS-e no layout antigo segue contada e migra; as pastas da NF-e e da NFC-e seguem idênticas', async () => {
    put(OLD_NFSE, `<NFSe>${V}</NFSe>`)
    const { files, unknown } = scanOldLayout(root)
    expect(files.map(f => [f.cnpj, f.environment, f.kind, f.ref])).toEqual([[B, 'P', 'nfse', V]])
    expect(unknown).toEqual([])
    const others = otherFamilies()

    const dry = await run(false)
    expect([dry.moved.length, dry.alreadyThere.length, dry.kept]).toEqual([1, 0, []])

    const done = await run(true)
    expect(done.kept).toEqual([])
    expect(done.moved.map(m => [rel(m.from), m.to && rel(m.to), m.day])).toEqual([
      [OLD_NFSE, `${B}/nfse/1/2026/09/15/${V}-nfse.xml`, '2026-09-15'],
    ])
    expect(fs.existsSync(path.join(root, OLD_NFSE))).toBe(false)
    expect(otherFamilies()).toEqual(others)
    expect(scanOldLayout(root)).toEqual({ files: [], unknown: [] })
  })

  it('(d) o que está fora de qualquer layout segue "fica" e no lugar — inclusive tipo fora da D-F241, outra caixa, outro nível e junção com nome de tipo', async () => {
    for (const r of ODD) put(r)
    // junção (atalho de pasta) chamada `nfe`, apontando para FORA da raiz: não é a pasta do layout novo — aparece e nunca é seguida
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-deploy-e1-p12-fora-'))
    const outsideFile = path.join(outside, 'y.xml')
    fs.writeFileSync(outsideFile, '<fora/>')
    fs.mkdirSync(path.join(root, D))
    const link = path.join(root, D, 'nfe')
    fs.symlinkSync(outside, link, 'junction')
    try {
      const all = [...ODD, `${D}/nfe`]
      expect(scanOldLayout(root).unknown.map(rel)).toEqual(expect.arrayContaining(all))
      const r = await run(true)
      expect(r.kept.map(k => rel(k.from))).toEqual(expect.arrayContaining(all))
      for (const o of ODD) expect(fs.existsSync(path.join(root, o))).toBe(true)
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(outsideFile, 'utf8')).toBe('<fora/>')
    } finally {
      fs.rmSync(link, { force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('(e) pre-deploy em produção: a raiz compartilhada passa; NFS-e antiga ou arquivo solto bloqueiam, cada um contado sozinho', () => {
    expect(xmlItem()).toMatchObject({ ok: true, detail: 'nenhum arquivo no layout antigo' })
    const old = put(OLD_NFSE, `<NFSe>${V}</NFSe>`)
    expect(xmlItem()).toMatchObject({ ok: false, blocking: true, detail: expect.stringMatching(/^1 arquivo\(s\) fora do layout novo[\s\S]*migrate:xml-layout/) })
    fs.unlinkSync(old)
    put(ODD[0])
    expect(xmlItem()).toMatchObject({ ok: false, blocking: true, detail: expect.stringMatching(/^1 arquivo\(s\) fora do layout novo/) })
  })

  it('(f) a lista dos tipos vem do núcleo e tem os três da D-F241', () => {
    expect([...FISCAL_DOCUMENT_KINDS]).toEqual(expect.arrayContaining(['nfse', 'nfe', 'nfce']))
  })

  it('(g) o que o NÚCLEO grava para a NF-e e a NFC-e (P e H, séries 0 a 2, com o `.once` e o índice do `warm`) não conta', async () => {
    const storage = new FsFiscalStorage(root)
    const when = new Date('2026-12-07T15:00:00Z')
    for (const environment of ['P', 'H'] as const) {
      for (const [kind, mod] of [['nfe', '55'], ['nfce', '65']] as const) {
        for (const serie of [0, 1, 2]) {
          const k = nfe(E, mod, String(serie), serie + 1)
          storage.save({ cnpj: E, kind, serie, environment, zone: ZONE }, `${k}-procNFe.xml`, `<nfeProc>${k}</nfeProc>`, when)
        }
      }
    }
    storage.warm!()
    const written = tree(E).filter(([, h]) => h !== 'dir').map(([p]) => p)
    expect(written.filter(p => !p.includes('.once')).length).toBe(12)
    expect(written.some(p => p.includes('.once'))).toBe(true)
    expect(scanOldLayout(root)).toEqual({ files: [], unknown: [] })
    expect(xmlItem()).toMatchObject({ ok: true, detail: 'nenhum arquivo no layout antigo' })
    expect((await run(true)).kept).toEqual([])
  })
})
