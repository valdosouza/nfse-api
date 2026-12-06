// DEPLOY.E2.P2.T3/T7 (D-F271 — Valdo, 2026-12-06, "Comando que abre cada A1"; ficha `projetos/nfse-api/GERAL/ficha-deploy-e2-p2-alarmes.md`
// no Vault): a conferência do BACKUP restaurado. Abre CADA A1 vivo com chave da base apontada pelo `.env` (`getCertificate` do núcleo +
// anel + `certificateAad` + `keyMatchesCertificate`), diz o servidor, a porta e o banco LIDOS (para ninguém conferir a base errada) e a
// contagem, e sai 1 se algum não abrir ou se não houver nenhum. SOMENTE LEITURA. A saída leva institution e código, nunca a mensagem do
// erro, o PEM nem a chave; o `Buffer` aberto é zerado. A T3 prova a mesma função numa cópia restaurada do dump do dev (suíte ao vivo).
import { certificateAad, getCertificate, keyMatchesCertificate } from 'fiscal-api'
import type { MasterKeyRing, Queryable } from 'fiscal-api'

/**
 * `NO_CERTIFICATE` = a linha virou `deleted='S'` entre a lista e a leitura, ou está sem o certificado; `KEY_INCOMPLETE` = há cifra mas
 * falta iv, tag ou versão; `KEY_NOT_OPENED` = o anel não abre (versão fora dele, chave errada ou GCM recusou); `KEY_CERT_MISMATCH` = abriu
 * e a chave não é a do certificado.
 */
export type BackupCheckCode = 'NO_CERTIFICATE' | 'KEY_INCOMPLETE' | 'KEY_NOT_OPENED' | 'KEY_CERT_MISMATCH'

export interface StoredA1Check {
  readonly total: number
  readonly opened: number
  readonly failed: ReadonlyArray<{ readonly institutionId: number; readonly code: BackupCheckCode }>
}

const CODE_TEXT: Record<BackupCheckCode, string> = {
  NO_CERTIFICATE:    'a linha sumiu entre a lista e a leitura, ou está sem o certificado',
  KEY_INCOMPLETE:    'há cifra, mas falta iv, tag ou versão',
  KEY_NOT_OPENED:    'a chave-mestra deste servidor não abre (versão fora do anel ou chave errada)',
  KEY_CERT_MISMATCH: 'abriu, mas a chave não é a do certificado',
}

async function openOne(q: Queryable, keyring: MasterKeyRing, institutionId: number): Promise<BackupCheckCode | null> {
  const row = await getCertificate(q, institutionId)
  if (!row || row.certificatePem === null) return 'NO_CERTIFICATE'
  if (!row.sealedKey) return 'KEY_INCOMPLETE'
  let key: Buffer
  try {
    key = keyring.open(row.sealedKey, certificateAad(institutionId))
  } catch {
    return 'KEY_NOT_OPENED'
  }
  try {
    return keyMatchesCertificate(row.certificatePem, key) ? null : 'KEY_CERT_MISMATCH'
  } finally {
    key.fill(0)
  }
}

/** Todo A1 vivo com chave guardada, um a um (o erro do BANCO sobe: base que não responde não é backup provado). */
export async function openEveryStoredA1(q: Queryable, keyring: MasterKeyRing): Promise<StoredA1Check> {
  const [rows] = await q.query(
    `SELECT tb_institution_id
       FROM tb_establishment_certificate
      WHERE deleted = 'N' AND private_key_cipher IS NOT NULL
      ORDER BY tb_institution_id`,
  )
  const ids = (rows as Array<{ tb_institution_id: unknown }>).map(r => Number(r.tb_institution_id))
  const failed: Array<{ institutionId: number; code: BackupCheckCode }> = []
  for (const institutionId of ids) {
    const code = await openOne(q, keyring, institutionId)
    if (code) failed.push({ institutionId, code })
  }
  return { total: ids.length, opened: ids.length - failed.length, failed }
}

/** O servidor, a porta e o banco que a conexão de fato leu (não o que o `.env` diz). */
export async function serverOf(q: Queryable): Promise<{ host: string; port: number; database: string }> {
  const [rows] = await q.query('SELECT @@hostname AS host, @@port AS port, DATABASE() AS db')
  const r = ((rows as Array<{ host?: unknown; port?: unknown; db?: unknown }>)[0] ?? {})
  return { host: String(r.host ?? '?'), port: Number(r.port), database: String(r.db ?? '?') }
}

/** O relatório e o código de saída do `npm run backup:conferir`: 1 se algum A1 falhou ou se não há nenhum. */
export async function runBackupCheck(q: Queryable, keyring: MasterKeyRing): Promise<{ lines: string[]; exitCode: number }> {
  const server = await serverOf(q)
  const result = await openEveryStoredA1(q, keyring)
  const lines = [
    `Base lida: servidor ${server.host}, porta ${server.port}, banco ${server.database}`,
    `Chave-mestra: ${keyring.currentVersion === null ? 'AUSENTE (FISCAL_MASTER_KEYS) — nenhum A1 abre' : `versão atual ${keyring.currentVersion}`}`,
    `A1 vivos com chave: ${result.total} · abertos e coerentes com o certificado: ${result.opened} · falharam: ${result.failed.length}`,
    ...result.failed.map(f => `  institution ${f.institutionId}: ${f.code} — ${CODE_TEXT[f.code]}`),
  ]
  if (result.total === 0) lines.push('Nenhum A1 vivo com chave nesta base: a conferência não prova nada (base errada ou backup vazio?).')
  const exitCode = result.failed.length > 0 || result.total === 0 ? 1 : 0
  lines.push(exitCode === 0 ? 'Todos os A1 abrem com a chave-mestra deste servidor.' : 'O backup NÃO está provado: veja acima.')
  return { lines, exitCode }
}
