-- nfse-api 008 — fase IBS/CBS, passo nfse-api:IBS.E4.P1 (D-IB124/D-IB125/D-IB126, PM-12 — prompts/prompt_fase_ibs_cbs.md §15 no Vault):
-- a VIEW PUBLICADA dos valores de IBS/CBS que o FISCO calculou para a NFS-e (a tabela é da 007). A família é dona da view (D-F35); o
-- LEITOR é do núcleo (`readServiceAuthorityIbscbs`, `fiscal-api`, só no barrel) e o CONTRATO é a lista `SERVICE_AUTHORITY_IBSCBS_COLUMNS`
-- dele — as colunas daqui, na mesma ordem, são conferidas contra ela em `src/__tests__/ibs-e4-p1-view.test.ts` (nunca uma 2ª lista).
-- Publica a chave da tentativa (da tabela de valores), a VIDA (trazida da tentativa — a 007 não a tem) e os três valores, como DECIMAL
-- bruto: o CAST para texto é do SELECT do leitor (o pool converte DECIMAL em número do JS e 17,2 não cabe sem perda). Nada além (D-IB77):
-- sem ambiente, chave de acesso, alíquotas ou created_at. INNER JOIN na tentativa pela PK inteira, `deleted = 'N'` dos DOIS lados (tentativa
-- apagada esconde os valores dela; a FK da 007 impede linha órfã). Sem subconsulta, GROUP BY, DISTINCT, LIMIT ou UNION: a view FUNDE na
-- consulta do leitor (PADROES §11 regra 3 — conferir com `npm run explain:leituras`). Não escolhe a tentativa vigente (é do seletor do núcleo).
-- Sem leitor de fora ainda (D-IB125): o GRANT ao setes-api é a linha COMENTADA do bloco 2b de `ops/grants.sql` (janela do fiscal-api:IBS.E1.P3).
-- Rodar com o usuário dono de sempre (o DEFINER da view é quem a recria; o GRANT de SELECT sobrevive ao REPLACE). Re-executável.
CREATE OR REPLACE VIEW `vw_invoice_service_transmission_ibscbs` AS
SELECT v.`tb_institution_id`, v.`tb_invoice_id`, v.`terminal`, v.`attempt`,
       t.`life_event`,
       v.`total_invoice_value`, v.`ibs_total_value`, v.`cbs_value`
  FROM `tb_invoice_service_transmission_ibscbs` v
  JOIN `tb_invoice_service_transmission` t
    ON t.`tb_institution_id` = v.`tb_institution_id` AND t.`tb_invoice_id` = v.`tb_invoice_id`
   AND t.`terminal` = v.`terminal` AND t.`attempt` = v.`attempt`
 WHERE v.`deleted` = 'N' AND t.`deleted` = 'N';
