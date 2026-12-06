/**
 * A linha de `setes_central.tb_institution` do central SINTÉTICO da carga (D-F255) — pura, para o teste.
 *
 * `source_kind` (migrations 072 e 081 do setes-api, D-PR47/D-OI10): `char(1) NOT NULL` com CHECK W/D e sem padrão. O licenciado sintético
 * é dono do catálogo na WEB (`W`), como um cliente novo do ERP web (suposição marcada na ficha do DEPLOY.E3.P2 — as leituras medidas não
 * leem a coluna).
 */
export const ORIGEM_CADASTROS_CARGA = 'W' as const

export function linhaInstituicao(id: number, schemaName: string, ts: string): Record<string, unknown> {
  return { id, schema_name: schemaName, source_kind: ORIGEM_CADASTROS_CARGA, active: 'S', created_at: ts, updated_at: ts, deleted: 'N' }
}
