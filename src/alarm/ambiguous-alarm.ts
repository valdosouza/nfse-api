// DEPLOY.E2.P2.T1 (D-F87, D-F91, D-F94, D-F95, D-F98, D-F100, D-F260 — ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md`
// no Vault): o alarme "Fisco ambíguo persistente". O `logAmbiguousFiscal` (`nfse/transmission.ts`) loga e chama `reportAmbiguousAlarm`
// com a MESMA causa do log; a mesa (`alarm-desk.ts`) agrega por institution × nota × causa × origem e avisa na 1ª e a cada 6 h. A causa
// `nao-classificada` (produtor sem marca) é DEFEITO do código, com assunto próprio. O aviso leva só ids, a origem, o CÓDIGO (que chega
// do `err.code` — este arquivo nunca escreve o literal: a cerca `adversarial-r19-gate` classifica todo uso dele) e a causa da lista
// FECHADA: nunca a mensagem do erro, o Id do DPS, a chave de acesso nem a resposta (D-F94, D-F98, D-F100). Quem chama não espera.
import type { AlarmDesk } from './alarm-desk'

let desk: AlarmDesk | null = null

/** O boot instala a mesa do processo (`server.ts`); `null` desinstala (testes). Sem mesa instalada, o alarme é só o log. */
export function installAmbiguousAlarm(next: AlarmDesk | null): void {
  desk = next
}

export interface AmbiguousAlarmAt {
  readonly institutionId: number
  readonly invoiceId: number
  readonly attempt?: number | null
  readonly lastKind?: string | null
}

/** Um ambíguo já logado: avisa o suporte pela mesa (sem esperar o envio). */
export function reportAmbiguousAlarm(origin: string, at: AmbiguousAlarmAt, code: string, cause: string): void {
  const current = desk
  if (!current) return
  const defect = cause === 'nao-classificada'
  const where = `institution ${at.institutionId}, nota ${at.invoiceId}`
  const subject = defect ? `ambíguo sem causa classificada (defeito do código) — ${where}` : `Fisco ambíguo persistente — ${where}`
  const lines = [
    defect
      ? 'O fisco deu resposta ambígua e o produtor do erro não marcou a causa (D-F98): é defeito do código da nfse-api.'
      : 'O fisco deu resposta ambígua e a nota não pôde ser concluída (D-F87: nada foi gravado).',
    '',
    `Institution: ${at.institutionId}`,
    `Nota: ${at.invoiceId}`,
    `Tentativa: ${at.attempt ?? '—'}`,
    `Última voz: ${at.lastKind ?? '—'}`,
    `Origem: ${origin}`,
    `Código: ${code}`,
    `Causa: ${cause}`,
    '',
    'Veja o log "Fisco ambíguo persistente" da nfse-api com a institution e a nota acima.',
  ]
  void current.occur(defect ? 'DEFEITO' : 'FISCO', `${at.institutionId}|${at.invoiceId}|${cause}|${origin}`, { subject, lines })
}
