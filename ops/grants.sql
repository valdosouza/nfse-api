-- Permissões MySQL da topologia fiscal (D-F9/D-F15/D-F27/D-F31) — rodar com um usuário ADMINISTRATIVO
-- na instância MySQL única, UMA vez por ambiente. Substitua as senhas (nunca versione as reais).
-- Plano: Infra-IA/prompts/prompt_apis_fiscais_isoladas.md §14 · prova no dev: §15.
--
-- 1. Usuário das APIs fiscais (nfse-api hoje; nfe-api amanhã):
--    - controle TOTAL só no banco `fiscal_api` (D-F7) — cria o banco e aplica as migrations no boot;
--    - LEITURA no ERP: todos os schemas de cliente (`setes\_%` — o '\_' casa o '_' literal) e, em `setes_central`, SÓ as tabelas
--      listadas na seção 1a (D-AU12);
--    - D-F31: a API fiscal NÃO escreve dado no ERP — a única coisa além de ler é a trava `SELECT … FOR UPDATE`
--      na linha da nota (`tb_invoice`) + `LOCK IN SHARE MODE` no último evento.
--    ⚠️ MariaDB 10.4 (dev, provado em 2026-10-04): FOR UPDATE / LOCK IN SHARE MODE funcionam só com SELECT.
--    ⚠️ MySQL 8.0.22+: leitura travante exige, além de SELECT, um de DELETE / LOCK TABLES / UPDATE na tabela.
--       Se a instância da SaveInCloud for MySQL 8, conceda o MÍNIMO: `LOCK TABLES` nos schemas de cliente
--       (não dá escrita de dado) — conferir na F3 (risco (3) do §12.7).
CREATE USER IF NOT EXISTS 'fiscal_api'@'%' IDENTIFIED BY '<SENHA_FISCAL_API>';
GRANT ALL PRIVILEGES ON `fiscal_api`.* TO 'fiscal_api'@'%';
GRANT SELECT ON `setes\_%`.* TO 'fiscal_api'@'%';

-- 1a. D-AU12 (Valdo 2026-10-31 — `prompt_frente_auth_api.md`; costura A1 da auth-api): em `setes_central` o usuário fiscal LISTA só as
--     tabelas que o código LÊ — NUNCA `tb_user` (o hash da senha), a recuperação de senha (`tb_user_password_reset*`), o vínculo e as
--     concessões (o veredito vem da view `vw_user_link`/views do cliente, SQL SECURITY DEFINER — o SELECT na view basta).
--     ⚠️ CONHECIMENTO NEGATIVO (achado HIGH do guardião, provado em banco descartável — setes-api `scripts/prove-user-access-views.ts`,
--     item 6): o curinga `setes\_%` da linha acima CASA `setes_central` ("setes_" + qualquer coisa) — tirar só o antigo
--     `GRANT SELECT ON setes_central.*` NÃO estreitava nada. O que estreita é uma linha de BANCO ESPECÍFICA para `setes_central` (o motor
--     usa a linha de banco mais específica, que SOMBREIA o curinga) SEM o SELECT: aqui ela fica só com `SHOW VIEW`. Ordem idempotente:
--     garante a linha específica (SELECT + SHOW VIEW) → tira o SELECT dela (fica o SHOW VIEW — se ficasse vazia o motor APAGAVA a linha e o
--     curinga voltava a valer) → SELECT tabela a tabela. A LISTA vem de VARREDURA do código de produção do núcleo e da nfse-api — cerca
--     `src/__tests__/grants-d-au12.test.ts` (tabela de setes_central lida pelo código ⊂ esta lista; tabela nova lida = linha nova aqui).
--     A nfe-api usa o MESMO usuário e a cerca dela lê esta lista: o que só ela lê também entra aqui (DEPLOY.E1.P7).
--     Conferência: com o usuário do serviço, `SELECT password FROM setes_central.tb_user` tem de dar ER_TABLEACCESS_DENIED_ERROR.
--     nfse-api:AUTH.E2.P1 (D-AU35, D-AU40): a sessão viva e o veredito são lidos pela biblioteca `auth-api/access` nas views PUBLICADAS
--     pela auth-api — o texto delas é da auth-api, aplicado no central pelo ato da janela da A2. A `vw_user_link` lê o instante da
--     credencial em `auth_api.tb_user_credential` como DEFINER: o usuário fiscal lê SÓ a view e nunca tem permissão no banco `auth_api`
--     (nem a credencial, nem a recuperação de senha, nem as falhas de login). A cerca `grants-d-au12.test.ts` recusa toda linha que
--     conceda ou revogue no banco `auth_api`, ativa ou comentada; a sonda `scripts/prove-grant-auth-view.ts` confere no banco, só lendo.
GRANT SELECT, SHOW VIEW ON `setes_central`.* TO 'fiscal_api'@'%';
REVOKE SELECT ON `setes_central`.* FROM 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_institution`          TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_entity`               TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_company`              TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_person`               TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_address`              TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_city`                 TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_state`                TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_interface`            TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_interface_has_config` TO 'fiscal_api'@'%';
-- DEPLOY.E1.P7 (PM-21, Valdo 2026-11-23): as três abaixo são da fonte de fatos da MERCADORIA (nfe-api:NFE.E5.P2.T1 — o leitor nasce lá;
-- a cerca da nfe-api lê ESTA lista): unidade (uCom/uTrib), forma de pagamento (`id_nfce` → tPag) e CFOP (natOp — D-NE268). Ficam ANTES
-- das views: `scripts/carga/semear.ts` (`grantsDaCarga`) corta em `;` e perde a instrução que vier depois de um comentário de fim de linha.
GRANT SELECT ON `setes_central`.`tb_measure`              TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_payment_types`        TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`tb_cfop`                 TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`vw_user_link`            TO 'fiscal_api'@'%';
GRANT SELECT ON `setes_central`.`vw_interface_catalog`    TO 'fiscal_api'@'%';   -- D-F240: access.licensedKeys (pacote 2.0.0)
-- (MySQL 8 apenas, se a leitura travante for recusada:)
-- GRANT LOCK TABLES ON `setes\_%`.* TO 'fiscal_api'@'%';

-- 1b. D-F53 (= Q-F53 (a), Valdo 2026-10-04): controle TOTAL nas CÓPIAS DESCARTÁVEIS dos ataques ao vivo
--     (`fiscal_api_adv*` — `src/__tests__/live-harness.ts`, validador `^fiscal_api_adv[a-z0-9_]*$`: inclui `fiscal_api_adv4`,
--     `fiscal_api_advr6`, `fiscal_api_adv_r11`), e SÓ nelas. O padrão casa apenas bancos com esse prefixo ('\_' = '_' literal;
--     2026-10-10: `adv%` no lugar de `adv\_%`, que não cobria adv4/advr6): o ERP (`setes_*`, `setes_central`) e o `fiscal_api` real não ganham nada. Assim os ataques
--     podem rodar com o usuário 'fiscal_api' (que só LÊ o ERP) e um teste errado fica fisicamente impedido de escrever
--     no ERP — a defesa deixa de ser só DETECÇÃO (o CHECKSUM do harness). Em produção é inócuo: lá não existem cópias.
GRANT ALL PRIVILEGES ON `fiscal\_api\_adv%`.* TO 'fiscal_api'@'%';

-- 2. Usuário do setes-api (F2a): lê a voz fiscal SÓ pelas VIEWs publicadas (contrato — D-F15); nunca as
--    tabelas internas do fiscal_api. As views são SQL SECURITY DEFINER (definidor = quem rodou a migration
--    da família, o 'fiscal_api'), então o SELECT na view basta. GRANT MÍNIMO (parecer do guardião na Rodada 0
--    da F2a, `prompt_apis_fiscais_isoladas.md` §22.5-5): só a view de TENTATIVAS — o plano, a prova, a pendência
--    do efeito e o selo leem dela (`readFamilyTransmissions` do núcleo); a view de VOZES é da tela "No fisco",
--    que é da nfse-api (o app compõe — D-F79). Família nova = a view de tentativas DELA (D-F113: o catálogo
--    `VOICE_READINGS` da biblioteca é a lista das famílias instaladas; o boot do setes-api confere cada view).
--    Aplicar na JANELA da F2a (D-F111), junto do usuário 'setes_api' da instância — antes não há leitor.
--    NÚCLEO 5.0.0 (DEPLOY.E1.P6 — janela da NE-6, fiscal-api:FAMILIA.E5.P3): o catálogo `VOICE_READINGS` passou a listar também a
--    família da NF-e (`merchandise`). DESTA seção o 'setes_api' segue recebendo SÓ a linha abaixo (a view de tentativas da NFS-e); a do
--    bloco 2b é de OUTRA janela e não se aplica junto. O
--    setes-api que adotar esse núcleo confere no boot a view de cada família que lê e, ao cunhar número do 55, lê a numeração e a
--    habilitação. Ele precisa das TRÊS linhas da seção 2 do `nfe-api/ops/grants.sql` (as três estão lá; a terceira pela
--    nfe-api:DEPLOY.E1.P10) — num lugar só, para ninguém aplicar pela metade (combinado nfe-api × nfse-api, 2026-11-22). Ordem: DEPOIS das migrations
--    (núcleo 001–007 e a 001 da nfe-api — GRANT em view que ainda não existe falha) e ANTES de reiniciar o setes-api com esse núcleo:
--      - `vw_invoice_merchandise_transmission` — a view de tentativas da NF-e (o mesmo GRANT mínimo daqui, para a outra família);
--      - `vw_invoice_number_void` — as faixas de numeração (D-NE161);
--      - `vw_establishment_issuer` — o ambiente e a virada da habilitação por modelo (D-NE170; migration 007 do NÚCLEO — o boot desta
--        API também a cria, mas quem a lê é o setes-api ao cunhar o número do 55, por isso a linha fica com as da NF-e).
--    A nfse-api NÃO precisa de GRANT novo para subir com o 5.0.0: as views são do 'fiscal_api', que as cria, e o boot daqui confere só
--    a view da NFS-e (`[SERVICE_VOICE_READING]` — D-NE76).
-- GRANT SELECT ON `fiscal_api`.`vw_invoice_service_transmission` TO 'setes_api'@'%';

-- 2b. IBS.E4.P1 (D-IB124/D-IB125/D-IB126 — `prompt_fase_ibs_cbs.md` §15 no Vault): a view dos VALORES de IBS/CBS que o fisco calculou para
--     a NFS-e (`vw_invoice_service_transmission_ibscbs`, migration 008 desta API). O leitor é do núcleo (`readServiceAuthorityIbscbs`) e sai
--     em `fiscal-api/reading` pelo `fiscal-api:IBS.E1.P3`, para o 1º leitor real — a conferência dos títulos no setes-api (D-IB12, D-IB146);
--     o boot do setes-api que o adotar cai sem este GRANT. A linha fica COMENTADA, como a da seção 2 (P-NFSE-5): este script roda ANTES do
--     1º boot, e a view só nasce no boot. Aplicar à mão, DEPOIS da 008 e só com a conta 'setes_api'@'%' já existente (GRANT a conta que
--     não existe cria a conta sem senha — seção 5), antes de reiniciar o setes-api com o leitor; nunca junto da seção 2 acima. No dev:
--     nfse-api:IBS.E4.P2. Esta API não precisa de GRANT para ler: o 'fiscal_api' é dono do banco (seção 1).
-- GRANT SELECT ON `fiscal_api`.`vw_invoice_service_transmission_ibscbs` TO 'setes_api'@'%';

-- 3. Conferência (critério §12.8-2): pela conexão do 'fiscal_api', um INSERT em setes_<cliente>.tb_invoice_event
--    tem que dar ER_TABLEACCESS_DENIED_ERROR; um SELECT … FOR UPDATE em setes_<cliente>.tb_invoice tem que passar.
--    D-F53: `CREATE DATABASE fiscal_api_adv_conferencia` + `DROP DATABASE fiscal_api_adv_conferencia` têm que passar;
--    `CREATE DATABASE setes_conferencia` tem que dar ER_DBACCESS_DENIED_ERROR. `SHOW GRANTS FOR 'fiscal_api'@'%'` lista as 4.
--    D-AU12: `SELECT password FROM setes_central.tb_user` tem que dar ER_TABLEACCESS_DENIED_ERROR e
--    `SELECT * FROM setes_central.vw_user_link LIMIT 1` tem que passar.
--
-- Ordem na implantação: este script ANTES do 1º boot da nfse-api (o boot cria o `fiscal_api` e aplica as migrations).
-- É idempotente (CREATE USER IF NOT EXISTS; GRANT repetido não duplica) — pode rodar de novo a cada ambiente.
--
-- 4. O ATO da virada (`npm run migrate:setes -- --cutover <id> --confirmo-setes-api-parado --vai` — D-F39/D-F44; sem `--vai` é
--    ENSAIO) roda com a
--    credencial do DONO do ERP (a do setes-api), passada SÓ ao processo do ato (DB_USER/DB_PASSWORD na linha de comando,
--    nunca no .env do serviço): ele APOSENTA a habilitação SE do ERP (`UPDATE setes_<cliente>.tb_establishment_issuer SET
--    deleted='S'`) — a única escrita de uma API fiscal no ERP (lista fechada da D-F31). Com o usuário 'fiscal_api' esse
--    UPDATE é negado e o ato INTEIRO volta atrás (nada vira) — o GRANT acima NÃO ganha escrita no ERP.

-- 5. D-F53 — SÓ NO DEV: NENHUM GRANT a host local (DEPLOY.E1.P8, PM-22 — Valdo 2026-11-24).
--    FATO (leitura de 2026-11-24 pela conexão do serviço, MariaDB 10.4.20): entrando por localhost, 127.0.0.1 e ::1, o
--    `SELECT CURRENT_USER()` responde a conta do host '%' — a que a seção 1 deste script cria. A conexão local autentica na conta
--    do host '%', e ela já tem a seção 1a e a 1b; nenhuma conta de host local responde (a tabela de contas do servidor não foi lida).
--    HISTÓRIA: conforme registrado em 2026-10-10 (achado ao rodar os ataques ao vivo; "vai" do Valdo), o GRANT da seção 1b foi
--    aplicado também nos hosts locais do usuário, onde a conexão local autenticava; em 2026-10-31 (D-AU12) uma leitura de permissões
--    registrou linhas desses hosts, e o script só do dev que repetiria a seção 1a neles ficou para a janela — não há registro de que
--    tenha sido aplicado. Hoje essas contas não respondem; o porquê não foi achado. Esse script foi APAGADO.
--    ⚠️ CONHECIMENTO NEGATIVO (incidente de 2026-11-23 no dev): GRANT a uma conta que NÃO existe CRIA a conta, SEM SENHA, quando o
--    `sql_mode` do servidor não tem `NO_AUTO_CREATE_USER` (o do dev não tem; ligá-lo é defesa a mais, não dispensa a conferência).
--    A conta nova, de host mais específico, passa a vencer a do '%' e o login do serviço é recusado; o conserto foi `DROP USER` da
--    conta de host local criada pelo GRANT — NUNCA a do '%'. O texto de um erro de permissão mostra a ORIGEM da conexão, não a
--    conta: antes de QUALQUER GRANT, em qualquer ambiente, conferir com `SELECT CURRENT_USER()` pela conexão do serviço. A resposta
--    esperada é sempre a conta do host '%'; qualquer outra é motivo para PARAR e investigar, não para conceder a ela.
--    A cerca `src/__tests__/grants-d-au12.test.ts` só aceita, em qualquer arquivo de `ops/` (comentário também), conta escrita
--    na forma exata deste arquivo, com o host '%'; arroba fora dessa forma, SQL montado em tempo de execução e escrita direta nas
--    tabelas de contas do servidor são recusados.
