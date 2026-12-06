/// <reference types="jest" />
// DEPLOY.E2.P2.T3 (D-F271 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md` no Vault, mudança 7) — AO VIVO:
// o backup do `fiscal_api`, restaurado num MariaDB NOVO, abre cada A1 com a chave-mestra do servidor.
// ⚠️ Só roda com NFSE_ADV_LIVE=1. O 3306 do dev é o MariaDB que emite a produção da Setes: aqui ele é SÓ LIDO, com o usuário do serviço
// (`DB_USER` do `.env` = `fiscal_api`): trava das suítes ao vivo, CHECKSUM das tabelas-base, `verifyStoredKeys`, `openEveryStoredA1` e um
// `mysqldump --single-transaction` (a forma lógica do backup). A restauração vai para uma 2ª instância do XAMPP (porta livre de 3310 a 3329,
// pasta de dados temporária, `--no-defaults` — sem ele o servidor lê o `my.ini` que aponta para os dados da 3306). Nenhuma escrita sai antes
// da sonda `SELECT @@port, @@datadir` provar que a conexão é a da instância nova. No fim a instância é parada e a pasta apagada, mesmo com falha.
// Gate adversarial (M2): o `dump.cnf` (senha do 3306) sai logo depois do `mysqldump` e o dump logo depois da restauração (e de novo no
// `afterAll`); o `shutdown` só vai à porta que a sonda provou ser NOSSA; o `mysqld` que esta suíte subiu é sempre encerrado (mesmo sem
// escutar), e a pasta só é apagada com ele morto.
//
// Uso (PowerShell): $env:NFSE_ADV_LIVE='1'; npx jest deploy-e2-p2-backup.live --runInBand; Remove-Item Env:NFSE_ADV_LIVE
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { randomBytes } from 'crypto'
import dotenv from 'dotenv'
import mysql from 'mysql2/promise'
import { MasterKeyRing, createFiscalPool, dbConfigFromEnv, verifyStoredKeys } from 'fiscal-api'
import type { Pool, StoredKeyCheck } from 'fiscal-api'
import { binDir, portaResponde } from '../../scripts/carga/mariadb-descartavel'
import { openEveryStoredA1, runBackupCheck, type StoredA1Check } from '../backup-check'

const LIVE = process.env.NFSE_ADV_LIVE === '1'
const d = LIVE ? describe : describe.skip
jest.setTimeout(300_000)

const ROOT = path.resolve(__dirname, '..', '..')
const LOCK = 'nfse_api_live_harness'
const LOCK_WAIT_S = 120                                   // cabe no prazo de 300 s do hook (gate adversarial L9)
const PORTS = Array.from({ length: 20 }, (_, i) => 3310 + i)
const bin = (n: string) => path.join(binDir(), `${n}.exe`)
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const samePath = (a: string, b: string) => path.resolve(a).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(b).replace(/[\\/]+$/, '').toLowerCase()

/** Roda um binário do MariaDB: entrada por texto ou arquivo (nunca senha na linha de comando), saída opcional num arquivo. */
function run(exe: string, args: string[], io: { input?: string; inputFile?: string; outputFile?: string } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const out = io.outputFile ? fs.openSync(io.outputFile, 'w') : 'ignore'
    const closeOut = () => { if (typeof out === 'number') fs.closeSync(out) }
    const child = spawn(exe, args, { stdio: ['pipe', out, 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr!.on('data', chunk => { stderr += String(chunk) })
    child.on('error', e => { closeOut(); reject(e) })
    child.on('close', code => {
      closeOut()
      if (code === 0) resolve()
      else reject(new Error(`${path.basename(exe)} saiu com ${code}: ${stderr.trim().slice(0, 2000)}`))
    })
    if (io.inputFile) fs.createReadStream(io.inputFile).pipe(child.stdin!)
    else child.stdin!.end(io.input ?? '')
  })
}

/** Valor de arquivo de opções do cliente: entre aspas, com a barra escapada. */
function cnfValue(v: string): string {
  if (v.includes('"') || /[\r\n]/.test(v)) throw new Error('valor do .env com aspas ou quebra de linha: não cabe no arquivo de opções do mysqldump')
  return `"${v.replace(/\\/g, '\\\\')}"`
}

async function baseTableSums(pool: Pool, db: string): Promise<string> {
  const [rows] = await pool.query(
    `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name`, [db])
  const tables = (rows as Array<{ t: string }>).map(r => String(r.t))
  if (tables.length === 0) throw new Error(`nenhuma tabela-base em ${db} — o usuário do .env não enxerga o banco?`)
  const [sums] = await pool.query(`CHECKSUM TABLE ${tables.map(t => `\`${db}\`.\`${t.replace(/`/g, '``')}\``).join(', ')}`)
  const nulls = (sums as Array<{ Table: string; Checksum: unknown }>).filter(r => r.Checksum == null).map(r => r.Table)
  if (nulls.length) throw new Error(`CHECKSUM nulo (tabela inexistente?): ${nulls.join(', ')}`)
  return JSON.stringify(sums)
}

d('DEPLOY.E2.P2.T3 — o backup do fiscal_api restaurado numa instância limpa abre cada A1 (D-F271)', () => {
  let realPool: Pool | null = null
  let lockConn: Awaited<ReturnType<Pool['getConnection']>> | null = null
  let copyPool: Pool | null = null
  let child: ChildProcess | null = null
  let folder = ''
  let port = 0
  let ours = false                                         // a sonda provou que a porta é da instância que esta suíte subiu
  const alive = () => child !== null && child.exitCode === null && child.signalCode === null
  let db = ''
  let before = ''
  let ring: MasterKeyRing
  const real: { check?: StoredKeyCheck; opened?: StoredA1Check } = {}
  const copy: { check?: StoredKeyCheck; opened?: StoredA1Check; wrongCheck?: StoredKeyCheck; wrongOpened?: StoredA1Check; report?: { lines: string[]; exitCode: number }; probe?: { port: number; datadir: string } } = {}

  beforeAll(async () => {
    const env = { ...dotenv.parse(fs.readFileSync(path.join(ROOT, '.env'))) }
    const cfg = dbConfigFromEnv(env)
    db = cfg.database
    if (cfg.user !== 'fiscal_api') throw new Error(`D-F53: o DB_USER do .env tem de ser o usuário do serviço (fiscal_api), veio ${cfg.user || 'vazio'}`)
    ring = MasterKeyRing.fromEnv(env)
    if (ring.currentVersion === null) throw new Error('FISCAL_MASTER_KEYS ausente no .env — nada a abrir')

    // 3306, SÓ LEITURA: trava das suítes ao vivo, CHECKSUM, prova da chave e a abertura de cada A1
    realPool = createFiscalPool(cfg)
    lockConn = await realPool.getConnection()
    const [[got]] = await lockConn.query(`SELECT GET_LOCK('${LOCK}', ${LOCK_WAIT_S}) AS ok`) as any
    if (Number(got?.ok) !== 1) throw new Error(`Outra suíte ao vivo da nfse-api está rodando (trava ${LOCK}) — rode uma de cada vez`)
    before = await baseTableSums(realPool, db)
    real.check = await verifyStoredKeys({ pool: realPool, keyring: ring })
    real.opened = await openEveryStoredA1(realPool, ring)
    const [viewRows] = await realPool.query(`SELECT DISTINCT DEFINER AS d FROM information_schema.views WHERE table_schema = ?`, [db])
    const definers = (viewRows as Array<{ d: string }>).map(r => String(r.d))

    // a pasta temporária: datadir em <pasta>/data; o dump e o arquivo de opções em <pasta>
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-e2p2-'))
    const dataDir = path.join(folder, 'data')
    const cnf = path.join(folder, 'dump.cnf')
    fs.writeFileSync(cnf, ['[client]', `host=${cnfValue(cfg.host)}`, `port=${cfg.port}`, `user=${cnfValue(cfg.user)}`,
      `password=${cnfValue(cfg.password)}`, 'protocol=TCP', ''].join('\n'))
    const dump = path.join(folder, 'dump.sql')
    try {
      await run(bin('mysqldump'), [`--defaults-file=${cnf}`, '--single-transaction', '--hex-blob', '--routines', '--triggers', '--events',
        '--default-character-set=utf8mb4', '--databases', db], { outputFile: dump })
    } finally {
      fs.rmSync(cnf, { force: true })                       // a senha do 3306 não fica no disco além do dump
    }

    // MariaDB NOVO: porta livre, datadir próprio, sem ler os arquivos padrão
    for (const p of PORTS) if (!(await portaResponde(p))) { port = p; break }
    if (!port) throw new Error('nenhuma porta livre de 3310 a 3329')
    await run(bin('mysql_install_db'), [`--datadir=${dataDir}`, `--port=${port}`, '--silent'])
    const log = fs.openSync(path.join(folder, 'mysqld.log'), 'a')
    child = spawn(bin('mysqld'), ['--no-defaults', `--datadir=${dataDir}`, `--port=${port}`, '--bind-address=127.0.0.1',
      '--character-set-server=utf8', '--skip-name-resolve', '--console'], { detached: true, stdio: ['ignore', log, log], windowsHide: true })
    child.unref()
    fs.closeSync(log)
    for (let i = 0; i < 120 && !(await portaResponde(port)); i++) await sleep(500)
    if (!(await portaResponde(port))) throw new Error(`mysqld não respondeu na ${port} — ver ${path.join(folder, 'mysqld.log')}`)

    // a SONDA antes de qualquer escrita: a conexão é a da instância nova (porta e datadir dela)
    const probeConn = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root' })
    try {
      const [[row]] = await probeConn.query('SELECT @@port AS port, @@datadir AS datadir') as any
      copy.probe = { port: Number(row.port), datadir: String(row.datadir) }
    } finally {
      await probeConn.end()
    }
    if (copy.probe.port !== port || !samePath(copy.probe.datadir, dataDir)) {
      throw new Error(`a sonda não é a instância nova (porta ${copy.probe.port}, datadir ${copy.probe.datadir}) — nada foi escrito`)
    }
    ours = true

    // os donos das views e o leitor nascem antes da restauração, só com SELECT; o SQL e o dump entram pela entrada padrão
    const client = ['--no-defaults', '--protocol=TCP', '-h127.0.0.1', `--port=${port}`, '-uroot', '--default-character-set=utf8mb4']
    const password = randomBytes(18).toString('hex')
    const accounts = new Set([...definers.map(dfn => { const at = dfn.lastIndexOf('@'); return `'${dfn.slice(0, at)}'@'${dfn.slice(at + 1)}'` }), `'${cfg.user}'@'%'`])
    const usersSql = [...accounts].map(a => `CREATE USER ${a} IDENTIFIED BY '${password}';\nGRANT SELECT ON \`${db}\`.* TO ${a};`).join('\n') + '\n'
    try {
      await run(bin('mysql'), client, { input: usersSql })
      await run(bin('mysql'), client, { inputFile: dump })
    } finally {
      fs.rmSync(dump, { force: true })                      // a cópia lógica do fiscal_api não fica no disco
    }

    // a cópia é LIDA pelo usuário do serviço, com a senha nova
    copyPool = createFiscalPool({ ...cfg, host: '127.0.0.1', port, password })
    copy.check = await verifyStoredKeys({ pool: copyPool, keyring: ring })
    copy.opened = await openEveryStoredA1(copyPool, ring)
    copy.report = await runBackupCheck(copyPool, ring)
    const versions = [...new Set([ring.currentVersion, ...real.check.versions.map(v => v.version)])]
    const wrong = MasterKeyRing.of(Object.fromEntries(versions.map(v => [v, randomBytes(32)])))
    copy.wrongCheck = await verifyStoredKeys({ pool: copyPool, keyring: wrong })
    copy.wrongOpened = await openEveryStoredA1(copyPool, wrong)
  })

  afterAll(async () => {
    const problems: string[] = []
    if (folder) for (const f of ['dump.cnf', 'dump.sql']) fs.rmSync(path.join(folder, f), { force: true })   // mesmo se algo falhou antes
    try { await copyPool?.end() } catch { /* a instância cai logo abaixo */ }
    if (ours && (await portaResponde(port))) {                // só a instância que a sonda provou ser nossa
      try {
        await run(bin('mysqladmin'), ['--no-defaults', '--protocol=TCP', '-h127.0.0.1', `--port=${port}`, '-uroot', 'shutdown'])
      } catch (e) {
        problems.push(`shutdown falhou: ${(e as Error).message}`)
      }
      for (let i = 0; i < 60 && alive(); i++) await sleep(500)
    }
    if (alive()) {                                          // o mysqld desta suíte, escutando ou não: encerrado sempre
      child!.kill()
      for (let i = 0; i < 20 && alive(); i++) await sleep(500)
    }
    if (folder) {
      if (alive()) problems.push(`o mysqld desta suíte (pid ${child!.pid}) não parou — a pasta ${folder} NÃO foi apagada`)
      else {
        let removed = false
        for (let i = 0; i < 10 && !removed; i++) {
          try { fs.rmSync(folder, { recursive: true, force: true }); removed = true } catch { await sleep(1000) }
        }
        if (!removed) problems.push(`a pasta ${folder} não foi apagada (arquivo preso?)`)
      }
    }
    try { await lockConn?.query(`DO RELEASE_LOCK('${LOCK}')`) } catch { /* a conexão fecha abaixo */ }
    lockConn?.release()
    await realPool?.end()
    if (problems.length) throw new Error(problems.join(' · '))
  })

  it('a sonda leu a instância nova antes de qualquer escrita (a porta escolhida e a pasta de dados temporária)', () => {
    expect(copy.probe).toBeDefined()
    expect(copy.probe!.port).toBe(port)
    expect(port).toBeGreaterThanOrEqual(3310)
    expect(samePath(copy.probe!.datadir, path.join(folder, 'data'))).toBe(true)
  })

  it('o 3306 tem A1 vivos e todos abrem: é o esperado da cópia', () => {
    expect(real.check).toMatchObject({ ok: true })
    expect(real.opened!.total).toBeGreaterThan(0)
    expect(real.opened!.failed).toEqual([])
  })

  it('na cópia, a prova da chave é igual à do 3306, campo a campo', () => {
    expect(copy.check).toEqual(real.check)
  })

  it('na cópia, cada A1 vivo abre: o mesmo total do 3306, nenhum falha', () => {
    expect(copy.opened).toEqual({ total: real.opened!.total, opened: real.opened!.total, failed: [] })
  })

  it('o relatório do backup:conferir na cópia diz a porta nova e sai 0', () => {
    console.log(['saída do runBackupCheck na cópia (T3):', ...copy.report!.lines].join('\n  '))
    expect(copy.report!.exitCode).toBe(0)
    expect(copy.report!.lines[0]).toMatch(new RegExp(`, porta ${port}, banco ${db}$`))
  })

  it('com outra chave de 32 bytes, a cópia não abre: a prova falha e todo A1 falha com KEY_NOT_OPENED', () => {
    expect(copy.wrongCheck!.ok).toBe(false)
    expect(copy.wrongOpened!.total).toBe(real.opened!.total)
    expect(copy.wrongOpened!.opened).toBe(0)
    expect(new Set(copy.wrongOpened!.failed.map(f => f.code))).toEqual(new Set(['KEY_NOT_OPENED']))
  })

  it('o fiscal_api do 3306 não mudou durante o teste (CHECKSUM de toda tabela-base antes e depois)', async () => {
    const after = await baseTableSums(realPool!, db)
    if (after !== before) {
      throw new Error('o fiscal_api do 3306 mudou durante o teste — este teste só lê: outro escritor (a 3002 da pasta principal ou a 3003 da nfe-api) escreveu; pare-os e rode de novo')
    }
    expect(after).toBe(before)
  })
})
