/// <reference types="jest" />
// nfse-api:IBS.E4.P1 (D-IB124/D-IB125/D-IB126; PM-12) — a VIEW dos valores de IBS/CBS do fisco (migration 008) e a conferência no BOOT.
// T1: o DDL da 008 confere com o CONTRATO que o núcleo exporta (`SERVICE_AUTHORITY_IBSCBS_VIEW` e `SERVICE_AUTHORITY_IBSCBS_COLUMNS`) — a
// lista vem do pacote instalado, nunca copiada aqui. T3: o `server.ts` chama `assertServiceAuthorityIbscbsViewReadable` no boot (cerca pela
// árvore do TypeScript, molde `deploy-e1-p11.test.ts`) e a conferência do núcleo falha alto sem a view ou sem coluna. Puro: sem banco.
// A prova contra o MariaDB (T2) é `ibs-e4-p1-view-db.test.ts`.
import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import {
  splitStatements, SERVICE_AUTHORITY_IBSCBS_VIEW, SERVICE_AUTHORITY_IBSCBS_COLUMNS, assertServiceAuthorityIbscbsViewReadable,
} from 'fiscal-api'
import { NFSE_MIGRATIONS_DIR } from '../migrations'

const MIGRATION = path.join(NFSE_MIGRATIONS_DIR, '008_transmission_ibscbs_view.sql')
const SERVER = path.resolve(__dirname, '..', 'server.ts')
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const KEY = ['tb_institution_id', 'tb_invoice_id', 'terminal', 'attempt']

/** O que a regra da T1 exige de um texto de migration. A regra inteira num lugar só (real e mutações). */
function viewFacts(sqlText: string) {
  const statements = splitStatements(sqlText).map(norm).filter(Boolean)
  const st = statements.length === 1 ? statements[0] : ''
  const head = st.match(/^CREATE OR REPLACE VIEW `([a-z0-9_]+)` AS SELECT (.+?) FROM `([a-z0-9_]+)` v JOIN `([a-z0-9_]+)` t ON (.+?) WHERE (.+)$/)
  if (!head) return { statements: statements.length, holds: false, columns: [] as string[], why: 'forma' }
  const [, view, list, from, join, on, where] = head
  // cada item da lista: `<alias>.\`<coluna>\`` — o nome publicado é a coluna (sem AS), e o alias diz de que lado ela vem
  const items = list.split(',').map(s => s.trim())
  const parsed = items.map(i => i.match(/^([vt])\.`([a-z0-9_]+)`$/))
  const columns = parsed.map(p => (p ? p[2] : '?'))
  const sideOf = (c: string) => parsed.find(p => p && p[2] === c)?.[1]
  const onParts = on.split(/ AND /).map(s => s.trim())
  const onHolds = onParts.length === KEY.length && KEY.every(k => onParts.includes(`t.\`${k}\` = v.\`${k}\``))
  const whereParts = where.replace(/;$/, '').split(/ AND /).map(s => s.trim())
  const whereHolds = whereParts.length === 2 && whereParts.includes("v.`deleted` = 'N'") && whereParts.includes("t.`deleted` = 'N'")
  const contract = SERVICE_AUTHORITY_IBSCBS_COLUMNS.map(c => c[0])
  const holds = statements.length === 1 && view === SERVICE_AUTHORITY_IBSCBS_VIEW &&
    from === 'tb_invoice_service_transmission_ibscbs' && join === 'tb_invoice_service_transmission' &&
    !/\bLEFT\b|\bRIGHT\b|\bCROSS\b|\(\s*SELECT\b|\bGROUP BY\b|\bDISTINCT\b|\bLIMIT\b|\bUNION\b|\bHAVING\b|\bALGORITHM\b/i.test(st) &&
    parsed.every(Boolean) && JSON.stringify(columns) === JSON.stringify(contract) &&
    sideOf('life_event') === 't' && contract.filter(c => c !== 'life_event').every(c => sideOf(c) === 'v') &&
    onHolds && whereHolds
  return { statements: statements.length, holds, columns, view, onHolds, whereHolds }
}

describe('IBS.E4.P1 — T1: a migration 008 publica a view com EXATAMENTE o contrato do núcleo', () => {
  const real = fs.readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')

  it('o contrato do pacote instalado é o que o parecer do §15.2 desenhou (oito colunas; os três valores marcados como decimal)', () => {
    expect(SERVICE_AUTHORITY_IBSCBS_VIEW).toBe('vw_invoice_service_transmission_ibscbs')
    expect(SERVICE_AUTHORITY_IBSCBS_COLUMNS.map(c => c[0])).toEqual([...KEY, 'life_event', 'total_invoice_value', 'ibs_total_value', 'cbs_value'])
    expect(SERVICE_AUTHORITY_IBSCBS_COLUMNS.filter(c => c[2] === 'decimal').map(c => c[0])).toEqual(['total_invoice_value', 'ibs_total_value', 'cbs_value'])
  })

  it('a 008 é UM comando (pelo `splitStatements` do runner): CREATE OR REPLACE da view do contrato, colunas na ordem dele, INNER JOIN pela PK, `deleted` dos dois lados, fundível', () => {
    const f = viewFacts(real)
    expect(f.statements).toBe(1)
    expect(f.view).toBe(SERVICE_AUTHORITY_IBSCBS_VIEW)
    expect(f.columns).toEqual(SERVICE_AUTHORITY_IBSCBS_COLUMNS.map(c => c[0]))
    expect(f.onHolds).toBe(true)
    expect(f.whereHolds).toBe(true)
    expect(f.holds).toBe(true)
  })

  it('a 008 não toca tabela nem outra view (só a do contrato) e não cria a linha que a cerca da 004 confunde com a view de tentativas', () => {
    const code = real.replace(/--[^\n]*/g, '')
    expect(code).not.toMatch(/\b(ALTER|DROP|INSERT|UPDATE|DELETE|GRANT|CREATE\s+TABLE)\b/i)
    expect((code.match(/CREATE OR REPLACE VIEW/g) ?? []).length).toBe(1)
    expect(real).not.toMatch(/CREATE OR REPLACE VIEW `vw_invoice_service_transmission` AS/)
  })

  it('a cerca não é enganada: cada mutação da 008 (em memória) quebra a regra', () => {
    const mutations: Record<string, string> = {
      'coluna a menos':          real.replace('       v.`total_invoice_value`, v.`ibs_total_value`, v.`cbs_value`', '       v.`total_invoice_value`, v.`ibs_total_value`'),
      'colunas fora de ordem':   real.replace('v.`total_invoice_value`, v.`ibs_total_value`', 'v.`ibs_total_value`, v.`total_invoice_value`'),
      'coluna a mais':           real.replace('v.`cbs_value`\n', 'v.`cbs_value`, v.`created_at`\n'),
      'vida da tabela de valores': real.replace('t.`life_event`', 'v.`life_event`'),
      'chave da tentativa':      real.replace('SELECT v.`tb_institution_id`', 'SELECT t.`tb_institution_id`'),
      'LEFT JOIN':               real.replace('  JOIN `tb_invoice_service_transmission` t', '  LEFT JOIN `tb_invoice_service_transmission` t'),
      'JOIN sem o terminal':     real.replace('\n   AND t.`terminal` = v.`terminal` AND t.`attempt` = v.`attempt`', '\n   AND t.`attempt` = v.`attempt`'),
      'sem o deleted da tentativa': real.replace(" AND t.`deleted` = 'N'", ''),
      'sem o deleted dos valores':  real.replace("v.`deleted` = 'N' AND ", ''),
      'outra view':              real.replace('VIEW `vw_invoice_service_transmission_ibscbs`', 'VIEW `vw_invoice_service_transmission_ibscbs2`'),
      'DISTINCT':                real.replace('AS\nSELECT v.', 'AS\nSELECT DISTINCT v.'),
      'LIMIT':                   real.replace("t.`deleted` = 'N';", "t.`deleted` = 'N' LIMIT 1000;"),
      'ALGORITHM=TEMPTABLE':     real.replace('CREATE OR REPLACE VIEW', 'CREATE OR REPLACE ALGORITHM=TEMPTABLE VIEW'),
      'dois comandos':           real + '\nCREATE OR REPLACE VIEW `vw_x` AS SELECT 1;\n',
    }
    for (const [what, source] of Object.entries(mutations)) {
      expect([what, source !== real]).toEqual([what, true])
      expect([what, viewFacts(source).holds]).toEqual([what, false])
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------
const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); node.forEachChild(c => walk(c, visit)) }
const has = (node: ts.Node, test: (n: ts.Node) => boolean) => { let found = false; walk(node, n => { if (test(n)) found = true }); return found }
const isCall = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name
const NAME = 'assertServiceAuthorityIbscbsViewReadable'

/** Onde está a conferência da view no `main` de um texto de `server.ts`. A regra inteira num lugar só (real e mutações). */
function bootFacts(source: string) {
  const sf = ts.createSourceFile('server.ts', source, ts.ScriptTarget.Latest, true)
  const main = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'main')!
  const statements = [...main.body!.statements]
  const calls: ts.CallExpression[] = []
  walk(sf, n => { if (isCall(n, NAME)) calls.push(n) })
  const directIndex = calls.length === 1
    ? statements.findIndex(s => ts.isExpressionStatement(s) && ts.isAwaitExpression(s.expression) && s.expression.expression === calls[0])
    : -1
  const args = calls.length === 1 ? calls[0].arguments.map(a => a.getText(sf)) : []
  const migrationsIndex = statements.findIndex(s => has(s, n => isCall(n, 'runMigrations')))
  const viewsIndex = statements.findIndex(s => has(s, n => isCall(n, 'assertFamilyViewsReadable')))
  const listenIndex = statements.findIndex(s => has(s, n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'listen'))
  const keyProofIndex = statements.findIndex(s => has(s, n => ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'KeyProof'))
  // o nome vem da RAIZ do pacote (o barrel) — nunca de `fiscal-api/reading`, onde a peça não está (D-IB125)
  const imported = sf.statements.some(s => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === 'fiscal-api' &&
    !!s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) &&
    s.importClause.namedBindings.elements.some(e => e.name.text === NAME && !e.propertyName))
  const holds = imported && calls.length === 1 && directIndex >= 0 && args.join(', ') === 'ctx.pool, ctx.fiscalDb' &&
    migrationsIndex >= 0 && viewsIndex >= 0 && keyProofIndex >= 0 && listenIndex >= 0 &&
    migrationsIndex < viewsIndex && viewsIndex < directIndex && directIndex < keyProofIndex && keyProofIndex < listenIndex
  return { count: calls.length, directIndex, args, migrationsIndex, viewsIndex, keyProofIndex, listenIndex, imported, holds }
}

describe('IBS.E4.P1 — T3: o boot da nfse-api recusa subir sem a view dos valores do fisco', () => {
  const real = fs.readFileSync(SERVER, 'utf8').replace(/\r\n/g, '\n')
  const CALL = '  await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'

  it('o `server.ts` chama a conferência do núcleo UMA vez, direta no `main`, com o pool e o banco fiscal, depois das migrations e da view de tentativas, antes da prova da chave e do `listen`', () => {
    const f = bootFacts(real)
    expect(f.imported).toBe(true)
    expect(f.count).toBe(1)
    expect(f.args).toEqual(['ctx.pool', 'ctx.fiscalDb'])
    expect(f.directIndex).toBeGreaterThan(f.viewsIndex)
    expect(f.viewsIndex).toBeGreaterThan(f.migrationsIndex)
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
      'sem a chamada':                  without,
      'chamada em comentário':          real.replace(CALL, '  // await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'),
      'sem await':                      real.replace(CALL, '  assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'),
      'depois do listen':               without.slice(0, listenEnd) + CALL + without.slice(listenEnd),
      'antes das migrations':           without.replace('  const applied = await runMigrations(', CALL + '  const applied = await runMigrations('),
      'depois da prova da chave':       without.replace('  keyProof.start()\n', '  keyProof.start()\n' + CALL),
      'atrás de if (false)':            real.replace(CALL, '  if (false) await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'),
      'atrás de false &&':              real.replace(CALL, '  false && await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'),
      'dentro de função nunca chamada': real.replace(CALL, '  const later = async () => assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)\n'),
      'com falha engolida':             real.replace(CALL, '  try { await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb) } catch { /* sobe assim */ }\n'),
      'com .catch':                     real.replace(CALL, '  await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb).catch(() => undefined)\n'),
      'outro pool':                     real.replace(CALL, '  await assertServiceAuthorityIbscbsViewReadable(ctx.db as any, ctx.fiscalDb)\n'),
      'banco fixo':                     real.replace(CALL, "  await assertServiceAuthorityIbscbsViewReadable(ctx.pool, 'fiscal_api')\n"),
      'duas chamadas':                  real.replace(CALL, CALL + CALL),
      'import de outro lugar':          real.replace(', assertServiceAuthorityIbscbsViewReadable,\n} from \'fiscal-api\'', ',\n} from \'fiscal-api\'\nimport { assertServiceAuthorityIbscbsViewReadable } from \'fiscal-api/reading\''),
    }
    for (const [what, source] of Object.entries(mutations)) {
      expect([what, source !== real]).toEqual([what, true])
      expect([what, bootFacts(source).holds]).toEqual([what, false])
    }
  })

  /** Driver falso: o SELECT da conferência vai para [onQuery]; o que ele devolve ou lança é a resposta do "banco". */
  const fake = (onQuery: (sql: string) => unknown) => {
    const seen: string[] = []
    return { seen, q: { query: async (sql: string) => { seen.push(sql); return onQuery(sql) } } as any }
  }
  const dbError = (code: string, errno: number) => Object.assign(new Error(`${code}: texto do banco que não pode vazar`), { code, errno })

  it('a conferência do núcleo pergunta a view publicada com TODAS as colunas do contrato, sem linha (`WHERE 1 = 0`), e passa quando o banco responde', async () => {
    const { seen, q } = fake(() => [[], []])
    await expect(assertServiceAuthorityIbscbsViewReadable(q, 'fiscal_api')).resolves.toBeUndefined()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain('`fiscal_api`.vw_invoice_service_transmission_ibscbs')
    expect(seen[0]).toMatch(/WHERE 1 = 0$/)
    for (const [column] of SERVICE_AUTHORITY_IBSCBS_COLUMNS) expect([column, seen[0].includes(`.${column}`)]).toEqual([column, true])
  })

  it.each([
    ['sem a view (a 008 não foi aplicada)', 'ER_NO_SUCH_TABLE', 1146],
    ['sem uma coluna do contrato', 'ER_BAD_FIELD_ERROR', 1054],
    ['sem GRANT', 'ER_TABLEACCESS_DENIED_ERROR', 1142],
  ])('%s: a conferência FALHA ALTO (o boot não sobe), com o código do erro e sem o texto do banco', async (_what, code, errno) => {
    const { q } = fake(() => { throw dbError(code, errno) })
    const err = await assertServiceAuthorityIbscbsViewReadable(q, 'fiscal_api').then(() => null, e => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect(err!.message).toContain('vw_invoice_service_transmission_ibscbs')
    expect(err!.message).toContain(code)
    expect(err!.message).not.toContain('texto do banco')
  })
})
