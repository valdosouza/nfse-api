// DEPLOY.E2.P2 (D-F260, D-F262, D-F270 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md` no Vault): a
// MESA de alarmes — uma por processo, criada no boot (`server.ts`) e passada a quem alarma. Guarda só a CONTAGEM para saber quando
// avisar (nada é controlado por ela): aviso na 1ª ocorrência de cada chave e, enquanto repetir, um resumo a cada 6 h (na próxima
// ocorrência depois das 6 h — sem temporizador). Todo aviso sai pelo canal da D-F259 (`ops-alert.ts`) dentro do teto de 20 e-mails por
// hora por instância (janela DESLIZANTE): passou, a ocorrência fica RETIDA (avisa na seguinte) e sai UM e-mail de transbordo, que só
// volta a sair 60 min depois do último. `log` (sem SMTP, fora de produção) conta como avisado e não gasta o teto; `failed` gasta o teto
// e desfaz a marca (a próxima ocorrência tenta de novo). A chave é marcada ANTES de esperar o envio: a 2ª ocorrência durante o envio só
// agrega. O log é o `logger` do núcleo direto (a cerca `adversarial-r20-gate` só enxerga `logger.info/warn/error(`), e a linha
// `[ALARME …]` leva só o kind, a chave e as contagens — nunca o texto do e-mail. Nunca lança.
import { logger } from 'fiscal-api'
import type { OpsAlert, OpsAlertOutcome } from './ops-alert'

/** `FISCO` = ambíguo com causa da lista (D-F98); `DEFEITO` = a causa `nao-classificada`; `CHAVE` = prova da chave-mestra; `WORKER` =
 *  rodízio; `A1` = vencimento do certificado. */
export type AlarmKind = 'FISCO' | 'DEFEITO' | 'CHAVE' | 'WORKER' | 'A1'

/** O que quem alarma sabe e pode dizer: ids, causa, código, versão, contagens — nunca mensagem de erro, chave de acesso nem segredo. */
export interface AlarmNotice {
  readonly subject: string
  readonly lines: readonly string[]
}

/** D-F260: o resumo da MESMA chave sai, no máximo, a cada 6 h. */
export const ALARM_REPEAT_MS = 6 * 3_600_000
/** D-F262: o teto de e-mails por instância na janela. */
export const ALARM_MAIL_BUDGET = 20
/** D-F262: a janela do teto — deslizante (as tentativas dos últimos 60 min). */
export const ALARM_BUDGET_WINDOW_MS = 3_600_000
/** A memória tem teto de chaves: ataque de chaves distintas não cresce o processo. */
export const ALARM_MAX_KEYS = 5000

/** O que aconteceu com UM aviso: o resultado do canal, ou `retido` pelo teto. */
export type AlarmOutcome = OpsAlertOutcome | 'retido'

interface Entry {
  readonly kind: AlarmKind
  readonly key: string
  count: number
  first: number
  last: number
  /** quando o último aviso foi dado (ou está em curso); `null` = nunca avisou */
  notifiedAt: number | null
}

const iso = (ms: number): string => new Date(ms).toISOString()
const errCode = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? 'UNKNOWN')

export interface AlarmDeskOptions {
  /** O canal (D-F259). Sem ele, todo aviso é só a linha do log (`log`). */
  readonly send?: OpsAlert
  /** Relógio (os testes avançam o tempo). */
  readonly now?: () => number
}

export class AlarmDesk {
  private readonly send: OpsAlert | null
  private readonly now: () => number
  /** por `kind|chave`, em ordem da última ocorrência (a mais antiga primeiro) */
  private readonly entries = new Map<string, Entry>()
  /** instantes das tentativas de e-mail na janela (D-F262) */
  private attempts: number[] = []
  private lastOverflowAt: number | null = null
  private readonly pending = new Set<Promise<unknown>>()

  constructor(opts: AlarmDeskOptions = {}) {
    this.send = opts.send ?? null
    this.now = opts.now ?? Date.now
  }

  /**
   * Uma ocorrência da `key`: agrega (1ª, última, contagem) e avisa na 1ª e depois só com 6 h desde o último aviso. Devolve se avisou
   * (`sent` ou `log`). Quem chama NÃO espera (`void desk.occur(…)`): os prazos do transporte somam até 60 s.
   */
  occur(kind: AlarmKind, key: string, notice: AlarmNotice): Promise<boolean> {
    return this.track(this.occurNow(kind, key, notice))
  }

  /** Um aviso sem agregação (o vencimento do A1, cuja faixa decide quando avisar). Passa pelo teto. Devolve se avisou. */
  notify(kind: AlarmKind, notice: AlarmNotice): Promise<boolean> {
    return this.track(this.notifyNow(kind, notice))
  }

  /** Para os testes: espera todo aviso em curso. */
  async settle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending])
  }

  private track(p: Promise<boolean>): Promise<boolean> {
    this.pending.add(p)
    p.finally(() => { this.pending.delete(p) }).catch(() => undefined)   // nunca rejeição sem tratador (gate socrático L7)
    return p
  }

  private async occurNow(kind: AlarmKind, key: string, notice: AlarmNotice): Promise<boolean> {
    let entry: Entry | undefined
    let previous: number | null = null
    let marked = -1
    try {
      const now = this.now()
      const id = `${kind}|${key}`
      entry = this.entries.get(id)
      if (entry) this.entries.delete(id)                         // volta ao fim: a ordem do Map é a da última ocorrência
      else entry = { kind, key, count: 0, first: now, last: now, notifiedAt: null }
      entry.count += 1
      entry.last = now
      this.entries.set(id, entry)
      this.prune(now)
      if (entry.notifiedAt !== null && now - entry.notifiedAt < ALARM_REPEAT_MS) return false
      previous = entry.notifiedAt
      entry.notifiedAt = marked = now                            // marcada ANTES de esperar o envio (§3 da ficha)
      const lines = [...notice.lines, '', `ocorrências: ${entry.count}`, `1ª vez: ${iso(entry.first)}`, `última: ${iso(entry.last)}`]
      const outcome = await this.deliver(kind, notice.subject, lines, { key, count: entry.count, first: iso(entry.first), last: iso(entry.last) })
      if (outcome === 'failed' || outcome === 'retido') {
        if (entry.notifiedAt === marked) entry.notifiedAt = previous   // não avisou: a próxima ocorrência tenta de novo
        return false
      }
      return true
    } catch (e) {
      if (entry && entry.notifiedAt === marked) entry.notifiedAt = previous
      logger.warn('Alarme não processado', { code: errCode(e), kind })
      return false
    }
  }

  private async notifyNow(kind: AlarmKind, notice: AlarmNotice): Promise<boolean> {
    try {
      const outcome = await this.deliver(kind, notice.subject, notice.lines, { key: null, count: 1 })
      return outcome === 'sent' || outcome === 'log'
    } catch (e) {
      logger.warn('Alarme não processado', { code: errCode(e), kind })
      return false
    }
  }

  /** O aviso: pelo teto (D-F262), pelo canal (D-F259) e a linha `[ALARME <kind>]` no log, com o resultado. */
  private async deliver(kind: AlarmKind, subject: string, lines: readonly string[], fields: Record<string, unknown>): Promise<AlarmOutcome> {
    const now = this.now()
    let outcome: AlarmOutcome
    if (!this.send) {
      outcome = 'log'
    } else {
      this.attempts = this.attempts.filter(t => now - t < ALARM_BUDGET_WINDOW_MS)
      if (this.attempts.length >= ALARM_MAIL_BUDGET) {
        outcome = 'retido'
      } else {
        this.attempts.push(now)                                  // gasto ANTES do envio: dois avisos ao mesmo tempo não furam o teto
        const text = ['Alarme da nfse-api (D-F259).', '', ...lines].join('\n')
        outcome = await this.send(`[nfse-api] ${kind}: ${subject}`, text)
        if (outcome === 'log') {                                 // sem SMTP: a linha do log é o aviso — não gasta o teto
          const at = this.attempts.lastIndexOf(now)
          if (at >= 0) this.attempts.splice(at, 1)
        }
      }
    }
    logger.warn(`[ALARME ${kind}] ${subject}`, { ...fields, outcome })
    if (outcome === 'retido') await this.overflow(now)
    return outcome
  }

  /** O transbordo: o 21º e-mail, fora das 20; sai uma vez e só de novo 60 min depois do último. */
  private async overflow(now: number): Promise<void> {
    if (!this.send) return
    if (this.lastOverflowAt !== null && now - this.lastOverflowAt < ALARM_BUDGET_WINDOW_MS) return
    const previous = this.lastOverflowAt
    this.lastOverflowAt = now                                    // marcado ANTES: dois retidos ao mesmo tempo não mandam dois transbordos
    const outcome = await this.send(
      '[nfse-api] TRANSBORDO: teto de alarmes por hora atingido',
      [
        'Alarme da nfse-api (D-F262).', '',
        `O teto de ${ALARM_MAIL_BUDGET} e-mails de alarme por hora desta instância foi atingido.`,
        'Os próximos alarmes vão só ao log (linhas [ALARME …]) até a janela abrir; cada um avisa por e-mail na ocorrência seguinte.',
      ].join('\n'),
    )
    if (outcome === 'failed') this.lastOverflowAt = previous     // o transbordo que falhou tenta de novo no próximo retido (gates, L4)
    logger.warn('[ALARME TRANSBORDO] teto de e-mails por hora atingido', { budget: ALARM_MAIL_BUDGET, outcome })
  }

  /** Teto de chaves: primeiro as que não repetem há 6 h, depois as mais antigas (a ordem do Map é a da última ocorrência). */
  private prune(now: number): void {
    if (this.entries.size <= ALARM_MAX_KEYS) return
    for (const [id, e] of this.entries) if (now - e.last >= ALARM_REPEAT_MS) this.entries.delete(id)
    for (const id of this.entries.keys()) {
      if (this.entries.size <= ALARM_MAX_KEYS) break
      this.entries.delete(id)
    }
  }
}
