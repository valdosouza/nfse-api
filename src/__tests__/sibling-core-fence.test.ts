/// <reference types="jest" />
// CERCA da D-F228 (Valdo 2026-11-06, "Cada um no seu" — `prompt_apis_fiscais_isoladas.md` §23): o núcleo `fiscal-api` entra neste
// repositório SÓ pelo pacote versionado em `vendor/` (D-F221…D-F225), instalado em `node_modules/fiscal-api`. Nenhum arquivo de `src` ou
// `scripts` monta caminho para a PASTA IRMÃ do núcleo (`<workspace>/fiscal-api/src|dist|node_modules`): quando o núcleo anda e o `vendor/`
// não, quem lê a irmã prova OUTRO artefato. O fonte do núcleo é conferido pela suíte DELE (que roda na tag); aqui, o que é de EXECUÇÃO
// lê o pacote instalado — `path.dirname(require.resolve('fiscal-api/package.json'))` e, para o `mysql2` do pool,
// `require.resolve('mysql2/promise', { paths: [<pasta do pacote instalado>] })`.
//
// Pelo AST do TypeScript (só os TEXTOS do código — comentário nunca dispara). Violação:
//  (a) o texto `fiscal-api` (ou `fiscal-api/src|dist|node_modules…`) como argumento de uma chamada DEPOIS do 1º — `path.join(W, 'fiscal-api', …)`,
//      `path.resolve(REPO, '..', 'fiscal-api')`, `findSiblingRepo(ROOT, 'fiscal-api', …)`, `path.join(REPO, 'node_modules', 'fiscal-api', …)`
//      (o pacote instalado se acha por `require.resolve`, nunca montando o caminho);
//  (b) `fiscal-api` como 1º argumento seguido de `src`/`dist`/`node_modules` — `path.join('fiscal-api', 'src')`;
//  (c) um texto com `..` + separador + `fiscal-api` (`'../fiscal-api'`, `` `${x}/../../fiscal-api/dist` ``) ou começando por separador +
//      `fiscal-api` (`W + '/fiscal-api'`);
//  (d) a variável `FISCAL_API_DIR` (apontar a irmã por ambiente).
// O import do pacote (`'fiscal-api'`, `'auth-api/access'`), `jest.mock('fiscal-api', …)`, `require.resolve('fiscal-api/package.json')` e
// `pkg.dependencies['fiscal-api']` NÃO são violação. Esta cerca exclui a si mesma (as amostras abaixo são violações de propósito).
//
// nfse-api:AUTH.E2.P1 (D-AU40, D-AU43): o `access` (veredito de acesso) saiu do núcleo no 8.0.0 e mora na `auth-api/access`. A 2ª
// cerca deste arquivo (`coreAccessUses`, também pelo AST) recusa as formas de pedir o `access` ao NÚCLEO listadas no comentário dela
// (o subpath, o import/export nomeado, o acesso e a desestruturação sobre o barril por qualquer ligação, o `import()` dinâmico e o
// `access` na fábrica do `jest.mock` do barril). O tsc já pega o import que não existe; esta pega o dublê e o `any` que o tsc deixa
// passar. Limite declarado: a chave variável sobre o barril e o `access` montado em execução por outro nome.
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const PROJECT_ROOT = path.resolve(__dirname, '..', '..')
const SELF = path.resolve(__filename)
const CODE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/

const walk = (dir: string): string[] => (!fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(d =>
  d.isDirectory() ? (d.name === 'node_modules' || d.name === 'dist' ? [] : walk(path.join(dir, d.name)))
    : CODE_EXT.test(d.name) ? [path.join(dir, d.name)] : []))

const CORE = 'fiscal-api'
const SEGMENT = /^fiscal-api(?:[\\/](?:src|dist|node_modules)(?:[\\/]|$)|$)/
const UP_TO_CORE = /(?:^|[\\/])\.\.[\\/]+(?:[^\\/'"`]+[\\/]+)*fiscal-api(?:[\\/]|$)/
const ROOTED_CORE = /^[\\/]fiscal-api(?:[\\/]|$)/

const textOf = (n: ts.Node): string | null =>
  ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text
    : ts.isTemplateExpression(n) ? [n.head.text, ...n.templateSpans.map(s => s.literal.text)].join('${}')
      : null

/** Os pontos de um texto-fonte que montam caminho para a pasta irmã do núcleo (vazio = limpo). */
export function siblingCoreUses(code: string, fileName = 'x.ts'): string[] {
  const kind = /\.(?:m|c)?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, kind)
  const out: string[] = []
  const at = (n: ts.Node) => `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.getText(sf).slice(0, 100)}`
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const args = n.arguments.map(a => textOf(a))
      args.forEach((t, i) => {
        if (t === null) return
        if (i >= 1 && SEGMENT.test(t)) out.push(at(n))                                              // (a)
        else if (i === 0 && t === CORE && args[1] !== undefined && args[1] !== null && /^(?:src|dist|node_modules)$/.test(args[1])) out.push(at(n))   // (b)
      })
    }
    const t = textOf(n)
    if (t !== null && (UP_TO_CORE.test(t) || ROOTED_CORE.test(t))) out.push(at(n))                     // (c)
    if ((ts.isIdentifier(n) && n.text === 'FISCAL_API_DIR') || (t !== null && t === 'FISCAL_API_DIR')) out.push(at(n))   // (d)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...new Set(out)]
}

describe('D-F228 — nenhum caminho para a pasta irmã do núcleo (só o pacote instalado)', () => {
  it('a cerca não é cega: pega cada forma de montar o caminho da irmã', () => {
    for (const bad of [
      "const CORE = path.join(WORKSPACE, 'fiscal-api')",
      "const f = path.join(W, 'fiscal-api', 'src', 'voice', 'kinds.ts')",
      "const CORE = path.resolve(REPO, '..', 'fiscal-api')",
      "const m = require(path.join(__dirname, '..', '..', '..', 'fiscal-api', 'node_modules', 'mysql2', 'promise'))",
      "const CORE = findSiblingRepo(ROOT, 'fiscal-api', 'src/erp/facts.ts')",
      "const d = path.join(REPO, 'node_modules', 'fiscal-api', 'dist')",
      "const d = path.join('fiscal-api', 'src')",
      "const d = path.join(W, 'fiscal-api/src')",
      "const d = '../fiscal-api/src/voice'",
      "const d = `${root}/../../fiscal-api/dist`",
      "const d = WORKSPACE + '/fiscal-api'",
      "const d = process.env.FISCAL_API_DIR",
      "const env = { 'fiscal-api': 'FISCAL_API_DIR' }",
    ]) expect([bad, siblingCoreUses(bad).length > 0]).toEqual([bad, true])
  })
  it('não dá falso positivo: o pacote pelo nome, comentários e o texto solto', () => {
    for (const ok of [
      "import { erp } from 'fiscal-api'",
      "import { accessVerdict } from 'auth-api/access'",
      "jest.mock('fiscal-api', () => ({ ...jest.requireActual('fiscal-api') }))",
      "const DIR = path.dirname(require.resolve('fiscal-api/package.json'))",
      "const M2 = require.resolve('mysql2/promise', { paths: [path.dirname(require.resolve('fiscal-api/package.json'))] })",
      "const spec = String(pkg.dependencies?.['fiscal-api'])",
      "const e = lock.packages?.['node_modules/fiscal-api']",
      "// antes: path.join(WORKSPACE, 'fiscal-api', 'src') — e ../fiscal-api/dist\nconst x = 1",
      "/* findSiblingRepo(ROOT, 'fiscal-api', 'src/erp/facts.ts') */ const y = 2",
      "expect(() => fiscalDbName({ FISCAL_DB_NAME: 'fiscal-api' })).toThrow()",
      "if (!code.includes('fiscal-api')) continue",
    ]) expect([ok, siblingCoreUses(ok)]).toEqual([ok, []])
  })
  it('o código REAL deste repositório (src + scripts, sem node_modules/dist; esta cerca fora) não lê a pasta irmã do núcleo', () => {
    const files = [...walk(path.join(PROJECT_ROOT, 'src')), ...walk(path.join(PROJECT_ROOT, 'scripts'))].filter(f => path.resolve(f) !== SELF)
    expect(files.length).toBeGreaterThan(10)
    const hits = files.flatMap(f => siblingCoreUses(fs.readFileSync(f, 'utf8'), f)
      .map(h => `${path.relative(PROJECT_ROOT, f).replace(/\\/g, '/')}:${h}`))
    expect(hits).toEqual([])
  })
})

const CORE_MODULES = new Set(['fiscal-api', 'fiscal-api/access'])
const literalText = (n: ts.Node | undefined): string | null =>
  n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null
/** `require('m')`, `jest.requireActual('m')`, `jest.requireMock('m')` ou o `import('m')` dinâmico, com o texto do módulo. */
const requiredModule = (n: ts.Node): string | null => {
  if (!ts.isCallExpression(n) || n.arguments.length < 1) return null
  const callee = n.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : n.expression.getText()
  return /^(?:require|import|jest\.requireActual|jest\.requireMock)$/.test(callee) ? literalText(n.arguments[0]) : null
}
const isAccessName = (n: ts.PropertyName | ts.BindingName | undefined): boolean => !!n && (
  (ts.isIdentifier(n) && n.text === 'access') || (ts.isStringLiteral(n) && n.text === 'access')
  || (ts.isComputedPropertyName(n) && literalText(n.expression) === 'access'))

/**
 * Os pontos de um texto-fonte que pedem o `access` ao NÚCLEO (vazio = limpo) — nfse-api:AUTH.E2.P1. Pelo AST (comentário não conta).
 * Recusa: (a) o módulo `fiscal-api/access` por qualquer via; (b) `access` no import/export nomeado do barril; (c) `.access`, `['access']`
 * ou `{ access }` desestruturado sobre o que veio do barril — o namespace, o import padrão, o `import x =
 * require`, a variável de `require*('fiscal-api')` ou a própria chamada; o `import('fiscal-api')` dinâmico; (d) dentro da fábrica de
 * `jest.mock`/`jest.doMock`/`jest.setMock` do barril, qualquer chave `access` (literal, texto, computada, getter, método, abreviada) ou
 * atribuição `x.access =`. Fica de fora, como limite: a chave VARIÁVEL sobre o barril (`fiscal[k]` — os testes a usam sobre listas
 * literais de outras funções) e o `access` montado em execução por outro nome; o tsc e o pacote 8.x, que não o exporta, seguem como 2ª
 * barreira.
 */
export function coreAccessUses(code: string, fileName = 'x.ts'): string[] {
  const kind = /\.(?:m|c)?js$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, kind)
  const out: string[] = []
  const at = (n: ts.Node) => `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.getText(sf).slice(0, 100)}`
  const core = new Set<string>()                               // nomes ligados ao barril do núcleo
  const nameIsAccess = (e: ts.ImportSpecifier | ts.ExportSpecifier) => (e.propertyName ?? e.name).text === 'access'
  const fromCore = (n: ts.Expression): boolean => {
    let e: ts.Expression = n
    while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) e = e.expression
    return requiredModule(e) === 'fiscal-api' || (ts.isIdentifier(e) && core.has(e.text))
  }
  // 1ª passada: quem é o barril
  const bind = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && literalText(n.moduleSpecifier) === 'fiscal-api' && n.importClause) {
      if (n.importClause.name) core.add(n.importClause.name.text)
      const b = n.importClause.namedBindings
      if (b && ts.isNamespaceImport(b)) core.add(b.name.text)
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)
      && literalText(n.moduleReference.expression) === 'fiscal-api') core.add(n.name.text)
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && fromCore(n.initializer)) core.add(n.name.text)
    ts.forEachChild(n, bind)
  }
  bind(sf); bind(sf)                                           // 2 vezes: `const g = f` depois de `const f = require(...)`
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const mod = literalText(n.moduleSpecifier)
      if (mod === 'fiscal-api/access') out.push(at(n))
      else if (mod === 'fiscal-api') {
        if (ts.isImportDeclaration(n)) {
          const b = n.importClause?.namedBindings
          if (b && ts.isNamedImports(b) && b.elements.some(nameIsAccess)) out.push(at(n))
        } else if (!n.exportClause || (ts.isNamedExports(n.exportClause) && n.exportClause.elements.some(nameIsAccess))) {
          if (n.exportClause) out.push(at(n))
        }
      }
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)
      && literalText(n.moduleReference.expression) === 'fiscal-api/access') out.push(at(n))
    const mod = requiredModule(n)
    if (mod === 'fiscal-api/access') out.push(at(n))
    if (mod === 'fiscal-api' && ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) out.push(at(n))
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'access' && fromCore(n.expression)) out.push(at(n))
    if (ts.isElementAccessExpression(n) && fromCore(n.expression)) {
      const k = literalText(n.argumentExpression)
      if (k === 'access') out.push(at(n))                       // `['access']` sobre o barril
    }
    if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && fromCore(n.initializer)
      && n.name.elements.some(e => isAccessName(e.propertyName ?? e.name) || !!e.dotDotDotToken)) {
      if (n.name.elements.some(e => isAccessName(e.propertyName ?? e.name))) out.push(at(n))
    }
    if (ts.isCallExpression(n) && /^jest\.(?:mock|doMock|setMock)$/.test(n.expression.getText()) && n.arguments.length >= 2) {
      const m = literalText(n.arguments[0])
      if (m === 'fiscal-api/access') out.push(at(n))
      if (m === 'fiscal-api') {
        const inFactory = (x: ts.Node): void => {
          if ((ts.isPropertyAssignment(x) || ts.isShorthandPropertyAssignment(x) || ts.isMethodDeclaration(x)
            || ts.isGetAccessorDeclaration(x) || ts.isSetAccessorDeclaration(x)) && isAccessName(x.name)) out.push(at(x))
          if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken
            && ((ts.isPropertyAccessExpression(x.left) && x.left.name.text === 'access')
              || (ts.isElementAccessExpression(x.left) && literalText(x.left.argumentExpression) === 'access'))) out.push(at(x))
          ts.forEachChild(x, inFactory)
        }
        inFactory(n.arguments[1])
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...new Set(out)]
}

describe('AUTH.E2.P1 — o `access` vem da auth-api, nunca do núcleo (D-AU40, D-AU43)', () => {
  it('a cerca não é cega: pega cada jeito de pedir o access ao núcleo', () => {
    for (const bad of [
      "import { access } from 'fiscal-api'",
      "import { erp, access as acc } from 'fiscal-api'",
      "import { accessVerdict } from 'fiscal-api/access'",
      "import * as a from 'fiscal-api/access'",
      "export { access } from 'fiscal-api'",
      "import a = require('fiscal-api/access')",
      "const v = require('fiscal-api').access.ACCESS_VIEWS",
      "const v = require('fiscal-api')['access']",
      "const a = require('fiscal-api/access')",
      "const a = jest.requireActual('fiscal-api').access",
      "import * as fiscal from 'fiscal-api'\nwireAccess(fiscal.access, l, g)",
      "jest.mock('fiscal-api', () => { const actual = jest.requireActual('fiscal-api'); return { ...actual, access: { liveIdentity: jest.fn() } } })",
      "jest.mock('fiscal-api', () => ({ access }))",
      "jest.mock('fiscal-api/access', () => ({}))",
      "const { access } = require('fiscal-api')",
      "const { access: a } = jest.requireActual('fiscal-api')",
      "const f = require('fiscal-api'); f.access.liveIdentity()",
      "const f = require(`fiscal-api`); const g = f; g.access",
      "import fiscal = require('fiscal-api')\nfiscal.access",
      "import fiscal from 'fiscal-api'\nfiscal.access",
      "import * as fiscal from 'fiscal-api'\nconst { access } = fiscal",
      "const m = await import('fiscal-api')",
      "jest.mock('fiscal-api', () => ({ ['access']: {} }))",
      "jest.mock('fiscal-api', () => ({ [`access`]: {} }))",
      "jest.mock('fiscal-api', () => ({ get access() { return {} } }))",
      "jest.mock('fiscal-api', () => { const o = jest.requireActual('fiscal-api'); o.access = {}; return o })",
      "jest.doMock('fiscal-api', () => ({ access: {} }))",
    ]) expect([bad, coreAccessUses(bad).length > 0]).toEqual([bad, true])
  })
  it('não dá falso positivo: a auth-api, outro objeto com `access`, comentário e texto solto', () => {
    for (const ok of [
      "import * as access from 'auth-api/access'",
      "import { liveIdentity } from 'auth-api/access'",
      "jest.mock('auth-api/access', () => ({ __esModule: true, ...jest.requireActual('auth-api/access'), liveIdentity: jest.fn() }))",
      "import * as fiscal from 'fiscal-api'\nconst k = fiscal.accessKey; const e = fiscal.erp; const h = fiscal['HttpError']",
      "const f = require('fiscal-api'); const { erp, logger } = f; f.HttpError",
      "jest.mock('fiscal-api', () => { const actual = jest.requireActual('fiscal-api'); return { ...actual, logger: {} } })",
      "import * as authAccess from 'auth-api/access'\nwireAccess(authAccess, l, g)",
      "const x = other.access; const y = { access: 1 }",
      "jest.mock('fiscal-api', () => ({ ...jest.requireActual('fiscal-api'), erp: { accessKey: 1 } }))",
      "// antes: import { access } from 'fiscal-api'\nconst z = 1",
      "const s = \"import { access } from 'fiscal-api'\"",
    ]) expect([ok, coreAccessUses(ok)]).toEqual([ok, []])
  })
  it('o código REAL deste repositório (src + scripts; esta cerca fora) não pede o access ao núcleo', () => {
    const files = [...walk(path.join(PROJECT_ROOT, 'src')), ...walk(path.join(PROJECT_ROOT, 'scripts'))].filter(f => path.resolve(f) !== SELF)
    expect(files.length).toBeGreaterThan(10)
    const hits = files.flatMap(f => coreAccessUses(fs.readFileSync(f, 'utf8'), f)
      .map(h => `${path.relative(PROJECT_ROOT, f).replace(/\\/g, '/')}:${h}`))
    expect(hits).toEqual([])
  })
})
