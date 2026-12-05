/**
 * D-F40 (Valdo 2026-10-04, = Q-F49 (a)) — o custo das leituras que CRESCEM COM O HISTÓRICO é critério de aceite.
 * SOMENTE LEITURA. Chama as funções REAIS (o SQL é capturado interceptando `query` — nada é duplicado aqui) e roda
 * `EXPLAIN` + mede o tempo (mediana de N execuções) de:
 *   - a página de pendentes do lote (`listPendingServiceInvoices`: COUNT + página);
 *   - as candidatas do rodízio (`listRefreshCandidates`);
 *   - os valores de IBS/CBS do fisco de uma nota (`readServiceAuthorityIbscbs` do núcleo, pela view da migration 008 — IBS.E4.P1).
 *
 * Regra (molde da cerca M5 da Pesquisa Avançada — setes-api/scripts/explain-pesquisa-avancada.ts): subconsulta
 * DEPENDENTE (roda uma vez por linha) tem de chegar à tabela POR CHAVE — `DEPENDENT SUBQUERY` com `type` ALL/index =
 * varredura por linha = FALHA. Subconsulta MATERIALIZADA (o otimizador troca EXISTS por IN) que varre (ALL/index) lê a
 * tabela de TODAS as institutions a cada requisição = FALHA (gate adversarial R4: o NOT EXISTS dos pendentes varria o
 * histórico do banco inteiro até ganhar a institution como constante). A tabela que DIRIGE a consulta pode varrer no
 * dev (pouco dado) — AVISO. O teto do
 * critério (p95 < 300 ms com 200 mil notas) é medido no teste de carga da F3 / diagnóstico da S2 (D-F23/D-F24); aqui o
 * tempo é só registrado (dev pequeno não prova escala).
 *
 *   npx tsx --require tsconfig-paths/register scripts/explain-leituras.ts [institutionId=1] [schema=setes_setes]
 * Sai com código 1 se houver FALHA. EXPLAIN de VIEW exige `SHOW VIEW` — o usuário do SERVIÇO não tem (só SELECT, D-F31) e
 * não ganha por causa de diagnóstico: rode com um usuário de diagnóstico em EXPLAIN_DB_USER / EXPLAIN_DB_PASSWORD.
 */
import 'dotenv/config'
import {
  createFiscalPool, dbConfigFromEnv, countLiveTransmissions, WEB_TERMINAL, invoiceRef, readServiceAuthorityIbscbs, SERVICE_AUTHORITY_IBSCBS_VIEW,
} from 'fiscal-api'
import { listPendingServiceInvoices } from '../src/facts/service-facts'
import { listRefreshCandidates, DEFAULT_CANCEL_DAYS, REFRESH_AUTHORIZED_MARGIN_DAYS } from '../src/nfse/repository'
import { temposPorChamada, avaliarTeto, opcoesLeituras } from './carga/leituras-teto'

type Plan = { id: number; select_type: string; table: string; type: string; key: string | null; rows: number; Extra: string | null }
/** Rótulo da leitura dos valores de IBS/CBS do fisco (IBS.E4.P1) — a única com a regra do `DERIVED`. */
const IBSCBS_LABEL = 'valores do fisco'

async function main(): Promise<void> {
  const { inst: INST, schema: SCHEMA, runs: RUNS, tetoMs } = opcoesLeituras(process.argv.slice(2))
  /** O escopo das leituras em lote (o estabelecimento + o terminal da web) — a borda do diagnóstico (NE-1a parte 2). */
  const SCOPE = { institutionId: INST, terminal: WEB_TERMINAL }
  const base = dbConfigFromEnv()
  const cfg = process.env.EXPLAIN_DB_USER
    ? { ...base, user: process.env.EXPLAIN_DB_USER, password: process.env.EXPLAIN_DB_PASSWORD ?? '' }
    : base
  const pool = createFiscalPool(cfg)
  const failures: string[] = []
  const warnings: string[] = []
  try {
    const captured: { label: string; sql: string; params: unknown[] }[] = []
    const capture = (label: string) => ({
      query: async (sql: string, params: unknown[] = []) => {
        // DEPLOY.E1.P5 (gate adversarial, M1): só entra na lista a SQL que RESPONDEU. Com o núcleo 5.0.0 o emitter pergunta também a view
        // da NF-e; num banco sem essa família o 1146 é tolerado lá dentro (0 legítimo — D-NE76), e a repetição abaixo não pode reexecutá-la
        const result = await pool.query(sql, params)
        captured.push({ label: `${label}${captured.filter(c => c.label.startsWith(label)).length ? ' (2)' : ''}`, sql, params })
        return result
      },
    }) as any

    await listPendingServiceInvoices(capture('pendentes'), SCHEMA, SCOPE, cfg.database, { page: 1, pageSize: 25 }, ['service-orders', 'orders'])
    await listRefreshCandidates(capture('rodízio'), SCHEMA, SCOPE, 5, 10, 8, { authorizedMaxDays: DEFAULT_CANCEL_DAYS + REFRESH_AUTHORIZED_MARGIN_DAYS, interfaces: ['service-orders'], liveOnlyInterfaces: ['orders', 'order-returns'] })   // D-F46/D-F47: o SQL mais largo
    // NE-1a parte 2 (D-NE9): as vivas do EMITTER do núcleo (guarda do DELETE do A1 e da habilitação) — pela view publicada de cada família
    await countLiveTransmissions(capture('vivas do emissor'), INST, { branches: 'all' })
    // IBS.E4.P1 (§15.4 do processo IBS/CBS): a leitura dos valores de IBS/CBS do fisco pelo leitor do núcleo, sobre a view da migration 008.
    // O alvo é a última nota com valores no estabelecimento — consulta de ESCOLHA, fora da medida; sem linha, a nota 1 (o plano por chave é
    // o mesmo). Regra a mais SÓ para esta leitura: `DERIVED` no plano = a view não fundiu = FALHA (abaixo). Banco sem a 008 (ex.: a T2 da
    // carga sem a API de pé) = FALHA própria, e as outras medidas seguem (gate adversarial da IBS.E4.P1, LOW-2).
    try {
      const [alvos] = await pool.query(
        `SELECT tb_invoice_id AS invoiceId, terminal, life_event AS lifeEvent FROM \`${cfg.database}\`.${SERVICE_AUTHORITY_IBSCBS_VIEW}
          WHERE tb_institution_id = ? ORDER BY tb_invoice_id DESC LIMIT 1`, [INST])
      const achado = (alvos as any[])[0]
      if (!achado) warnings.push(`${IBSCBS_LABEL}: o estabelecimento ${INST} não tem valores gravados — plano e tempo sobre a nota 1, sem linha (não representa volume)`)
      const alvo = achado ?? { invoiceId: 1, terminal: WEB_TERMINAL, lifeEvent: 1 }
      await readServiceAuthorityIbscbs(capture(IBSCBS_LABEL), cfg.database,
        invoiceRef(INST, Number(alvo.invoiceId), Number(alvo.terminal)), Number(alvo.lifeEvent))
    } catch (err: any) {
      if (err?.code !== 'ER_NO_SUCH_TABLE') throw err
      failures.push(`${IBSCBS_LABEL}: a view ${SERVICE_AUTHORITY_IBSCBS_VIEW} não existe em ${cfg.database} — a migration 008 da nfse-api não foi aplicada`)
    }

    // as SQLs da mesma chamada rodam na MESMA iteração (D-F40: o teto é por chamada — COUNT + página somados)
    const iteracoes: Record<string, number>[] = []
    for (let i = 0; i < RUNS; i++) {
      const it: Record<string, number> = {}
      for (const c of captured) {
        const t0 = process.hrtime.bigint()
        await pool.query(c.sql, c.params)
        it[c.label] = Number(process.hrtime.bigint() - t0) / 1e6
      }
      iteracoes.push(it)
    }
    for (const c of captured) {
      const [plan] = await pool.query(`EXPLAIN ${c.sql}`, c.params) as unknown as [Plan[]]
      const times = iteracoes.map(it => it[c.label]).sort((a, b) => a - b)
      console.log(`\n== ${c.label} — mediana ${times[Math.floor(RUNS / 2)].toFixed(1)} ms (máx ${times[RUNS - 1].toFixed(1)} ms)`)
      for (const p of plan) {
        console.log(`   ${String(p.id).padEnd(3)} ${String(p.select_type).padEnd(20)} ${String(p.table).padEnd(28)} ${String(p.type).padEnd(8)} ${String(p.key ?? '-').padEnd(42)} rows=${p.rows} ${p.Extra ?? ''}`)
        const scan = p.type === 'ALL' || p.type === 'index'
        if (c.label.startsWith(IBSCBS_LABEL) && (/DERIVED/.test(String(p.select_type)) || /^<derived/.test(String(p.table)))) {
          failures.push(`${c.label}: ${p.select_type} em ${p.table} (a view ${SERVICE_AUTHORITY_IBSCBS_VIEW} não fundiu — PADROES §11 regra 3)`)
        }
        if (scan && /DEPENDENT/.test(String(p.select_type))) failures.push(`${c.label}: ${p.select_type} em ${p.table} por ${p.type} (varredura POR LINHA)`)
        else if (scan && /MATERIALIZED/.test(String(p.select_type))) failures.push(`${c.label}: ${p.select_type} em ${p.table} por ${p.type} (materialização sem o filtro da institution)`)
        else if (scan) warnings.push(`${c.label}: ${p.table} por ${p.type} (rows=${p.rows}) — conferir com volume na F3`)
      }
    }
    console.log(`\n== POR CHAMADA (${RUNS} execuções${tetoMs !== null ? `, teto p95 < ${tetoMs} ms` : ''})`)
    for (const v of avaliarTeto(temposPorChamada(iteracoes), tetoMs)) {
      console.log(`   ${v.chamada.padEnd(20)} mediana ${v.mediana.toFixed(1)} ms · p95 ${v.p95.toFixed(1)} ms${v.comTeto ? '' : ' (só registrada)'}${v.falha ? ' — ACIMA DO TETO' : ''}`)
      if (v.falha) failures.push(`${v.chamada}: p95 ${v.p95.toFixed(1)} ms ≥ teto ${tetoMs} ms (D-F40)`)
    }
  } finally {
    await pool.end()
  }
  if (warnings.length) console.log(`\nAVISOS (${warnings.length}):\n - ${warnings.join('\n - ')}`)
  if (failures.length) {
    console.log(`\nFALHAS (${failures.length}):\n - ${failures.join('\n - ')}`)
    process.exit(1)
  }
  console.log('\nOK — nenhuma subconsulta dependente varrendo por linha nem materialização varrendo o banco inteiro.')
}

if (require.main === module) main().catch(err => { console.error('[explain-leituras] FALHA:', err?.message ?? err); process.exit(1) })
