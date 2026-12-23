/// <reference types="jest" />
// nfse-api:AUTH.E2.P1.T1 (D-AU40, D-AU43, D-AU44 — `Vault/projetos/auth-api/_REGISTRY/DECISIONS.md`): a nfse-api lê o veredito de acesso
// pela `auth-api/access` (o `access` saiu do núcleo no 8.0.0), com a biblioteca REAL e o núcleo 8.1.0, pela borda HTTP REAL. O erro da
// auth-api é de OUTRA classe que o `HttpError` do núcleo, com a MESMA forma; o `productAuth` do 8.x o reconhece pela forma (D-AU44), então
// os motivos de recusa seguem os de antes: 401 SESSION_REVOKED, 503 SESSION_UNAVAILABLE e, nas guardas, 403 INTERFACE_NOT_ALLOWED ×
// PRIVILEGE_REQUIRED. Só o BANCO é falso: um pool que responde por SQL às leituras que a biblioteca faz (`vw_user_link`, `vw_user_access`,
// `vw_user_reach`). Mutação registrada na ficha (§9): com o `product-jwt.js` do 6.3.0 (só `instanceof`), o 401 vira 503.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { randomBytes } from 'crypto'
import request from 'supertest'
import * as fiscal from 'fiscal-api'
import { MasterKeyRing, ProductTokenVerifier, FsFiscalStorage } from 'fiscal-api'
import { WORKSPACE } from './voice-kind-fence'
import * as tx from '../nfse/transmission'
import { createApp } from '../app'
import type { AppContext } from '../context'

jest.mock('fiscal-api', () => {
  const actual = jest.requireActual('fiscal-api')
  return {
    __esModule: true, ...actual,
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    emissionStillInErp: jest.fn(), anyEmissionStillInErp: jest.fn(),
    erp: { ...actual.erp, orderInterface: jest.fn(), assertInstitutionSchema: jest.fn() },
  }
})
jest.mock('../nfse/transmission', () => ({ __esModule: true, ...jest.requireActual('../nfse/transmission'), transmitServiceInvoice: jest.fn() }))

const AUTH_API_DIR = path.resolve(process.env.AUTH_API_DIR ?? path.join(WORKSPACE, 'auth-api'))
const VECTOR_PATH = path.join(AUTH_API_DIR, 'contract', 'token-vector.json')
if (!fs.existsSync(VECTOR_PATH)) {
  throw new Error(`AUTH.E2.P1: o vetor de contrato da auth-api não está em ${VECTOR_PATH} — clone a auth-api ao lado da nfse-api ou aponte AUTH_API_DIR`)
}
const vector = JSON.parse(fs.readFileSync(VECTOR_PATH, 'utf8')) as {
  kid: string; publicKeyPem: string; cases: Record<'final_sem_role', { token: string }>
}

/** O banco que a biblioteca lê — por SQL, como o MariaDB responderia. `null` = a leitura falha (banco fora). */
const db: { link: Array<{ profile: string; vendor: string }> | null; access: string[]; reach: string[] } = { link: [], access: [], reach: [] }
const seen: string[] = []
const pool = {
  query: jest.fn(async (sql: string) => {
    seen.push(sql)
    if (/vw_user_link/.test(sql)) {
      if (db.link === null) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      return [db.link]
    }
    if (/vw_user_access/.test(sql)) return [db.access.map(k => ({ k }))]
    if (/vw_user_reach/.test(sql)) return [db.reach.map(k => ({ k }))]
    return [[]]
  }),
  getConnection: jest.fn(),
} as any

let tmp: string
let app: ReturnType<typeof createApp>
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-auth-e2p1-'))
  fs.writeFileSync(path.join(tmp, 'auth-api.pem'), vector.publicKeyPem)
  const ctx: AppContext = {
    db: { host: 'x', port: 0, user: 'x', password: 'x', database: 'fiscal_api' },
    pool, keyring: MasterKeyRing.of({ 1: randomBytes(32) }), storage: new FsFiscalStorage(tmp), adapter: {} as any, fiscalDb: 'fiscal_api',
    verifier: ProductTokenVerifier.fromEnv({ JWT_PUBLIC_KEYS: `${vector.kid}=${path.join(tmp, 'auth-api.pem')}` } as NodeJS.ProcessEnv),
    corsOrigins: [], checkIdentity: true,
  }
  app = createApp(ctx)
})
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

beforeEach(() => {
  jest.clearAllMocks()
  seen.length = 0
  db.link = [{ profile: 'user', vendor: 'N' }]
  db.access = []
  db.reach = []
  ;(fiscal.erp.orderInterface as unknown as jest.Mock).mockResolvedValue('service-orders')
  ;(fiscal.emissionStillInErp as unknown as jest.Mock).mockResolvedValue(false)
  ;(fiscal.anyEmissionStillInErp as unknown as jest.Mock).mockResolvedValue(false)
  ;(tx.transmitServiceInvoice as jest.Mock).mockResolvedValue({ invoiceId: 10, attempt: 1, dpsId: 'D', accessKey: 'K', nfseNumber: '1', kind: 'A' })
})

const bearer = { Authorization: `Bearer ${vector.cases.final_sem_role.token}` }
const TRANSMIT = '/v1/nfse/invoices/10/transmit'

describe('AUTH.E2.P1.T1 — o veredito pela auth-api/access REAL, com o núcleo 8.x: os motivos de recusa seguem iguais', () => {
  it('a nfse-api lê a sessão viva pela biblioteca da auth-api: setes_central.vw_user_link', async () => {
    db.access = ['service-orders']
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect(r.status).toBe(201)
    expect(seen.some(s => /FROM setes_central\.vw_user_link/.test(s))).toBe(true)
  })

  it('sem a linha viva na vw_user_link → 401 SESSION_REVOKED (o erro da auth-api, reconhecido pela forma; nunca 503)', async () => {
    db.link = []
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect([r.status, r.body.code]).toEqual([401, 'SESSION_REVOKED'])
    expect(tx.transmitServiceInvoice).not.toHaveBeenCalled()
  })

  it('a leitura da sessão falha (banco fora) → 503 SESSION_UNAVAILABLE, sem a causa na resposta', async () => {
    db.link = null
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect([r.status, r.body.code]).toEqual([503, 'SESSION_UNAVAILABLE'])
    expect(JSON.stringify(r.body)).not.toMatch(/ECONNREFUSED/)
  })

  it('perfil vivo comum, interface fora do alcance (not-contracted) → 403 INTERFACE_NOT_ALLOWED', async () => {
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect([r.status, r.body.code]).toEqual([403, 'INTERFACE_NOT_ALLOWED'])
    expect(tx.transmitServiceInvoice).not.toHaveBeenCalled()
  })

  it('perfil vivo comum, no alcance e sem o verbo (no-privilege) → 403 PRIVILEGE_REQUIRED', async () => {
    db.reach = ['service-orders']
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect([r.status, r.body.code]).toEqual([403, 'PRIVILEGE_REQUIRED'])
    expect(tx.transmitServiceInvoice).not.toHaveBeenCalled()
  })

  it('com o verbo concedido na vw_user_access → transmite (201)', async () => {
    db.access = ['service-orders']
    const r = await request(app).post(TRANSMIT).set(bearer)
    expect(r.status).toBe(201)
    expect(tx.transmitServiceInvoice).toHaveBeenCalledTimes(1)
  })
})
