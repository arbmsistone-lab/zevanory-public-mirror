# S3 linhas v2.3: transporte em partes (pacote para contra-auditoria)

**Escopo autorizado (01/12):** mudar só o transporte. O cálculo certificado da v2.2 fica preservado.
**Não autorizado:** a coleta real da v2.3 no db-2 e no prod-02. Ela só acontece depois do parecer sobre este pacote.

## 1. O que mudou e o que não mudou

| Item | v2.2 | v2.3 |
|---|---|---|
| CTEs `alvo`, `cols`, `pk`, `q`, `res`, `chk` (k, h, ts, sig, n, ok_pk) | certificado | **idênticos, linha a linha** (`diff` do CI e local) |
| Transação | REPEATABLE READ READ ONLY, limites conferidos pela guarda G | **igual** (mesma guarda e mesmos limites) |
| Entrega | 1 SELECT com 104 linhas, `r` inteiro em cada linha (vários MB numa resposta) | 1 cursor `NO SCROLL`, **na mesma transação e no mesmo snapshot**; linhas H, T (metadados sem `r`) e P (pedaços do texto de `r`); `80 × FETCH FORWARD 10` |
| Limite por parte | — | ≤ 50.000 caracteres e **≤ 200.000 bytes, conferido no banco** (`ERRO_PARTE_GRANDE` aborta) |
| Ordem | `rec, nome` | `rec, nome, parte` em `COLLATE "C"` (determinística) |
| HMAC | `transformar.mjs`, fora do banco | **o mesmo arquivo, sem alteração** (`47b5e145…`) |
| Recomposição | — | `recompor.mjs` devolve o bruto v2.2. Antes, exige: guarda; cabeçalho único e versão; ordem estrita (sem duplicata nem troca); total de linhas = `linhas_cursor`; sequência 0..n-1 por tabela; pedaços intermediários com exatamente 50.000 caracteres (truncamento); comprimento, bytes e SHA-256 do texto de `r` iguais aos declarados pelo banco (adulteração); inventário e `tabelas_sha` |

## 2. Arquivos (SHA-256)

| Arquivo | SHA-256 |
|---|---|
| `S3-linhas-v23-partes.sql` | `39cf04cf86e3cabd5f97eb9dc80ed1048f15b3d412f64f8f7f0a051d6b96cb1a` |
| `recompor.mjs` | `199bc12564faaf5240876d6d979fb59bb2db425e0da06cad171030c650df92c3` |
| `transformar.mjs` (inalterado) | `47b5e145d7823968805aa34275f5b47431f8bfe4f37948ac1eb40c021e5c0a48` |
| `compare.py` (inalterado) | `93cfea9d1c35d717aa7f0f9717f2df3a1fc95d4d1a9ed28caa941a228baf9b47` |
| `mutacoes-recompor.mjs` | `8714eb288a660027a3f8db4f1c7787c103943ecfed498d2d21489b1547ef549c` |
| `coletor-navegador.js` | ver `MANIFESTO` do pacote |

## 3. Certificação no CI (PG17 e PG18, contêineres descartáveis, dados sintéticos)

Execução `46740229014`, commit `9d35137e`: **`S3_LINHAS_V2_3_CERT=PASS`**. A v2.2 continua com `S3_LINHAS_V2_2_CERT=PASS`.

| Exigência | Prova no CI |
|---|---|
| **Identidade do cálculo** | v2.3 recomposta = v2.2 em todas as tabelas (`k`, `h`, `ts`, `n`, `sig`), em PG17 e PG18. O `compare.py` sobre as duas evidências HMAC dá equivalência sem nenhuma diferença; a única coluna excluída é o `tsvector` da fixture |
| **Snapshot único** | Uma escrita concorrente (500 inserções e 10 exclusões) é feita **depois da guarda e do DECLARE e antes do 1º FETCH**. O resultado continua idêntico ao da v2.2 tirada antes da escrita. Depois da coleta, a escrita aparece (contraprova) |
| **Continuidade e integridade das partes** | 14 contraprovas recusadas com o motivo certo: parte ausente, duplicada, trocada, truncada no meio, última truncada, 1 caractere adulterado, `r_sha` adulterado, tabela ausente, cabeçalho ausente ou duplicado, guarda ausente, versão errada, FETCH faltando no fim, pedaço acima do limite |
| **Limite de 200 KB por parte** | O banco aborta acima de 200.000 bytes. O CI mede a maior parte: 50.001 bytes. Uma tabela de 4.000 linhas saiu em 15 partes |
| **Limites operacionais** | Sem os `SET` ou com `statement_timeout` alterado, a guarda falha **antes** da coleta (`ERRO_LIMITES_NAO_EFETIVOS`), sem nenhuma linha H, T ou P |
| **PG17 e PG18** | tudo acima nas duas versões (170012 e 180007) |

## 4. Sondagem sintética no console Neon (01/12, 21:20–21:24Z, prod-02)

**Método:** nenhuma tabela lida, nada escrito, nenhuma configuração alterada. Cada execução teve os mesmos `SET` e a mesma transação READ ONLY.
- No navegador, um registrador guardou só o **tamanho** das mensagens do WebSocket e os eventos de abertura e fechamento. O conteúdo não foi guardado.
- Os tamanhos subiram em ordem: **250 KB, 500 KB, 1 MB, 2 MB, 4 MB, 8 MB e 12 MB**, numa única célula `repeat('x', n)`.

**Resultados:**
- Todas as execuções foram completas: `SELECT 1` e `COMMIT`, em 1 a 3 s. A soma das mensagens recebidas bate com o tamanho pedido.
- Houve **um único WebSocket** (`ep-purple-firefly…`, sa-east-1), aberto às 21:20:58 e **nunca fechado** e sem erro.
- **JSON sintético de 3,7 MB** (20.000 elementos `[k, h, {ts}]`, o formato da v2.2) numa célula: completo.
- **Formato exato da v2.3:** `DECLARE` mais 80 `FETCH FORWARD 10` de 120 linhas × 50.000 caracteres, cerca de 6 MB.
  - **88 comandos executados**: 12 `FETCH 10`, os demais vazios, `CLOSE` e `COMMIT`. Levou 7 s, com a mesma conexão.
  - Na grade, cada célula de 50.000 caracteres pôde ser lida inteira pelo texto da tela.

**Parada:** não houve falha até 12 MB por resposta. A sondagem parou aí, como manda a ordem: não insistir com respostas maiores.

## 5. Causa da falha da v2.2 (20:22Z)

| Hipótese | Evidência | Conclusão |
|---|---|---|
| Timeout | A aba 13 apareceu em cerca de 2 s e sumiu. O `statement_timeout` era de 120 s, e nenhum erro de cancelamento foi mostrado | **descartada** |
| Perda de sessão | O status ficou "Connected (13 queries)". Nas sondagens, a conexão não fechou nem deu erro em nenhum tamanho | **descartada** |
| Limite de tamanho de uma resposta | até 12 MB numa célula e 3,7 MB de JSON passaram | **descartada até 12 MB** |
| **Tratamento da resposta pelo cliente do console** | A v2.2 foi a única com **muitas linhas e várias células grandes de JSON** (104 linhas, algumas com MB) numa única resposta paginada. O console descartou a aba sem erro e não executou o `COMMIT` | **causa mais provável, não reproduzida.** Reproduzir exigiria respostas sintéticas iguais ou maiores que a real, e a ordem é não insistir |

**Por que a v2.3 não depende dessa causa:** cada resposta tem no máximo 10 linhas e cerca de 500 KB. Os pedaços de `r` não são JSON válido isoladamente. Esse formato foi executado no próprio console sem falha (seção 4).

## 6. Proteção dos hashes brutos e da chave (coleta real, quando autorizada)

- O SQL não tem chave. O console envia o **texto do SQL** para o histórico (até 9 KB) e para `/ai-api/query_name_generate`, que gera o nome da consulta: **só o SQL, sem dados**.
- A chave fica só no `sessionStorage` da aba, a mesma nas duas coletas, e é apagada ao final (`apagarChave`). Nunca aparece em log, chat ou arquivo.
- Os hashes brutos ficam só na memória da aba e na grade da tela. O `coletor-navegador.js` lê a grade, recompõe, confere e aplica o HMAC. Só a evidência HMAC sai da aba.
- Ao final, a aba é recarregada (limpa a grade). Depois disso confiro que `localStorage` e IndexedDB não guardam nada além do texto do SQL.
- Durante a coleta, o mesmo registrador de rede mede o que sai para `track.neon.tech` (telemetria do console): tamanho de cada envio e se algum contém um hash bruto da coleta. O resultado vai para o laudo.
- `compare.py` recusa chaves diferentes nas duas coletas.

## 7. Roteiro da coleta real (só depois do parecer e da autorização)

1. Janela :20–:30, fora dos minutos de cron. Uma única execução por banco; qualquer erro é NO-GO, sem nova tentativa automática.
2. **prod-02** (conta ZEVANORY), na aba do console:
   - `preparar` confere os 3 hashes e gera a chave;
   - o SQL é colado e o hash é conferido no editor;
   - Run, depois `coletar` e `processar`;
   - a evidência HMAC é exportada.
3. O proprietário troca, **na mesma aba**, a conta Neon para a ARBM e executa o **db-2** com a mesma chave.
4. `apagarChave`, recarregar a aba e conferir o armazenamento.
5. `compare.py` e laudo. Não se declara equivalência enquanto houver divergência não explicada.

## 8. Adendo v2.3.1 (01/12, 22:03Z): causa real da falha da v2.2, encontrada no teste sintético do coletor

**Como apareceu.** No teste sintético do coletor (condição 1 da autorização), feito sem ler tabela nenhuma, a 13ª instrução, o `DECLARE`, travou do mesmo jeito que a v2.2: a aba não apareceu, o console não mostrou erro e o status ficou em "Connected (13 queries)".

**Isolamento.** Rodei diagnósticos sintéticos, cada um com uma instrução mínima:

| Instrução testada | Resultado |
|---|---|
| os 10 `SET` + `BEGIN` + `SELECT` simples | completa |
| `SELECT string_agg(x, E'\n' …)` | **trava**, igual à v2.2 |
| `SELECT 'ab c' ~ '^[A-Za-z0-9+/=\s]+$'` | completa |
| `SELECT string_agg(x, chr(10) …)` | completa |

**Causa:** o editor SQL do console Neon trava em qualquer instrução que tenha uma string de escape `E'…'`. Não é tamanho, timeout nem sessão. A v2.2 tinha `E'\n'` em `tabelas_sha`, e a v2.3 herdou.

**Correção (v2.3.1):** a única mudança é `E'\n'` → `chr(10)` em `tabelas_sha`, que dá o mesmo caractere e o mesmo hash. O comentário da 1ª linha também foi atualizado. O cálculo não mudou. O SHA-256 do SQL passa a ser `db62dae0c8bd79eb2a65d7d07e234e7bedc120206b95352df3a43a71b4e6c9cc`, e o `coletor-navegador.js` foi atualizado com esse hash.

## 9. Adendo v2.3.2 (01/12, 22:51Z): leitor da grade

**O que aconteceu.** A coleta real do db-2 executou completa no banco (95 comandos até o COMMIT). Na recomposição, o `recompor.mjs` recusou com `PARTES_TRUNCADA:public.agent_runs`. Foi falha fechada, e nenhuma evidência foi gerada.

**Causa.** O coletor lia a grade da tela por `innerText`, que tira espaços nas pontas das células. Três pedaços de `agent_runs` (11, 18 e 24) começam com espaço, porque o corte de 50.000 caracteres caiu logo depois de uma vírgula do JSON. Lidos assim, ficaram com 49.999 caracteres. Lidos por `textContent`, têm os 50.000 exatos.

**Correção v2.3.2.** Só o `coletar()` do `coletor-navegador.js` mudou: agora lê o `textContent` de cada `<td>`. O SQL, o recompositor e o transformador não mudaram. A integridade continua garantida pelo `recompor.mjs`, que confere o SHA-256 de cada tabela contra o valor declarado pelo banco.

**Efeito sobre a coleta do prod-02:** nenhum. Ela passou por todas as conferências de SHA, então o texto lido estava íntegro.
