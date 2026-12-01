# Studio Editorial

Painel para planejamento de conteúdo, criação de pautas, conferência de criativos, cadastro da equipe, acervo de fotos e agendamento pelo Buffer. Esta instalação começa com calendário e acervo vazios. O Worker, o D1 e o R2 são próprios desta instalação.

## Usar no computador

Requer Node.js 22.13 ou superior e npm.

```sh
npm ci
npm test
npm run db:migrate:local
npm run dev
```

As variáveis de desenvolvimento ficam em `.dev.vars`, que o Git ignora. Para testar login localmente, sirva o painel em HTTPS e configure `STUDIO_ORIGIN` com a origem local. Os cookies de sessão são exclusivos do host e exigem HTTPS.

## Personalizar para outra empresa

| O que mudar | Onde |
| --- | --- |
| Marca e aparência | `app/layout.tsx`, `app/studio.tsx`, `app/globals.css`, `public/logo.svg` e `public/monogram.svg` |
| Direção de conteúdo | `lib/editorial-daily.json`, `lib/editorial.json` e `lib/feed-topics.ts` |
| Agenda e capacidade da fila | `lib/publication-policy.ts`, `lib/daily-refill.ts` e seletor de horário no painel |
| Pessoas e fotos | Seção **Equipe & fotos** do painel, incluindo papel, fonte e autorização de uso |
| Publicador e canal | Configuração própria no Worker e chave da nova conta em **Integrações** |

Para outra implantação, crie um Worker, um banco D1 e um bucket R2 e atualize o nome, a origem HTTPS, a conta e os bindings no seu `wrangler.jsonc`. Execute as migrações antes do deploy. Para transferir à empresa a administração da infraestrutura, faça a implantação na conta Cloudflare dela.

```sh
npx wrangler login
npm run db:migrate:remote
npm run deploy
```

O deploy parte do checkout local. Um push no GitHub salva o código e o histórico. Para publicar uma versão do painel, execute `npm run deploy` no ambiente correspondente.

## Acesso ao painel

Configure e-mails autorizados em `STUDIO_EDITOR_EMAILS` (separados por vírgula). Guarde os valores sensíveis em **Settings → Variables and Secrets** no Worker ou use `npx wrangler secret put NOME --config wrangler.jsonc`.

- `STUDIO_SESSION_SECRET` é uma chave aleatória de sessão exclusiva desta instalação.
- `STUDIO_ADMIN_EMAIL` e `STUDIO_ADMIN_ACCESS_KEY` habilitam o acesso inicial do administrador. O e-mail precisa estar na lista de autorizados. Remova a chave de acesso após ativar o login individual da equipe.
- `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` habilitam o login Google. Crie um cliente OAuth próprio no projeto Google Cloud da nova operação e autorize a URL `<STUDIO_ORIGIN>/auth/google/callback`. Cadastre no painel somente os e-mails que devem ter acesso.
- Gere cada segredo de 32 bytes de forma independente. Use base64url para sessão, acesso inicial e automação, e hexadecimal para `INTEGRATION_ENCRYPTION_KEY`.

## Conectar Buffer e reutilizar a automação

O [guia da rotina editorial](ROTINA-EDITORIAL.txt) descreve a configuração do executor, as chamadas HTTPS, a validação das artes e a retomada de envios.

1. Configure `STUDIO_INSTAGRAM_PROFILE` com o perfil profissional da nova empresa. Adicione `INTEGRATION_ENCRYPTION_KEY` como secret e conecte a chave própria do Buffer em **Integrações**. O painel confere a conta pelo nome do perfil e retorna o estado e o tamanho da fila.
2. Mantenha os dois controles desligados enquanto configura a operação. Ative `STUDIO_BUFFER_PUBLISH_ENABLED=true` quando o canal estiver validado e a equipe puder agendar pelo painel.
3. Para reposição automática, crie um `STUDIO_AUTOMATION_TOKEN` próprio e configure um executor externo para chamar `<STUDIO_ORIGIN>/mcp` com `Authorization: Bearer <token>`. O executor precisa ter acesso a um gerador de imagens e enviar os JPEGs conferidos. Ative `STUDIO_AUTOMATION_ENABLED=true` quando o fluxo estiver pronto.
4. Configure `STUDIO_SIGNATURE_START` com uma data e hora ISO no slot de gancho (por exemplo, às 18h no fuso da operação) apenas se quiser inserir o monograma a cada dez vagas. Substitua antes o arquivo `public/monogram.svg`.

### Sequência de reposição

A operação inicial usa respiro às 12h e gancho às 18h, em São Paulo, com oito peças na fila como meta. No executor, consulte depois das janelas de envio, por exemplo às 12h15 e 18h15.

1. Chame `plan_synky_daily_refill`. Sem `batchId`, encerre a execução. Se houver lote em andamento, reutilize o lote e as artes recebidas.
2. Para cada vaga sem arte, selecione entre `recommendedTopics`, aplique `avoidTopics`, `avoidSceneFamilies` e `signature`. Gere um JPEG 4:5, confira no celular a leitura, o assunto e a coerência da imagem e registre a pauta em `prepare_synky_daily_art`.
3. Envie cada JPEG de até 5 MB por POST para a `uploadUrl` retornada usando a autorização temporária do envio, `Content-Type: image/jpeg` e a evidência em ASCII no cabeçalho `X-Editorial-Check`. O token de envio é distinto do token do executor.
4. Quando ambas as artes estiverem registradas e conferidas, chame `publish_synky_daily_refill` com `batch_id`. Guarde os IDs confirmados pelo Buffer e consulte novamente o estado em caso de envio ambíguo. As peças com pessoas continuam em revisão humana.

A rotina de geração é externa ao Worker. A implantação inicial deixa a reposição e os envios desligados.
