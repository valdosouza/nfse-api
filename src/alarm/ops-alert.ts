// DEPLOY.E2.P2 (D-F259, D-F269 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md` no Vault): o canal
// do ALARME ao suporte da Setes. Cópia da peça da nfe-api (`nfe-api/src/mail/ops-alert.ts`, D-NE237) com quatro diferenças: o prefixo
// `[nfse-api]` (quem monta o assunto é a mesa); produção pela `isProductionEnv` daqui (regra única, `environment.ts`); o envio devolve
// `sent`/`log`/`failed` (a mesa precisa saber se o aviso saiu — D-F260/D-F262); e nenhum log leva o texto do e-mail nem o erro solto
// (cerca `adversarial-r20-gate`). Sai pelo SMTP da SETES, em variáveis do `.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
// `SMTP_PASSWORD`, `SMTP_FROM`), para o `OPS_ALERT_EMAIL`. Em PRODUÇÃO o boot recusa subir sem as seis; fora dela, sem SMTP, o alarme
// vai só ao log. O valor das variáveis nunca vai a log, a erro nem a resposta. A peça comum no núcleo fica no Futuro (D-GP55).
import nodemailer from 'nodemailer'
import { logger } from 'fiscal-api'
import { isProductionEnv } from '../environment'

/** O que o canal usa do transporte (o do nodemailer, ou um falso nos testes). */
export interface MailTransport {
  sendMail(mail: { from: string; to: string; subject: string; text: string }): Promise<unknown>
}

export const OPS_ALERT_VARS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'OPS_ALERT_EMAIL'] as const

/** `sent` = o e-mail saiu; `log` = sem SMTP (fora de produção), o aviso é a linha do log; `failed` = o envio falhou. */
export type OpsAlertOutcome = 'sent' | 'log' | 'failed'
export type OpsAlert = (subject: string, text: string) => Promise<OpsAlertOutcome>

const present = (env: NodeJS.ProcessEnv, name: string): boolean => String(env[name] ?? '').trim() !== ''

/** As variáveis que faltam (os NOMES, nunca os valores). */
export const missingOpsAlertVars = (env: NodeJS.ProcessEnv): string[] => OPS_ALERT_VARS.filter(n => !present(env, n))

/** `SMTP_PORT` presente e fora de 1 a 65535 (o nodemailer trocaria a porta inválida pela 587, calado). */
const badOpsAlertPort = (env: NodeJS.ProcessEnv): boolean => {
  const port = Number(env.SMTP_PORT)
  return present(env, 'SMTP_PORT') && !(Number.isInteger(port) && port >= 1 && port <= 65535)
}

/** O canal está pronto: as seis presentes e a porta válida — a MESMA regra da conferência e do envio (gates de 2026-12-06, L2). */
export const opsAlertReady = (env: NodeJS.ProcessEnv): boolean => missingOpsAlertVars(env).length === 0 && !badOpsAlertPort(env)

/**
 * A conferência do boot e do pre-deploy: em produção, faltar qualquer das seis recusa (diz os nomes que faltam); a porta tem de ser um
 * inteiro de 1 a 65535. Fora de produção devolve o estado em texto (configurado, ou "só no log"), sem valor nenhum.
 */
export function assertOpsAlertConfigured(env: NodeJS.ProcessEnv): string {
  const missing = missingOpsAlertVars(env)
  const badPort = badOpsAlertPort(env)
  if (isProductionEnv(env.NODE_ENV)) {
    if (missing.length > 0) throw new Error(`Alerta ao suporte (D-F259): em produção faltam as variáveis ${missing.join(', ')}`)
    if (badPort) throw new Error('Alerta ao suporte (D-F259): SMTP_PORT fora de 1 a 65535')
    return 'configurado (produção)'
  }
  if (missing.length === OPS_ALERT_VARS.length) return 'não configurado (fora de produção: o alarme vai só ao log)'
  if (missing.length > 0 || badPort) {
    logger.warn(`Alerta ao suporte: configuração incompleta (faltam ${missing.join(', ') || '—'}) — fora de produção o alarme vai só ao log`)
  }
  return opsAlertReady(env) ? 'configurado' : 'incompleto (só no log)'
}

/** O transporte real: porta 465 = TLS implícito; qualquer outra = STARTTLS exigido (nunca texto puro); prazos curtos; TLS ≥ 1.2. */
export function realOpsTransport(env: NodeJS.ProcessEnv): MailTransport {
  const port = Number(env.SMTP_PORT)
  return nodemailer.createTransport({
    host: String(env.SMTP_HOST).trim(), port, secure: port === 465, requireTLS: port !== 465,
    auth: { user: String(env.SMTP_USER), pass: String(env.SMTP_PASSWORD) },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, tls: { minVersion: 'TLSv1.2' },
  })
}

/**
 * O emissor do alarme (montado UMA vez no boot). Sem as seis variáveis, ou com a porta inválida: `log` (o aviso é a linha `[ALARME …]`
 * da mesa). Nunca lança.
 * Os logs daqui levam só o assunto e, na falha, o `code` do erro — nunca o texto do e-mail (a nfe-api leva o `text`, `ops-alert.ts:53`).
 */
export function createOpsAlert(
  env: NodeJS.ProcessEnv, createTransport: (env: NodeJS.ProcessEnv) => MailTransport = realOpsTransport,
): OpsAlert {
  return async (subject, text) => {
    if (!opsAlertReady(env)) {
      logger.warn('Alerta ao suporte só no log (sem SMTP)', { subject })
      return 'log'
    }
    try {
      await createTransport(env).sendMail({ from: String(env.SMTP_FROM).trim(), to: String(env.OPS_ALERT_EMAIL).trim(), subject, text })
      return 'sent'
    } catch (e) {
      logger.warn('Alerta ao suporte não enviado', { code: String((e as { code?: unknown } | null)?.code ?? 'UNKNOWN'), subject })
      return 'failed'
    }
  }
}
