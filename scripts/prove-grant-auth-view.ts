/**
 * nfse-api:AUTH.E2.P1.T2 (D-AU12, D-AU35, D-AU40) — PROVA NEGATIVA do GRANT do usuário fiscal, no banco. SOMENTE LEITURA.
 *
 * Desde o ato da janela da A2, a sessão viva é lida pela view PUBLICADA pela auth-api (`setes_central.vw_user_link`, SQL SECURITY
 * DEFINER), que lê o instante da credencial em `auth_api.tb_user_credential`. O usuário fiscal lê SÓ a view: nada no banco `auth_api` e,
 * no central, nunca a cópia antiga da credencial (`tb_user`) nem a recuperação de senha. Conecta pela conta do SERVIÇO (`DB_USER` do
 * `.env`; a senha nunca é impressa) e confere, item a item:
 *   (0) a conta é `fiscal_api@%` (regra da seção 5 do `ops/grants.sql`) — o nome é fixo: outra conta no `.env` provaria o GRANT errado;
 *   (1) a view responde pelas colunas que a biblioteca lê;
 *   (2) no texto da view, o `password_set_at` sai da credencial no banco `auth_api`, e de nenhuma outra tabela (a D-AU35 aplicada; a
 *       view ainda junta `setes_central.tb_user`, mas só para `active`/`deleted`);
 *   (3) `auth_api.tb_user_credential` é NEGADA (1142, ou 1044 quando a conta não tem nada no banco);
 *   (4) `setes_central.tb_user` é NEGADA (1142, por um `SELECT 1`, sem coluna no texto) e nenhuma linha do `SHOW GRANTS` cita a tabela
 *       (o GRANT só de coluna também é desvio, e o código de erro dele no `SELECT 1` não foi achado em fonte — nfse-api:AUTH.E2.P3);
 *   (5) `setes_central.tb_user_password_reset` é NEGADA (1142), ou já não existe no central (1146, D-AU4);
 *   (6) nenhuma linha do `SHOW GRANTS` da conta cita o banco `auth_api`, e a conta não recebe PAPEL (o `SHOW GRANTS` do MariaDB lista o
 *       papel, não o que ele concede — um papel com SELECT no `auth_api` passaria calado).
 *
 *   npx tsx scripts/prove-grant-auth-view.ts
 * Imprime uma linha por item (OK/FALHOU e o código) e sai 0 só com os sete OK.
 */
import 'dotenv/config'
import { createFiscalPool, dbConfigFromEnv } from 'fiscal-api'

type Check = { item: string; ok: boolean; detail: string }

const errno = (err: unknown): string => {
  const e = err as { errno?: unknown; code?: unknown } | null
  return `${String(e?.errno ?? '?')} ${String(e?.code ?? '')}`.trim()
}

async function denied(q: (sql: string) => Promise<unknown>, sql: string, accept: number[]): Promise<{ ok: boolean; detail: string }> {
  try {
    await q(sql)
    return { ok: false, detail: 'a leitura PASSOU (devia ser negada)' }
  } catch (err) {
    const n = Number((err as { errno?: unknown } | null)?.errno)
    return { ok: accept.includes(n), detail: errno(err) }
  }
}

async function main(): Promise<void> {
  const cfg = dbConfigFromEnv()
  const pool = createFiscalPool(cfg)
  const q = async (sql: string): Promise<any[]> => (await pool.query(sql))[0] as any[]
  const out: Check[] = []
  try {
    const [me] = await q('SELECT CURRENT_USER() AS u')
    const user = String(me?.u ?? '')
    out.push({ item: '(0) conta fiscal_api@%', ok: user === 'fiscal_api@%', detail: user })

    try {
      await q('SELECT tb_user_id, tb_institution_id, schema_name, password_set_at, profile, vendor FROM setes_central.vw_user_link LIMIT 0')
      out.push({ item: '(1) setes_central.vw_user_link responde', ok: true, detail: 'SELECT … LIMIT 0' })
    } catch (err) {
      out.push({ item: '(1) setes_central.vw_user_link responde', ok: false, detail: errno(err) })
    }

    try {
      const [v] = await q('SHOW CREATE VIEW setes_central.vw_user_link')
      const text = String(v?.['Create View'] ?? '')
      const alias = /`auth_api`\s*\.\s*`tb_user_credential`\s+(?:AS\s+)?`([^`]+)`/i.exec(text)?.[1]
      const sources = [...text.matchAll(/`([^`]+)`\s*\.\s*`password_set_at`/g)].map(m => m[1])
      const ok = !!alias && sources.length > 0 && sources.every(a => a === alias)
      out.push({ item: '(2) o password_set_at da view vem da credencial no auth_api', ok,
        detail: alias ? `credencial = \`${alias}\`; password_set_at lido de: ${sources.map(a => `\`${a}\``).join(', ') || 'nada'}` : 'o texto não junta auth_api.tb_user_credential' })
    } catch (err) {
      out.push({ item: '(2) a view lê a credencial no auth_api', ok: false, detail: errno(err) })
    }

    const grants = (await q('SHOW GRANTS FOR CURRENT_USER()')).map(r => String(Object.values(r)[0]))

    const d3 = await denied(q, 'SELECT 1 FROM auth_api.tb_user_credential LIMIT 1', [1142, 1044])
    out.push({ item: '(3) auth_api.tb_user_credential negada', ...d3 })
    // (4) sem coluna no texto: a cerca da senha antiga da auth-api (auth-api:AUTH.E3.P1.T4) recusa citar as colunas da senha do tb_user.
    // O que o servidor responde a este SELECT 1 da conta com GRANT só de coluna não foi achado em fonte (nfse-api:AUTH.E2.P3, PM-37):
    // por isso o GRANT de coluna, que já é desvio, é procurado no SHOW GRANTS, com ou sem crase; o (?!\w) separa o tb_user das outras.
    const d4 = await denied(q, 'SELECT 1 FROM setes_central.tb_user LIMIT 1', [1142])
    const TB_USER_GRANT = /`?setes_central`?\s*\.\s*`?tb_user`?(?!\w)/i
    const onTbUser = grants.filter(g => TB_USER_GRANT.test(g))
    out.push({ item: '(4) setes_central.tb_user negada e sem GRANT de coluna', ok: d4.ok && onTbUser.length === 0,
      detail: onTbUser.length === 0 ? `${d4.detail}; nenhuma linha no setes_central.tb_user` : `${d4.detail}; ${onTbUser.join(' | ')}` })
    const d5 = await denied(q, 'SELECT 1 FROM setes_central.tb_user_password_reset LIMIT 1', [1142, 1146])
    out.push({ item: '(5) setes_central.tb_user_password_reset negada ou ausente', ...d5 })

    const onAuth = grants.filter(g => /\bauth(?:\\?_|`\s*\.\s*`?_?)api\b/i.test(g))
    const roles = grants.filter(g => /^GRANT\s/i.test(g) && !/\sON\s/i.test(g))
    out.push({ item: '(6) SHOW GRANTS sem o banco auth_api e sem papel', ok: onAuth.length === 0 && roles.length === 0,
      detail: onAuth.length + roles.length === 0 ? `${grants.length} linha(s), nenhuma no auth_api, nenhum papel` : [...onAuth, ...roles].join(' | ') })
  } finally {
    await pool.end()
  }
  for (const c of out) console.log(`${c.ok ? 'OK     ' : 'FALHOU '} ${c.item} — ${c.detail}`)
  const bad = out.filter(c => !c.ok).length
  console.log(bad === 0 ? `PROVA OK (${out.length}/7)` : `PROVA FALHOU (${bad} item(ns))`)
  process.exit(bad === 0 && out.length === 7 ? 0 : 1)
}

main().catch(err => { console.error('a sonda não rodou:', errno(err), err instanceof Error ? err.message : String(err)); process.exit(1) })
