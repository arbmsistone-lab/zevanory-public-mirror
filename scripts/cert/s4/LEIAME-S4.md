# S4 v1: reconciliação db-2 → prod-02 (pacote para contra-auditoria)

**Autorizado (01/12, 20:14):** preparar, implementar e certificar o pacote.
**Não autorizado:** qualquer escrita nos bancos reais. Isso inclui o estágio e o ensaio no prod-02, mesmo com ROLLBACK, e a leitura real do db-2. Cada etapa da seção 6 depende de autorização específica deste pacote, pelo SHA.

## 1. O que o pacote faz, item a item da ordem

| # | Exigência | Como o pacote cumpre | Prova no dry-run |
|---|---|---|---|
| 1 | Preservar as 2.517 linhas de `zpc_records` em `zevanory_restore_preservado` no prod-02 | A tabela é copiada inteira para o mesmo schema e o mesmo nome. Depois da cópia, o banco confere a contagem e o `linhas_sha` declarado pelo db-2 | 2.517 linhas; o `linhas_sha` é recalculado no prod-02 e confere. Uma cópia prévia diferente é recusada (`ERRO_ZPC_CONFERENCIA`) |
| 2 | Backup cifrado pelo mecanismo P20 | `s4-backup-p20.mjs` com o envelope `zevanory-backup-enc/v1` (AES-256-GCM) e a chave `P20_BACKUP_KEYS`. O workflow `s4-backup-p20.yml` roda no gh-pages e no ambiente producao-critica. Duas etapas: **antes** (ponto de restauração, depois do estágio) e **depois** | Com chave sintética: o envelope abre só com a chave certa (chave errada dá `kid_unknown`), traz as 2.517 linhas e não deixa texto claro no arquivo nem no log |
| 3 | SQL homologado lendo **só** o necessário do db-2 | `S4-leitura-db2.sql`, com a mesma guarda, a mesma transação (READ ONLY / REPEATABLE READ) e o mesmo transporte em partes do S3 v2.3.1, sem string de escape. Seleção fixa: `agent_runs` desde 24/11 00:00Z; `owner_chat_messages` inteira (206 linhas, para o item 8); funil desde o dia 24/11; `zpc_records` inteira | Uma guarda sem os limites falha antes de entregar qualquer dado. As contagens lidas são as esperadas |
| 4 | Reconciliar `agent_runs`, `owner_chat_messages`, `funnel_daily` e `funnel_visitors` | Função `pg_temp.s4_aplicar`, numa única transação (seção 2) | Valores finais conferidos linha a linha |
| 5 | Manter os estados e os contadores do prod-02 | `owner_chat_seq` e `vigia_state` não são tocados. O SHA-256 é tirado antes e depois, e qualquer diferença aborta (`ERRO_ESTADO_ALTERADO`) | O contador do chat fica em 7 e o chat vivo fica com 7 linhas |
| 6 | Idempotência, nenhuma colisão, integridade referencial e reversão | Razão por chave (`s4_razao`) e lote (`s4_lote`). Repetir a aplicação dá `JA_APLICADO_NOOP`. Uma colisão de ID com conteúdo diferente aborta. Um `job_id` inexistente aborta. A reversão é exata | Repetir não altera o SHA. A reversão volta as tabelas vivas ao SHA de antes. Reaplicar depois de reverter é recusado |
| 7 | Delta do funil sem duplicar indicadores | Seção 3 | No dia 24, o resultado é igual ao db-2. No dia 25, o resultado é prod-02 + db-2, e um visitante presente nos dois bancos conta uma vez. A diferença `visitors` − visitantes não muda |
| 8 | Equivalência dos campos comuns de `owner_chat_messages` | Todas as linhas presentes nos dois bancos são comparadas campo a campo, nas colunas comuns (todas, exceto `action_session`, que só existe no prod-02). A única diferença tolerada é `action_state`: é estado corrente e o prod-02 prevalece. Ela é contada no relatório. Qualquer outro campo divergente aborta | 4 linhas idênticas e 1 só com `action_state`. Um `body` adulterado é recusado |
| 9 | Dry-run em ambiente isolado | `ci-s4.sh` e o workflow `s4-cert.yml`: db-2 sintético em PG18 e prod-02 sintético em PG17, em contêineres descartáveis, sem segredo | `S4_DRYRUN=PASS` |
| 10 | Pacote final para contra-auditoria | Este diretório, o zip com manifesto e este LEIAME | — |

## 2. Regras por tabela (`S4-aplicar-funcao.sql`)

- **Conferência do lote, no próprio banco.** Antes de aplicar qualquer coisa, o banco confere:
  - o SHA-256 do estágio inteiro;
  - a recomposição de cada tabela (sequência das partes, `r_chars`, `r_bytes` e `r_sha`) e a contagem;
  - o inventário das 5 tabelas e o cabeçalho (versão e transação READ ONLY / REPEATABLE READ na origem).

  Um estágio forjado, com SHA coerente mas conteúdo de tabela adulterado, é recusado com `ERRO_TABELA_ADULTERADA`.
- **`agent_runs`:**
  - linha já existente: precisa ser idêntica nas colunas do db-2, senão `ERRO_COLISAO_AGENT_RUNS`;
  - linha ausente: é inserida, desde que o `job_id` exista (`ERRO_REFERENCIA_AGENT_JOBS`) e que todas as colunas existam no prod-02;
  - linha anterior ao backup (24/11 05:53Z) ausente no prod-02: `ERRO_LINHA_ANTERIOR_AO_BACKUP_AUSENTE`, porque contradiz o S3.
- **`owner_chat_messages`:**
  - equivalência do item 8;
  - as linhas que só existem no db-2 (9 no real) vão para `zevanory_restore_preservado.owner_chat_messages_db2`, com o `id` e o `seq` originais.
  - **Por quê:** o contador do chat no prod-02 continuou a partir do backup, então os `seq` da janela **colidem** com mensagens do prod-02. No dry-run, os 2 `seq` colidem. Inserir no chat vivo exigiria renumerar e mexer no contador, contrariando o item 5. O relatório conta as colisões de `seq` e de `dedupe_key` que haveria.
- **`zpc_records`:** item 1.
- **`funnel_visitors`:** as chaves ausentes são inseridas (`ON CONFLICT DO NOTHING`); cada inserção vai para a razão.
- **Travas:** as 4 tabelas vivas ficam em `SHARE ROW EXCLUSIVE`, com `lock_timeout` de 2 s. Se outra sessão segurar a tabela, a aplicação aborta sem nenhum efeito (provado). O Worker espera no máximo a duração da transação.

## 3. Regra do delta do funil (item 7)

O worker grava `day` em **UTC** (`worker/funnel.mjs`). O backup foi às 05:53Z do dia **24/11** e o corte às 22:22Z do dia **25/11**.

**Por chave (dia, página, métrica):**

    delta = n(db-2) − B        novo = n(prod-02) + delta

`B` é o valor da chave no backup:
- **dia 24 (dia do backup):** B = n(prod-02). O prod-02 nasceu desse backup e não recebe escrita com dia 24 desde o corte. Resultado: igual ao db-2. Um delta negativo aborta.
- **dia 25 (dia do corte):** B = 0, porque o backup é do dia 24. Resultado: prod-02 + db-2 (a produção antes do corte mais a de depois).
- **Fora de 24 a 25:** aborta (`ERRO_DIA_FORA_DA_JANELA`).
- **Métrica `visitors`:** o delta é o **número de visitantes de fato inseridos** naquele (dia, página). Um visitante presente nos dois bancos (mesmo `vhash`) conta uma vez.
  - No dia 24, esse número precisa bater com n(db-2) − B (`ERRO_VISITANTES_INCONSISTENTES`).
  - Visitante inserido sem a métrica no db-2: aborta.

**Provas depois da aplicação, na mesma transação:**
- nenhuma chave do dia 24 diferente do db-2;
- a diferença `visitors` − nº de visitantes por (dia, página) é igual antes e depois. Se algum indicador dobrasse, ela mudaria.

**Cada delta é aplicado uma única vez.** A razão registra a chave, o antes, o depois e o delta, e o lote marca APLICADO. Repetir é no-op provado.

## 4. Reversão (`S4-reverter-efetivar.sql`, só com autorização própria)

- **O que desfaz:** só o que o lote fez nas tabelas vivas. Cada linha inserida precisa estar como foi inserida, e cada contador precisa estar no valor "depois" da razão; senão aborta.
- **O que não apaga:** as cópias isoladas, ou seja, `zpc_records` e `owner_chat_messages_db2`. A ordem não autoriza exclusão de registro.
- **Depois:** o lote fica REVERTIDO e não pode ser reaplicado.

## 5. Transporte do db-2 para o prod-02 (console Neon, mesma aba)

`coletor-s4.js` usa o mesmo método do coletor S3 v2.3.2, com quatro diferenças:
- **Hashes:** o coletor confere os hashes dos 5 arquivos antes de usá-los.
- **Guarda de rede:** é ligada antes de colar qualquer SQL. O WebSocket do banco passa. São **bloqueados** os envios por fetch, XHR ou beacon que:
  - vão para a IA de nome de consulta;
  - contêm texto do S4 (nomes de tabela e função);
  - ou passam de 4 KB.

  O coletor registra só contagens e tamanhos.
- **Dados lidos:** ficam só na aba. Para sobreviver à troca de conta Neon, que é feita **na mesma aba** como no S3, as linhas são guardadas **cifradas** (AES-256-GCM) no IndexedDB da aba. A chave efêmera fica no `sessionStorage`. Fora do banco, só sai o resumo (metadados e hashes).
- **Estágio:** no prod-02, o coletor gera o SQL de estágio (`s4-estagio.mjs`) para colar no editor. O lote é o SHA-256 do conteúdo, igual ao do CLI (provado).
  - O SQL vem dividido em **execuções de até 1 MB**, cada uma uma transação própria e idempotente.
  - Só a última confere o lote inteiro (`ESTAGIO_OK`).
  - Um estágio parcial não aplica nada: a aplicação recusa com `ERRO_ESTAGIO_SHA` (provado).
- **Limpeza:** `apagar()` remove a chave e o lote; depois a aba é recarregada.

## 6. Roteiro de execução, com uma autorização em cada passo e qualquer erro sendo NO-GO sem nova tentativa automática

1. **Leitura no db-2**, conta ARBM, só leitura:
   - `guardarRede`, `preparar`;
   - colar `S4-leitura-db2.sql` e conferir o hash no editor;
   - Run, `coletar`, `processar`;
   - conferir o resumo: contagens 30 e 9 na janela, `zpc` 2.517, funil.
2. **Estágio no prod-02** (1ª escrita real, no schema isolado): trocar para a conta ZEVANORY na mesma aba; `estagio()`; colar; `ESTAGIO_OK`.
3. **Backup P20, etapa "antes"** (workflow `s4-backup-p20`, aprovação do proprietário).
4. **Ensaio no prod-02** (`S4-aplicar-ensaio.sql`, ROLLBACK): conferir o relatório.
5. **Efetivar** (`S4-aplicar-efetivar.sql`): o relatório precisa ser **idêntico** ao do ensaio.
6. **Backup P20, etapa "depois".** `apagar()` e recarregar a aba.
7. **Prova de aceite:** nova coleta S3 v2.3.1 nos dois bancos.
   - Esperado: a janela de `agent_runs` e as chaves do funil não aparecem mais como "só no db-2".
   - `zpc_records` e `owner_chat_messages_db2` aparecem só no prod-02, no schema isolado.
   - As demais diferenças são as já classificadas no laudo do S3.

## 7. Decisões e limites que o proprietário precisa conhecer

- **Mensagens da janela do chat:** ficam preservadas isoladas e não vão para o chat vivo, por causa da colisão de `seq` (seção 2). Levá-las ao chat vivo exigiria uma regra de renumeração com autorização própria.
- **Retenção do backup P20:** o artefato do GitHub expira em 90 dias, o máximo do repositório. A fonte original continua no db-2, que fica arquivado (S5, sem exclusão).
- **Janela de bloqueio:** durante a aplicação, as gravações de funil e de `agent_runs` do Worker esperam, normalmente menos de 1 s. Com contenção acima de 2 s, a aplicação aborta sem efeito.
- **Riscos do console que o CI não cobre:**
  - Colar execuções de 1 MB no editor e criar a função `pg_temp` (corpo em `$fn$`) pelo console ainda não foram exercitados no Neon.
  - Antes do passo 2, proponho uma sondagem **sintética** nos moldes da do S3: sem tabela, com ROLLBACK, em tamanhos crescentes, parando na primeira falha. Ela depende de autorização.
- **Hipótese do dia 24:** o prod-02 não recebe escrita com dia 24. A aplicação **prova** isso: dia 24 com valor acima do db-2 aborta.

## 8. Adendo: sondagem sintética no console Neon (01/12, ~23:55Z, autorizada às 20:48 BRT)

**Método:**
- Ambiente: aba do console, projeto db-2, conta ARBM.
- Só dados fictícios e marcadores aleatórios.
- Toda execução terminou em `ROLLBACK`: nenhuma tabela foi lida e nada foi gravado.
- Um registrador de rede, instalado na aba antes da guarda, anotou tamanho, destino e presença do marcador em cada envio da página (fetch, XHR, beacon e WebSocket).

| Prova | Resultado |
|---|---|
| **A, sem a guarda**: `SELECT` do marcador | Executou. O marcador **saiu** para `/ai-api/query_name_generate` (IA de nome) e para `/api/v2/projects/…/query/history` (histórico no servidor). A telemetria (`track.neon.tech`) **não** levou o marcador. **Conclusão: sem a guarda, o texto do SQL fica no histórico e vai à IA.** |
| **B1, com a guarda** (`coletor-s4.js` `7c2c8ddc…`): criação da função de aplicação inteira (18,9 KB, corpo `$fn$`, regex com `\t`) em `pg_temp`, **sem executar**, e ROLLBACK | Os 6 comandos executaram até o ROLLBACK. O console aceita a função. Fora do WebSocket do banco, saíram **0** envios com o marcador; a guarda bloqueou 9 (IA, histórico e telemetria acima de 4 KB) |
| **B2, com a guarda**: estágio fictício de **0,98 MB** numa execução (5 INSERTs de cerca de 200 KB, dollar-quoting aleatório, emoji) em tabela temporária, mais SHA-256 no banco, e ROLLBACK | Os 11 comandos executaram. O SHA-256 calculado no banco é **idêntico** ao calculado na aba (`0eedf39f…`), com 20 linhas e 981.880 bytes. O marcador só trafegou no WebSocket do banco. Fora dele passou um único envio, de 272 bytes, sem marcador |
| **Histórico no servidor**, lido depois pela API do console | Tem o marcador de A. **Não tem** os de B1 nem de B2 |
| **Armazenamento local** depois de esvaziar o editor | `last_query` volta ao tamanho de antes, sem nenhum marcador. Sem IndexedDB e sem `sessionStorage` |

**Regra adicional do roteiro:** depois de cada execução com dados reais, esvaziar o editor (Ctrl+A, Delete) antes de colar a próxima. O `last_query` do console guarda localmente o texto do editor; esvaziar o limpa (provado). A guarda de rede é ligada antes de colar o primeiro SQL, e a aba é recarregada ao final.

**Conclusão:** com a guarda, os dados transferidos não vão para o histórico SQL, a telemetria ou a IA. Só passam pelo WebSocket do próprio banco. O console aceita a função de aplicação e uma execução de 1 MB. A sondagem parou em 1 MB, o máximo de uma execução do estágio, sem insistir com tamanhos maiores.
