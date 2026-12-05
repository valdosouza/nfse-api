/// <reference types="jest" />
// nfse-api:IBS.E4.P1 — T2: num banco DESCARTÁVEL `fiscal_api_ib4view_<pid>` (criado pelo runner de migrations do núcleo — núcleo + nfse-api
// 001…008 — e APAGADO no afterAll), o LEITOR do núcleo (`readServiceAuthorityIbscbs` + o seletor `serviceAuthorityIbscbsOf`) lê pela VIEW REAL
// da migration 008 os valores de IBS/CBS que o escritor REAL da nfse-api (`fillAuthorityIbscbs`) gravou. Nunca escreve no `fiscal_api` nem nos
// `setes_*` (a trava da nota é falsa, como no `adv-ib3-db.test.ts`). Só roda com NFSE_IBS_E4_DB=1 (usa as credenciais do setes-api —
// SETES_API_DIR —, que criam o banco com o nome autorizado). Quem roda é o Valdo (ficha do passo, §7).
import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'
import {
  createFiscalPool, runMigrations, splitStatements, withInvoiceTx, invoiceRef, FiscalDbConfig, readFamilyTransmissions, currentOf,
  SERVICE_VOICE_READING, SERVICE_AUTHORITY_IBSCBS_VIEW, SERVICE_AUTHORITY_IBSCBS_COLUMNS, readServiceAuthorityIbscbs, serviceAuthorityIbscbsOf,
  serviceAuthorityIbscbsQuery, assertServiceAuthorityIbscbsViewReadable,
} from 'fiscal-api'
import { MIGRATION_SETS, NFSE_MIGRATIONS_DIR } from '../migrations'
import { fillAuthorityIbscbs } from '../nfse/repository'
/** D-F228: o `mysql2` do POOL DO NÚCLEO (o do pacote instalado), para apagar o banco no fim fora do pool. */
const CORE_MYSQL2 = require.resolve('mysql2/promise', { paths: [path.dirname(require.resolve('fiscal-api/package.json'))] })

const LIVE = process.env.NFSE_IBS_E4_DB === '1'
const d = LIVE ? describe : describe.skip

const DB = `fiscal_api_ib4view_${process.pid}`
const INST = 1
const LOCKED = { alive: true, lifeEvent: 1, lastEvent: 1, lastKind: 'E' }
const MIGRATION_008 = 'nfse-api/008_transmission_ibscbs_view'

function cfg(): FiscalDbConfig {
  const dir = process.env.SETES_API_DIR ?? path.join(__dirname, '..', '..', '..', 'setes-api')   // __tests__ → src → nfse-api → raiz do workspace
  const env = dotenv.parse(fs.readFileSync(path.join(dir, '.env')))
  return { host: env.DB_HOST, port: Number(env.DB_PORT ?? 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: DB, connectionLimit: 10 }
}

d('IBS.E4.P1 — T2: o leitor do núcleo lê pela view real da 008 os valores que a nfse-api gravou', () => {
  let pool: ReturnType<typeof createFiscalPool>
  const tx = <T>(invoiceId: number, fn: (itx: any) => Promise<T>) =>
    withInvoiceTx(pool, { schemaName: 'setes_setes', institutionId: INST }, invoiceRef(INST, invoiceId, 0), { label: 'ibs-e4-p1', lock: async () => LOCKED as any }, fn)
  /** Chave de 50 dígitos ÚNICA por nota e tentativa (o banco tem UNIQUE na chave por estabelecimento). */
  const keyOf = (invoiceId: number, attempt: number) => `${invoiceId}${String(attempt).padStart(2, '0')}`.padStart(50, '8')

  async function seedLife(invoiceId: number, life: number): Promise<void> {
    await pool.query(
      `INSERT INTO tb_invoice_service_dps (tb_institution_id, tb_invoice_id, terminal, life_event, serie, dps_number, dps_id, deleted)
       VALUES (?, ?, 0, ?, '1', ?, ?, 'N')`, [INST, invoiceId, life, invoiceId * 10 + life, `DPS${String(invoiceId * 10 + life).padStart(42, '0')}`])
  }
  async function seedAttempt(invoiceId: number, attempt: number, life: number, withKey: boolean): Promise<void> {
    await pool.query(
      `INSERT INTO tb_invoice_service_transmission (tb_institution_id, tb_invoice_id, terminal, attempt, life_event, environment, access_key, created_at, updated_at, deleted)
       VALUES (?, ?, 0, ?, ?, 'H', ?, NOW(), NOW(), 'N')`, [INST, invoiceId, attempt, life, withKey ? keyOf(invoiceId, attempt) : null])
  }
  /** Grava pelo escritor REAL (sob a trava da nota) — o caminho da voz A. */
  const write = (invoiceId: number, attempt: number, v: { totalInvoiceValue: string; ibsTotalValue: string; cbsValue: string }) =>
    tx(invoiceId, itx => fillAuthorityIbscbs(itx, attempt, keyOf(invoiceId, attempt), v))
  const read = (invoiceId: number, life: number) => readServiceAuthorityIbscbs(pool, DB, invoiceRef(INST, invoiceId, 0), life)
  /** A vigente pelo leitor do núcleo sobre a view de TENTATIVAS real (004) — a mesma regra que o consumidor usará. */
  const current = async (invoiceId: number, life: number) =>
    currentOf(await readFamilyTransmissions(pool, SERVICE_VOICE_READING, DB, invoiceRef(INST, invoiceId, 0), life))

  const BIG = { totalInvoiceValue: '999999999999999.99', ibsTotalValue: '0.01', cbsValue: '123456789012345.67' }
  const SMALL = { totalInvoiceValue: '10.00', ibsTotalValue: '0.01', cbsValue: '0.09' }       // a nota 8014 de H (VTN-010)

  beforeAll(async () => {
    const c = cfg()
    expect(c.database).toMatch(/^fiscal_api_ib4view_\d+$/)
    const applied = await runMigrations(c, MIGRATION_SETS)
    expect(applied).toContain(MIGRATION_008)
    pool = createFiscalPool(c)
  }, 120_000)

  afterAll(async () => {
    try { await pool?.end() } catch { /* */ }
    // o banco descartável SEMPRE sai (inclusive em falha)
    const mysql = require(CORE_MYSQL2)
    const c = cfg()
    const conn = await mysql.createConnection({ host: c.host, port: c.port, user: c.user, password: c.password })
    try { await conn.query(`DROP DATABASE IF EXISTS \`${DB}\``) } finally { await conn.end() }
  }, 60_000)

  it('(a) a 008 aplicada pelo runner cria uma VIEW (não tabela) com as colunas do contrato do núcleo, na ordem dele', async () => {
    const [v] = await pool.query(`SELECT table_name AS t FROM information_schema.views WHERE table_schema = ? AND table_name = ?`, [DB, SERVICE_AUTHORITY_IBSCBS_VIEW])
    expect((v as any[]).map(r => r.t)).toEqual([SERVICE_AUTHORITY_IBSCBS_VIEW])
    const [cols] = await pool.query(
      `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`, [DB, SERVICE_AUTHORITY_IBSCBS_VIEW])
    expect((cols as any[]).map(r => r.c)).toEqual(SERVICE_AUTHORITY_IBSCBS_COLUMNS.map(c => c[0]))
    await expect(assertServiceAuthorityIbscbsViewReadable(pool, DB)).resolves.toBeUndefined()      // a conferência do boot passa
  })

  it('(b) gravado pelo escritor da nfse-api, lido pelo leitor do núcleo: texto exato (15 inteiros sem perda), a vida pedida, a chave inteira; a vigente tem os valores dela', async () => {
    await seedLife(9101, 1); await seedLife(9101, 2)
    await seedAttempt(9101, 1, 1, true); await seedAttempt(9101, 2, 1, false); await seedAttempt(9101, 3, 2, true)
    expect(await write(9101, 1, BIG)).toEqual({ result: 'inserted' })
    expect(await write(9101, 3, SMALL)).toEqual({ result: 'inserted' })
    const life1 = await read(9101, 1)
    expect(life1).toEqual([{ institutionId: INST, invoiceId: 9101, terminal: 0, attempt: 1, lifeEvent: 1, ...BIG }])
    expect(await read(9101, 2)).toEqual([{ institutionId: INST, invoiceId: 9101, terminal: 0, attempt: 3, lifeEvent: 2, ...SMALL }])
    const cur = await current(9101, 1)
    expect(cur?.attempt).toBe(1)                                                                      // a tentativa que obteve a NFS-e
    expect(serviceAuthorityIbscbsOf(cur, life1)).toEqual(life1[0])
    expect(await read(9102, 1)).toEqual([])                                                           // outra nota: nada
  })

  it('(c) várias tentativas com valores na mesma vida vêm em ORDEM DE TENTATIVA (não de gravação), e o seletor devolve a da vigente', async () => {
    await seedLife(9103, 1)
    await seedAttempt(9103, 1, 1, true); await seedAttempt(9103, 2, 1, true)
    expect(await write(9103, 2, SMALL)).toEqual({ result: 'inserted' })
    expect(await write(9103, 1, BIG)).toEqual({ result: 'inserted' })
    const rows = await read(9103, 1)
    expect(rows.map(r => r.attempt)).toEqual([1, 2])
    const cur = await current(9103, 1)
    expect(cur?.attempt).toBe(2)                                                                      // `currentOf`: a registrada mais nova
    expect(serviceAuthorityIbscbsOf(cur, rows)).toEqual({ institutionId: INST, invoiceId: 9103, terminal: 0, attempt: 2, lifeEvent: 1, ...SMALL })
  })

  it('(d) AUSÊNCIA: nota vigente sem valores gravados → lista vazia no leitor e null no seletor (nunca zero)', async () => {
    await seedLife(9104, 1)
    await seedAttempt(9104, 1, 1, true)
    const rows = await read(9104, 1)
    expect(rows).toEqual([])
    expect(serviceAuthorityIbscbsOf(await current(9104, 1), rows)).toBeNull()
  })

  it("(e) `deleted = 'S'` nos valores OU na tentativa esconde a linha (a view filtra os dois lados)", async () => {
    await seedLife(9105, 1)
    await seedAttempt(9105, 1, 1, true)
    expect(await write(9105, 1, SMALL)).toEqual({ result: 'inserted' })
    expect(await read(9105, 1)).toHaveLength(1)
    await pool.query(`UPDATE tb_invoice_service_transmission_ibscbs SET deleted = 'S' WHERE tb_institution_id = ? AND tb_invoice_id = 9105`, [INST])
    expect(await read(9105, 1)).toEqual([])
    await pool.query(`UPDATE tb_invoice_service_transmission_ibscbs SET deleted = 'N' WHERE tb_institution_id = ? AND tb_invoice_id = 9105`, [INST])
    await pool.query(`UPDATE tb_invoice_service_transmission SET deleted = 'S' WHERE tb_institution_id = ? AND tb_invoice_id = 9105`, [INST])
    expect(await read(9105, 1)).toEqual([])
    await pool.query(`UPDATE tb_invoice_service_transmission SET deleted = 'N' WHERE tb_institution_id = ? AND tb_invoice_id = 9105`, [INST])
    expect(await read(9105, 1)).toHaveLength(1)
  })

  it('(f) a view FUNDE na consulta do leitor: EXPLAIN sem tabela derivada, as duas tabelas-base por índice (nunca varredura)', async () => {
    const q = serviceAuthorityIbscbsQuery(DB, invoiceRef(INST, 9101, 0), 1)
    const [plan] = await pool.query(`EXPLAIN ${q.sql}`, q.params)
    const rows = plan as any[]
    expect(rows.filter(p => /DERIVED/.test(String(p.select_type)) || /^<derived/.test(String(p.table)))).toEqual([])
    expect(rows.map(p => p.table).sort()).toEqual(['t', 'v'])
    // o otimizador escolhe o índice (a PRIMARY ou o `idx_invoice_service_transmission_life` da tentativa): a prova é "por chave", não qual
    for (const p of rows) {
      expect([p.table, ['const', 'eq_ref', 'ref'].includes(String(p.type))]).toEqual([p.table, true])
      expect([p.table, p.key != null]).toEqual([p.table, true])
    }
  })

  it('(g) sem a view o boot FALHA ALTO; a 008 re-executada (runner com a linha apagada do _migrations, e os comandos crus duas vezes) volta a view sem erro', async () => {
    await pool.query(`DROP VIEW ${SERVICE_AUTHORITY_IBSCBS_VIEW}`)
    await expect(assertServiceAuthorityIbscbsViewReadable(pool, DB)).rejects.toThrow(/vw_invoice_service_transmission_ibscbs.*ER_NO_SUCH_TABLE|ER_NO_SUCH_TABLE[\s\S]*vw_invoice_service_transmission_ibscbs/)
    await pool.query(`DELETE FROM _migrations WHERE project = 'nfse-api' AND version = '008'`)
    expect(await runMigrations(cfg(), MIGRATION_SETS)).toEqual([MIGRATION_008])
    const sql = fs.readFileSync(path.join(NFSE_MIGRATIONS_DIR, '008_transmission_ibscbs_view.sql'), 'utf8')
    for (let i = 0; i < 2; i++) for (const st of splitStatements(sql)) await pool.query(st)
    await expect(assertServiceAuthorityIbscbsViewReadable(pool, DB)).resolves.toBeUndefined()
    expect(await read(9101, 1)).toEqual([{ institutionId: INST, invoiceId: 9101, terminal: 0, attempt: 1, lifeEvent: 1, ...BIG }])
  })
})

describe('IBS.E4.P1 — T2 fora do banco', () => {
  it('a prova viva só roda com NFSE_IBS_E4_DB=1 e o banco descartável tem o nome autorizado (nunca o fiscal_api nem um setes_*)', () => {
    expect(DB).toMatch(/^fiscal_api_ib4view_\d+$/)
    expect(typeof LIVE).toBe('boolean')
  })
})
