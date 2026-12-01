# S5: procedimentos de descomissionamento do db-2 (preparados, não executados)

**Ordem de 01/12, 20:14:**
- preparar todos os procedimentos independentes;
- o db-2 fica **arquivado** de início, depois de provado o custo zero;
- **não** há exclusão de banco, branch, backup ou registro;
- a execução depende do **aceite integral do S4**.

## Pré-requisitos (todos obrigatórios)

1. **S4 aceito:**
   - laudo do S4;
   - prova de aceite, que é a nova coleta S3 v2.3.1 nos dois bancos, só com as diferenças classificadas;
   - backups P20 "antes" e "depois" com o manifesto conferido.
2. **Cobertura dos dados do db-2:** nenhum dado do db-2 fica sem cópia fora dele.
   - **57 tabelas** são idênticas linha a linha ao prod-02 (S3).
   - As linhas que existem só no db-2 (janela, `zpc_records` e chat da janela) passam a existir no prod-02 pelo S4 e no backup P20.
   - O resto das diferenças é ciclo de vida por desenho: cópias, marcadores, nonces e cotas, todos classificados no laudo do S3.
   - O db-2 continua existindo, arquivado.

## Procedimentos

| # | Procedimento | Como | Escrita? | Quem aprova |
|---|---|---|---|---|
| P1 | **Inventário dos consumidores de `DATABASE_URL`** | Workflow `database-url-consumer-inventory` (já existe, só leitura, nenhuma conexão), com `expected_host_sha256` = SHA-256 do host normalizado do **prod-02**. PASS quer dizer que nenhum consumidor aponta para o db-2 | não | proprietário (environment) |
| P2 | **Busca de referências no repositório e nos segredos** | `git grep` pelo id do endpoint do db-2 (`delicate-band-07722808`) e pelos hosts antigos. Lista de segredos por environment (só os nomes, pela API) | não | — |
| P3 | **Prova de custo zero do db-2 arquivado** | Console Neon, org ARBM, só leitura: plano (Free), uso do mês (compute, armazenamento e transferência) e estado do compute (suspenso). Registro em captura de metadados, **sem nenhuma alteração de configuração** | não | proprietário (login ARBM) |
| P4 | **Arquivamento** | O plano Free do Neon suspende o compute sozinho quando não há conexão e arquiva branches inativas, sem custo. Não há nada a executar: o passo é observar (P3) depois de 7 dias sem consumidores (P1) | não | — |
| P5 | **Revogação de credenciais do db-2** | Se P2 encontrar algum segredo com a URL do db-2: trocar o valor pelo do prod-02, ou remover o segredo do environment. É alteração de configuração e exige autorização própria. **O banco não é tocado** | config. (GitHub) | proprietário |
| P6 | **Registro final** | Laudo S5: P1–P5, com hashes e datas. A decisão sobre o db-2 continua sendo do proprietário. **Apagar exige autorização explícita**, e o executor não apaga | não | — |

## O que este S5 não faz

- Não apaga banco, branch, backup nem registro.
- Não altera a configuração do Neon.
- Não muda o plano.
- Não troca a conta: a ARBM é usada só para o db-2, como já autorizado.
