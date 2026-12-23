import 'dotenv/config'
import {
  logger, assertSessionInvariants, assertIssuerModelDomainEnforced, assertIssuerEnvironmentDomainEnforced, assertFamilyViewsReadable, runMigrations,
  assertEstablishmentCertificateCnpjFormEnforced,
  assertFiscalCodeDomainsEnforced, assertSmtpCredentialDomainsEnforced, SERVICE_VOICE_READING, assertServiceAuthorityIbscbsViewReadable,
} from 'fiscal-api'
import * as access from 'auth-api/access'   // AUTH.E2.P1 (D-AU40, D-AU43): o veredito de acesso é da auth-api
import { contextFromEnv } from './context'
import { createApp } from './app'
import { KeyProof } from './key-proof'
import { MIGRATION_SETS } from './migrations'
import { assertServiceVoiceDomainsEnforced, assertServiceStrictSession } from './nfse/voice-family'
import { assertCorsOrigins } from './cors-origins'
import { readBuildCheck, assertBuildCurrent } from './build-info'
import { isProductionEnv } from './environment'
import { warmFiscalStorageAtBoot } from './storage-warm'
import { RefreshWorker, refreshWorkerDeps, refreshWorkerEnabled } from './worker/refresh-worker'
import { AlarmDesk } from './alarm/alarm-desk'
import { assertOpsAlertConfigured, createOpsAlert } from './alarm/ops-alert'
import { installAmbiguousAlarm } from './alarm/ambiguous-alarm'
import { A1ExpiryWatch } from './alarm/a1-expiry'

async function main(): Promise<void> {
  // D-F222 (achado 3d do gate): versão do núcleo + selo do dist ANTES de qualquer migration (dist de outro commit = não sobe)
  logger.info(assertBuildCurrent(readBuildCheck(), __filename.endsWith('.js'), isProductionEnv(process.env.NODE_ENV)))
  // DEPLOY.E2.P2 (D-F259): o alarme ao suporte — em produção sem as seis variáveis o boot recusa, ANTES das migrations
  logger.info(`Alerta ao suporte (D-F259): ${assertOpsAlertConfigured(process.env)}`)
  // a mesa de alarmes do processo: UMA, aqui, e a mesma em todo lugar que alarma (D-F260/D-F262 — o teto é por instância)
  const alarms = new AlarmDesk({ send: createOpsAlert(process.env) })
  const ctx = contextFromEnv(process.env, { alarms })
  logger.info(`CORS (origens do app — D-F146): ${assertCorsOrigins(ctx.corsOrigins, process.env.NODE_ENV)}`)
  // D-F252: a variável do worker é lida ANTES das migrations — valor desconhecido derruba o boot cedo
  const workerOn = refreshWorkerEnabled(process.env)
  // migrations: núcleo primeiro, depois a família (trava nomeada — duas instâncias sobem juntas — D-F35)
  const applied = await runMigrations(ctx.db, MIGRATION_SETS)
  if (applied.length) logger.info('Migrations aplicadas no boot', { applied })
  // DEPLOY.E1.P10 (núcleo 5.2.0): prepara o índice de gravação única do arquivo fiscal ANTES de ouvir a porta. A falha só avisa e o
  // serviço sobe (NFSE-API#3) — a captura mora na própria função (`storage-warm.ts`); aqui a chamada é direta, sem condição.
  warmFiscalStorageAtBoot(ctx.storage)
  await assertSessionInvariants(ctx.pool)
  await assertIssuerModelDomainEnforced(ctx.pool)          // D-F45/D-NE84: CHECK BINÁRIO do domínio do modelo (migrations 004/005 do núcleo)
  await assertIssuerEnvironmentDomainEnforced(ctx.pool)    // D-F120: CHECK BINÁRIO do ambiente da habilitação (migration 005 do núcleo)
  await assertServiceVoiceDomainsEnforced(ctx.pool)        // D-F107/D-F120: kind (lista da família), source e ambiente da tentativa (005 desta API)
  await assertServiceStrictSession(ctx.pool)               // D-NE172: a sessão é ESTRITA — a chave de 51 posições é RECUSADA (1406), nunca cortada calada
  // D-F113 + D-NE158 (núcleo 5.0.0: sem valor padrão — cada chamador passa o que confere): esta API confere SÓ a view de tentativas da
  // NFS-e. NUNCA o catálogo inteiro: ele lista também a família da NF-e, e o boot daqui ficaria preso à migration da nfe-api (D-NE76)
  await assertFamilyViewsReadable(ctx.pool, ctx.fiscalDb, [SERVICE_VOICE_READING])
  // IBS.E4.P1 (D-IB124/D-IB126): a dona da view dos valores de IBS/CBS do fisco (migration 008) confere o que publica; o setes-api, só quando virar leitor
  await assertServiceAuthorityIbscbsViewReadable(ctx.pool, ctx.fiscalDb)
  // CRED.E1.P1 (D-F45/D-F120 + D-NE224): o domínio da configuração fiscal por UF (migration 006 do núcleo) — esta API grava a credencial do
  // fornecedor. O boot NÃO exige o CSRT (sobe sem ele, para cadastrá-lo pela rota): a recusa por falta de credencial é da nfe-api (D-NE223)
  await assertFiscalCodeDomainsEnforced(ctx.pool)
  // DEPLOY.E1.P11 (núcleo 5.3.0, migration 009, D-NE236): o domínio da conta de e-mail do cliente (porta, criptografia, linha viva com cifra).
  // Esta API não grava nem lê a senha; confere a sonda porque o núcleo é um só e a rotação da chave cobre a tabela. Sempre depois das migrations
  await assertSmtpCredentialDomainsEnforced(ctx.pool)
  // DEPLOY.E1.P13 (núcleo 6.3.0, migration 010, D-CJ4/D-CJ31): o CHECK BINÁRIO da forma do CNPJ do A1 — sempre depois das migrations
  await assertEstablishmentCertificateCnpjFormEnforced(ctx.pool)
  // costura A1 (D-AU3/D-AU12): a sessão viva lida em TODA rota — sem a vw_user_link (script sql/70) ou sem o GRANT nela, o serviço NÃO sobe
  logger.info(`Sessão viva (setes_central.vw_user_link): ${await access.assertSessionViewReadable(ctx.pool)}`)
  if (ctx.keyring.currentVersion === null) logger.warn('FISCAL_MASTER_KEYS ausente — os segredos cifrados (A1 e senha SMTP) não abrem (operações fiscais respondem 503) até configurar')
  // D-F250: a 1ª prova da chave (abre UM segredo guardado por versão — D-F243) roda ANTES de ouvir a porta: não há health "sem prova".
  // Falhou = sobe assim mesmo com masterKey=false e o motivo no log. Depois, a cada 5 minutos (D-F245/D-F251).
  // DEPLOY.E2.P2.T1: o alarme do ambíguo instalado antes de qualquer consulta (a prova da chave e a porta vêm depois)
  installAmbiguousAlarm(alarms)
  const keyProof = new KeyProof(ctx)
  logger.info(`Prova da chave-mestra na partida (D-F243): ${await keyProof.run() ? 'ok' : 'FALHOU — /v1/health com masterKey=false (ver o log)'}`)
  keyProof.start()
  const port = Number(process.env.PORT ?? 3002)
  createApp(ctx, keyProof).listen(port, () => logger.info(`nfse-api ouvindo na porta ${port}`, { fiscalDb: ctx.fiscalDb }))
  // DEPLOY.E2.P2.T2 (D-F261): o vencimento do A1 pela data gravada — na partida e a cada 24 h, depois de ouvir a porta (não a segura)
  new A1ExpiryWatch(ctx.pool, alarms).start()
  // D-F239/D-F252: o worker do rodízio (REFRESH_MIN_MINUTES depois de cada rodada, só habilitações viradas) — ligado só em produção, salvo a variável
  if (workerOn) {
    new RefreshWorker(refreshWorkerDeps(ctx)).start()
    logger.info('Worker do rodízio LIGADO (D-F239) — consulta o fisco 5 min depois de cada rodada, pelas habilitações viradas')
  } else {
    logger.info('Worker do rodízio desligado (D-F252: fora de produção sem NFSE_REFRESH_WORKER=on, ou NFSE_REFRESH_WORKER=off)')
  }
}

main().catch(err => {
  logger.error('Falha no boot da nfse-api', { err: err instanceof Error ? err.message : String(err) })
  process.exit(1)
})
