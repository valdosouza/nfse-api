// DEPLOY.E2.P2.T7 (D-F271): `npm run backup:conferir` (= `node dist/backup-check-cli.js`, depois do `npm run build`) — roda no servidor
// sem tsx (molde do `pre-deploy-cli.ts`), com o ambiente do serviço apontado para a base RESTAURADA. SOMENTE LEITURA. Sai com 1 se algum
// A1 vivo não abrir com a chave-mestra deste servidor, ou se não houver nenhum.
import 'dotenv/config'
import { createFiscalPool, dbConfigFromEnv, MasterKeyRing } from 'fiscal-api'
import { runBackupCheck } from './backup-check'

async function main(): Promise<number> {
  const keyring = MasterKeyRing.fromEnv(process.env)
  const pool = createFiscalPool(dbConfigFromEnv(process.env))
  try {
    const { lines, exitCode } = await runBackupCheck(pool, keyring)
    console.log('— conferência do backup da nfse-api (D-F271): cada A1 vivo abre com a chave-mestra deste servidor')
    for (const line of lines) console.log(`  ${line}`)
    return exitCode
  } finally {
    await pool.end()
  }
}

main().then(code => process.exit(code), err => {
  console.error('conferência do backup falhou:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
