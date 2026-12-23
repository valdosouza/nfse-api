/// <reference types="jest" />
// nfse-api:AUTH.E2.P1 (D-AU40, D-AU43; molde: setes-api `src/__tests__/auth-api-package-fence.test.ts`, setes-api:AUTH.E7.P1, D-CF10):
// a auth-api entra SÓ pelo pacote versionado em `vendor/` — a PADROES §11 regra 17 aplicada ao SEGUNDO pacote. Gêmea de
// `fiscal-api-package-fence.test.ts` daqui e da cerca do setes-api (mudar uma = conferir as outras). CONHECIMENTO NEGATIVO herdado: com o
// cache do npm cheio, regravar `vendor/auth-api-X.Y.Z.tgz` com o MESMO nome e conteúdo novo NÃO falha — o npm instala calado o conteúdo
// ANTIGO. CERCA: arquivo do git = integridade do lock = pacote INSTALADO. Diferença da gêmea: o pacote da auth-api NÃO exporta `"."`
// (só subpaths) — a pasta instalada se acha por `auth-api/package.json`.
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import crypto from 'crypto'
import { execFileSync } from 'child_process'

const ROOT = path.resolve(__dirname, '..', '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const spec = String(pkg.dependencies?.['auth-api'])
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'))
const installedDir = path.dirname(require.resolve('auth-api/package.json'))

/** Arquivos de um .tgz do npm (tar ustar dentro de gzip): caminho sem o prefixo `package/` → bytes. */
function tgzFiles(file: string): Map<string, Buffer> {
  const tar = zlib.gunzipSync(fs.readFileSync(file))
  const out = new Map<string, Buffer>()
  let off = 0
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512)
    if (h.every(b => b === 0)) break
    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0[\s\S]*$/, '')
    const name = (str(345, 155) ? str(345, 155) + '/' : '') + str(0, 100)
    const size = parseInt(str(124, 12).trim() || '0', 8)
    const type = str(156, 1)
    if (type === '0' || type === '') out.set(name.replace(/^package\//, ''), Buffer.from(tar.subarray(off + 512, off + 512 + size)))
    off += 512 + Math.ceil(size / 512) * 512
  }
  return out
}

describe('auth-api pelo pacote versionado — vendor = lock = instalado (nfse-api:AUTH.E2.P1, regra 17 no segundo pacote)', () => {
  // número de RASCUNHO por iteração (`0.5.0-frente.1`) — arquivo novo a cada tentativa; nunca no `main` (molde D-F226)
  const m = /^file:(vendor\/auth-api-((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-z][0-9a-z]*\.[1-9]\d*)?)\.tgz)$/.exec(spec)

  it('a dependência é o arquivo do pacote em vendor/, com versão marcada no nome (nunca a pasta irmã)', () => {
    expect(m).not.toBeNull()
    expect(fs.existsSync(path.join(ROOT, m![1]))).toBe(true)
  })

  it('no `main` a auth-api é uma versão FINAL — número de rascunho (`X.Y.Z-frente.N`) só em branch de frente', () => {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    let onMain = false
    try {
      const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
      if (branch === 'main') onMain = true
      // HEAD destacado: o commit que já está no `main` também é "o main"
      else if (branch === 'HEAD') { try { git('merge-base', '--is-ancestor', 'HEAD', 'main'); onMain = true } catch { /* fora do main */ } }
    } catch { /* sem git: nada a conferir aqui */ }
    if (onMain) expect(m![2]).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('o lock aponta para o MESMO arquivo e guarda a integridade DELE (sha512 do vendor = integrity do lock)', () => {
    const entry = lock.packages?.['node_modules/auth-api']
    expect(entry?.resolved).toBe(spec)
    const sha = 'sha512-' + crypto.createHash('sha512').update(fs.readFileSync(path.join(ROOT, m![1]))).digest('base64')
    expect(entry?.integrity).toBe(sha)
    expect(entry?.version).toBe(m![2])
  })

  it('o `auth-api` que ESTE processo resolve é o pacote instalado; o tsconfig EFETIVO (com `extends`) não o mapeia; nada de jest.config.*', () => {
    const realModules = fs.realpathSync(path.join(ROOT, 'node_modules')) + path.sep
    expect(fs.realpathSync(require.resolve('auth-api/fields')).startsWith(realModules)).toBe(true)
    expect(fs.realpathSync(require.resolve('auth-api/access')).startsWith(realModules)).toBe(true)   // o subpath que o código usa
    const ts = require('typescript') as typeof import('typescript')
    const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => { /* tsconfig ilegível: o compilador já recusa */ } }
    const parsed = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, 'tsconfig.json'), {}, host)
    expect(JSON.stringify(parsed?.options.paths ?? {})).not.toMatch(/auth-api/)
    expect(fs.readdirSync(ROOT).filter(f => /^jest\.config\./.test(f))).toEqual([])
  })

  it('o arquivo de uma versão NUNCA é regravado: o vendor/ é o MESMO blob do commit que o acrescentou', () => {
    const rel = m![1]
    let added = ''
    try {
      added = execFileSync('git', ['log', '--diff-filter=A', '--format=%H', '--', rel], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop() ?? ''
    } catch { /* sem git */ }
    if (!added) return                                                          // arquivo ainda não commitado (iteração de frente) ou sem git
    const blobThen = execFileSync('git', ['rev-parse', `${added}:${rel}`], { cwd: ROOT, encoding: 'utf8' }).trim()
    const blobNow = execFileSync('git', ['hash-object', rel], { cwd: ROOT, encoding: 'utf8' }).trim()
    expect(blobNow).toBe(blobThen)
  })

  it('nenhum atalho para a pasta irmã: nem `paths` no tsconfig, nem `moduleNameMapper` no jest para `auth-api`', () => {
    const ts = require('typescript') as typeof import('typescript')
    const cfg = ts.readConfigFile(path.join(ROOT, 'tsconfig.json'), ts.sys.readFile).config ?? {}
    const paths: Record<string, string[]> = cfg.compilerOptions?.paths ?? {}
    expect(Object.entries(paths).filter(([k, v]) => /auth-api/.test(k) || v.some(t => /auth-api/.test(t)))).toEqual([])
    const mapper: Record<string, string> = pkg.jest?.moduleNameMapper ?? {}
    expect(Object.entries(mapper).filter(([k, v]) => /auth-api/.test(k) || /auth-api/.test(String(v)))).toEqual([])
  })

  it('o instalado em node_modules É o conteúdo do arquivo — nenhum arquivo a mais, a menos ou diferente (pega o cache do npm)', () => {
    expect(installedDir.startsWith(fs.realpathSync(path.join(ROOT, 'node_modules')) + path.sep)).toBe(true)   // junção/link para fora = a pasta irmã de volta
    expect(JSON.parse(fs.readFileSync(path.join(installedDir, 'package.json'), 'utf8')).version).toBe(m![2])
    const packed = tgzFiles(path.join(ROOT, m![1]))
    // o pacote EMBUTE o `setes-db` (`bundleDependencies`) em `node_modules/setes-db/`: conferido byte a byte como o resto; o que mais
    // houver no `node_modules` do pacote instalado (não embutido) fica fora da conta, como na gêmea
    const bundled = new Set([...packed.keys()].map(f => /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f)?.[1]).filter((n): n is string => !!n))
    expect([...bundled]).toEqual(['setes-db'])
    const installed = new Map<string, Buffer>()
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        const relDir = path.relative(installedDir, p).split(path.sep).join('/')
        if (e.isDirectory()) {
          if (relDir === 'node_modules') { for (const b of bundled) if (fs.existsSync(path.join(p, ...b.split('/')))) walk(path.join(p, ...b.split('/'))) }
          else walk(p)
        }
        else installed.set(relDir, fs.readFileSync(p))
      }
    }
    walk(installedDir)
    expect([...installed.keys()].sort()).toEqual([...packed.keys()].sort())
    const differ = [...packed].filter(([f, b]) => !b.equals(installed.get(f)!)).map(([f]) => f)
    expect(differ).toEqual([])
  })
})

// nfse-api:AUTH.E2.P1 (gates do passo): os dois atalhos que esta cerca não via — o dublê AUTOMÁTICO do Jest (`__mocks__/<pacote>` nas
// `roots`, que troca a biblioteca em TODA suíte sem `jest.mock` à vista) e o caminho RELATIVO para a pasta irmã (`../../auth-api/dist/…`,
// que o tsc compila e a produção não tem — D-F228 no segundo pacote).
describe('nfse-api:AUTH.E2.P1 — nem dublê automático nem caminho para a irmã da auth-api (nem do núcleo)', () => {
  const walk = (dir: string): string[] => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
    d.isDirectory() ? (d.name === 'node_modules' || d.name === 'dist' ? [] : [path.join(dir, d.name), ...walk(path.join(dir, d.name))])
      : [path.join(dir, d.name)])
  const all = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'scripts'))]

  it('nenhum __mocks__ de auth-api ou fiscal-api em src/ ou scripts/', () => {
    const rel = all.map(f => path.relative(ROOT, f).split(path.sep).join('/'))
    expect(rel.filter(f => /(?:^|\/)__mocks__\/(?:auth-api|fiscal-api)(?:\/|\.|$)/.test(f))).toEqual([])
  })

  it('nenhum import/require relativo que chegue à pasta auth-api (ou fiscal-api) ao lado', () => {
    const ts = require('typescript') as typeof import('typescript')
    const hits: string[] = []
    for (const f of all.filter(x => /\.(?:ts|js|mjs|cjs)$/.test(x) && path.resolve(x) !== path.resolve(__filename))) {
      const sf = ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (n: import('typescript').Node): void => {
        let spec: string | null = null
        if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) spec = n.moduleSpecifier.text
        if (ts.isCallExpression(n) && n.arguments[0] && ts.isStringLiteral(n.arguments[0])
          && (n.expression.kind === ts.SyntaxKind.ImportKeyword || /^(?:require|jest\.(?:mock|doMock|requireActual|requireMock))$/.test(n.expression.getText()))) spec = n.arguments[0].text
        if (spec && /^\.\.?\//.test(spec) && /(?:^|\/)(?:auth-api|fiscal-api)(?:\/|$)/.test(spec)) hits.push(`${path.relative(ROOT, f)}: ${spec}`)
        ts.forEachChild(n, visit)
      }
      visit(sf)
    }
    expect(hits).toEqual([])
  })
})
