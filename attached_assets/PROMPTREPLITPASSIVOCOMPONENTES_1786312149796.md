# Passivo — correção por componente conexo + veto do grupo B + classificação por intenção

Aplica em cima do dry-run (c4eeaf9). Toca só `corpus-index.ts`, read-only, não
altera dados nem schema (sem migrate/reindex). Corrige o defeito que você achou.

## Aplicar

```bash
git checkout claude/terapiaquecura-blog-strategy-g7og0e
git apply --check passivo-componentes.patch && git am passivo-componentes.patch
pnpm install && pnpm --filter @workspace/api-server run build
```

## O que muda (exatamente o que você pediu)

1. POR COMPONENTE CONEXO, não por par. Union-Find sobre as arestas consolidáveis:
   UM vencedor por componente e todos os demais redirecionam DIRETO para ele,
   nunca A→B→C. Resolve {25,38,49} e {84,222,171}.
2. VETO DO GRUPO B. Par cujos títulos diferem por uma palavra de INTENÇÃO
   (sintomas/tratamento/causas/cura/…) é grupo B: fica fora do grafo de 301, e
   qualquer post que aparece num par de grupo B é protegido. Se ele cairia como
   perdedor de um componente, o componente vem com `precisaRevisao: true` +
   `motivoRevisao`, e NÃO entra no apply automático. Resolve o #64 (perdedor de
   reformulação mas "manter" no grupo B).
3. CLASSIFICAÇÃO POR INTENÇÃO, não por `simEntidade` (que sofria do resíduo do
   stripMold). #84×#222 (tratamento×causas) e #38×#49 agora caem certo. Na
   ambiguidade, erra para o lado SEGURO (grupo B = não despublica).

## Rode o novo dry-run e confira

```bash
BASE=https://SEU-APP.replit.app ; TOKEN=$BLOG_CRON_TOKEN
curl -sS "$BASE/api/internal/blog/passivo-consolidacao" -H "Authorization: Bearer $TOKEN" | jq
```

Formato novo:
- `resumo`: { componentes, aRedirecionar, grupoB, precisamRevisao }.
- `componentes[]`: { id, manter{postId,slug,title}, criterio, redirects[]
  {de,para,simTitulo,simSemantica}, precisaRevisao, motivoRevisao }.
- `grupoB[]`: pares de intenção distinta (não despublicar; consolidar ou manter).

Esperado nos seus dados: {25,38,49} e {84? não — 84 é grupo B agora} viram
componentes com 1 vencedor; #64 sai como `precisaRevisao` (protegido pelo grupo
B); os 6 de reformulação viram componentes de 1 redirect cada; e os pares
tratamento×causas / sintomas×tem cura aparecem em `grupoB[]`, não no 301.
Me manda esse JSON (ou confirma) que eu fecho o apply.

## Critério de força — sua limitação registrada

Concordo: profundidade→idade→capa→target_query não olha desempenho real, e em
casos como #37×#43 (Coração acelerado) a idade pode manter o mais raso. Sem GSC
no app, idade é um proxy defensável. No APPLY vou deixar o vencedor
SOBRESCRITÍVEL por componente (você passa `{ "manter": { "<compId>": postId } }`),
então onde a heurística errar você fixa o vencedor na mão. Se conseguir exportar
impressões/cliques do Search Console depois, dá para incorporar como critério
primário.

## O apply (próximo patch) — desenho travado, option (b)

Quando você validar o dry-run novo, eu mando o apply com:
- Tabela `blog_post_redirects` (from_slug PK, to_post_id, motivo, created_at) —
  aditiva, via /migrate.
- `POST /internal/blog/passivo-consolidacao/apply` (dry-run por default;
  `?apply=1` escreve). Em transação, por componente sem `precisaRevisao`:
  grava os redirects e marca os perdedores `published=false`; reindexa (o
  perdedor sai do corpus e do sitemap, que já filtra published). Aceita overrides
  de vencedor por componente.
- `?rollback=1` (ou endpoint irmão): republica e apaga os mapeamentos. Reversível.
- Público: `GET /api/blog/redirects` (via openapi.yaml → codegen → front, como
  você alertou) devolvendo [{de, para}] carregado junto da lista de posts.
- Front: em `/blog/:slug`, se o slug estiver no mapa, `replace` para o vencedor
  ANTES de renderizar o "não encontrado" (sem flash de erro) + canonical do
  vencedor (via `lib/structured-data.ts`).
- Só componentes de reformulação; grupo B nunca entra; `precisaRevisao` fica fora
  até você resolver a consolidação editorial.
- Limitação honesta: resposta segue 200 (redirect via JS); com o perdedor fora do
  sitemap, sem links internos e com canonical, a consolidação acontece, só não é
  instantânea como um 301 de borda.

Não construí o apply agora de propósito: ele escreve em produção e depende deste
plano por componente estar validado nos dados reais primeiro.
