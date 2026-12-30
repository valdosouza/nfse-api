// Auxiliar dos TESTES do leiaute (não é suíte; o produto nunca o importa): acha o ACERVO oficial da NFS-e nacional — os pacotes XSD de cada
// publicação, contra os quais a D-IB84 manda conferir o que o montador escreve. O acervo mora no Vault da Setes
// (`projetos/nfse-api/SUBJECT/NFSE_ADN/integracoes/nfse-adn`; saiu de `Infra-IA/setes-api/integracoes/nfse-adn`), fora da pasta de código.
//
//   xsd/Schemas/1.01/                  pacote de 09/02/2026 (produção)
//   producao-restrita-20261020/xsd/    pacote de 20/10/2026 (produção restrita)
//   producao-restrita-20261208/xsd/    pacote de 08/12/2026 (produção restrita, NT 009 v1.02)
//
// Onde procura: a variável `NFSE_ADN_ACERVO_DIR` (só dos testes — outra máquina, CI) ou, sem ela, subindo a partir do projeto até achar a
// pasta `Vault` ao lado (vale na pasta principal e nas worktrees). Não achou = FALHA ALTA: teste de leiaute nunca pula por falta do acervo.
import fs from 'fs'
import path from 'path'

const PROJECT_ROOT = path.join(__dirname, '..', '..')
const ENV_NAME = 'NFSE_ADN_ACERVO_DIR'
const IN_VAULT = ['Vault', 'projetos', 'nfse-api', 'SUBJECT', 'NFSE_ADN', 'integracoes', 'nfse-adn']

/** A pasta do acervo da NFS-e nacional. Lança, dizendo o nome da variável, quando não existe. */
export function nfseAdnAcervo(): string {
  const fromEnv = process.env[ENV_NAME]
  if (fromEnv !== undefined && fromEnv !== '') {
    if (!fs.existsSync(fromEnv) || !fs.statSync(fromEnv).isDirectory()) {
      throw new Error(`Acervo da NFS-e: ${ENV_NAME} aponta para uma pasta que não existe: ${fromEnv}`)
    }
    return fromEnv
  }
  let dir = PROJECT_ROOT
  for (let i = 0; i < 6; i++) {
    const cand = path.join(dir, ...IN_VAULT)
    if (fs.existsSync(cand)) return cand
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  throw new Error(`Acervo da NFS-e não encontrado acima de ${PROJECT_ROOT} (${IN_VAULT.join('/')}) — defina ${ENV_NAME} com a pasta do acervo`)
}
