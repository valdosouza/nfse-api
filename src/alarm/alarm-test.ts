// DEPLOY.E2.P2.T7 (D-F267 — Valdo, 2026-12-06; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md` no Vault): o "alarme de
// teste" — UM e-mail pelo MESMO canal do alarme ao suporte (`createOpsAlert`), para a conferência no servidor depois do deploy
// (`npm run alarme:teste`). Diz o estado da configuração (sem valor nenhum) e o resultado `sent`/`log`/`failed`; código 0 só com `sent`.
// Em produção sem as seis variáveis, o erro (com os NOMES que faltam) vira linha e código 1 — nada é enviado. O CLI só chama esta função.
import { assertOpsAlertConfigured, createOpsAlert, realOpsTransport } from './ops-alert'
import type { MailTransport, OpsAlertOutcome } from './ops-alert'

export const ALARM_TEST_SUBJECT = '[nfse-api] alarme de teste'

const OUTCOME_TEXT: Record<OpsAlertOutcome, string> = {
  sent:   'sent — o e-mail saiu para o OPS_ALERT_EMAIL: confira que chegou ao suporte',
  log:    'log — sem SMTP configurado: nada foi enviado (fora de produção o alarme vai só ao log)',
  failed: 'failed — o envio falhou (o código do erro está no log): confira servidor, porta, usuário e senha do SMTP',
}

export async function runAlarmTest(
  env: NodeJS.ProcessEnv,
  createTransport: (env: NodeJS.ProcessEnv) => MailTransport = realOpsTransport,
  now: () => Date = () => new Date(),
): Promise<{ lines: string[]; exitCode: number }> {
  let state: string
  try {
    state = assertOpsAlertConfigured(env)
  } catch (err) {
    return { lines: [err instanceof Error ? err.message : String(err), 'Alarme de teste: não enviado.'], exitCode: 1 }
  }
  const text = [
    'Alarme de TESTE da nfse-api (D-F267): se este e-mail chegou, o canal do alarme ao suporte (D-F259) funciona.',
    'Nada a fazer — é a conferência depois do deploy.',
    '',
    `Enviado em: ${now().toISOString()}`,
  ].join('\n')
  const outcome = await createOpsAlert(env, createTransport)(ALARM_TEST_SUBJECT, text)
  return {
    lines: [`Alerta ao suporte (D-F259): ${state}`, `Alarme de teste: ${OUTCOME_TEXT[outcome]}`],
    exitCode: outcome === 'sent' ? 0 : 1,
  }
}
