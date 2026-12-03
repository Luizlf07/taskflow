# TaskFlow

Gerenciador de tarefas usado como projeto da disciplina de DevOps. A aplicação
é pequena de propósito: o objeto do trabalho são as práticas de engenharia em
volta dela — ramificação, commits padronizados, Integração Contínua,
containerização, Entrega Contínua, segurança no pipeline e observabilidade.

| | |
| --- | --- |
| **Imagem** | `ghcr.io/luizlf07/taskflow` |
| **Aplicação** | <http://localhost:3000> |
| **Grafana** | <http://localhost:3001> |
| **Prometheus** | <http://localhost:9090> |

---

## Arquitetura da solução

```mermaid
flowchart TB
    subgraph nav["Navegador"]
        UI["Interface<br/>public/index.html"]
    end

    subgraph app["Contêiner da aplicação"]
        HTTP["app.js<br/>rotas HTTP"]
        OBS["observabilidade.js<br/>métricas e logs"]
        REGRAS["tasks.js<br/>regras de negócio"]
        CONN["db.js<br/>conexão"]
    end

    DB[("PostgreSQL<br/>contêiner")]
    PROM["Prometheus<br/>coleta /metrics"]
    GRAF["Grafana<br/>painéis"]

    UI -->|fetch| HTTP
    HTTP --> OBS
    HTTP --> REGRAS
    REGRAS --> CONN
    CONN --> DB
    PROM -->|a cada 15s| OBS
    GRAF -->|consulta| PROM
```

**Por que esta separação.** `tasks.js` não conhece HTTP e `app.js` não conhece
SQL. Isso é o que torna possível ter teste unitário de verdade: as validações
rodam sem subir servidor nem banco. A observabilidade entra como *middleware*,
antes das rotas, para que **toda** requisição seja medida — inclusive as que
terminam em erro.

### Estrutura

```
src/
├── observabilidade.js   métricas Prometheus e logs estruturados
├── db.js                conexão com o PostgreSQL e criação da tabela
├── tasks.js             regras de negócio e consultas
├── app.js               rotas HTTP e entrega da interface
└── server.js            sobe o servidor

public/index.html        interface de interação

observabilidade/
├── prometheus.yml       configuração da coleta
└── grafana/             fonte de dados e dashboard provisionados

tests/
├── tasks.test.js        unitários (regras puras, sem banco)
└── api.test.js          integração (HTTP + PostgreSQL real)
```

---

## Execução local

Requer **Docker Desktop** instalado e aberto.

```bash
cp .env.example .env     # preencha POSTGRES_PASSWORD e GRAFANA_PASSWORD
docker compose up --build
```

Sobe quatro contêineres: aplicação, PostgreSQL, Prometheus e Grafana.

| Serviço | Endereço | Acesso |
| --- | --- | --- |
| Aplicação | <http://localhost:3000> | — |
| Grafana | <http://localhost:3001> | o que você pôs no `.env` |
| Prometheus | <http://localhost:9090> | — |

O Grafana sobe com a fonte de dados e o dashboard **já carregados** — não
precisa configurar nada pela interface. O painel fica em
**Dashboards → TaskFlow — Observabilidade**.

Para derrubar tudo, inclusive os dados:

```bash
docker compose down -v
```

### Sem Docker

Requer Node.js 20 e um PostgreSQL acessível.

```bash
cp .env.example .env     # ajuste a DATABASE_URL
npm ci
npm start                # http://localhost:3000
npm test                 # 22 testes
```

Sem Docker não há Prometheus nem Grafana, mas as métricas continuam acessíveis
em <http://localhost:3000/metrics>.

---

## Endpoints

| Método | Rota | O que faz |
| --- | --- | --- |
| `GET` | `/health` | Verifica a aplicação e a conexão com o banco |
| `GET` | `/metrics` | Métricas no formato Prometheus |
| `GET` | `/tasks` | Lista as tarefas (filtro: `?status=pendente`) |
| `GET` | `/tasks/:id` | Busca uma tarefa |
| `POST` | `/tasks` | Cria uma tarefa (`title`, mínimo 3 caracteres) |
| `PATCH` | `/tasks/:id/concluir` | Marca como concluída |
| `DELETE` | `/tasks/:id` | Apaga uma tarefa |

```bash
curl -X POST http://localhost:3000/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title": "Estudar observabilidade"}'
```

---

## Testes

São 22 testes de dois tipos:

- **Unitários** — exercitam as regras de validação diretamente: título com
  menos de 3 caracteres, status inexistente, id inválido. Não tocam no banco
  nem no HTTP.
- **Integração** — fazem requisições HTTP reais contra a aplicação com um
  **PostgreSQL de verdade** por trás, verificando códigos de resposta
  (201, 204, 400, 404), persistência e as métricas geradas.

No pipeline o banco sobe como *service container*; na máquina do
desenvolvedor, pelo `docker compose`. Em nenhum dos dois casos o teste roda
contra um substituto — se a consulta SQL estiver errada, o teste quebra.

---

## Observabilidade

### Métricas

A aplicação expõe `/metrics` no formato Prometheus. São três grupos:

| Métrica | O que mede |
| --- | --- |
| `http_requests_total` | Contador de requisições, com rótulos de método, rota e status |
| `http_request_duration_seconds` | Histograma da duração, para calcular percentis |
| `process_*`, `nodejs_*` | CPU, memória residente, descritores e atraso do *event loop* |

**Detalhe que importa:** o rótulo `rota` usa o padrão (`/tasks/:id`) e não o
caminho real (`/tasks/42`). Sem isso, cada id viraria uma série nova no
Prometheus e a memória dele cresceria sem limite — é o problema conhecido como
explosão de cardinalidade.

### Logs

Uma linha JSON por requisição, na saída padrão:

```json
{"nivel":"info","hora":"2026-12-03T11:36:48.174Z","metodo":"GET","caminho":"/tasks","status":200,"duracao_ms":2}
```

Em contêiner, a saída padrão é onde qualquer coletor de logs procura. JSON
evita precisar de um *parser* próprio para ler o que a aplicação escreveu.

### Dashboard

Quatro painéis, correspondendo aos quatro sinais que o enunciado pede:

| Painel | Consulta |
| --- | --- |
| **Tráfego** | `sum by (rota) (rate(http_requests_total[1m]))` |
| **Taxa de erros** | % de respostas 4xx e 5xx sobre o total |
| **Latência** | percentis 50 e 95 a partir do histograma |
| **Consumo de recursos** | memória residente e fração de CPU |

O dashboard é versionado em
[`observabilidade/grafana/dashboards/taskflow.json`](observabilidade/grafana/dashboards/taskflow.json).
Ele é infraestrutura como código igual ao resto: sobe junto com o ambiente, e
mudança nele passa por Pull Request.

---

## Pipeline

```mermaid
flowchart LR
    A["Commit<br/>em branch curto"] --> B["Pull Request"]
    B --> C["CI: Testes<br/>22 testes + Postgres"]
    B --> D["CI: Trivy<br/>dependências e segredos"]
    B --> E["CI: Build + Trivy<br/>imagem"]
    B --> F["CodeQL<br/>análise estática"]
    C --> G{"Tudo verde?"}
    D --> G
    E --> G
    F --> G
    G -->|não| H["Merge bloqueado"]
    G -->|sim| I["Merge na main"]
    I --> J["CD: build"]
    J --> K["CD: Trivy<br/>na imagem"]
    K --> L["CD: publica<br/>no GHCR"]
    L --> M["CD: deploy em<br/>homologação"]
    M --> N["Teste de fumaça"]
```

### CI — [`.github/workflows/ci.yml`](.github/workflows/ci.yml)

Roda a cada push na `main` e a cada Pull Request:

- **Testes** — sobe o PostgreSQL como service container e roda a suíte
- **Varredura de segurança** — Trivy nas dependências e no código
- **Build e varredura da imagem** — constrói o Dockerfile e varre a imagem

### CodeQL — [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml)

Análise estática do código em cada Pull Request e semanalmente.

### CD — [`.github/workflows/cd.yml`](.github/workflows/cd.yml)

- **Construir e publicar imagem** — constrói, **varre**, e só então publica no
  GitHub Container Registry
- **Deploy em homologação** — baixa a imagem publicada, sobe banco e aplicação
  como contêineres numa rede isolada e roda um **teste de fumaça**: consulta o
  `/health`, cria uma tarefa e lê de volta

---

## Segurança no pipeline (DevSecOps)

Duas ferramentas, com papéis diferentes:

| Ferramenta | O que procura | Onde roda |
| --- | --- | --- |
| **Trivy** | Vulnerabilidade conhecida (CVE) em dependências e na imagem; credencial esquecida no código | CI e CD |
| **CodeQL** | Defeito no código que nós escrevemos: injeção de SQL, caminho não sanitizado, dado do usuário chegando onde não devia | CI e semanal |

A distinção importa: Trivy encontra problema que **outra pessoa** introduziu
numa biblioteca; CodeQL encontra problema que **nós** escrevemos.

### Política de bloqueio

```
severity: CRITICAL,HIGH
ignore-unfixed: true
exit-code: 1
```

Reprovamos apenas vulnerabilidade **com correção disponível**. A escolha é
deliberada: vulnerabilidade sem patch não se resolve com build vermelho, e um
pipeline que vive vermelho deixa de ser lido — vira ruído que todo mundo
ignora. Severidade média e baixa aparece no log, mas não bloqueia.

### Ordem dos passos no CD

A imagem é construída e carregada **localmente** primeiro. Só vai para o
registry depois de passar na varredura. Nada publicado sem ser verificado.

---

## Versionamento semântico

As imagens são etiquetadas a partir das tags do Git:

| Evento | Etiquetas geradas |
| --- | --- |
| Push na `main` | `latest`, `sha-<commit>` |
| Tag `v1.2.3` | `1.2.3`, `1.2`, `latest`, `sha-<commit>` |

```bash
git tag v1.1.0
git push origin v1.1.0
```

A etiqueta `sha-<commit>` garante que **toda** imagem publicada seja
rastreável até o commit exato que a originou.

---

## Rollback

Toda versão publicada continua no registry, então voltar atrás é reimplantar
uma etiqueta anterior — não reverter código.

**Pela interface:** Actions → workflow **CD** → **Run workflow** → informe a
versão em `versao` (ex: `1.0.0`) → **Run**.

**Pela linha de comando:**

```bash
gh workflow run cd.yml -f versao=1.0.0
```

O job de homologação detecta que a execução foi manual, **pula a etapa de
build** e implanta direto a versão informada.

### Simulação documentada

| Passo | Ação | Resultado |
| --- | --- | --- |
| 1 | `git tag v1.0.0 && git push origin v1.0.0` | Imagem `1.0.0` publicada e implantada |
| 2 | Merge de uma mudança com defeito | Imagem `latest` publicada e implantada |
| 3 | Defeito aparece em homologação | Teste de fumaça falha ou comportamento errado |
| 4 | **Run workflow** com `versao = 1.0.0` | Homologação volta à versão anterior |
| 5 | Corrigir pelo fluxo normal de Pull Request | `v1.0.1` publicada |

O rollback não altera o histórico: o commit com defeito continua registrado, e
a correção entra como versão nova.

---

## Gestão de segredos

Nenhuma senha, token ou string de conexão aparece no código-fonte.

| Segredo | Onde fica | Quem usa |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Secrets do GitHub Actions | CI e CD |
| `GITHUB_TOKEN` | Gerado automaticamente a cada execução | Autenticação no GHCR |
| Credenciais locais | Arquivo `.env`, fora do versionamento | Desenvolvimento |

O `GITHUB_TOKEN` merece destaque: é criado pelo Actions no início da execução
e expira no fim dela. Não existe credencial de registry para alguém vazar,
porque não existe credencial permanente.

O Trivy também varre o código em busca de credencial esquecida — defesa contra
o erro humano de commitar uma senha por engano.

---

## Estratégia de ramificação: Trunk-Based Development

A `main` é a única branch permanente e está sempre em estado entregável.
Branches de funcionalidade duram até 2 dias e voltam por Pull Request.

```
main  ──●───●───●───●───●───●──▶   sempre verde
         \     /     \     /
          ●───●       ●───●        branches curtos
```

```bash
git checkout main && git pull
git checkout -b feat/nome-da-mudanca
git commit -m "feat: descricao da mudanca"
git push -u origin feat/nome-da-mudanca
```

### Por que Trunk-Based e não Git Flow

| | Trunk-Based | Git Flow |
| --- | --- | --- |
| Integração | Diária | Só ao fechar a release |
| Conflitos de merge | Raros e pequenos | Frequentes e grandes |
| Retorno do CI | Em minutos | Tardio |
| Branches permanentes | 1 | 2 ou mais |

Git Flow foi feito para software com várias versões em produção ao mesmo
tempo. Para uma aplicação entregue continuamente, seus branches longos criam o
problema que a Integração Contínua existe para resolver.

---

## Regras de proteção da branch principal

| Regra | Efeito |
| --- | --- |
| Pull Request obrigatório | Ninguém dá push direto na `main` |
| Status checks obrigatórios: `Testes`, `Varredura de seguranca`, `Build e varredura da imagem`, `Analise estatica` | Nada entra com teste quebrado **nem com vulnerabilidade pendente** |
| Branch atualizado antes do merge | O código é testado contra a `main` atual |
| Force push bloqueado | O histórico da `main` não é reescrito |
| Exclusão da branch bloqueada | A `main` não pode ser apagada |
| Histórico linear | Só squash merge |

> **Nota.** O número de aprovações exigidas está em 0 porque o repositório tem
> um único colaborador, e o GitHub não permite aprovar o próprio Pull Request.
> Num time, essa regra iria para 1.

---

## Padrão de commits

Todo commit segue o **Conventional Commits**:

```
<tipo>: <descrição no imperativo>
```

Tipos usados: `feat`, `fix`, `docs`, `test`, `chore`, `ci`, `build`, `perf`.

```
feat: instrumenta a aplicacao com metricas e logs
ci: adiciona varredura de vulnerabilidades com trivy
fix(cd): usa o nome da imagem em minusculas no deploy
```

Um histórico padronizado permite gerar changelog automaticamente e deduzir a
próxima versão semântica a partir dos tipos de commit.

---

## Análise de riscos

| # | Risco | Probabilidade | Impacto | Mitigação adotada |
| --- | --- | --- | --- | --- |
| 1 | Credencial vazar no repositório | Média | Alto | Secrets do Actions, `.env` ignorado, varredura de segredos pelo Trivy |
| 2 | Dependência com vulnerabilidade conhecida | Alta | Médio | Trivy no CI e no CD, reprovando CVE com correção |
| 3 | Defeito introduzido no código | Alta | Médio | 22 testes, CodeQL, PR obrigatório com CI verde |
| 4 | Deploy quebrado chegar em homologação | Média | Alto | Teste de fumaça após o deploy; rollback por versão em segundos |
| 5 | Perda de dados do banco | Baixa | Alto | Volume nomeado no compose. **Não há backup automatizado** — limitação conhecida |
| 6 | Imagem base ficar desatualizada | Alta | Médio | Varredura semanal do CodeQL e Trivy a cada build; atualização manual |
| 7 | Explosão de cardinalidade no Prometheus | Média | Médio | Rótulo de rota usa o padrão e não o id |
| 8 | Indisponibilidade sem ninguém perceber | Média | Alto | Dashboard com erros e latência. **Não há alerta automático** — limitação conhecida |
| 9 | Vazamento de detalhe interno em mensagem de erro | Média | Médio | Erro 500 devolve mensagem genérica; o detalhe vai só para o log do servidor, com teste cobrindo |
| 10 | `/metrics` acessível sem autenticação | Alta | Baixo | Exposto de propósito neste projeto, para a demonstração. Em produção ficaria restrito à rede interna — **limitação conhecida** |
| 11 | Varredura de segurança falhar sem bloquear o merge | Alta | Alto | Os quatro checks são obrigatórios na regra de proteção, não apenas o de testes |

As duas limitações marcadas são conscientes: backup de banco e alertas são
trabalho real que não cabia no escopo da disciplina. Estão registrados aqui
porque risco conhecido e documentado é diferente de risco esquecido.

---

## Post-mortem

Dois incidentes reais ocorreram durante a Fase 2. Nenhum chegou à `main` sem
ser detectado pelo pipeline.

### Incidente 1 — Build da imagem reprovado por cache

**O que aconteceu.** O primeiro Pull Request da Fase 2 teve o job de build
reprovado em 6 segundos.

```
ERROR: failed to build: Cache export is not supported for the docker driver.
```

**Causa raiz.** O workflow pedia cache do GitHub Actions
(`cache-to: type=gha`), mas o runner vem com um builder de driver `docker`,
que não exporta cache. Falta de conhecimento da ferramenta, não erro de código.

**Correção.** Passo `docker/setup-buildx-action` antes do build, criando um
builder compatível.

**Detecção.** No Pull Request, antes do merge.

### Incidente 2 — Deploy reprovado por maiúscula no nome da imagem

**O que aconteceu.** Após o merge, o CD publicou a imagem com sucesso e
reprovou no deploy.

```
invalid reference format: repository name (Luizlf07/taskflow) must be lowercase
```

**Causa raiz.** Registries Docker só aceitam nome em minúsculas. A
`docker/metadata-action`, usada na publicação, converte automaticamente — por
isso o push funcionou. O `docker pull` do job de deploy, escrito à mão, usava
o nome cru do repositório, que tem um `L` maiúsculo.

**Correção.** O job passou a calcular o nome em minúsculas
(`${GITHUB_REPOSITORY,,}`) antes de usar.

**Detecção.** No pipeline de CD, antes de qualquer usuário.

### O que os dois ensinaram

**Erro de integração não aparece lendo código.** Os dois passaram por revisão
e pelos testes. Só apareceram quando o pipeline executou de verdade, contra as
ferramentas de verdade.

**Falha cedo é mais barata.** O incidente 1 custou 6 segundos de runner. O
incidente 2 custou um ciclo completo de Pull Request, porque só foi detectado
depois do merge.

**Ação tomada.** O build da imagem passou a rodar também no CI, no Pull
Request. Antes ele só existia no CD, depois do merge — foi por isso que o
incidente 2 chegou à `main`. Hoje um Dockerfile quebrado é barrado antes.
