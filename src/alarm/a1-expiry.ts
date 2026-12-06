// DEPLOY.E2.P2.T2 (§12.7 linha F3; D-F261, D-F268, D-F270, D-F273 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md`
// no Vault): o alerta de VENCIMENTO do A1 pela data GRAVADA (`tb_establishment_certificate.not_after`, UTC, com índice — migration 001
// do núcleo), sem decifrar nada: não há anel aqui. Olha TODO A1 vivo do cofre (`deleted='N'`, com chave guardada — D-F268: o A1 é do
// estabelecimento e serve às duas famílias, inclusive a quem só emite NF-e), na partida e a cada 24 h. Faixas 30, 15 e 7 dias: 1 aviso
// por institution ao ENTRAR em cada faixa (a faixa guardada é por institution × `not_after`: o A1 renovado recomeça). Vencido e "sem
// data de validade" repetem a cada 24 h (D-F273, abaixo). Aviso retido ou que falhou não grava a faixa (tenta de novo). A leitura que falha vai
// ao log e à mesa (`A1_EXPIRY_CHECK_FAILED`, D-F270) e não derruba nada; a que não responde em 5 min conta como falha (gate adversarial L6:
// uma consulta presa seguraria a rodada e a vigilância pararia calada). Ordem dos avisos (gate socrático M1): as ENTRADAS em faixa
// (uma vez cada) antes dos repetidos, a faixa mais grave primeiro; os repetidos (vencido, sem data) por quem está há mais tempo sem
// e-mail — com o teto da D-F262 cheio, os vencidos de id baixo não prendem para sempre o aviso de faixa de outro cliente, e o
// repetido retido hoje vai à frente na verificação seguinte. D-F273 (Valdo, 2026-12-06, "Tenta de novo em 1 h" — gate adversarial M3):
// aviso que não saiu (retido pelo teto ou falha) faz a verificação rodar de novo 1 h depois, até sair — numa enxurrada do fisco o teto
// fica cheio o dia todo e a verificação diária acharia a janela cheia de novo. Por isso o vencido e o "sem data" repetem 24 h depois do
// último aviso que SAIU (não a cada verificação), com 1 h de folga: o avisado pela nova tentativa de 1 h não pula o dia seguinte.
import { logger } from 'fiscal-api'
import type { Queryable } from 'fiscal-api'
import type { AlarmDesk, AlarmNotice } from './alarm-desk'

/** D-F261: as faixas, da mais leve à mais grave. */
export const A1_EXPIRY_BANDS_DAYS = [30, 15, 7] as const
/** D-F261: na partida e a cada 24 h. */
export const A1_EXPIRY_CHECK_INTERVAL_MS = 24 * 3_600_000
export const A1_EXPIRY_CHECK_FAILED = 'A1_EXPIRY_CHECK_FAILED'
/** Gate adversarial L6: a leitura sem resposta neste prazo conta como falha (D-F270). Mesmo prazo da prova da chave. */
export const A1_EXPIRY_READ_DEADLINE_MS = 5 * 60_000
/** D-F273: aviso que não saiu → a verificação roda de novo depois deste tempo. */
export const A1_EXPIRY_RETRY_MS = 3_600_000
/** D-F273: o vencido e o "sem data" repetem 24 h depois do último aviso que saiu, menos a folga de 1 h da nova tentativa. */
export const A1_EXPIRY_REPEAT_MS = A1_EXPIRY_CHECK_INTERVAL_MS - A1_EXPIRY_RETRY_MS

const DAY_MS = 86_400_000
const WINDOW_DAYS = A1_EXPIRY_BANDS_DAYS[0]

export interface NearExpiry {
  readonly institutionId: number
  /** `null` = A1 vivo com chave e sem data de validade gravada (a coluna aceita NULL) */
  readonly notAfter: Date | null
}

/**
 * Os A1 vivos com chave que vencem em até 30 dias (ou já venceram), e os sem data. Só `tb_institution_id` e `not_after` na projeção:
 * nenhuma coluna da chave é lida. Sem junção nem filtro de modelo ou habilitação (D-F268).
 */
export async function certificatesNearExpiry(q: Queryable, now: number): Promise<NearExpiry[]> {
  const [rows] = await q.query(
    `SELECT tb_institution_id, not_after
       FROM tb_establishment_certificate
      WHERE deleted = 'N' AND private_key_cipher IS NOT NULL AND (not_after IS NULL OR not_after <= ?)
      ORDER BY tb_institution_id`,
    [new Date(now + WINDOW_DAYS * DAY_MS)],
  )
  return (rows as Array<{ tb_institution_id: unknown; not_after: unknown }>).map(r => ({
    institutionId: Number(r.tb_institution_id),
    notAfter: r.not_after == null ? null : new Date(r.not_after as string | Date),
  }))
}

/** Dias restantes → a faixa: ≤ 0 vencido; ≤ 7; ≤ 15; ≤ 30 (exatamente 30 já é a 30; exatamente 0 já é vencido); além disso, nenhuma. */
export function expiryBand(notAfterMs: number, now: number): 'vencido' | 7 | 15 | 30 | null {
  const days = (notAfterMs - now) / DAY_MS
  if (days <= 0) return 'vencido'
  if (days <= 7) return 7
  if (days <= 15) return 15
  if (days <= 30) return 30
  return null
}

const errCode = (e: unknown): string => String((e as { code?: unknown } | null)?.code ?? 'UNKNOWN')

/** A promessa com prazo: sem resposta em `ms`, rejeita com `A1_EXPIRY_READ_TIMEOUT` (a consulta presa segue, mas não segura a rodada). */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('sem resposta'), { code: 'A1_EXPIRY_READ_TIMEOUT' })), ms)
    timer.unref()
  })
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer))
}

export class A1ExpiryWatch {
  private readonly now: () => number
  /** a faixa já avisada por institution, presa ao `not_after` do A1 de então */
  private readonly bands = new Map<number, { notAfter: number; band: 7 | 15 | 30 }>()
  /** quando saiu o último aviso repetido (vencido ou sem data) de cada institution — a ordem dos repetidos */
  private readonly repeated = new Map<number, number>()
  private readonly deadlineMs: number
  private timer: NodeJS.Timeout | null = null
  private retryTimer: NodeJS.Timeout | null = null
  private running: Promise<void> | null = null

  constructor(private readonly q: Queryable, private readonly desk: AlarmDesk, opts: { now?: () => number; deadlineMs?: number } = {}) {
    this.now = opts.now ?? Date.now
    this.deadlineMs = opts.deadlineMs ?? A1_EXPIRY_READ_DEADLINE_MS
  }

  /** Uma verificação (verificação em curso → a mesma). Nunca lança. */
  check(): Promise<void> {
    if (!this.running) this.running = this.round().finally(() => { this.running = null })
    return this.running
  }

  private async round(): Promise<void> {
    const now = this.now()
    let rows: NearExpiry[]
    try {
      rows = await withDeadline(certificatesNearExpiry(this.q, now), this.deadlineMs)
    } catch (e) {
      logger.error('Vencimento do A1: a leitura falhou (D-F270 — alarme, não queda)', { code: A1_EXPIRY_CHECK_FAILED, errCode: errCode(e) })
      void this.desk.occur('A1', A1_EXPIRY_CHECK_FAILED, {
        subject: 'a verificação do vencimento dos A1 não rodou',
        lines: [
          'A leitura diária do vencimento dos certificados A1 falhou (D-F270): nenhum aviso de vencimento sai enquanto ela não voltar.',
          '', `Código: ${errCode(e)}`, '', `Veja o log da nfse-api com o código ${A1_EXPIRY_CHECK_FAILED}.`,
        ],
      })
      return
    }
    const seen = new Set<number>()
    const entries: Array<{ institutionId: number; at: number; band: 7 | 15 | 30 }> = []
    const repeats: Array<{ institutionId: number; at: number | null }> = []
    for (const { institutionId, notAfter } of rows) {
      seen.add(institutionId)
      if (notAfter === null || Number.isNaN(notAfter.getTime())) { repeats.push({ institutionId, at: null }); continue }
      const at = notAfter.getTime()
      const band = expiryBand(at, now)
      if (band === null) continue
      if (band === 'vencido') { repeats.push({ institutionId, at }); continue }
      const previous = this.bands.get(institutionId)
      if (previous && previous.notAfter === at && previous.band <= band) continue   // esta faixa (ou uma mais grave) já foi avisada
      entries.push({ institutionId, at, band })
    }
    const lastSent = (id: number) => this.repeated.get(id) ?? -1
    entries.sort((a, b) => a.band - b.band || a.institutionId - b.institutionId)
    const due = repeats.filter(r => !this.repeated.has(r.institutionId) || now - lastSent(r.institutionId) >= A1_EXPIRY_REPEAT_MS)
    due.sort((a, b) => lastSent(a.institutionId) - lastSent(b.institutionId) || a.institutionId - b.institutionId)
    let held = false
    for (const { institutionId, at, band } of entries) {
      await this.safely(institutionId, async () => {
        const ok = await this.desk.notify('A1', notice(institutionId, `vence em até ${band} dias`, at, now,
          'Renove o certificado A1 antes do vencimento e grave o novo.'))
        if (ok) this.bands.set(institutionId, { notAfter: at, band })
        else held = true
      })
    }
    for (const { institutionId, at } of due) {
      await this.safely(institutionId, async () => {
        const ok = await this.desk.notify('A1', at === null
          ? notice(institutionId, 'sem data de validade', null, null,
            'O A1 está gravado sem data de validade: o vencimento não tem como ser vigiado. Confira e grave o certificado de novo.')
          : notice(institutionId, 'VENCIDO', at, now, 'O A1 venceu: a emissão com ele para. Renove o certificado e grave o novo.'))
        if (ok) this.repeated.set(institutionId, now)
        else held = true
      })
    }
    if (held) this.retryLater()
    for (const memory of [this.bands, this.repeated]) {
      for (const id of [...memory.keys()]) if (!seen.has(id)) memory.delete(id)   // renovado para longe ou apagado
    }
  }

  private async safely(institutionId: number, fn: () => Promise<void>): Promise<void> {
    try {
      await fn()
    } catch (e) {
      logger.warn('Vencimento do A1: aviso não processado', { code: errCode(e), institutionId })
      this.retryLater()
    }
  }

  /** D-F273: uma nova verificação 1 h depois (uma só pendente; o timer não segura o processo). */
  private retryLater(): void {
    if (this.retryTimer) return
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.check() }, A1_EXPIRY_RETRY_MS)
    this.retryTimer.unref()
  }

  /** Na partida e a cada 24 h; o timer não segura o processo. */
  start(): void {
    if (this.timer) return
    void this.check()
    this.timer = setInterval(() => { void this.check() }, A1_EXPIRY_CHECK_INTERVAL_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.timer = null
    this.retryTimer = null
  }
}

function notice(institutionId: number, what: string, notAfter: number | null, now: number | null, advice: string): AlarmNotice {
  const days = notAfter !== null && now !== null ? Math.ceil((notAfter - now) / DAY_MS) : null
  return {
    subject: `A1 da institution ${institutionId} — ${what}`,
    lines: [
      advice, '',
      `Institution: ${institutionId}`,
      `Validade (not_after, UTC): ${notAfter === null ? '—' : new Date(notAfter).toISOString()}`,
      `Dias restantes: ${days === null ? '—' : days}`,
    ],
  }
}
