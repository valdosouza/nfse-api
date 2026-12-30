/**
 * Tipos do DIALETO ADN da nfse-api (movidos de @shared/tax-authority do setes-api na F1 da
 * extração fiscal — D-F12/D-F17; origem: Onda 3, prompt_onda3_nfse_adn.md §3 "Composições"). A peça NÃO
 * conhece nota: recebe XML já montado/assinado, fala com o fisco sob mTLS e
 * devolve fatos crus. Quem interpreta (S/A/R/C/K/F, efeitos na nota) é a
 * composição @shared/invoice-transmission, de outra etapa.
 *
 * Fonte dos nomes: XSD v1.01 (tiposComplexos/tiposSimples/tiposEventos) e o
 * Manual do Contribuinte v1.2 em Infra-IA/setes-api/integracoes/nfse-adn/.
 */

// Ambiente e contexto mTLS são COMUNS às famílias: vêm do núcleo `fiscal-api` (D-F17).
import type { AuthorityEnvironment, AuthorityContext, AmbiguousCause } from 'fiscal-api'
export type { AuthorityEnvironment, AuthorityContext }

// ---------------------------------------------------------------------------
// DPS v1.01 — só o subconjunto do caso "prestador PJ, tomador PJ/PF, UM
// serviço, ISS tributável, sem dedução" + o grupo IBS/CBS DECLARADO (fase IBS/CBS, IB-3 —
// D-IB2/D-IB62/D-IB76…D-IB84). A ORDEM dos elementos no XML segue TCInfDPS; a obrigatoriedade
// segue o XSD (não a tela).
// ---------------------------------------------------------------------------

/** TCRegTrib: opSimpNac 1 não optante · 2 MEI · 3 ME/EPP; regEspTrib 0 nenhum … 6. */
export interface DpsRegTrib {
  opSimpNac:    '1' | '2' | '3'
  regApTribSN?: '1' | '2' | '3'
  regEspTrib:   '0' | '1' | '2' | '3' | '4' | '5' | '6'
}

/** TCInfoPrestador (caso PJ): CNPJ + IM opcional + regime. */
export interface DpsPrest {
  cnpj:    string          // 14 dígitos
  im?:     string          // inscrição municipal (≤ 15)
  regTrib: DpsRegTrib
}

/** TCEndereco com endNac (cMun IBGE 7 + CEP 8). */
export interface DpsEndNac {
  cMun:     string
  cep:      string         // 8 dígitos
  xLgr:     string
  nro:      string
  xCpl?:    string
  xBairro:  string
}

/** TCInfoPessoa (tomador): CNPJ ou CPF (exclusivos); `end` é opcional no XSD. */
export interface DpsToma {
  cnpj?:  string
  cpf?:   string
  xNome:  string
  im?:    string
  end?:   DpsEndNac
  fone?:  string           // 6–20 dígitos
  email?: string
}

/** TCServ: local da prestação + código do serviço (UM serviço por DPS — D-N2). */
export interface DpsServ {
  locPrest: { cLocPrestacao: string }         // IBGE 7
  cServ: {
    cTribNac:   string                        // 6 dígitos (Anexo B)
    cTribMun?:  string                        // 3 dígitos
    xDescServ:  string                        // ≤ 2000, aceita quebra de linha
    cNBS?:      string                        // 9 dígitos
  }
  infoCompl?: { docRef?: string; xPed?: string; xInfComp?: string }
}

/** TCTribTotal é um choice: indicador "0" OU percentual do Simples. */
export type DpsTotTrib = { indTotTrib: '0' } | { pTotTribSN: number }

/** TCInfoValores (sem vDedRed): serviço, descontos, ISS municipal, total de tributos. */
export interface DpsValores {
  vServ:        number
  vDescIncond?: number
  vDescCond?:   number
  trib: {
    tribMun: {
      tribISSQN:  '1' | '2' | '3' | '4'       // 1 tributável · 2 imune · 3 exportação · 4 não incidência
      tpRetISSQN: '1' | '2' | '3'             // 1 não retido · 2 retido pelo tomador · 3 pelo intermediário
      pAliq?:     number                      // TSDec1V2: 0–9.99 (%)
    }
    totTrib: DpsTotTrib
  }
}

/**
 * TCRTCInfoIBSCBS — a DECLARAÇÃO que o ERP congelou no ramo (IB-2: `classification_code`, `place_indicator_code`). SÓ os dois códigos
 * ESCOLHIDOS: `finNFSe` (0 — D-IB17), `indDest` (0 — o próprio tomador) e o CST (prefixo do cClassTrib — E0959) são DERIVADOS pelo
 * montador, por construção (nunca entrada — maquete nº 3 do §3.1), na FORMA do leiaute que o calendário dá (D-IB110 — o `finNFSe` vai
 * dentro do grupo no pacote de 09/02/2026 e no `infDPS` desde o de 20/10/2026, onde o grupo leva também o `gIBSCBS` vazio — D-IB112; o
 * `indDest` vai dentro do grupo nos pacotes de 09/02 e de 20/10/2026 e no `infDPS`, em todo DPS, no de 08/12/2026 — RF-NFS-30). Nunca
 * `tpRetPisCofins` (D-IB19) nem `cCredPres`/`gTribRegular`/`gDif` (§5 da fase). O grupo EXIGE a NBS (`serv.cServ.cNBS` — E0322): quem
 * monta confere. O par chega só com CST de `ind_gIBSCBS = 1`: pela D-IB113 o ERP recusa o indicador 0 antes de congelar (execução no
 * setes-api em sessão própria; pela D-IB115 a D-IB98 — nenhum serviço classificado em P — só cai depois dela E da prova em H).
 */
export interface DpsIbscbs {
  cIndOp:     string                          // 6 dígitos (Anexo VII)
  cClassTrib: string                          // 6 dígitos (IT 2025.002)
}

export interface DpsInput {
  environment: AuthorityEnvironment           // vira tpAmb (H→2, P→1)
  dhEmi:       string                         // ISO com fuso; normalizado para AAAA-MM-DDThh:mm:ss±hh:00
  verAplic:    string                         // 1–20
  serie:       number | string                // 1..49999 (aplicativo próprio)
  nDps:        number | string                // 1..999999999999999
  dCompet:     string                         // AAAA-MM-DD
  tpEmit:      '1'                            // só prestador (2/3 rejeitados — E9996)
  cLocEmi:     string                         // IBGE 7
  prest:       DpsPrest
  toma?:       DpsToma
  serv:        DpsServ
  valores:     DpsValores
  /** Grupo IBS/CBS declarado — presente = vai (D-IB13: a presença É o envio; o calendário de LEIAUTE não o liga nem desliga). */
  ibscbs?:     DpsIbscbs
}

/** Tipo de inscrição no Id do DPS/chave: 1 CPF · 2 CNPJ (manual v1.2 §1.4.1). */
export type DpsTpInsc = '1' | '2'

// ---------------------------------------------------------------------------
// Pedido de registro de evento (pedRegEvento v1.01) — só o cancelamento e101101.
// ---------------------------------------------------------------------------

export interface CancelEventInput {
  accessKey:    string                        // chave de 50 posições (forma geral — `access-key.ts`)
  dhEvento:     string                        // ISO com fuso
  cMotivo:      '1' | '2' | '9'               // 1 erro na emissão · 2 serviço não prestado · 9 outros
  xMotivo:      string                        // 15–255
  environment:  AuthorityEnvironment
  verAplic:     string
  /** Autor: CNPJ (PJ) OU CPF (PF) — choice do XSD, exatamente um. */
  cnpjAutor?:   string
  cpfAutor?:    string
}

// ---------------------------------------------------------------------------
// Leituras dos XML do fisco (NFS-e e Evento).
// ---------------------------------------------------------------------------

export interface ParsedNfse {
  accessKey:  string | null                   // infNFSe/@Id sem o literal "NFS"
  nNFSe:      string | null
  dhProc:     string | null
  cStat:      string | null                   // 100 gerada · 102 decisão judicial · 103 avulsa · 107 MEI (NÃO é cancelamento)
  nDFSe:      string | null
  ambGer:     string | null
  dpsId:      string | null                   // infDPS/@Id embutido na NFS-e
  /** Presente só se o texto trouxer um e101101 junto (respostas agregadas). */
  cancelled:  { dhEvento: string | null; cMotivo: string | null; xMotivo: string | null } | null
}

/** D-IB77/D-IB80: os valores IBS/CBS que o FISCO calculou (`infNFSe/IBSCBS/totCIBS`) — TEXTO no formato TSDec15V2 (até 15 inteiros: o
 *  número do JS perderia precisão — vão ao DECIMAL(17,2) como texto). */
export interface NfseIbscbsValues {
  totalInvoiceValue: string                   // vTotNF
  ibsTotalValue:     string                   // gIBS/vIBSTot
  cbsValue:          string                   // gCBS/vCBS
}

/** A declaração IBS/CBS que FOI ENVIADA, lida do DPS embutido na NFS-e autorizada (D-F76: o enviado se lê do documento, nunca do ramo). */
export interface NfseDeclaredIbscbs {
  cst:                string
  classificationCode: string
  placeIndicatorCode: string
  nbs:                string | null
}

/** Leitura dos valores do fisco na NFS-e autorizada (D-IB80 — nunca decide estado): o DPS embutido declarou o grupo? os valores? */
export interface ParsedNfseIbscbs {
  /** `infNFSe/DPS/infDPS/IBSCBS` presente — pela E1515 o fisco TEM de devolver os valores. */
  declaredInDps: boolean
  /** null = o fisco não devolveu o grupo (`infNFSe/IBSCBS` ausente); 'unreadable' = grupo presente com valor obrigatório ausente/fora da forma. */
  values: NfseIbscbsValues | null | 'unreadable'
}

export interface ParsedEvent {
  eventId:    string | null                   // infEvento/@Id (EVT + 59) — só no evento gerado pelo fisco
  pedRegId:   string | null                   // infPedReg/@Id (PRE + 56)
  eventCode:  string | null                   // "101101" etc. (do elemento e######)
  accessKey:  string | null                   // chNFSe
  dhEvento:   string | null                   // infPedReg/dhEvento
  dhProc:     string | null                   // infEvento/dhProc (voz do fisco)
  nSeqEvento: string | null
  cMotivo:    string | null
  xMotivo:    string | null
  /** D-F76 (= Q-F83): chave da NFS-e SUBSTITUTA (e105102 — chSubstituta); só exibição */
  substituteKey?: string | null
}

// ---------------------------------------------------------------------------
// Vocabulário do adaptador (fatos crus; a composição decide S/A/R/C/K/F).
// ---------------------------------------------------------------------------

export interface TransmitResult {
  accessKey:  string
  nfseNumber: string | null
  dhProc:     string | null
  /** NFS-e autorizada, XML já descomprimido (o envelope traz GZip+Base64). */
  nfseXml:    string
  /** Envelope JSON como veio (alertas, idDps…) — a composição guarda o que quiser. */
  raw:        unknown
}

/** Um item de rejeição do fisco: código E0xxx + mensagem. */
export interface AuthorityRejection { code: string; message: string }

export interface NfseQuery {
  accessKey:  string
  status:     'authorized' | 'cancelled' | 'unknown'
  nfseXml:    string
  dhProc:     string | null
  /** eventXml (Q-N38): o XML do evento GERADO pelo fisco, para o arquivo fiscal do contribuinte. */
  /** eventCode (D-F64): 101101 · 105102 (substituição) · 105104 · 305101 — o efeito local depende dele */
  cancelled?: { dhEvento: string | null; motive: string | null; eventXml?: string | null; eventCode?: string | null }
  /** Gate R19 (S3): POR QUE a situação ficou ilegível (só com `status: 'unknown'`) — a composição marca o ambíguo com ela (D-F98). */
  unknownCause?: AmbiguousCause
}

export interface EventRegisterResult {
  dhEvento:  string | null
  protocol?: string | null                    // Id do evento gerado (EVT…) quando o fisco o devolve
  /** Q-N38: o XML do evento gerado (e101101) — gravado em disco ao lado da NFS-e. */
  eventXml?: string | null
  raw:       unknown
}

export interface MunicipalTerms {
  /** Prazo de cancelamento em dias quando o JSON do convênio o traz; null = não achei (D-N15). */
  cancelDays: number | null
  raw:        unknown
}

export type TaxAuthority = 'ADN'

/** Contrato do adaptador de uma autoridade fiscal (dialeto). */
export interface TaxAuthorityAdapter {
  readonly authority: TaxAuthority
  transmit(ctx: AuthorityContext, signedDpsXml: string): Promise<TransmitResult>
  queryNfse(ctx: AuthorityContext, accessKey: string): Promise<NfseQuery>
  /**
   * GET /dps/{id} → chave de acesso; `null` SÓ quando o fisco responde EXPLICITAMENTE E2404 ("nenhuma NFS-e para este Id de DPS"
   * — Q-ADV2e). Qualquer outro 404 (sem o corpo do fisco, gateway) é AMBÍGUO e lança. D-F90: o `null` virou PROVA da D-F29
   * (`nfse_not_generated_at`) — um adaptador que devolva `null` sem o E2404 forjaria a prova do cancelamento local.
   */
  queryDpsAccessKey(ctx: AuthorityContext, dpsId: string): Promise<string | null>
  registerEvent(ctx: AuthorityContext, accessKey: string, signedEventXml: string): Promise<EventRegisterResult>
  municipalTerms(ctx: AuthorityContext, cMun: string): Promise<MunicipalTerms>
}
