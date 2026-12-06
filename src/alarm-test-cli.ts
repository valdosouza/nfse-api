// DEPLOY.E2.P2.T7 (D-F267): `npm run alarme:teste` (= `node dist/alarm-test-cli.js`, depois do `npm run build`) — roda no servidor sem
// tsx (molde do `pre-deploy-cli.ts`). Manda UM e-mail de teste pelo canal do alarme ao suporte e sai com 1 se não for `sent`.
// Sem banco e sem fisco: só o SMTP do `.env`.
import 'dotenv/config'
import { runAlarmTest } from './alarm/alarm-test'

runAlarmTest(process.env).then(({ lines, exitCode }) => {
  console.log(`— alarme de teste da nfse-api (NODE_ENV=${process.env.NODE_ENV ?? '(vazio)'})`)
  for (const line of lines) console.log(`  ${line}`)
  process.exit(exitCode)
}, err => {
  console.error('alarme de teste falhou:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
