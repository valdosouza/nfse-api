/// <reference types="jest" />
// nfse-api:DEPLOY.E1.P13 — núcleo 6.3.0 (atravessa o 6.0.0, fiscal-api:NUCLEO.E8.P1, o 6.2.0, CNPJ.E3.P1, e o 6.3.0, CNPJ.E3.P2):
// (a) o BOOT confere a sonda da migration 010 (`ck_establishment_certificate_cnpj_form`, D-CJ4/D-CJ31) depois das migrations e antes da
// prova da chave e do `listen` — cerca pela ÁRVORE do TypeScript, no molde de `deploy-e1-p11.test.ts`; (b) o código
// `FISCAL_EMITTER_UNSUPPORTED` (D-CJ23) vem do catálogo do NÚCLEO, nunca de um catálogo da família; (c) a 010 e a sonda estão no pacote
// instalado; (d) a conferência ESTRITA do `_migrations` (D-F237), lado dos arquivos, pelo executor do `setes-db` EMBUTIDO no pacote.
import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import { ErrorCodes, ErrorCatalog, CORE_MIGRATIONS_DIR, CORE_MIGRATIONS_PROJECT, assertEstablishmentCertificateCnpjFormEnforced } from 'fiscal-api'
import { MIGRATION_SETS, NFSE_MIGRATIONS_PROJECT } from '../migrations'

const ROOT = path.resolve(__dirname, '..', '..')
const SRC = path.join(ROOT, 'src')
const SERVER = path.join(SRC, 'server.ts')
const PROBE = 'assertEstablishmentCertificateCnpjFormEnforced'
const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); node.forEachChild(c => walk(c, visit)) }
const has = (node: ts.Node, test: (n: ts.Node) => boolean) => { let found = false; walk(node, n => { if (test(n)) found = true }); return found }
const isCall = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name

/** Onde está a sonda da 010 no `main` de um texto de `server.ts`. A regra inteira num lugar só (real e mutações). */
function cnpjFormProbeFacts(source: string) {
  const sf = ts.createSourceFile('server.ts', source, ts.ScriptTarget.Latest, true)
  const main = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'main')!
  const statements = [...main.body!.statements]
  const calls: ts.CallExpression[] = []
  walk(sf, n => { if (isCall(n, PROBE)) calls.push(n) })
  /** Instrução DIRETA de `main` que é EXATAMENTE `await <sonda>(ctx.pool)` (sem `if`, `&&`, `try`, função). */
  const directIndex = calls.length === 1
    ? statements.findIndex(s => ts.isExpressionStatement(s) && ts.isAwaitExpression(s.expression) && s.expression.expression === calls[0])
    : -1
  const args = calls.length === 1 ? calls[0].arguments.map(a => a.getText(sf)) : []
  const migrationsIndex = statements.findIndex(s => has(s, n => isCall(n, 'runMigrations')))
  const listenIndex = statements.findIndex(s => has(s, n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'listen'))
  const keyProofIndex = statements.findIndex(s => has(s, n => ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'KeyProof'))
  // gates do DEPLOY.E1.P13 (LOW 1 dos dois): o nome vem do ÍNDICE do pacote (`'fiscal-api'`), sem `as`, e nada no arquivo o redeclara
  const imported = sf.statements.some(s => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'fiscal-api' &&
    !!s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) &&
    s.importClause.namedBindings.elements.some(e => e.name.text === PROBE && !e.propertyName))
  let declarations = 0
  walk(sf, n => {
    const named = (ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isParameter(n) || ts.isImportSpecifier(n)) && n.name
    if (named && ts.isIdentifier(named) && named.text === PROBE) declarations++
  })
  const holds = imported && declarations === 1 && calls.length === 1 && directIndex >= 0 && args.length === 1 && args[0] === 'ctx.pool' &&
    migrationsIndex >= 0 && listenIndex >= 0 && keyProofIndex >= 0 &&
    migrationsIndex < directIndex && directIndex < keyProofIndex && keyProofIndex < listenIndex
  return { count: calls.length, directIndex, args, migrationsIndex, keyProofIndex, listenIndex, imported, declarations, holds }
}

describe('DEPLOY.E1.P13 (a) — a partida confere a sonda da 010 (cerca do `server.ts` pela árvore do TypeScript)', () => {
  const real = fs.readFileSync(SERVER, 'utf8').replace(/\r\n/g, '\n')            // o checkout pode trazer CRLF: a cerca não depende disso
  const CALL = `  await ${PROBE}(ctx.pool)\n`

  it('o `server.ts` chama `await assertEstablishmentCertificateCnpjFormEnforced(ctx.pool)` UMA vez, como instrução direta do `main`, depois do `runMigrations` e antes da prova da chave e do `listen`', () => {
    const f = cnpjFormProbeFacts(real)
    expect(f.imported).toBe(true)
    expect(f.declarations).toBe(1)
    expect(f.count).toBe(1)
    expect(f.args).toEqual(['ctx.pool'])
    expect(f.migrationsIndex).toBeGreaterThanOrEqual(0)
    expect(f.directIndex).toBeGreaterThan(f.migrationsIndex)       // a sonda lê o CHECK que a 010 cria
    expect(f.keyProofIndex).toBeGreaterThan(f.directIndex)
    expect(f.listenIndex).toBeGreaterThan(f.keyProofIndex)
    expect(f.holds).toBe(true)
  })

  it('a cerca não é enganada: cada mutação do `server.ts` (em memória) quebra a regra', () => {
    expect(real.split(CALL)).toHaveLength(2)
    const without = real.replace(CALL, '')
    const listenAt = without.indexOf('  createApp(ctx, keyProof).listen(')
    const listenEnd = without.indexOf('\n', listenAt) + 1
    expect(listenAt).toBeGreaterThan(0)
    const mutations: Record<string, string> = {
      'sem a chamada': without,
      'chamada em comentário': real.replace(CALL, `  // await ${PROBE}(ctx.pool)\n`),
      'sem await': real.replace(CALL, `  ${PROBE}(ctx.pool)\n`),
      'depois do listen': without.slice(0, listenEnd) + CALL + without.slice(listenEnd),
      'antes das migrations': without.replace('  const applied = await runMigrations(', CALL + '  const applied = await runMigrations('),
      'depois da prova da chave': without.replace('  keyProof.start()\n', '  keyProof.start()\n' + CALL),
      'atrás de if (false)': real.replace(CALL, `  if (false) await ${PROBE}(ctx.pool)\n`),
      'atrás de false &&': real.replace(CALL, `  false && await ${PROBE}(ctx.pool)\n`),
      'dentro de função nunca chamada': real.replace(CALL, `  const later = async () => ${PROBE}(ctx.pool)\n`),
      'com falha engolida': real.replace(CALL, `  try { await ${PROBE}(ctx.pool) } catch { /* sobe assim */ }\n`),
      'outro pool': real.replace(CALL, `  await ${PROBE}(ctx.db)\n`),
      'duas chamadas': real.replace(CALL, CALL + CALL),
      'import de subcaminho do pacote': real.replace(`  ${PROBE},\n`, '').replace(`} from 'fiscal-api'\n`, `} from 'fiscal-api'\nimport { ${PROBE} } from 'fiscal-api/reading'\n`),
      'import de stub local': real.replace(`  ${PROBE},\n`, '').replace(`} from 'fiscal-api'\n`, `} from 'fiscal-api'\nimport { ${PROBE} } from './noop'\n`),
      'função local de mesmo nome': real.replace(`  ${PROBE},\n`, '').replace(`} from 'fiscal-api'\n`, `} from 'fiscal-api'\nconst ${PROBE} = async (_p: unknown) => {}\n`),
      'importado e sombreado no main': real.replace('async function main(): Promise<void> {\n', `async function main(): Promise<void> {\n  const ${PROBE} = async (_p: unknown) => {}\n`),
    }
    for (const [what, source] of Object.entries(mutations)) {
      expect(source).not.toBe(real)
      expect([what, cnpjFormProbeFacts(source).holds]).toEqual([what, false])
    }
  })
})

/** O código declarado POR CONTA PRÓPRIA num texto de `src/`, pela ÁRVORE do TypeScript (comentário não conta — gates do DEPLOY.E1.P13,
 *  LOW 2 dos dois): qualquer literal de texto igual ao código, ou qualquer identificador com o nome dele (chave de catálogo, enum,
 *  interface, propriedade abreviada, desestruturação), SALVO o nome lido de `ErrorCodes.` ou `ErrorCatalog.` do núcleo — é como o ramo
 *  `cnpj` (CNPJ.E4.P1) o lança. Conhecimento negativo: o código montado por concatenação (`'FISCAL_EMITTER_' + …`) escapa da régua. */
const CODE = 'FISCAL_EMITTER_UNSUPPORTED'
function declaresOwn(text: string): boolean {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
  let own = false
  walk(sf, n => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text === CODE) own = true
    if ((ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && n.text === CODE) {
      const p = n.parent
      const fromCore = ts.isPropertyAccessExpression(p) && p.name === n && ts.isIdentifier(p.expression) && ['ErrorCodes', 'ErrorCatalog'].includes(p.expression.text)
      if (!fromCore) own = true
    }
  })
  return own
}

describe('DEPLOY.E1.P13 (b) — `FISCAL_EMITTER_UNSUPPORTED` vem do catálogo do núcleo (D-CJ23; a saída D-F238 não foi escolhida)', () => {
  it('o índice principal do `fiscal-api` traz o código e a mensagem dele no catálogo', () => {
    expect(ErrorCodes.FISCAL_EMITTER_UNSUPPORTED).toBe('FISCAL_EMITTER_UNSUPPORTED')
    expect(typeof ErrorCatalog.FISCAL_EMITTER_UNSUPPORTED).toBe('string')
    expect(ErrorCatalog.FISCAL_EMITTER_UNSUPPORTED.length).toBeGreaterThan(0)
  })

  it('nenhum arquivo de `src/` fora de __tests__ declara o código por conta própria (literal ou chave de catálogo); o uso por `ErrorCodes.` passa', () => {
    // a régua, provada nos dois sentidos antes de varrer
    expect(declaresOwn(`throw new HttpError(422, 'FISCAL_EMITTER_UNSUPPORTED', msg)`)).toBe(true)
    expect(declaresOwn(`export const NfseErrorCodes = {\n  FISCAL_EMITTER_UNSUPPORTED: 'X',\n}`)).toBe(true)
    expect(declaresOwn(`interface E { FISCAL_EMITTER_UNSUPPORTED?: string }`)).toBe(true)
    expect(declaresOwn(`enum E { FISCAL_EMITTER_UNSUPPORTED = 1 }`)).toBe(true)
    expect(declaresOwn(`const FISCAL_EMITTER_UNSUPPORTED = 'x'; export const C = { FISCAL_EMITTER_UNSUPPORTED }`)).toBe(true)
    expect(declaresOwn(`const { FISCAL_EMITTER_UNSUPPORTED } = ErrorCodes`)).toBe(true)
    expect(declaresOwn(`if (err.code === \`FISCAL_EMITTER_UNSUPPORTED\`) x()`)).toBe(true)
    expect(declaresOwn(`throw new HttpError(422, ErrorCodes.FISCAL_EMITTER_UNSUPPORTED, ErrorCatalog.FISCAL_EMITTER_UNSUPPORTED)`)).toBe(false)
    expect(declaresOwn(`// lança \`FISCAL_EMITTER_UNSUPPORTED\` (D-CJ23)\n/** 'FISCAL_EMITTER_UNSUPPORTED' */\nconst a = 1`)).toBe(false)   // comentário não declara
    const owners: string[] = []
    const visit = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== '__tests__') visit(path.join(dir, e.name)) }
        else if (e.name.endsWith('.ts') && declaresOwn(fs.readFileSync(path.join(dir, e.name), 'utf8'))) owners.push(path.relative(SRC, path.join(dir, e.name)))
      }
    }
    visit(SRC)
    expect(owners).toEqual([])
  })
})

describe('DEPLOY.E1.P13 (c) — a 010 e a sonda estão no pacote instalado', () => {
  it('a migration 010 está em `CORE_MIGRATIONS_DIR` e cria o CHECK pelo nome; a sonda é função exportada pelo índice', () => {
    const file = path.join(CORE_MIGRATIONS_DIR, '010_establishment_certificate_cnpj_form.sql')
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toMatch(/ck_establishment_certificate_cnpj_form/)
    expect(typeof assertEstablishmentCertificateCnpjFormEnforced).toBe('function')
  })
})

/** O executor do `setes-db` EMBUTIDO no pacote (só em teste; o código de produção usa o `runMigrations` reexportado pelo núcleo). O elo
 *  "o `runMigrations` do núcleo delega a este executor" não é provado aqui: quem o garante é a cerca gêmea (o instalado = o pacote, byte a
 *  byte) mais as suítes do núcleo (gate socrático do DEPLOY.E1.P13, LOW 3). As contagens 010/008 abaixo são cravadas de propósito: a
 *  próxima migration do núcleo ou da família ajusta este teste. */
interface MigrationFile { version: string; name: string; file: string }
const fiscalApiDir = path.dirname(require.resolve('fiscal-api/package.json'))
const strict = require(require.resolve('setes-db/migrations', { paths: [fiscalApiDir] })) as {
  listMigrationFiles(dir: string, names?: string[]): MigrationFile[]
  assertAppliedMatchFiles(applied: { version: string; name: string }[], files: MigrationFile[], project?: string): void
}
const range = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1).padStart(3, '0'))

describe('DEPLOY.E1.P13 (d) — conferência estrita do `_migrations` (D-F237), lado dos arquivos, pelo `setes-db` embutido', () => {
  const core = MIGRATION_SETS.find(s => s.project === CORE_MIGRATIONS_PROJECT)!
  const family = MIGRATION_SETS.find(s => s.project === NFSE_MIGRATIONS_PROJECT)!

  it('o executor resolvido é o EMBUTIDO no `fiscal-api` instalado', () => {
    const resolved = fs.realpathSync(require.resolve('setes-db/migrations', { paths: [fiscalApiDir] }))
    expect(resolved.startsWith(fs.realpathSync(path.join(fiscalApiDir, 'node_modules', 'setes-db')) + path.sep)).toBe(true)
  })

  it('os dois sets passam no `listMigrationFiles`: núcleo 001–010, família 001–008', () => {
    expect(strict.listMigrationFiles(core.dir).map(f => f.version)).toEqual(range(10))
    expect(strict.listMigrationFiles(family.dir).map(f => f.version)).toEqual(range(8))
  })

  it('um nome fora de `NNN_nome.sql` é recusado (mutação em memória da lista real)', () => {
    const names = fs.readdirSync(family.dir)
    const mutated = names.map(n => (n.startsWith('008_') ? '10_sem_zero.sql' : n))
    expect(mutated).not.toEqual(names)
    expect(() => strict.listMigrationFiles(family.dir, mutated)).toThrow(/fora do padrão NNN_nome\.sql/)
  })

  it('`assertAppliedMatchFiles` aceita a lista igual aos arquivos e recusa o banco à frente e o nome trocado (o renome histórico do 008 do núcleo)', () => {
    for (const set of [core, family]) {
      const files = strict.listMigrationFiles(set.dir)
      const applied = files.map(({ version, name }) => ({ version, name }))
      expect(() => strict.assertAppliedMatchFiles(applied, files, set.project)).not.toThrow()
      const ahead = [...applied, { version: String(files.length + 1).padStart(3, '0'), name: 'do_futuro' }]
      expect(() => strict.assertAppliedMatchFiles(ahead, files, set.project)).toThrow(/que este código não conhece/)
    }
    const coreFiles = strict.listMigrationFiles(core.dir)
    expect(coreFiles.find(f => f.version === '008')?.name).toBe('fiscal_number_sequence')
    const renamed = coreFiles.map(({ version, name }) => (version === '008' ? { version, name: 'invoice_number_sequence' } : { version, name }))
    expect(() => strict.assertAppliedMatchFiles(renamed, coreFiles, core.project)).toThrow(/nome trocado/)
  })
})
