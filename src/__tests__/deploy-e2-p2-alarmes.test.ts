/// <reference types="jest" />
// DEPLOY.E2.P2 (D-F259…D-F263, D-F267…D-F272 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md` no
// Vault): os alarmes ao suporte. Cada grupo começa pela etiqueta entre colchetes que o `-t` da ficha usa; NENHUM outro texto de teste usa
// colchetes (o `-t` do jest é expressão regular e não diferencia maiúsculas). Nenhum e-mail real: transporte falso em todo teste.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { generateKeyPairSync, randomBytes } from 'crypto'
import request from 'supertest'
import ts from 'typescript'
import { ErrorCodes, FsFiscalStorage, HttpError, MasterKeyRing, ProductTokenVerifier, certificateAad, logger, tagAmbiguous } from 'fiscal-api'
import type { StoredKeyCheck } from 'fiscal-api'
import { KeyProof, KEY_PROOF_LOG_CODES } from '../key-proof'
import { createApp } from '../app'
import { contextFromEnv, type AppContext } from '../context'
import { preDeployConfigItems } from '../pre-deploy'
import { ALARM_TEST_SUBJECT, runAlarmTest } from '../alarm/alarm-test'
import { openEveryStoredA1, runBackupCheck, serverOf } from '../backup-check'
import forge from 'node-forge'
import { RefreshWorker, refreshWorkerDeps, type RefreshWorkerDeps } from '../worker/refresh-worker'
import type { RefreshRunReport } from '../nfse/transmission'
import { A1_EXPIRY_CHECK_FAILED, A1_EXPIRY_CHECK_INTERVAL_MS, A1_EXPIRY_RETRY_MS, A1ExpiryWatch, expiryBand } from '../alarm/a1-expiry'
import { installAmbiguousAlarm } from '../alarm/ambiguous-alarm'
import { logAmbiguousFiscal, type AmbiguousOrigin } from '../nfse/transmission'
import {
  OPS_ALERT_VARS, assertOpsAlertConfigured, createOpsAlert, missingOpsAlertVars, opsAlertReady, realOpsTransport, type MailTransport,
  type OpsAlertOutcome,
} from '../alarm/ops-alert'
import { ALARM_BUDGET_WINDOW_MS, ALARM_MAIL_BUDGET, ALARM_MAX_KEYS, ALARM_REPEAT_MS, AlarmDesk, type AlarmNotice } from '../alarm/alarm-desk'

const ROOT = path.resolve(__dirname, '..', '..')
const HOUR = 3_600_000
const MARK = 'MARCA-DO-TEXTO'

/** As seis variáveis preenchidas (valores de teste — nenhum servidor real). */
function smtpEnv(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    SMTP_HOST: 'smtp.teste.invalid', SMTP_PORT: '587', SMTP_USER: 'usuario-teste', SMTP_PASSWORD: 'SENHA-DE-TESTE-NAO-PODE-VAZAR',
    SMTP_FROM: 'alarme@teste.invalid', OPS_ALERT_EMAIL: 'suporte@teste.invalid', ...over,
  }
}

/** Transporte falso: grava o que mandaria; `fail` faz o envio lançar com um código. */
function fakeTransport(opts: { fail?: string } = {}) {
  const sent: Array<{ from: string; to: string; subject: string; text: string }> = []
  const transport: MailTransport = {
    sendMail: async mail => {
      if (opts.fail) throw Object.assign(new Error(`falha com ${MARK}`), { code: opts.fail })
      sent.push(mail)
      return { messageId: 'x' }
    },
  }
  return { sent, transport }
}

/** Todo argumento de toda chamada do espião, em texto (para procurar a marca do texto do e-mail). */
const logged = (spy: jest.SpyInstance): string => JSON.stringify(spy.mock.calls)

let warn: jest.SpyInstance
let info: jest.SpyInstance
let error: jest.SpyInstance
beforeEach(() => {
  warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as any)
  info = jest.spyOn(logger, 'info').mockImplementation(() => undefined as any)
  error = jest.spyOn(logger, 'error').mockImplementation(() => undefined as any)
})
afterEach(() => jest.restoreAllMocks())

describe('[canal] alerta ao suporte pelo SMTP da Setes (D-F259, D-F269)', () => {
  it('o nodemailer está em dependencies, exato 10.6.3, sem @types (D-F269 — o Dockerfile instala com --omit=dev)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    expect(pkg.dependencies.nodemailer).toBe('10.6.3')
    expect(pkg.devDependencies?.nodemailer).toBeUndefined()
    expect(pkg.dependencies['@types/nodemailer']).toBeUndefined()
    expect(pkg.devDependencies?.['@types/nodemailer']).toBeUndefined()
  })

  it('em produção, faltar variável recusa e diz os NOMES que faltam, nunca um valor', () => {
    const env = { NODE_ENV: 'production', SMTP_HOST: 'smtp.segredo.invalid', SMTP_PASSWORD: 'SENHA-DE-TESTE-NAO-PODE-VAZAR' }
    let message = ''
    try { assertOpsAlertConfigured(env) } catch (e) { message = (e as Error).message }
    expect(message).toMatch(/em produção faltam as variáveis SMTP_PORT, SMTP_USER, SMTP_FROM, OPS_ALERT_EMAIL$/)
    expect(message).not.toMatch(/segredo|SENHA-DE-TESTE/)
    expect(missingOpsAlertVars(env)).toEqual(['SMTP_PORT', 'SMTP_USER', 'SMTP_FROM', 'OPS_ALERT_EMAIL'])
    expect(OPS_ALERT_VARS).toHaveLength(6)
  })

  it('NODE_ENV=" Production " é produção (a regra única da isProductionEnv) e variável só com espaços conta como ausente', () => {
    expect(() => assertOpsAlertConfigured({ NODE_ENV: ' Production ' })).toThrow(/em produção faltam/)
    expect(() => assertOpsAlertConfigured(smtpEnv({ NODE_ENV: 'production', SMTP_FROM: '   ' }))).toThrow(/faltam as variáveis SMTP_FROM$/)
  })

  it('em produção, porta fora de 1 a 65535 recusa; com as seis certas, configurado', () => {
    for (const port of ['0', '65536', '25.5', 'abc']) {
      expect(() => assertOpsAlertConfigured(smtpEnv({ NODE_ENV: 'production', SMTP_PORT: port }))).toThrow(/SMTP_PORT fora de 1 a 65535/)
    }
    expect(assertOpsAlertConfigured(smtpEnv({ NODE_ENV: 'production' }))).toBe('configurado (produção)')
  })

  it('fora de produção: sem nada = só no log; incompleto = aviso com os nomes; completo = configurado', () => {
    expect(assertOpsAlertConfigured({ NODE_ENV: 'development' })).toBe('não configurado (fora de produção: o alarme vai só ao log)')
    expect(assertOpsAlertConfigured(smtpEnv({ OPS_ALERT_EMAIL: undefined }))).toBe('incompleto (só no log)')
    expect(warn.mock.calls[0][0]).toMatch(/faltam OPS_ALERT_EMAIL/)
    expect(logged(warn)).not.toMatch(/SENHA-DE-TESTE|smtp\.teste/)
    expect(assertOpsAlertConfigured(smtpEnv())).toBe('configurado')
  })

  it('sem SMTP o envio é `log`: o transporte nem é criado e o log não leva o texto', async () => {
    const factory = jest.fn()
    const send = createOpsAlert({ NODE_ENV: 'development' }, factory)
    expect(await send('assunto', `texto com ${MARK}`)).toBe<OpsAlertOutcome>('log')
    expect(factory).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('Alerta ao suporte só no log (sem SMTP)', { subject: 'assunto' })
    expect(logged(warn)).not.toContain(MARK)
  })

  it('envio que dá certo é `sent`, com remetente e destino das variáveis (sem espaços)', async () => {
    const { sent, transport } = fakeTransport()
    const send = createOpsAlert(smtpEnv({ SMTP_FROM: ' alarme@teste.invalid ', OPS_ALERT_EMAIL: ' suporte@teste.invalid ' }), () => transport)
    expect(await send('assunto', 'texto')).toBe<OpsAlertOutcome>('sent')
    expect(sent).toEqual([{ from: 'alarme@teste.invalid', to: 'suporte@teste.invalid', subject: 'assunto', text: 'texto' }])
  })

  it('envio que lança é `failed`, sem lançar; o log leva o código e o assunto, nunca o texto nem a mensagem do erro', async () => {
    const send = createOpsAlert(smtpEnv(), () => fakeTransport({ fail: 'ECONNREFUSED' }).transport)
    await expect(send('assunto', `texto com ${MARK}`)).resolves.toBe<OpsAlertOutcome>('failed')
    expect(warn).toHaveBeenCalledWith('Alerta ao suporte não enviado', { code: 'ECONNREFUSED', subject: 'assunto' })
    expect(logged(warn)).not.toContain(MARK)
    const throwingFactory = createOpsAlert(smtpEnv(), () => { throw new Error('fábrica') })
    await expect(throwingFactory('assunto', 'texto')).resolves.toBe<OpsAlertOutcome>('failed')
  })

  it('porta inválida com as seis presentes: o envio vai ao log, sem criar transporte (a mesma regra da conferência)', async () => {
    for (const port of ['abc', '0', '70000']) {
      const factory = jest.fn()
      const env = smtpEnv({ SMTP_PORT: port })
      expect(opsAlertReady(env)).toBe(false)
      expect(assertOpsAlertConfigured(env)).toBe('incompleto (só no log)')
      expect(await createOpsAlert(env, factory)('assunto', 'texto')).toBe<OpsAlertOutcome>('log')
      expect(factory).not.toHaveBeenCalled()
    }
    expect(opsAlertReady(smtpEnv())).toBe(true)
  })

  it('o transporte real: 465 = TLS implícito; outra porta = STARTTLS exigido; TLS ≥ 1.2; prazos curtos (nada conecta ao criar)', () => {
    const opts = (port: string) => (realOpsTransport(smtpEnv({ SMTP_PORT: port })) as unknown as { transporter: { options: any } }).transporter.options
    expect(opts('465')).toMatchObject({ port: 465, secure: true, requireTLS: false, tls: { minVersion: 'TLSv1.2' } })
    expect(opts('587')).toMatchObject({ port: 587, secure: false, requireTLS: true, connectionTimeout: 15_000, socketTimeout: 30_000 })
  })
})

/** Mesa com relógio controlado e canal falso que grava os envios. */
function deskWith(outcome: OpsAlertOutcome | ((n: number) => OpsAlertOutcome | Promise<OpsAlertOutcome>) = 'sent') {
  let t = Date.UTC(2026, 11, 6, 12, 0, 0)
  const mails: Array<{ subject: string; text: string }> = []
  const send = jest.fn(async (subject: string, text: string) => {
    mails.push({ subject, text })
    return typeof outcome === 'function' ? outcome(mails.length) : outcome
  })
  const desk = new AlarmDesk({ send, now: () => t })
  return { desk, send, mails, advance: (ms: number) => { t += ms }, at: () => t }
}

const notice = (subject: string, ...lines: string[]): AlarmNotice => ({ subject, lines })
const alarmLines = (spy: jest.SpyInstance) => spy.mock.calls.filter(c => String(c[0]).startsWith('[ALARME '))

describe('[mesa] ritmo, agregação e teto dos alarmes (D-F260, D-F262)', () => {
  it('1ª ocorrência avisa; 2ª em 1 h não; 6 h depois avisa o resumo com 1ª vez, última e contagem', async () => {
    const { desk, mails, advance, at } = deskWith()
    const t0 = at()
    expect(await desk.occur('FISCO', 'k1', notice('nota 9'))).toBe(true)
    advance(HOUR)
    expect(await desk.occur('FISCO', 'k1', notice('nota 9'))).toBe(false)
    advance(ALARM_REPEAT_MS - HOUR)
    expect(await desk.occur('FISCO', 'k1', notice('nota 9', 'causa: x'))).toBe(true)
    expect(mails).toHaveLength(2)
    expect(mails[0].subject).toBe('[nfse-api] FISCO: nota 9')
    expect(mails[1].text).toContain('causa: x')
    expect(mails[1].text).toContain('ocorrências: 3')
    expect(mails[1].text).toContain(`1ª vez: ${new Date(t0).toISOString()}`)
    expect(mails[1].text).toContain(`última: ${new Date(at()).toISOString()}`)
  })

  it('chaves distintas e kinds distintos avisam cada uma', async () => {
    const { desk, send } = deskWith()
    await desk.occur('FISCO', 'a', notice('a'))
    await desk.occur('FISCO', 'b', notice('b'))
    await desk.occur('DEFEITO', 'a', notice('a'))
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('o 21º e-mail na janela vira o transbordo único; o 22º não sai; a janela desliza e o retido avisa na ocorrência seguinte', async () => {
    const { desk, mails, advance } = deskWith()
    for (let i = 0; i < ALARM_MAIL_BUDGET; i++) expect(await desk.occur('WORKER', `k${i}`, notice(`k${i}`))).toBe(true)
    expect(await desk.occur('WORKER', 'k20', notice('k20'))).toBe(false)
    expect(mails).toHaveLength(ALARM_MAIL_BUDGET + 1)
    expect(mails[ALARM_MAIL_BUDGET].subject).toBe('[nfse-api] TRANSBORDO: teto de alarmes por hora atingido')
    expect(await desk.occur('WORKER', 'k21', notice('k21'))).toBe(false)
    expect(mails).toHaveLength(ALARM_MAIL_BUDGET + 1)
    expect(alarmLines(warn).filter(c => c[1].outcome === 'retido')).toHaveLength(2)
    advance(ALARM_BUDGET_WINDOW_MS)
    expect(await desk.occur('WORKER', 'k20', notice('k20'))).toBe(true)              // o retido não ficou marcado: avisa agora
    expect(mails[mails.length - 1].text).toContain('ocorrências: 2')
  })

  it('o transbordo sai de novo só 60 min depois do último', async () => {
    const { desk, mails, advance } = deskWith()
    const overflows = () => mails.filter(m => m.subject.includes('TRANSBORDO')).length
    for (let i = 0; i <= ALARM_MAIL_BUDGET; i++) await desk.occur('A1', `a${i}`, notice(`a${i}`))
    expect(overflows()).toBe(1)
    advance(30 * 60_000)
    await desk.occur('A1', 'b1', notice('b1'))                                        // janela ainda cheia: retido, sem 2º transbordo
    expect(overflows()).toBe(1)
    advance(31 * 60_000)
    for (let i = 0; i <= ALARM_MAIL_BUDGET; i++) await desk.occur('A1', `c${i}`, notice(`c${i}`))
    expect(overflows()).toBe(2)
  })

  it('`log` conta como avisado e não gasta o teto (nem transbordo)', async () => {
    const { desk, send, mails } = deskWith('log')
    for (let i = 0; i < 3 * ALARM_MAIL_BUDGET; i++) expect(await desk.occur('CHAVE', `k${i}`, notice(`k${i}`))).toBe(true)
    expect(send).toHaveBeenCalledTimes(3 * ALARM_MAIL_BUDGET)
    expect(mails.some(m => m.subject.includes('TRANSBORDO'))).toBe(false)
    const logOnly = new AlarmDesk()
    expect(await logOnly.occur('CHAVE', 'x', notice('x'))).toBe(true)
    expect(alarmLines(warn).slice(-1)[0][1].outcome).toBe('log')
  })

  it('`failed` gasta o teto e desfaz a marca: a próxima ocorrência (antes das 6 h) tenta de novo', async () => {
    const { desk, send, advance } = deskWith(n => (n === 1 ? 'failed' : 'sent'))
    expect(await desk.occur('WORKER', 'k', notice('k'))).toBe(false)
    advance(60_000)
    expect(await desk.occur('WORKER', 'k', notice('k'))).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    for (let i = 0; i < ALARM_MAIL_BUDGET - 2; i++) await desk.occur('WORKER', `o${i}`, notice(`o${i}`))
    expect(await desk.occur('WORKER', 'cheio', notice('cheio'))).toBe(false)          // 1 failed + 19 sent = 20 tentativas na janela
  })

  it('a 2ª ocorrência com o 1º envio ainda pendente não manda outro', async () => {
    let release!: (o: OpsAlertOutcome) => void
    const { desk, send } = deskWith(() => new Promise<OpsAlertOutcome>(r => { release = r }))
    const first = desk.occur('FISCO', 'k', notice('k'))
    expect(await desk.occur('FISCO', 'k', notice('k'))).toBe(false)
    release('sent')
    expect(await first).toBe(true)
    await desk.settle()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it(`${6000} chaves distintas não passam de ${ALARM_MAX_KEYS} na memória`, async () => {
    const desk = new AlarmDesk()
    for (let i = 0; i < 6000; i++) void desk.occur('FISCO', `k${i}`, notice('x'))
    await desk.settle()
    expect((desk as unknown as { entries: Map<string, unknown> }).entries.size).toBe(ALARM_MAX_KEYS)
  })

  it('acima do teto de chaves, a poda tira TODAS as paradas há 6 h antes das recentes', async () => {
    const d = deskWith('log')
    await d.desk.occur('FISCO', 'parada1', notice('x'))
    await d.desk.occur('FISCO', 'parada2', notice('x'))
    d.advance(ALARM_REPEAT_MS)
    for (let i = 0; i < ALARM_MAX_KEYS - 1; i++) await d.desk.occur('FISCO', `nova${i}`, notice('x'))   // 2 + 4999 = 5001: poda
    expect((d.desk as unknown as { entries: Map<string, unknown> }).entries.size).toBe(ALARM_MAX_KEYS - 1)
    warn.mockClear()
    await d.desk.occur('FISCO', 'parada2', notice('x'))                              // podada: volta como 1ª ocorrência
    await d.desk.occur('FISCO', 'nova0', notice('x'))                                // recente: só agrega (avisada há menos de 6 h)
    expect(alarmLines(warn).map(c => [c[1].key, c[1].count])).toEqual([['parada2', 1]])
  })

  it('transbordo que falha tenta de novo no próximo retido; o que sai não repete na mesma hora', async () => {
    const d = deskWith(n => (n === ALARM_MAIL_BUDGET + 1 ? 'failed' : 'sent'))
    for (let i = 0; i < ALARM_MAIL_BUDGET + 3; i++) await d.desk.occur('FISCO', `k${i}`, notice('x'))
    expect(d.mails.filter(m => m.subject.includes('TRANSBORDO'))).toHaveLength(2)      // o que falhou e o que saiu
  })

  it('notify não agrega e passa pelo teto', async () => {
    const { desk, send } = deskWith()
    expect(await desk.notify('A1', notice('vencido'))).toBe(true)
    expect(await desk.notify('A1', notice('vencido'))).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    for (let i = 0; i < ALARM_MAIL_BUDGET - 2; i++) await desk.notify('A1', notice(`n${i}`))
    expect(await desk.notify('A1', notice('cheio'))).toBe(false)
  })

  it('a linha do alarme leva só o kind, o assunto, a chave e as contagens; nenhum log leva o texto (sent, log, failed, retido, transbordo)', async () => {
    const lines = [`linha com ${MARK}`]
    const sent = deskWith()
    await sent.desk.occur('FISCO', 'inst|nota|causa|origem', notice('nota 9', ...lines))
    const [line] = alarmLines(warn)
    expect(line[0]).toBe('[ALARME FISCO] nota 9')
    expect(Object.keys(line[1]).sort()).toEqual(['count', 'first', 'key', 'last', 'outcome'])
    expect(line[1]).toMatchObject({ key: 'inst|nota|causa|origem', count: 1, outcome: 'sent' })
    // pelo canal real, com transporte falso que dá certo, que lança e sem SMTP
    for (const env of [smtpEnv(), { NODE_ENV: 'development' }]) {
      for (const transport of [fakeTransport().transport, fakeTransport({ fail: 'EAUTH' }).transport]) {
        const desk = new AlarmDesk({ send: createOpsAlert(env, () => transport) })
        for (let i = 0; i <= ALARM_MAIL_BUDGET + 1; i++) await desk.occur('DEFEITO', `k${i}`, notice('defeito', ...lines))
        await desk.notify('A1', notice('a1', ...lines))
      }
    }
    expect(alarmLines(warn).map(c => c[1].outcome)).toEqual(expect.arrayContaining(['sent', 'log', 'failed', 'retido']))
    expect(warn.mock.calls.some(c => String(c[0]).startsWith('[ALARME TRANSBORDO]'))).toBe(true)
    for (const spy of [warn, info, error]) expect(logged(spy)).not.toContain(MARK)
  })

  it('nunca lança: canal que lança vira falha no log, com o código', async () => {
    const desk = new AlarmDesk({ send: async () => { throw Object.assign(new Error(MARK), { code: 'EBOOM' }) } })
    await expect(desk.occur('WORKER', 'k', notice('k'))).resolves.toBe(false)
    await expect(desk.notify('A1', notice('k'))).resolves.toBe(false)
    expect(warn).toHaveBeenCalledWith('Alarme não processado', { code: 'EBOOM', kind: 'WORKER' })
    expect(logged(warn)).not.toContain(MARK)
  })
})

const DPS_ID = 'DPS431490221234567800019900001000000000000042'
const ACCESS_KEY = '43149022212345678000199000000000004226120000000042'
/** O ambíguo como os produtores o lançam: código do fisco ambíguo, marcado com a causa (sem causa = `nao-classificada`). */
const ambiguous = (cause?: Parameters<typeof tagAmbiguous>[1]) => {
  const err = new HttpError(502, `resposta trocada: NFS-e ${ACCESS_KEY} do DPS ${DPS_ID} com ${MARK}`, undefined, ErrorCodes.FISCAL_AUTHORITY_UNKNOWN_RESPONSE)
  return cause ? tagAmbiguous(err, cause) : err
}

describe('[T1] Fisco ambíguo persistente, por institution, nota, causa e origem (D-F87, D-F91, D-F94, D-F95, D-F98, D-F100)', () => {
  afterEach(() => installAmbiguousAlarm(null))

  it('4 origens × 2 notas × 2 causas = 16 chaves e 16 avisos FISCO', async () => {
    const { desk, mails } = deskWith()
    installAmbiguousAlarm(desk)
    const origins: AmbiguousOrigin[] = ['rodizio', 'consulta', 'reconferencia', 'transmissao']
    for (const origin of origins) for (const invoiceId of [101, 102]) for (const cause of ['envelope-ilegivel', 'rota-nao-atendida'] as const) {
      logAmbiguousFiscal(origin, { institutionId: 7, invoiceId, attempt: 3, lastKind: 'E' }, ambiguous(cause))
    }
    await desk.settle()
    expect(mails).toHaveLength(16)
    expect(mails.every(m => m.subject === `[nfse-api] FISCO: Fisco ambíguo persistente — institution 7, nota ${m.subject.match(/nota (\d+)$/)![1]}`)).toBe(true)
    expect(new Set(alarmLines(warn).map(c => c[1].key)).size).toBe(16)
    expect(alarmLines(warn).map(c => c[1].key)).toContain('7|101|envelope-ilegivel|rodizio')
  })

  it('a mesma chave agrega: 3 ocorrências = o aviso e o resumo de 6 h com a contagem 3, a 1ª e a última vez', async () => {
    const { desk, mails, advance, at } = deskWith()
    installAmbiguousAlarm(desk)
    const t0 = at()
    const fire = () => logAmbiguousFiscal('rodizio', { institutionId: 7, invoiceId: 101 }, ambiguous('nfse-ilegivel'))
    fire(); await desk.settle()
    advance(HOUR); fire(); await desk.settle()
    advance(ALARM_REPEAT_MS - HOUR); fire(); await desk.settle()
    expect(mails).toHaveLength(2)
    expect(mails[1].text).toContain('ocorrências: 3')
    expect(mails[1].text).toContain(`1ª vez: ${new Date(t0).toISOString()}`)
    expect(mails[1].text).toContain(`última: ${new Date(at()).toISOString()}`)
  })

  it('erro sem causa marcada = `nao-classificada` = DEFEITO, com assunto próprio', async () => {
    const { desk, mails } = deskWith()
    installAmbiguousAlarm(desk)
    logAmbiguousFiscal('consulta', { institutionId: 7, invoiceId: 101 }, ambiguous())
    await desk.settle()
    expect(mails).toHaveLength(1)
    expect(mails[0].subject).toBe('[nfse-api] DEFEITO: ambíguo sem causa classificada (defeito do código) — institution 7, nota 101')
    expect(mails[0].text).toContain('Causa: nao-classificada')
    expect(alarmLines(warn)[0][1].key).toBe('7|101|nao-classificada|consulta')
  })

  it('erro fora do código ambíguo, ou que não é HttpError, não alarma', async () => {
    const { desk, send } = deskWith()
    installAmbiguousAlarm(desk)
    const at = { institutionId: 7, invoiceId: 101 }
    logAmbiguousFiscal('consulta', at, new HttpError(502, 'fora', undefined, ErrorCodes.FISCAL_AUTHORITY_UNAVAILABLE))
    logAmbiguousFiscal('consulta', at, { code: ErrorCodes.FISCAL_AUTHORITY_UNKNOWN_RESPONSE, message: 'imitação' })
    logAmbiguousFiscal('consulta', at, undefined)
    await desk.settle()
    expect(send).not.toHaveBeenCalled()
  })

  it('o aviso leva o código (do err.code) e a causa; nunca a mensagem do erro, o Id do DPS nem a chave de acesso', async () => {
    const { desk, mails } = deskWith()
    installAmbiguousAlarm(desk)
    logAmbiguousFiscal('reconferencia', { institutionId: 7, invoiceId: 101, attempt: 9, lastKind: 'A' }, ambiguous('nfse-de-outro-dps'))
    await desk.settle()
    const all = mails[0].subject + '\n' + mails[0].text
    expect(all).toContain(`Código: ${ErrorCodes.FISCAL_AUTHORITY_UNKNOWN_RESPONSE}`)
    expect(all).toContain('Causa: nfse-de-outro-dps')
    expect(all).toContain('Origem: reconferencia')
    expect(all).toContain('Tentativa: 9')
    for (const secret of [MARK, DPS_ID, ACCESS_KEY, 'resposta trocada']) expect(all).not.toContain(secret)
    for (const spy of [warn, info, error]) for (const secret of [MARK, DPS_ID, ACCESS_KEY]) expect(logged(spy)).not.toContain(secret)
  })

  it('sem mesa instalada, nada além do log de sempre', async () => {
    logAmbiguousFiscal('consulta', { institutionId: 7, invoiceId: 101 }, ambiguous('nfse-ilegivel'))
    expect(error).toHaveBeenCalledTimes(1)
    expect(alarmLines(warn)).toHaveLength(0)
  })

  it('o `logAmbiguousFiscal` não espera o envio (é síncrono e está no caminho da requisição)', () => {
    const send = jest.fn(() => new Promise<OpsAlertOutcome>(() => undefined))      // envio que nunca termina
    installAmbiguousAlarm(new AlarmDesk({ send }))
    const result: unknown = logAmbiguousFiscal('transmissao', { institutionId: 7, invoiceId: 101 }, ambiguous('dps-fora-do-contrato'))
    expect(result).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(1)
  })
})

const DAY = 86_400_000
/** Banco falso do cofre: devolve os A1 como o SQL os filtraria (`not_after` nulo ou até o limite do parâmetro), e grava o SQL. */
function certPool(rows: Array<{ id: number; notAfter: number | null }>) {
  const sqls: string[] = []
  const query = jest.fn(async (sql: string, params?: unknown) => {
    sqls.push(sql)
    const limit = (params as Date[])[0].getTime()
    const out = rows.filter(r => r.notAfter === null || r.notAfter <= limit)
      .map(r => ({ tb_institution_id: r.id, not_after: r.notAfter === null ? null : new Date(r.notAfter) }))
    return [out, []] as [any, any]
  })
  return { pool: { query }, sqls, rows }
}

describe('[T2] vencimento do A1 pela data gravada, sem decifrar (D-F261, D-F268, D-F270, D-F273)', () => {
  it('40, 30, 20, 10, 5 e −1 dias = 5 avisos: faixa 7, 15, 30, 30 e vencido (a mais grave primeiro, os repetidos no fim); o de 40 não', async () => {
    const d = deskWith()
    const t = d.at()
    const { pool } = certPool([40, 30, 20, 10, 5, -1].map((n, i) => ({ id: i + 1, notAfter: t + n * DAY })))
    await new A1ExpiryWatch(pool, d.desk, { now: d.at }).check()
    expect(d.mails.map(m => m.subject)).toEqual([
      '[nfse-api] A1: A1 da institution 5 — vence em até 7 dias',
      '[nfse-api] A1: A1 da institution 4 — vence em até 15 dias',
      '[nfse-api] A1: A1 da institution 2 — vence em até 30 dias',
      '[nfse-api] A1: A1 da institution 3 — vence em até 30 dias',
      '[nfse-api] A1: A1 da institution 6 — VENCIDO',
    ])
  })

  it('25 vencidos de id baixo não prendem o aviso de 7 dias de outro cliente; o vencido retido hoje sai à frente amanhã', async () => {
    const d = deskWith()
    const t = d.at()
    const rows = [...Array.from({ length: 25 }, (_, i) => ({ id: i + 1, notAfter: t - DAY })), { id: 900, notAfter: t + 5 * DAY }]
    const watch = new A1ExpiryWatch(certPool(rows).pool, d.desk, { now: d.at })
    await watch.check()
    const subjects = () => d.mails.map(m => m.subject)
    expect(subjects()[0]).toBe('[nfse-api] A1: A1 da institution 900 — vence em até 7 dias')
    expect(subjects()).toHaveLength(ALARM_MAIL_BUDGET + 1)                               // o teto + o transbordo
    const vencidos = (list: string[]) => list.map(x => /institution (\d+) — VENCIDO$/.exec(x)?.[1]).filter(Boolean).map(Number)
    const firstDay = vencidos(subjects())
    expect(firstDay).toEqual(Array.from({ length: 19 }, (_, i) => i + 1))
    d.advance(DAY)
    await watch.check()
    const secondDay = vencidos(subjects().slice(ALARM_MAIL_BUDGET + 1))
    expect(secondDay.slice(0, 6)).toEqual([20, 21, 22, 23, 24, 25])                     // os retidos ontem, primeiro
    expect(new Set([...firstDay, ...secondDay]).size).toBe(25)
  })

  it('aviso de faixa retido pelo teto não grava a faixa: sai na verificação seguinte, depois da janela', async () => {
    const d = deskWith()
    for (let i = 0; i < ALARM_MAIL_BUDGET; i++) await d.desk.occur('FISCO', `outro${i}`, notice('outro'))
    const watch = new A1ExpiryWatch(certPool([{ id: 1, notAfter: d.at() + 10 * DAY }]).pool, d.desk, { now: d.at })
    await watch.check()
    const band = () => d.mails.filter(m => m.subject === '[nfse-api] A1: A1 da institution 1 — vence em até 15 dias')
    expect(band()).toHaveLength(0)
    d.advance(ALARM_BUDGET_WINDOW_MS)
    await watch.check()
    expect(band()).toHaveLength(1)
    await watch.check()
    expect(band()).toHaveLength(1)
  })

  it('leitura sem resposta no prazo conta como falha (A1_EXPIRY_CHECK_FAILED) e a rodada seguinte roda', async () => {
    const d = deskWith()
    const pool = { query: jest.fn(() => new Promise<[any, any]>(() => undefined)) }
    const watch = new A1ExpiryWatch(pool, d.desk, { now: d.at, deadlineMs: 20 })
    await expect(watch.check()).resolves.toBeUndefined()
    await d.desk.settle()
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/leitura falhou/), { code: A1_EXPIRY_CHECK_FAILED, errCode: 'A1_EXPIRY_READ_TIMEOUT' })
    expect(d.mails[0].subject).toBe('[nfse-api] A1: a verificação do vencimento dos A1 não rodou')
    await watch.check()
    expect(pool.query).toHaveBeenCalledTimes(2)
  })

  it('bordas: exatamente 30 dias = faixa 30; exatamente 0 = vencido; 30 dias e 1 ms = nenhuma', () => {
    const now = Date.UTC(2026, 11, 6)
    expect(expiryBand(now + 30 * DAY, now)).toBe(30)
    expect(expiryBand(now + 30 * DAY + 1, now)).toBeNull()
    expect(expiryBand(now + 15 * DAY, now)).toBe(15)
    expect(expiryBand(now + 7 * DAY, now)).toBe(7)
    expect(expiryBand(now + 1, now)).toBe(7)
    expect(expiryBand(now, now)).toBe('vencido')
  })

  it('vencido e "sem data" repetem 24 h depois do último aviso que saiu (D-F273): no mesmo dia não; no dia seguinte sim; a faixa não repete', async () => {
    const d = deskWith()
    const t = d.at()
    const { pool } = certPool([{ id: 1, notAfter: t + 20 * DAY }, { id: 2, notAfter: t - DAY }, { id: 3, notAfter: null }])
    const watch = new A1ExpiryWatch(pool, d.desk, { now: d.at })
    await watch.check()
    expect(d.mails).toHaveLength(3)
    expect(d.mails[2].subject).toBe('[nfse-api] A1: A1 da institution 3 — sem data de validade')
    d.advance(HOUR)
    await watch.check()
    expect(d.mails).toHaveLength(3)
    d.advance(A1_EXPIRY_CHECK_INTERVAL_MS - HOUR)
    await watch.check()
    expect(d.mails.slice(3).map(m => m.subject)).toEqual([
      '[nfse-api] A1: A1 da institution 2 — VENCIDO',
      '[nfse-api] A1: A1 da institution 3 — sem data de validade',
    ])
  })

  it('aviso que não saiu: a verificação roda de novo 1 h depois (D-F273), só para o que não saiu; o avisado na nova tentativa não pula o dia seguinte', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    try {
      const d = deskWith()
      for (let i = 0; i < ALARM_MAIL_BUDGET; i++) await d.desk.occur('FISCO', `outro${i}`, notice('outro'))
      const watch = new A1ExpiryWatch(certPool([{ id: 1, notAfter: d.at() + 5 * DAY }, { id: 2, notAfter: d.at() - DAY }]).pool, d.desk, { now: d.at })
      const a1 = () => d.mails.filter(m => m.subject.startsWith('[nfse-api] A1:')).map(m => m.subject.replace('[nfse-api] A1: A1 da institution ', ''))
      await watch.check()                                                              // o teto está cheio: os dois ficam retidos
      expect(a1()).toEqual([])
      const retry = (watch as unknown as { retryTimer: NodeJS.Timeout | null }).retryTimer
      expect(retry).not.toBeNull()
      expect(retry!.hasRef()).toBe(false)
      d.advance(A1_EXPIRY_RETRY_MS)
      jest.advanceTimersByTime(A1_EXPIRY_RETRY_MS)                                    // a nova tentativa, 1 h depois
      await watch.check()                                                              // a rodada em curso (a da nova tentativa)
      expect(a1()).toEqual(['1 — vence em até 7 dias', '2 — VENCIDO'])
      expect((watch as unknown as { retryTimer: unknown }).retryTimer).toBeNull()      // tudo saiu: nenhuma nova tentativa pendente
      await watch.check()
      expect(a1()).toHaveLength(2)                                                     // nada repete na mesma hora
      d.advance(A1_EXPIRY_CHECK_INTERVAL_MS - A1_EXPIRY_RETRY_MS)                       // a verificação diária, 23 h depois do aviso
      await watch.check()
      expect(a1()).toEqual(['1 — vence em até 7 dias', '2 — VENCIDO', '2 — VENCIDO'])
      watch.stop()
    } finally {
      jest.useRealTimers()
    }
  })

  it('o de 20 dias, 5 dias depois (15), avisa a faixa 15; a renovação (outro not_after) recomeça as faixas', async () => {
    const d = deskWith()
    const t = d.at()
    const cofre = certPool([{ id: 1, notAfter: t + 20 * DAY }])
    const watch = new A1ExpiryWatch(cofre.pool, d.desk, { now: d.at })
    await watch.check()
    d.advance(5 * DAY)
    await watch.check()
    expect(d.mails.map(m => m.subject.replace('[nfse-api] A1: A1 da institution 1 — ', ''))).toEqual(['vence em até 30 dias', 'vence em até 15 dias'])
    cofre.rows[0].notAfter = d.at() + 25 * DAY                                         // renovado: outro not_after, de volta à faixa 30
    await watch.check()
    expect(d.mails).toHaveLength(3)
    expect(d.mails[2].subject).toContain('vence em até 30 dias')
  })

  it('aviso que não saiu (falha ou retido) não grava a faixa: a verificação seguinte avisa de novo', async () => {
    const d = deskWith(n => (n === 1 ? 'failed' : 'sent'))
    const { pool } = certPool([{ id: 1, notAfter: d.at() + 10 * DAY }])
    const watch = new A1ExpiryWatch(pool, d.desk, { now: d.at })
    await watch.check()
    await watch.check()
    await watch.check()
    expect(d.send).toHaveBeenCalledTimes(2)                                            // a falha e o que saiu; a 3ª não repete
  })

  it('o SQL só projeta institution e not_after, mantém o filtro da chave guardada e não filtra por modelo nem habilitação; nada é decifrado', async () => {
    const open = jest.spyOn(MasterKeyRing.prototype, 'open')
    const d = deskWith()
    const cofre = certPool([{ id: 1, notAfter: d.at() + DAY }])
    await new A1ExpiryWatch(cofre.pool, d.desk, { now: d.at }).check()
    const sql = cofre.sqls[0]
    const projection = sql.slice(sql.search(/\bSELECT\b/i) + 6, sql.search(/\bFROM\b/i))
    expect(projection.replace(/\s+/g, ' ').trim()).toBe('tb_institution_id, not_after')
    expect(projection).not.toMatch(/private_key/i)
    expect(sql).toMatch(/deleted = 'N' AND private_key_cipher IS NOT NULL AND \(not_after IS NULL OR not_after <= \?\)/)
    expect(sql).not.toMatch(/tb_establishment_issuer|\bmodel\b|\bJOIN\b/i)
    expect(open).not.toHaveBeenCalled()
  })

  it('a leitura que falha vai ao log e ao alarme A1_EXPIRY_CHECK_FAILED, e não lança', async () => {
    const d = deskWith()
    const pool = { query: jest.fn(async () => { throw Object.assign(new Error(`select negado ${MARK}`), { code: 'ER_TABLEACCESS_DENIED_ERROR' }) }) }
    await expect(new A1ExpiryWatch(pool, d.desk, { now: d.at }).check()).resolves.toBeUndefined()
    await d.desk.settle()
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/leitura falhou/), { code: A1_EXPIRY_CHECK_FAILED, errCode: 'ER_TABLEACCESS_DENIED_ERROR' })
    expect(alarmLines(warn)[0][1]).toMatchObject({ key: A1_EXPIRY_CHECK_FAILED, outcome: 'sent' })
    expect(d.mails[0].subject).toBe('[nfse-api] A1: a verificação do vencimento dos A1 não rodou')
    for (const spy of [warn, info, error]) expect(logged(spy)).not.toContain(MARK)
    expect(d.mails[0].text).not.toContain(MARK)
  })

  it('start verifica na partida e o timer não segura o processo; stop para', async () => {
    const d = deskWith()
    const { pool } = certPool([])
    const watch = new A1ExpiryWatch(pool, d.desk, { now: d.at })
    watch.start()
    await watch.check()
    expect(pool.query).toHaveBeenCalledTimes(1)
    expect((watch as unknown as { timer: NodeJS.Timeout }).timer.hasRef()).toBe(false)
    watch.stop()
    expect((watch as unknown as { timer: unknown }).timer).toBeNull()
  })
})

const okCheck: StoredKeyCheck = { ok: true, degraded: false, versions: [{ version: 1, ok: true, unreadable: 0 }] }
const degradedCheck: StoredKeyCheck = { ok: true, degraded: true, versions: [{ version: 1, ok: true, unreadable: 2 }] }
const badCheck: StoredKeyCheck = { ok: false, degraded: false, versions: [{ version: 1, ok: false, code: 'FISCAL_CERT_INVALID', unreadable: 3 }] }
const fakePool = () => ({ query: jest.fn(async () => [[{ x: 1 }], []]), getConnection: jest.fn() }) as any

/** A prova da chave com a mesa e o verificador dados; o relógio é o da mesa. */
function proofWith(d: ReturnType<typeof deskWith>, verify: () => Promise<StoredKeyCheck>, keyring = MasterKeyRing.of({ 1: randomBytes(32) })) {
  return new KeyProof({ pool: fakePool(), keyring, alarms: d.desk }, { verify, now: d.at })
}

describe('[T4] prova da chave-mestra no alarme, nada no health público (D-F243, D-F244, D-F270, D-F272)', () => {
  it('degraded alarma KEY_PROOF_DEGRADED, diz que pode ser uma linha só ou um dono inteiro, e o masterKey segue verdadeiro', async () => {
    const d = deskWith()
    const proof = proofWith(d, async () => degradedCheck)
    expect(await proof.run()).toBe(true)
    await d.desk.settle()
    expect(proof.masterKey).toBe(true)
    expect(alarmLines(warn).map(c => [c[0], c[1].key])).toEqual([['[ALARME CHAVE] segredo ilegível com a chave certa', KEY_PROOF_LOG_CODES.degraded]])
    expect(d.mails[0].text).toContain('Pode ser uma linha só ou um dono inteiro de segredo (A1 ou senha SMTP)')
    expect(d.mails[0].text).toContain('Versão 1: 2 amostra(s) ilegível(is)')
  })

  it('chave que não abre alarma KEY_PROOF_FAILED; anel vazio também', async () => {
    const d = deskWith()
    await proofWith(d, async () => badCheck).run()
    await proofWith(d, async () => okCheck, MasterKeyRing.of({})).run()
    await d.desk.settle()
    expect(alarmLines(warn).map(c => c[1].key)).toEqual([KEY_PROOF_LOG_CODES.failed])   // a 2ª é a mesma chave em menos de 6 h: agrega
    expect(d.mails[0].text).toContain('Versão 1: NÃO abre (FISCAL_CERT_INVALID), ilegíveis 3')
    const empty = deskWith()
    await proofWith(empty, async () => okCheck, MasterKeyRing.of({})).run()
    await empty.desk.settle()
    expect(empty.mails[0].subject).toBe('[nfse-api] CHAVE: a chave-mestra do servidor está ausente')
  })

  it('a rodada que não roda (verificador que lança) alarma KEY_PROOF_NOT_RUN (D-F270), com o código e sem a mensagem', async () => {
    const d = deskWith()
    const proof = proofWith(d, async () => { throw Object.assign(new Error(`banco fora ${MARK}`), { code: 'ECONNREFUSED' }) })
    expect(await proof.run()).toBe(false)
    await d.desk.settle()
    expect(alarmLines(warn)[0][1].key).toBe(KEY_PROOF_LOG_CODES.notRun)
    expect(d.mails[0].text).toContain('Código do erro: ECONNREFUSED')
    expect(d.mails[0].text).not.toContain(MARK)
  })

  it('5 rodadas degradadas em 20 min = 1 aviso; nenhuma mesa = nenhum aviso', async () => {
    const d = deskWith()
    const proof = proofWith(d, async () => degradedCheck)
    for (let i = 0; i < 5; i++) { await proof.run(); d.advance(5 * 60_000) }
    await d.desk.settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    const alone = new KeyProof({ pool: fakePool(), keyring: MasterKeyRing.of({ 1: randomBytes(32) }) }, { verify: async () => badCheck })
    await alone.run()
    expect(alarmLines(warn)).toHaveLength(1)
  })

  it('o corpo do /v1/health tem só status, db, masterKey e storage — sem código nem versão, mesmo degradado', async () => {
    const d = deskWith()
    const proof = proofWith(d, async () => degradedCheck)
    await proof.run()
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-e2p2-health-'))
    try {
      const pub = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }) as string
      const ctx: AppContext = {
        db: { host: 'x', port: 0, user: 'x', password: 'x', database: 'fiscal_api' }, pool: fakePool(),
        keyring: MasterKeyRing.of({ 1: randomBytes(32) }), storage: new FsFiscalStorage(root), adapter: {} as any, fiscalDb: 'fiscal_api',
        verifier: ProductTokenVerifier.of({ k1: pub }), corsOrigins: ['https://app.setesgestao.com.br'], checkIdentity: true,
      }
      const r = await request(createApp(ctx, proof)).get('/v1/health')
      expect(r.status).toBe(200)
      expect(r.body).toEqual({ status: 'ok', db: true, masterKey: true, storage: true })
      expect(JSON.stringify(r.body)).not.toMatch(/KEY_PROOF|version|unreadable|degraded/i)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

const cleanReport: RefreshRunReport = { checked: 1, changed: 0, errors: [], stoppedEarly: false, skipped: false }
/** Dublês do worker: um estabelecimento (institution 5), a passada dada. */
function workerDeps(d: ReturnType<typeof deskWith>, pass: RefreshWorkerDeps['pass'], over: Partial<RefreshWorkerDeps> = {}): RefreshWorkerDeps {
  return {
    establishments: async () => [{ institutionId: 5, schemaName: 'setes_cinco' }],
    stillTurned: async () => true,
    licensed: async () => [],
    pass, alarms: d.desk, ...over,
  }
}
const failingPass = (code: string) => async () => { throw new HttpError(503, `fisco fora ${MARK}`, undefined, code) }

describe('[T5] falhas do worker do rodízio no alarme, no mesmo ritmo e teto (D-F263, D-F260, D-F262)', () => {
  it('passada que lança alarma por institution e código, sem a mensagem; o resumo leva o código da ÚLTIMA ocorrência', async () => {
    const d = deskWith()
    const worker = (code: string) => new RefreshWorker(workerDeps(d, failingPass(code)))
    await worker('FISCAL_AUTHORITY_UNAVAILABLE').runOnce()
    d.advance(HOUR)
    await worker('FISCAL_AUTHORITY_UNAVAILABLE').runOnce()                           // 2 falhas em 1 h = 1 aviso
    await d.desk.settle()
    expect(d.mails).toHaveLength(1)
    expect(alarmLines(warn)[0][1].key).toBe('REFRESH_WORKER_PASS_FAILED|5')
    expect(d.mails[0].subject).toBe('[nfse-api] WORKER: a passada do rodízio falhou — institution 5')
    d.advance(ALARM_REPEAT_MS)
    await worker('FISCAL_CERT_EXPIRED').runOnce()                                    // a 3ª, 6 h depois = o resumo
    await d.desk.settle()
    expect(d.mails).toHaveLength(2)
    expect(d.mails[1].text).toContain('ocorrências: 3')
    expect(d.mails[1].text).toContain('Código do erro (última ocorrência): FISCAL_CERT_EXPIRED')
    for (const m of d.mails) expect(m.text).not.toContain(MARK)
    const db = deskWith()                                                              // erro do banco (não HttpError): o código dele
    await new RefreshWorker(workerDeps(db, async () => { throw Object.assign(new Error(`banco ${MARK}`), { code: 'ECONNREFUSED' }) })).runOnce()
    await db.desk.settle()
    expect(db.mails[0].text).toContain('Código do erro (última ocorrência): ECONNREFUSED')
    expect(db.mails[0].text).not.toContain(MARK)
  })

  it('rodada que lança alarma REFRESH_WORKER_RUN_FAILED (pelo start: o catch só existe no agendamento)', async () => {
    const d = deskWith()
    const worker = new RefreshWorker(workerDeps(d, async () => cleanReport, {
      establishments: async () => { throw Object.assign(new Error(`lista ${MARK}`), { code: 'ER_ACCESS_DENIED_ERROR' }) },
    }), { intervalMs: 5 })
    worker.start()
    try {
      for (let i = 0; i < 200 && alarmLines(warn).length === 0; i++) await new Promise(r => setTimeout(r, 5))
    } finally {
      worker.stop()
    }
    await d.desk.settle()
    expect(alarmLines(warn)[0][1].key).toBe('REFRESH_WORKER_RUN_FAILED')
    expect(d.mails[0].subject).toBe('[nfse-api] WORKER: a rodada do rodízio falhou')
    expect(d.mails[0].text).toContain('Código do erro (última ocorrência): ER_ACCESS_DENIED_ERROR')   // erro do banco: o código dele, não "—"
    expect(d.mails[0].text).not.toContain(MARK)
  })

  it('PASS_ERRORS, DROPPED e INVALID só vão ao log', async () => {
    const d = deskWith()
    await new RefreshWorker(workerDeps(d, async () => ({ ...cleanReport, errors: [{ invoiceId: 1, code: 'X', message: 'm' }], stoppedEarly: true }))).runOnce()
    await new RefreshWorker(workerDeps(d, async () => cleanReport, { stillTurned: async () => false })).runOnce()
    const invalidPool = { query: jest.fn(async () => [[{ institutionId: 9, schemaName: 'nao é schema' }], []]), getConnection: jest.fn() }
    const real = refreshWorkerDeps({ pool: invalidPool, alarms: d.desk } as any)
    expect(await real.establishments()).toEqual([])
    expect(real.alarms).toBe(d.desk)                                                  // o boot passa a mesa pelo contexto
    await d.desk.settle()
    expect(d.send).not.toHaveBeenCalled()
    expect(warn.mock.calls.map(c => c[1]?.code)).toEqual(expect.arrayContaining(['REFRESH_WORKER_PASS_ERRORS', 'REFRESH_WORKER_ESTABLISHMENT_DROPPED']))
    expect(error.mock.calls.map(c => c[1]?.code)).toContain('REFRESH_WORKER_INVALID_ESTABLISHMENT')
  })

  it('a MESMA mesa: com o teto cheio por outros alarmes, a falha do worker fica retida e avisa na ocorrência seguinte', async () => {
    const d = deskWith()
    for (let i = 0; i < ALARM_MAIL_BUDGET; i++) await d.desk.occur('FISCO', `outro${i}`, notice('outro'))
    const worker = new RefreshWorker(workerDeps(d, failingPass('FISCAL_AUTHORITY_UNAVAILABLE')))
    await worker.runOnce()
    await d.desk.settle()
    const workerLines = () => alarmLines(warn).filter(c => c[1].key === 'REFRESH_WORKER_PASS_FAILED|5').map(c => c[1])
    expect(workerLines()).toEqual([expect.objectContaining({ count: 1, outcome: 'retido' })])   // depois dela sai a linha do transbordo
    d.advance(ALARM_BUDGET_WINDOW_MS)
    await worker.runOnce()
    await d.desk.settle()
    expect(workerLines()[1]).toMatchObject({ count: 2, outcome: 'sent' })
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// Partida do serviço (mudança 6): cerca pela ÁRVORE do TypeScript, no molde da P13 da nfe-api (`deploy-e1-p13.test.ts:104-132` de lá) —
// que já recusa retorno antecipado no `main` e `listen` por elemento. A regra inteira mora numa função só, aplicada ao real e às mutações.
// ---------------------------------------------------------------------------------------------------------------------------------------
const walk = (node: ts.Node, visit: (n: ts.Node) => void): void => { visit(node); node.forEachChild(c => walk(c, visit)) }
const has = (node: ts.Node, test: (n: ts.Node) => boolean) => { let found = false; walk(node, n => { if (test(n)) found = true }); return found }
const isCall = (n: ts.Node, name: string): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name
const isNew = (n: ts.Node, name: string): n is ts.NewExpression => ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name
const isMethodCall = (n: ts.Node, name: string) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === name
/** `x.listen(…)` ou o mesmo por elemento. */
const isListen = (n: ts.Node) => isMethodCall(n, 'listen') || (ts.isCallExpression(n) && ts.isElementAccessExpression(n.expression) &&
  ts.isStringLiteralLike(n.expression.argumentExpression) && n.expression.argumentExpression.text === 'listen')
const isProcessExit = (n: ts.Node) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'exit' &&
  ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'process'
/** Como `has`, sem descer em função aninhada (o `return` de um callback não sai do `main`). */
const hasOutsideFunctions = (node: ts.Node, test: (n: ts.Node) => boolean): boolean => {
  let found = false
  const go = (n: ts.Node): void => { if (found) return; if (test(n)) { found = true; return } if (ts.isFunctionLike(n)) return; n.forEachChild(go) }
  go(node)
  return found
}
/** `const <nome> = <init>` sozinho numa instrução direta do `main` → o nome; senão `null`. */
const constOf = (s: ts.Statement, init: ts.Node): string | null => {
  if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const) || s.declarationList.declarations.length !== 1) return null
  const d = s.declarationList.declarations[0]
  return d.initializer === init && ts.isIdentifier(d.name) ? d.name.text : null
}

/** Os nomes da regra da partida e o módulo de onde cada um tem de vir. */
const BOOT_NAMES: Readonly<Record<string, string>> = {
  assertOpsAlertConfigured: './alarm/ops-alert', createOpsAlert: './alarm/ops-alert', AlarmDesk: './alarm/alarm-desk',
  installAmbiguousAlarm: './alarm/ambiguous-alarm', A1ExpiryWatch: './alarm/a1-expiry', contextFromEnv: './context', KeyProof: './key-proof',
}

/** Onde estão as peças do alarme no `main` de um texto de `server.ts`. */
function alarmBootFacts(source: string) {
  const sf = ts.createSourceFile('server.ts', source, ts.ScriptTarget.Latest, true)
  const main = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'main')
  const statements = main?.body ? [...main.body.statements] : []
  const text = (n: ts.Node) => n.getText(sf)
  const all = <T extends ts.Node>(test: (n: ts.Node) => n is T): T[] => { const out: T[] = []; walk(sf, n => { if (test(n)) out.push(n) }); return out }
  const at = (test: (n: ts.Node) => boolean) => statements.findIndex(s => has(s, test))

  // o assert: UMA chamada no arquivo, com `process.env`, numa instrução DIRETA do `main` (ela mesma, ou o `logger.info` com ela no texto)
  const asserts = all((n): n is ts.CallExpression => isCall(n, 'assertOpsAlertConfigured'))
  const assertIndex = asserts.length === 1 && asserts[0].arguments.length === 1 && text(asserts[0].arguments[0]) === 'process.env'
    ? statements.findIndex(s => ts.isExpressionStatement(s) && (s.expression === asserts[0] || (
      ts.isCallExpression(s.expression) && text(s.expression.expression) === 'logger.info' && s.expression.arguments.length === 1 &&
      ts.isTemplateExpression(s.expression.arguments[0]) && s.expression.arguments[0].templateSpans.some(sp => sp.expression === asserts[0]))))
    : -1
  // a mesa: UM `new AlarmDesk` no arquivo, em `const <mesa> = new AlarmDesk(…)` direto no `main`, com o canal `createOpsAlert(process.env)`
  const desks = all((n): n is ts.NewExpression => isNew(n, 'AlarmDesk'))
  let deskName = ''
  const deskIndex = desks.length !== 1 ? -1 : statements.findIndex(s => { const name = constOf(s, desks[0]); if (name) deskName = name; return !!name })
  // o canal é EXATAMENTE `{ send: createOpsAlert(process.env) }` — sem condição, sem espalhamento, sem outra propriedade (gate adversarial M1)
  const deskArg = desks.length === 1 && desks[0].arguments?.length === 1 ? desks[0].arguments[0] : undefined
  const sendProp = deskArg && ts.isObjectLiteralExpression(deskArg) && deskArg.properties.length === 1 ? deskArg.properties[0] : undefined
  const deskSends = !!sendProp && ts.isPropertyAssignment(sendProp) && ts.isIdentifier(sendProp.name) && sendProp.name.text === 'send' &&
    isCall(sendProp.initializer, 'createOpsAlert') && sendProp.initializer.arguments.length === 1 && text(sendProp.initializer.arguments[0]) === 'process.env'
  const isDesk = (e: ts.Node | undefined) => !!e && deskName !== '' && ts.isIdentifier(e) && e.text === deskName
  // o contexto: UM `contextFromEnv` no arquivo, em `const <ctx> = contextFromEnv(process.env, { alarms: <mesa> })`
  const ctxCalls = all((n): n is ts.CallExpression => isCall(n, 'contextFromEnv'))
  let ctxName = ''
  const ctxIndex = ctxCalls.length !== 1 ? -1 : statements.findIndex(s => {
    const name = constOf(s, ctxCalls[0])
    const [envArg, over] = ctxCalls[0].arguments
    if (!name || ctxCalls[0].arguments.length !== 2 || text(envArg) !== 'process.env' || !ts.isObjectLiteralExpression(over)) return false
    const prop = over.properties.find(p => p.name !== undefined && ts.isIdentifier(p.name) && p.name.text === 'alarms')
    const value = prop && ts.isShorthandPropertyAssignment(prop) ? prop.name : prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined
    if (!isDesk(value)) return false
    ctxName = name
    return true
  })
  // o alarme do ambíguo: UMA chamada, `installAmbiguousAlarm(<mesa>)`, instrução direta
  const installs = all((n): n is ts.CallExpression => isCall(n, 'installAmbiguousAlarm'))
  const installIndex = installs.length === 1 && installs[0].arguments.length === 1 && isDesk(installs[0].arguments[0])
    ? statements.findIndex(s => ts.isExpressionStatement(s) && s.expression === installs[0]) : -1
  // a prova da chave recebe o contexto (que leva a mesa)
  const proofs = all((n): n is ts.NewExpression => isNew(n, 'KeyProof'))
  const keyProofIndex = proofs.length === 1 && proofs[0].arguments?.length === 1 && ctxName !== '' && text(proofs[0].arguments[0]) === ctxName
    ? at(n => n === proofs[0]) : -1
  // o vencimento do A1: UM `new A1ExpiryWatch(<ctx>.pool, <mesa>)`, e a instrução direta é exatamente `new A1ExpiryWatch(…).start()`
  const watches = all((n): n is ts.NewExpression => isNew(n, 'A1ExpiryWatch'))
  const watchArgs = watches.length === 1 ? [...(watches[0].arguments ?? [])] : []
  const watchIndex = watchArgs.length === 2 && ctxName !== '' && text(watchArgs[0]) === `${ctxName}.pool` && isDesk(watchArgs[1])
    ? statements.findIndex(s => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.arguments.length === 0 &&
      ts.isPropertyAccessExpression(s.expression.expression) && s.expression.expression.name.text === 'start' &&
      s.expression.expression.expression === watches[0])
    : -1
  const migrationsIndex = at(n => isCall(n, 'runMigrations'))
  const listenIndex = at(isListen)
  let listenCalls = 0
  walk(sf, n => { if (isListen(n)) listenCalls++ })
  const earlyExit = statements.some(s => hasOutsideFunctions(s, n => ts.isReturnStatement(n) || ts.isThrowStatement(n) || isProcessExit(n)))
  // sombra pela ÁRVORE (gate adversarial M1): cada nome da regra é declarado UMA vez no arquivo — pelo import, sem apelido, do módulo certo;
  // parâmetro, desestruturação, variável, função ou import com apelido do mesmo nome derrubam
  const declared = new Map<string, Array<{ node: ts.Node; module: string | null }>>()
  walk(sf, n => {
    const named = ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) ||
      ts.isFunctionExpression(n) || ts.isClassDeclaration(n) || ts.isImportSpecifier(n) || ts.isImportClause(n) || ts.isNamespaceImport(n) ||
      ts.isImportEqualsDeclaration(n) || ts.isEnumDeclaration(n)
    const name = named ? (n as ts.NamedDeclaration).name : undefined
    if (!name || !ts.isIdentifier(name)) return
    const decl = ts.isImportSpecifier(n) && !n.propertyName ? n.parent.parent.parent.moduleSpecifier : undefined
    const list = declared.get(name.text) ?? []
    list.push({ node: n, module: decl && ts.isStringLiteral(decl) ? decl.text : null })
    declared.set(name.text, list)
  })
  const noShadow = Object.entries(BOOT_NAMES).every(([name, mod]) => {
    const list = declared.get(name) ?? []
    return list.length === 1 && list[0].module === mod
  }) && (main?.parameters.length ?? 1) === 0
  // ninguém mexe no contexto nem na mesa depois de criados: `delete`, atribuição ou `Object.assign`/`defineProperty` neles derrubam
  const touches = (e: ts.Node) => has(e, n => ts.isIdentifier(n) && (n.text === ctxName || n.text === deskName))
  const tampered = ctxName === '' || deskName === '' || has(sf, n =>
    (ts.isDeleteExpression(n) && touches(n.expression)) ||
    (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      touches(n.left)) ||
    (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === 'Object' && n.arguments.length > 0 && touches(n.arguments[0])))
  const holds = [assertIndex, deskIndex, ctxIndex, migrationsIndex, installIndex, keyProofIndex, listenIndex, watchIndex].every(i => i >= 0) &&
    deskSends && noShadow && !tampered && listenCalls === 1 && !earlyExit &&
    assertIndex < deskIndex && deskIndex < ctxIndex && assertIndex < migrationsIndex &&
    ctxIndex < installIndex && installIndex < keyProofIndex && keyProofIndex < listenIndex && listenIndex < watchIndex
  return { assertIndex, deskIndex, deskName, deskSends, noShadow, tampered, ctxIndex, ctxName, migrationsIndex, installIndex, keyProofIndex, listenIndex, watchIndex, listenCalls, earlyExit, holds }
}

describe('[boot] a partida liga o canal, a mesa e os alarmes (cerca do server.ts pela árvore do TypeScript)', () => {
  const real = fs.readFileSync(path.join(ROOT, 'src', 'server.ts'), 'utf8').replace(/\r\n/g, '\n')   // o checkout pode trazer CRLF
  const ASSERT = '  logger.info(`Alerta ao suporte (D-F259): ${assertOpsAlertConfigured(process.env)}`)\n'
  const DESK = '  const alarms = new AlarmDesk({ send: createOpsAlert(process.env) })\n'
  const CTX = '  const ctx = contextFromEnv(process.env, { alarms })\n'
  const INSTALL = '  installAmbiguousAlarm(alarms)\n'
  const KEYPROOF = '  const keyProof = new KeyProof(ctx)\n'
  const WATCH = '  new A1ExpiryWatch(ctx.pool, alarms).start()\n'
  const PORT = '  const port = Number(process.env.PORT ?? 3002)\n'
  const WARM = '  warmFiscalStorageAtBoot(ctx.storage)\n'
  const OTHER_DESK = 'new AlarmDesk({ send: createOpsAlert(process.env) })'

  it('o assert do canal antes das migrations; UMA mesa, a MESMA no contexto, no alarme do ambíguo (antes da prova da chave) e no vencimento do A1 (depois do listen)', () => {
    const f = alarmBootFacts(real)
    expect(f).toMatchObject({ deskName: 'alarms', ctxName: 'ctx', deskSends: true, noShadow: true, tampered: false, listenCalls: 1, earlyExit: false, holds: true })
    expect(f.assertIndex).toBeLessThan(f.migrationsIndex)
    expect(f.installIndex).toBeLessThan(f.keyProofIndex)
    expect(f.watchIndex).toBeGreaterThan(f.listenIndex)
  })

  it('os nomes vêm dos módulos do alarme, sem sombra local', () => {
    const from: Record<string, string> = {
      AlarmDesk: './alarm/alarm-desk', assertOpsAlertConfigured: './alarm/ops-alert', createOpsAlert: './alarm/ops-alert',
      installAmbiguousAlarm: './alarm/ambiguous-alarm', A1ExpiryWatch: './alarm/a1-expiry',
    }
    for (const [name, mod] of Object.entries(from)) {
      const imp = new RegExp(`import \\{([^}]*)\\} from '${mod.replace(/[./]/g, c => '\\' + c)}'`).exec(real)
      expect([name, imp !== null && imp[1].split(',').map(n => n.trim()).includes(name)]).toEqual([name, true])
      expect([name, new RegExp(`\\b(?:const|let|var|function|class)\\s+${name}\\b`).test(real)]).toEqual([name, false])
    }
  })

  it('o contexto leva a mesa só quando o boot a passa (scripts e suítes ao vivo ficam sem ela — nenhum e-mail)', () => {
    const desk = new AlarmDesk({})
    const base = { pool: {} as AppContext['pool'], verifier: {} as AppContext['verifier'], keyring: {} as AppContext['keyring'], storage: {} as AppContext['storage'] }
    expect(contextFromEnv({}, { ...base, alarms: desk }).alarms).toBe(desk)
    expect('alarms' in contextFromEnv({}, base)).toBe(false)
  })

  it('a cerca não é enganada: cada mutação do server.ts (em memória) quebra a regra', () => {
    for (const line of [ASSERT, DESK, CTX, INSTALL, KEYPROOF, WATCH, PORT, WARM]) expect([line, real.split(line).length]).toEqual([line, 2])
    const without = (line: string) => real.replace(line, '')
    const mutations: Record<string, string> = {
      'sem o assert': without(ASSERT),
      'assert em comentário': real.replace(ASSERT, '  // ' + ASSERT.trimStart()),
      'assert dentro de try que engole o erro': real.replace(ASSERT, '  try {\n  ' + ASSERT + '  } catch { /* sobe assim */ }\n'),
      'assert atrás de if': real.replace(ASSERT, "  if (process.env.X === '1') " + ASSERT.trimStart()),
      'assert dentro de função nunca chamada': real.replace(ASSERT, '  const later = () => ' + ASSERT.trimStart()),
      'assert com outro env': real.replace(ASSERT, ASSERT.replace('(process.env)', '({})')),
      'assert depois das migrations': without(ASSERT).replace(WARM, ASSERT + WARM),
      'dois asserts': real.replace(ASSERT, ASSERT + ASSERT),
      'sem a mesa': without(DESK),
      'mesa sem o canal': real.replace(DESK, '  const alarms = new AlarmDesk({})\n'),
      // gate adversarial M1: a mesa sem canal em produção com o createOpsAlert ainda dentro do new AlarmDesk
      'canal só fora de produção': real.replace(DESK, '  const alarms = new AlarmDesk({ send: isProductionEnv(process.env.NODE_ENV) ? undefined : createOpsAlert(process.env) })\n'),
      'canal escondido noutra propriedade': real.replace(DESK, '  const alarms = new AlarmDesk({ now: () => (createOpsAlert(process.env), Date.now()) })\n'),
      'mesa com espalhamento': real.replace(DESK, '  const alarms = new AlarmDesk({ send: createOpsAlert(process.env), ...{ send: undefined } })\n'),
      'assert sombreado por parâmetro do main': real.replace('async function main(): Promise<void> {', "async function main(assertOpsAlertConfigured = (_e: unknown) => 'desligado'): Promise<void> {"),
      'canal sombreado por desestruturação': real.replace(DESK, '  const { createOpsAlert } = { createOpsAlert: (_e: unknown) => undefined }\n' + DESK),
      'assert por import com apelido': real.replace("import { assertOpsAlertConfigured, createOpsAlert } from './alarm/ops-alert'",
        "import { createOpsAlert } from './alarm/ops-alert'\nimport { isProductionEnv as assertOpsAlertConfigured } from './environment'"),
      'delete no contexto': real.replace(KEYPROOF, '  delete ctx.alarms\n' + KEYPROOF),
      'atribuição no contexto': real.replace(KEYPROOF, '  ctx.alarms = undefined\n' + KEYPROOF),
      'Object.assign no contexto': real.replace(KEYPROOF, '  Object.assign(ctx, { alarms: undefined })\n' + KEYPROOF),
      'mesa em let': real.replace(DESK, DESK.replace('const', 'let')),
      'mesa antes do assert': without(DESK).replace(ASSERT, DESK + ASSERT),
      'contextFromEnv sem a mesa': real.replace(CTX, '  const ctx = contextFromEnv()\n'),
      'contextFromEnv com outra mesa': real.replace(CTX, `  const ctx = contextFromEnv(process.env, { alarms: ${OTHER_DESK} })\n`),
      'sem o installAmbiguousAlarm': without(INSTALL),
      'installAmbiguousAlarm depois do new KeyProof': without(INSTALL).replace(KEYPROOF, KEYPROOF + INSTALL),
      'installAmbiguousAlarm com null': real.replace(INSTALL, '  installAmbiguousAlarm(null)\n'),
      'installAmbiguousAlarm com outra mesa': real.replace(INSTALL, `  installAmbiguousAlarm(${OTHER_DESK})\n`),
      'installAmbiguousAlarm atrás de if': real.replace(INSTALL, "  if (process.env.X === '1') " + INSTALL.trimStart()),
      'KeyProof sem o contexto': real.replace(KEYPROOF, '  const keyProof = new KeyProof({ ...ctx, alarms: undefined })\n'),
      'sem o A1ExpiryWatch': without(WATCH),
      'A1ExpiryWatch sem o start': real.replace(WATCH, '  new A1ExpiryWatch(ctx.pool, alarms)\n'),
      'A1ExpiryWatch antes do listen': without(WATCH).replace(PORT, WATCH + PORT),
      'A1ExpiryWatch com outra mesa': real.replace(WATCH, `  const other = ${OTHER_DESK}\n  new A1ExpiryWatch(ctx.pool, other).start()\n`),
      'A1ExpiryWatch com outro pool': real.replace(WATCH, WATCH.replace('ctx.pool', 'ctx.db')),
      // as da P13 da nfe-api: outra partida por retorno antecipado (com listen por elemento), throw, process.exit e listen fora do main
      'retorno antecipado para outra partida': real
        .replace('async function main', "async function devMain() { const c = contextFromEnv(); const k = new KeyProof(c); await k.run(); createApp(c, k)['listen'](3003) }\nasync function main")
        .replace(ASSERT, "  if (process.env.NFSE_FAST_BOOT === '1') return devMain()\n" + ASSERT),
      'throw antecipado': real.replace(ASSERT, "  if (process.env.X === '1') throw new Error('x')\n" + ASSERT),
      'process.exit antecipado': real.replace(ASSERT, "  if (process.env.X === '1') process.exit(0)\n" + ASSERT),
      'listen por elemento fora do main': real + "\nfunction other(app: any) { app['listen'](1) }\n",
    }
    for (const [what, source] of Object.entries(mutations)) {
      expect([what, source !== real]).toEqual([what, true])
      expect([what, alarmBootFacts(source).holds]).toEqual([what, false])
    }
  })
})

describe('[pre-deploy] o item do alerta ao suporte (D-F259)', () => {
  const ITEM = 'alerta ao suporte (D-F259)'
  const STORAGE = path.join(os.tmpdir(), 'nfse-e2p2-pre-deploy-nao-existe')                 // falha rápido nos itens do arquivo fiscal
  const opts = { distDir: path.join(os.tmpdir(), 'nfse-e2p2-dist-nao-existe'), projectRoot: ROOT }
  const item = (env: NodeJS.ProcessEnv) => preDeployConfigItems({ STORAGE_PATH: STORAGE, ...env }, opts).find(i => i.item === ITEM)

  it('em produção sem as seis bloqueia e diz os nomes; porta ruim bloqueia; com as seis passa; nenhum valor sai no relatório', () => {
    expect(item({ NODE_ENV: 'production' })).toMatchObject({
      ok: false, blocking: true, detail: expect.stringMatching(/faltam as variáveis SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, OPS_ALERT_EMAIL$/),
    })
    expect(item(smtpEnv({ NODE_ENV: 'production', SMTP_PORT: '0' }))).toMatchObject({ ok: false, blocking: true, detail: expect.stringMatching(/SMTP_PORT fora de 1 a 65535/) })
    expect(item(smtpEnv({ NODE_ENV: 'production' }))).toMatchObject({ ok: true, blocking: false, detail: 'configurado (produção)' })
    const report = JSON.stringify([
      preDeployConfigItems({ STORAGE_PATH: STORAGE, ...smtpEnv({ NODE_ENV: 'production', SMTP_PORT: '0' }) }, opts),
      preDeployConfigItems({ STORAGE_PATH: STORAGE, ...smtpEnv({ NODE_ENV: 'production', OPS_ALERT_EMAIL: undefined }) }, opts),
    ])
    expect(report).not.toMatch(/SENHA-DE-TESTE|usuario-teste|smtp\.teste|teste\.invalid/)
  })

  it('fora de produção sem nada: passa sem bloquear (o alarme vai só ao log)', () => {
    expect(item({ NODE_ENV: 'development' })).toMatchObject({ ok: true, blocking: false, detail: 'não configurado (fora de produção: o alarme vai só ao log)' })
  })
})

describe('[alarme-teste] o alarme de teste da T7 (D-F267)', () => {
  const at = () => new Date(Date.UTC(2026, 11, 6, 12, 0, 0))

  it('com o canal certo: UM e-mail pelo canal, sent e código 0; nenhuma linha nem o texto levam valor das variáveis', async () => {
    const { sent, transport } = fakeTransport()
    const factory = jest.fn((_env: NodeJS.ProcessEnv) => transport)
    const r = await runAlarmTest(smtpEnv({ NODE_ENV: 'production' }), factory, at)
    expect(r.exitCode).toBe(0)
    expect(r.lines).toEqual(['Alerta ao suporte (D-F259): configurado (produção)', expect.stringMatching(/^Alarme de teste: sent — /)])
    expect(factory).toHaveBeenCalledTimes(1)
    expect(ALARM_TEST_SUBJECT).toBe('[nfse-api] alarme de teste')
    expect(sent).toEqual([{ from: 'alarme@teste.invalid', to: 'suporte@teste.invalid', subject: ALARM_TEST_SUBJECT, text: expect.stringContaining('2026-12-06T12:00:00.000Z') }])
    expect(JSON.stringify([r.lines, sent[0].text])).not.toMatch(/SENHA-DE-TESTE|usuario-teste|smtp\.teste/)
  })

  it('transporte que lança: failed e código 1, sem lançar; o log leva só o código e o assunto', async () => {
    const r = await runAlarmTest(smtpEnv({ NODE_ENV: 'production' }), () => fakeTransport({ fail: 'EAUTH' }).transport, at)
    expect(r.exitCode).toBe(1)
    expect(r.lines[1]).toMatch(/^Alarme de teste: failed — /)
    expect(warn).toHaveBeenCalledWith('Alerta ao suporte não enviado', { code: 'EAUTH', subject: ALARM_TEST_SUBJECT })
    expect(JSON.stringify([r.lines, warn.mock.calls])).not.toContain(MARK)
  })

  it('em produção sem as variáveis: o erro com os nomes e código 1; nada é enviado', async () => {
    const factory = jest.fn()
    const r = await runAlarmTest({ NODE_ENV: 'production', SMTP_PASSWORD: 'SENHA-DE-TESTE-NAO-PODE-VAZAR' }, factory, at)
    expect(r).toEqual({
      lines: ['Alerta ao suporte (D-F259): em produção faltam as variáveis SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_FROM, OPS_ALERT_EMAIL', 'Alarme de teste: não enviado.'],
      exitCode: 1,
    })
    expect(factory).not.toHaveBeenCalled()
  })

  it('fora de produção sem SMTP: log e código 1 (nada saiu)', async () => {
    const factory = jest.fn()
    const r = await runAlarmTest({ NODE_ENV: 'development' }, factory, at)
    expect(r.exitCode).toBe(1)
    expect(r.lines).toEqual(['Alerta ao suporte (D-F259): não configurado (fora de produção: o alarme vai só ao log)', expect.stringMatching(/^Alarme de teste: log — /)])
    expect(factory).not.toHaveBeenCalled()
  })

  it('o npm run alarme:teste roda o CLI compilado, que lê o .env primeiro e só chama a função', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    expect(pkg.scripts['alarme:teste']).toBe('node dist/alarm-test-cli.js')
    const cli = fs.readFileSync(path.join(ROOT, 'src', 'alarm-test-cli.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(cli.split('\n').find(l => l.trim() !== '' && !l.startsWith('//'))).toBe("import 'dotenv/config'")
    expect(cli.match(/runAlarmTest\(/g)).toHaveLength(1)
    expect(cli).toMatch(/runAlarmTest\(process\.env\)\.then\(/)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------------
// Conferência do backup (mudança 7, D-F271): banco falso PRÓPRIO, com pares de chave e certificado reais (o `stored-a1-fake.ts` sela bytes
// aleatórios e não responde ao SQL do `getCertificate`). O node-forge é só do teste (devDependencies); o `backup-check.ts` não o importa.
// ---------------------------------------------------------------------------------------------------------------------------------------
/** Um A1 de teste: par RSA real e certificado autoassinado. */
function makeA1(): { certPem: string; keyPem: string } {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const keyPem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string
  const fk = forge.pki.privateKeyFromPem(keyPem)
  const cert = forge.pki.createCertificate()
  cert.publicKey = forge.pki.setRsaPublicKey(fk.n, fk.e)
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 60_000)
  cert.validity.notAfter = new Date(Date.now() + 86_400_000)
  cert.setSubject([{ name: 'commonName', value: 'A1 de teste' }]); cert.setIssuer([{ name: 'commonName', value: 'A1 de teste' }])
  cert.sign(fk, forge.md.sha256.create())
  return { certPem: forge.pki.certificateToPem(cert), keyPem }
}

interface FakeA1 { institutionId: number; certificatePem: string | null; cipher: Buffer | null; iv: Buffer | null; tag: Buffer | null; version: number | null }

/** Dois pares gerados UMA vez (o node-forge assina em JS puro: segundos por par). Instituições diferentes podem dividir o par: cada uma
 *  sela com a sua `certificateAad`. O 2º par serve ao "certificado de outro par". */
let PAIRS: Array<{ certPem: string; keyPem: string }> = []

/** O A1 da institution, com a chave selada pelo anel e pela `certificateAad` dela. */
function sealedA1(ring: MasterKeyRing, institutionId: number, pair = PAIRS[0]): FakeA1 {
  const s = ring.seal(pair.keyPem, certificateAad(institutionId))
  return { institutionId, certificatePem: pair.certPem, cipher: s.cipher, iv: s.iv, tag: s.tag, version: s.version }
}

/** Responde ao SQL da lista, ao do `getCertificate` e ao do `serverOf`. `ghosts`: na lista, mas o `getCertificate` não devolve. */
function backupDb(rows: FakeA1[], ghosts: number[] = []) {
  const query = jest.fn(async (sql: string, values?: unknown[]): Promise<[any, any]> => {
    if (/@@hostname/.test(sql)) return [[{ host: 'host-da-copia', port: 3311, db: 'fiscal_api' }], []]
    if (/WHERE tb_institution_id = \?/.test(sql)) {
      const r = rows.find(x => x.institutionId === Number(values?.[0]))
      return [r ? [{ ...r, cnpj: null, subject: null, issuedBy: null, notBefore: null, notAfter: null, fingerprint256: null, userId: null }] : [], []]
    }
    if (/^\s*SELECT tb_institution_id\s+FROM tb_establishment_certificate/.test(sql)) {
      const ids = [...rows.filter(r => r.cipher !== null).map(r => r.institutionId), ...ghosts].sort((a, b) => a - b)
      return [ids.map(id => ({ tb_institution_id: id })), []]
    }
    throw new Error('SQL inesperado no banco falso')
  })
  return { query }
}

describe('[backup] a conferência que abre cada A1 vivo (D-F271)', () => {
  const ring = MasterKeyRing.of({ 1: randomBytes(32) })
  const otherRing = MasterKeyRing.of({ 1: randomBytes(32) })
  beforeAll(() => { PAIRS = [makeA1(), makeA1()] }, 120_000)

  it('3 A1 selados pelo anel certo: total 3, opened 3, failed vazio, código 0; as linhas dizem servidor, porta e banco LIDOS', async () => {
    const db = backupDb([sealedA1(ring, 11), sealedA1(ring, 12), sealedA1(ring, 13)])
    expect(await openEveryStoredA1(db, ring)).toEqual({ total: 3, opened: 3, failed: [] })
    const r = await runBackupCheck(db, ring)
    expect(r.exitCode).toBe(0)
    expect(r.lines[0]).toBe('Base lida: servidor host-da-copia, porta 3311, banco fiscal_api')
    expect(r.lines).toContain('A1 vivos com chave: 3 · abertos e coerentes com o certificado: 3 · falharam: 0')
    expect(await serverOf(db)).toEqual({ host: 'host-da-copia', port: 3311, database: 'fiscal_api' })
  })

  it('outro anel, certificado de outro par, cifra sem tag e linha que some: cada um com o seu código, e código 1', async () => {
    const mismatch = sealedA1(ring, 3)
    mismatch.certificatePem = PAIRS[1].certPem
    const db = backupDb([sealedA1(ring, 1), sealedA1(otherRing, 2), mismatch, { ...sealedA1(ring, 4), tag: null }], [5])
    expect(await openEveryStoredA1(db, ring)).toEqual({
      total: 5, opened: 1,
      failed: [
        { institutionId: 2, code: 'KEY_NOT_OPENED' }, { institutionId: 3, code: 'KEY_CERT_MISMATCH' },
        { institutionId: 4, code: 'KEY_INCOMPLETE' }, { institutionId: 5, code: 'NO_CERTIFICATE' },
      ],
    })
    const r = await runBackupCheck(db, ring)
    expect(r.exitCode).toBe(1)
    for (const line of ['institution 2: KEY_NOT_OPENED', 'institution 3: KEY_CERT_MISMATCH', 'institution 4: KEY_INCOMPLETE', 'institution 5: NO_CERTIFICATE']) {
      expect([line, r.lines.some(l => l.trimStart().startsWith(line))]).toEqual([line, true])
    }
    expect(r.lines[r.lines.length - 1]).toBe('O backup NÃO está provado: veja acima.')
  })

  it('certificado nulo na linha é NO_CERTIFICATE; anel vazio = todos KEY_NOT_OPENED e a linha diz que a chave-mestra está ausente', async () => {
    const db = backupDb([{ ...sealedA1(ring, 7), certificatePem: null }, sealedA1(ring, 8)])
    expect((await openEveryStoredA1(db, ring)).failed).toEqual([{ institutionId: 7, code: 'NO_CERTIFICATE' }])
    const empty = MasterKeyRing.fromEnv({})
    const r = await runBackupCheck(backupDb([sealedA1(ring, 8)]), empty)
    expect(r.exitCode).toBe(1)
    expect(r.lines).toContain('Chave-mestra: AUSENTE (FISCAL_MASTER_KEYS) — nenhum A1 abre')
    expect(r.lines).toContain('  institution 8: KEY_NOT_OPENED — a chave-mestra deste servidor não abre (versão fora do anel ou chave errada)')
  })

  it('nenhum A1 vivo com chave: total 0 e código 1 (a conferência não prova nada)', async () => {
    const r = await runBackupCheck(backupDb([]), ring)
    expect(r.exitCode).toBe(1)
    expect(r.lines).toContain('A1 vivos com chave: 0 · abertos e coerentes com o certificado: 0 · falharam: 0')
    expect(r.lines.some(l => l.startsWith('Nenhum A1 vivo com chave nesta base'))).toBe(true)
  })

  it('o Buffer aberto é zerado depois da conferência, também quando a chave não casa com o certificado', async () => {
    const mismatch = sealedA1(ring, 22)
    mismatch.certificatePem = PAIRS[1].certPem
    const opened: Buffer[] = []
    const realOpen = ring.open.bind(ring)
    const spy = jest.spyOn(ring, 'open').mockImplementation((sealed, aad) => { const b = realOpen(sealed, aad); opened.push(b); return b })
    const fill = jest.spyOn(Buffer.prototype, 'fill')
    await openEveryStoredA1(backupDb([sealedA1(ring, 21), mismatch]), ring)
    spy.mockRestore()
    expect(opened).toHaveLength(2)
    for (const b of opened) {
      expect(b.length).toBeGreaterThan(0)
      expect(b.every(x => x === 0)).toBe(true)
      expect(fill.mock.calls.some((c, i) => fill.mock.contexts[i] === b && c[0] === 0)).toBe(true)
    }
  })

  it('a saída nunca leva o PEM nem a chave; o SQL da lista projeta só a institution, com o filtro da linha viva com chave', async () => {
    const pair = PAIRS[0]
    const db = backupDb([sealedA1(ring, 31, pair), sealedA1(otherRing, 32)])
    const r = await runBackupCheck(db, ring)
    const out = JSON.stringify([r, await openEveryStoredA1(db, ring)])
    expect(out).not.toMatch(/BEGIN|PRIVATE KEY|CERTIFICATE-----/)
    expect(out).not.toContain(pair.keyPem.split('\n')[1])
    const list = String(db.query.mock.calls.find(c => /^\s*SELECT tb_institution_id\s+FROM/.test(String(c[0])))?.[0]).replace(/\s+/g, ' ').trim()
    expect(list).toBe("SELECT tb_institution_id FROM tb_establishment_certificate WHERE deleted = 'N' AND private_key_cipher IS NOT NULL ORDER BY tb_institution_id")
  })

  it('base que não responde: a conferência rejeita (o CLI sai 1), sem relatório falso', async () => {
    const down = { query: jest.fn(async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }) }
    await expect(runBackupCheck(down, ring)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('o npm run backup:conferir roda o CLI compilado, que lê o .env primeiro, chama a função e fecha o pool', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    expect(pkg.scripts['backup:conferir']).toBe('node dist/backup-check-cli.js')
    const cli = fs.readFileSync(path.join(ROOT, 'src', 'backup-check-cli.ts'), 'utf8').replace(/\r\n/g, '\n')
    expect(cli.split('\n').find(l => l.trim() !== '' && !l.startsWith('//'))).toBe("import 'dotenv/config'")
    expect(cli).toMatch(/await runBackupCheck\(pool, keyring\)/)
    expect(cli).toMatch(/finally \{\s*await pool\.end\(\)\s*\}/)
    const src = fs.readFileSync(path.join(ROOT, 'src', 'backup-check.ts'), 'utf8')
    expect(src).not.toMatch(/node-forge/)
  })
})
