# 📖 Projeto Bíblia — PWA offline-first (Bíblia ARC)

> **Leitura da Bíblia Almeida Revista e Corrigida (ARC) que funciona sem internet**,
> com perícopes, favoritos sincronizados, estudo por IA com *failover* entre provedores
> e consulta ao Textus Receptus — tudo em **Vanilla JS + Vite**, integrado ao
> **Supabase** e publicado no **Render**.

---

## 0. Recapitulação — conformidade com a diretriz do projeto

> Leia este quadro primeiro em qualquer sessão nova. Atualizado em 25/10/2026.

| # | Item da diretriz | Situação | Onde / evidência |
|---|---|---|---|
| 1 | Mapeamento de ambiente: tokens, `package.json`, árvore de pastas | ✅ | `.env` (ignorado pelo Git) com **`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `RENDER_API_KEY`, `GITHUB_TOKEN`** + espelhos `VITE_*`; `public/` e `src/{components,services,styles,utils}`; scripts `build`/`preview`/`dev` |
| 2 | README como bússola do projeto | ✅ | este arquivo (arquitetura, modelo de dados, deploy, troubleshooting, licenças) |
| 3 | Painel inicial com Cards Material 3 + barra fina e **% exata** por livro | ✅ | `src/components/Home.js` + `.card-livro`/`.progress` em `main.css`; % vem de `progresso_leitura` (IndexedDB/Supabase) |
| 3 | Navegação por **swipe** com animação acelerada por hardware | ✅ | `src/utils/swipe.js` (ângulo ≤ 35°, ≥ 50 px, ≤ 900 ms; bordas ignoradas — gesto do sistema) + `touch-action: pan-y` no `.leitor` + `.leitor--saindo-*` (`transform`/`opacity`) |
| 3 | **Modo Kindle** (sépia `#F5F1E6`, serifada, `line-height 1.5`) | ✅ | `[data-kindle="true"]` em `main.css`/`reader.css`, persistido em preferências |
| 3 | Barra lateral flutuante **“+ / −”** só na leitura | ✅ | `#font-rail` (14–30 px em tempo real) — agora **oculta fora do leitor** |
| 4 | `manifest.json` standalone + SW **Cache-First** | ✅ | `public/manifest.json`; `public/service-worker.js` (17 entradas de precache no build) |
| 4 | Botão **“Descarregar Aplicativo”** em lotes → IndexedDB | ✅ | `src/utils/downloader.js` (livro por livro, lotes de 400, progresso/ETA, retomável) |
| 4 | Leitura **100% offline** do IndexedDB | ✅ | `bibliaService.carregarCapitulo()` = IndexedDB → Supabase → bundle estático |
| 5 | `schema.sql` com as 5 tabelas e **`titulo_subtitulo`** (perícopes ARC) | ✅ | `schema.sql` §1–§5 · **31.105 versículos · 1.935 perícopes** (ARC 1948) · nomenclatura idêntica à diretriz (§0.2) |
| 6 | Gaveta inferior com **exatamente 5 ações** | ✅ | `src/components/BottomSheet.js`: ★ Favorito · ✨ Estudo · ⚖ Similaridade (TR) · 🔗 Referências · ⧉ Copiar |
| 7 | Cadastro de **múltiplas chaves**, failover e semáforo | ✅ | `src/services/aiService.js` (401/429/5xx → próxima chave em ms; cooldown 60 s) + `components/HealthChecker.js` (🟢🟡🔴 com log) |
| 8 | `render.yaml` (build `npm run build` · publish `dist`) e `.gitignore` com `.env` | ✅ | `render.yaml` · `.gitignore` linhas 2 e 16 · deploy `live` em <https://biblia-projeto.onrender.com> |

### 0.1 Correções desta rodada (bugs relatados)

| Bug | Causa raiz | Correção |
|---|---|---|
| **Botão de voltar “sem retorno”** | `abrirLivro()`/`irCapitulo()` usavam `history.replaceState` → **nenhuma entrada no histórico**. O botão físico do Android saía do app e o “‹” da App Bar sempre pulava para a Home | navegação com **histórico real**: abrir o leitor **empilha uma** entrada (`empilhar`); dentro do leitor, trocar de capítulo **substitui** a entrada (`substituir` — preserva a raiz em deep link) — o “voltar” (botão físico ou “‹” via `voltarNoApp()`: gaveta → histórico → aviso) cai **direto na tela anterior** (Home tem o “Continuar leitura” para retomar); `popstate` renderiza a rota restaurada |
| Botão “‹” **mudo** (sem handler em alguma tela) | `definirTitulo()` gravava `null` no `onclick` quando `onVoltar` faltava | agora emite o evento `biblia:voltar` (tratado no `main.js`) — **nunca fica sem resposta** |
| **Voltar do Android não fechava a gaveta** | a gaveta não entrava no histórico | `BottomSheet.abrir()` empilha `{ biblia: 'gaveta' }`; `fechar()` desfaz pelo histórico (gaveta fecha, rota intacta) |
| Barra de fonte visível **fora da leitura** | elemento `position: fixed` global | `render()` esconde `#font-rail` fora da rota do leitor |
| Sem forma de **pular capítulos** | faltava UI (o CSS `.grade-capitulos` existia sem uso) | o contador “12 / 150” virou botão que abre a **grade de capítulos** |

### 0.2 Nomenclatura: **unificada com a diretriz** (migração de 28/09/2026)

| Tabela | Colunas (idênticas ao documento) |
|---|---|
| `livros` | `id, slug, nome, testamento, abreviacao, total_capitulos, ordem` |
| `versiculos` | `id, livro_id, capitulo, versiculo, texto, titulo_subtitulo, paragrafo` |
| `favoritos` | `id, user_id, versiculo_id, nota, cor, tags, criado_em` |
| `referencias` | `id, versiculo_origem_id, tipo, rotulo, versiculo_destino_id, descricao, peso` |
| `textus_receptus` | `id, versiculo_id, livro_id, capitulo, versiculo, texto_grego, transliteracao, traducao_literal, strong_codes, variante, fonte` |
| `progresso_leitura` | `user_id, livro_id, capitulo, versiculo, porcentagem, capitulos_lidos, capitulos_concluidos` |

**Como foi feito:** `npm run db:migrar` aplica `data/migrations/20260928_01_renomear_colunas_diretriz.sql`
(idempotente — confere `information_schema` antes de cada `alter table … rename column`) e, em seguida,
`npm run db:apply` recria as RPCs. Mudar **nome de parâmetro ou de coluna de saída** não é aceito por
`CREATE OR REPLACE`, por isso o `schema.sql` faz `drop function if exists …` antes das três RPCs.
As views de compatibilidade `v_*` foram **removidas** (deixaram de fazer sentido).

> **Cache local:** o IndexedDB/JSON do aparelho continua usando `numero` para o número do versículo
> (evita migrar os ~31 mil registros já baixados no celular). A conversão acontece em **um único ponto**:
> `localDb.prepararVersiculo()` — `versiculo` (banco/REST) ⇄ `numero` (cache local).

---

### 0.3 Ajustes de UX desta rodada (29/09/2026)

| # | O que mudou | Onde / como está agora |
|---|---|---|
| 1 | **Voltar do leitor cai na tela anterior** (não anda mais capítulo por capítulo) | troca de capítulo usa `substituir` (replaceState preservando a raiz); o “Continuar leitura” da Home retoma de onde parou |
| 2 | **Seta de voltar “fantasma” na Home corrigida** | o CSS `.icon-btn` sobrescrevia o atributo `hidden`; `main.css` agora tem `[hidden] { display: none !important; }` |
| 3 | **Home organizada** | filtro VT/NT virou **segmentado** (uma linha só) e há **alternância grade ⇄ lista** (preferência salva no aparelho); o convite de download saiu da Home |
| 4 | **Instalação real do PWA** | seção “Instalar aplicativo” nos Ajustes (prompt nativo; iOS recebe as instruções manuais) — `src/utils/install.js`; a seção **some quando o app já está instalado** |
| 5 | **Conteúdo offline depois de instalar** | a seção “Bíblia offline (conteúdo)” **só aparece depois de instalar** (quando a instalação está disponível); no iOS e em navegadores sem prompt, o download fica disponível — sem avisos/bloqueios |
| 6 | **Configuração técnica escondida** | “Conexão Supabase” e diagnósticos (SW/UUID/dispositivo) só aparecem no **modo avançado** — 7 toques na “Versão”, em Sobre |
| 7 | **Sobre simplificado** | versão, edição do texto, último download e licenças — sem jargão técnico no modo padrão |
| 8 | **Avisos e folgas do leitor** | dica “↔ Arraste na horizontal…” **removida** e fim de página enxuto (folgas de 120 px somadas ⇒ 40 px + 24 px) |
| 9 | **Persistência automática** | o pedido de “armazenamento persistente” ao navegador agora é **automático ao iniciar o download** (evita limpeza automática pelo Android); o botão manual ficou só no **modo avançado** |
| 10 | **Porcentagem = capítulos concluídos** | **marcação manual**: no fim do capítulo, o botão central vira **“✓ Marcar lido”** (um toque marca e a % sobe; depois ele volta a ser o seletor “45 / 50”). Abrir não conta; revisitar não soma de novo; **100% = todos marcados**; aviso momentâneo “Capítulo X concluído” (`capitulos_lidos` no schema). Contagens antigas foram zeradas |
| 11 | **Adaptação de tela (qualquer aparelho)** | `viewport-fit=cover` + `interactive-widget=resizes-content`; safe-area em tokens (`--safe-*`) na barra, sheet, toasts, rail e no `view` (inclusive laterais em paisagem); `clamp()` na tipografia e no padding de página (`--page-pad-*`); `100dvh` com fallback `vh` (app e sheet); Flexbox/Grid fluidos (grade `auto-fill`); **poucos breakpoints** (≤359 · ≥720 · ≥1080 · paisagem curta) centralizados no `main.css`; **largura por rota** (`.view[data-rota]`): **Home/Favoritos em largura total** (lista estica e a grade ganha colunas conforme a tela), leitura em coluna confortável (760→820px) e Ajustes com coluna de formulário (860→1120px); gaveta/barra limitadas a 560px no desktop; `@media (display-mode: standalone)` + `<html data-instalado>`; inputs com 16px |
| 12 | **Atualização automática do app** | selo `dist/version.json` (único por build, servido **sempre pela rede**) — o app compara ao voltar ao primeiro plano e se **recarrega sozinho** quando há build nova; o SW (`1.0.1`) também recarrega quando uma atualização assume o controle. A barra “Nova versão disponível” foi removida (virou automático); no modo avançado há “Buscar atualização agora” |
| 13 | **Diagnóstico rápido no aparelho** | abrir **`?debug=1`** mostra uma barrinha fixa com `largura · vis · mq720 · rota · build · sw` — para conferir qual build/layout está ativo sem DevTools |
| 14 | **Sem códigos no filtro e instalação sempre acessível** | filtro da Home em palavras: **Todos · Antigo · Novo** (títulos completos em `title`/`aria-label`; seção “Antigo/Novo Testamento”). Ao desinstalar, a seção “Instalar aplicativo” volta a aparecer — se o navegador ainda não reofereceu o prompt, mostra **“Tentar instalar novamente”** (recarrega) e o botão real entra sozinho quando liberado |
| 15 | **Gesto de passar página confiável** | `.leitor` com `touch-action: pan-y` + `overscroll-behavior-x: none`; toques que começam nas **bordas** são ignorados (lá o gesto é do sistema = voltar); limites tolerantes (≥ 50 px, ≤ 35°, ≤ 900 ms) |
| 16 | **Leitor sem ruído** | removida a fileira de etiquetas do capítulo (“Salvo no aparelho · N versículos · X% do livro · Jl 2/3”) e o subtítulo repetido da App Bar no leitor (o título já mostra o capítulo) |
| 17 | **Puxar para atualizar** | gesto próprio: com a página no topo, arrastar do topo para baixo (toque começando na metade de cima da tela) exibe um indicador circular que gira; soltar após ~110 px **recarrega a página**. Funciona também no **app instalado** (onde não existe pull-to-refresh nativo) e não interfere no swipe de capítulos |
| 18 | **Nomes completos (sem siglas)** | a interface **não mostra mais abreviações** de livro: cards e lista da Home usam o **nome completo** como título (tipografia serifada); busca, favoritos e similaridade resolvem o nome pelo catálogo (`Gn`, `Sl`… saíram da tela) |
| 19 | **Cor no versículo (marcação)** | nova linha **“Cor”** na gaveta do versículo: amarelo · verde · azul · rosa · roxo e **✕** para remover. Pinta o versículo na leitura (fundo suave + barra lateral) e grava no favorito (`cor` do schema — sincroniza no Supabase; o ★ aplica amarelo por padrão; a lista de Favoritos mostra a cor). As 5 ações da diretriz continuam |
| 20 | **Portaria de acesso + painel do dono** | o app agora só abre em **aparelhos aprovados**: ao iniciar, `rpc_gate_verificar` registra o aparelho (modelo + IP + horário) e mostra **“Acesso restrito”** até o dono liberar. O dono entra em **`#/painel`** com **usuário `admin` + senha** (a senha fica guardada só no aparelho dele; o hash SHA-256 mora no **Supabase**, do lado servidor — **nunca** em variável do Render: num site estático ela viraria pública no bundle) e vê a fila (IP · modelo · quando pediu · aberturas) com ✅ liberar / ⛔ bloquear / ⏳ voltar à fila. **O link principal mostra APENAS a Bíblia** — nenhum botão de administração/ajustes na barra do app (nem para o dono): o painel abre pela URL `#/painel` ou pelo link “Sou o administrador” da tela de acesso, e as Configurações técnicas só pelo painel; quem tem a senha recebe apenas um aviso discreto (título + toast) quando há aparelho aguardando. Backend: `data/migrations/20260929_02_gate_acessos.sql` + `20260929_03_gate_usuario_admin.sql` (tabelas `acessos`/`gate_config` + RPCs `rpc_gate_*`). Trocar credencial: `update public.gate_config set valor = encode(digest('NOVA_SENHA','sha256'),'hex') where chave='admin_token';` e `update public.gate_config set valor = 'NOVO_USUARIO' where chave='admin_user';` — é um gate **social (soft)**, ver aviso na migration |
| 21 | **Infra 100% gratuita (regra dura)** | somente **serviços gratuitos** e **um único serviço no Render** (o Static Site atual) — sem plano pago, sem segundo serviço (Node/proxy, Render Scale, etc.). A portaria roda **dentro do próprio app** (soft gate); o Supabase (free tier) guarda a lista de acesso e dispara as notificações. Qualquer mudança nisso exige pedido explícito do dono |
| 22 | **Avisos de novo acesso** | **dentro do app**: sino no título + aviso na tela (toast) quando há aparelho aguardando — vale com o app aberto. O caminho por **ntfy foi desativado** a pedido do dono: a interface saiu do painel e o canal ficou inerte no banco (`gate_config.ntfy_ativo='nao'`; a migration `20260929_04` segue aplicada e pode ser reativada por SQL, se pedido) |
| 23 | **Link do painel sem “#” (`/painel`)** | o painel abre em **`https://biblia-projeto.onrender.com/painel`** (e também em `/painel/`) — sem o “#”. Como: o `scripts/copiar-rotas.mjs` copia `dist/index.html` → `dist/painel/index.html` no build, o app reconhece o caminho em `rotaAtual()` e o Service Worker entrega o shell nessa rota (funciona offline também). O endereço antigo `#/painel` continua valendo |
| 24 | **Excluir aparelhos/IPs no painel** | cada aparelho na fila tem **🗑️ Excluir** (confirmação em dois toques) — o registro sai da lista **junto com o IP**; se aquele aparelho abrir o app de novo, ele volta como **novo pedido de acesso**. No topo do painel há **🧹 Limpar bloqueados** para apagar todos os bloqueados de uma vez. Backend: `rpc_gate_excluir` / `rpc_gate_limpar` — migration `20260929_05_gate_excluir.sql` (só com a senha do painel) |
| 25 | **Notificação padrão do celular (sem app extra)** | seção **🔔 Notificações** no painel: **Ativar neste aparelho** (vira **🔕 Desativar neste aparelho** quando já está ativo — um botão só, que alterna), **📣 Testar todos** e, por aparelho, **🔔 Testar este** e **🗑️ Remover**. A lista mostra **✅ recebendo / ❌ não recebeu / — sem teste** automaticamente. Quem envia é o **GitHub Actions** (gratuito, `.github/workflows/push-acesso.yml` + `scripts/enviar-push.mjs` — **sem dependências**: VAPID RFC 8292 + aes128gcm RFC 8188/8291 feitos com `node:crypto`): o banco dispara por `pg_net` (repository_dispatch) → o workflow baixa o script e roda `node` (sem checkout/npm) → Web Push (VAPID) → **FCM/Google** (Android) ou **Apple** (iPhone com o app na tela inicial) → a notificação chega **com o app fechado** em **~8 s** (antes ~20 s). Ícone pequeno (badge) = `public/icons/badge-96.png` — **cruz branca em fundo transparente**, gerada por `npm run icons` (badge colorido/opaco vira quadrado branco no Android). Chave privada VAPID nos **secrets do repositório** (nunca no banco do app; aqui fica só a pública). Migrations `20260929_06_push_notificacoes.sql` e `20260929_07_push_github.sql` |
| 26 | **Cabeçalho limpo + botão único (histórico; substituído pelo Painel Edge no item 92)** | o subtítulo do cabeçalho na Home saiu (ficou só **“Bíblia ARC”**; `#app-bar-subtitle:empty` esconde a linha). Entrou **um botão só** na barra que decide pelo estado: **não instalado** → oferece a instalação (prompt do navegador; sem prompt, só informa “instalação indisponível”); **faltando conteúdo offline** → baixa o restante (progresso no chip: “Online · baixando 47%” — tocar de novo cancela); **tudo baixado** → roda a **verificação geral** e mostra “X/66 livros · N versículos ✅” (o ícone vira ↻). A barra ficou na ordem **chip de conexão · baixar/verificar · Kindle · Favoritos**. **Sem textinhos de instrução/aviso**: a interface mostra só a função (as dicas “use o menu do navegador…”, a lista de passos do iOS, as frases de ajuda do painel e os blurbs dos Ajustes — IA, Sobre, download e Supabase — foram removidos; ficou só o rodapé legal *“Código MIT · texto bíblico © SBB (uso pessoal)”*) |
| 27 | **Marcar lido ⇄ Desmarcar (reversível)** | no fim de **todo** capítulo há **✓ Marcar lido** e, depois de marcado, o mesmo botão vira **↺ Desmarcar** — a marcação manual agora é reversível e a porcentagem do livro na Home sobe/cai na hora (`registrarProgresso({ desmarcar: true })` remove o capítulo da lista local e sincroniza a porcentagem). O botão do meio (“12 / 150”) voltou a ser **só** o seletor de capítulos (a grade que antes ficava escondida depois de marcar) |
| 28 | **Tela de bloqueio minimalista** | quem não tem acesso vê **só**: 🔒 + **“Acesso restrito”** + botão **“Verificar”** (nome pedido pelo dono; recheca na hora). A checagem automática roda **a cada 5 s** e também quando a pessoa volta para o app (`visibilitychange`) — aprovou no painel, **o app abre sozinho em segundos**. Saíram o texto explicativo, o “⏳ aguardando…”, a linha do aparelho/IP e o link “Sou o administrador” — e a tela fica **sem o cabeçalho do app** (`mostrarCabecalho(false)`); o painel do dono abre pela URL **`/painel`** |
| 29 | **Performance (abre mais rápido, rola mais leve)** | (1) **Supabase fora do caminho crítico**: a biblioteca (~212 KB / 53 KB gzip) virou `import()` dinâmico — o app executa **sem esperar** por ela e o chunk só baixa quando há chamada de rede; (2) **Ajustes e Painel sob demanda** (chunks que só baixam ao abrir cada tela); (3) **Boot em paralelo**: livros/progresso/favoritos (IndexedDB) começam **junto** com a checagem da portaria — a rede não segura a abertura; (4) **`preconnect`** para o Supabase no HTML (economiza DNS/TLS na 1ª chamada); (5) **rolagem leve**: `content-visibility: auto` + `contain-intrinsic-size` nos versículos, na grade de capítulos e na lista de livros. JS inicial: **100 KB (32 gzip) + 212 KB (53 gzip) → 85 KB (27 gzip)**; CSS com fontes do sistema, sem requisições externas |
| 30 | **Portaria por IP: 1 registro, modelo real e localização** | (1) **uma solicitação por IP**: se o aparelho já tem registro (UUID) ele é mantido (mesmo trocando de IP) e, se o IP já é conhecido, o registro existente é **reaproveitado** — nada de linhas duplicadas; permitir/bloquear continua valendo para aquele IP (registros duplicados antigos foram **juntados** na migration, vencendo o status mais permissivo). (2) **Modelo do aparelho de verdade**: o app pede ao navegador os *Client Hints* de alta entropia (`userAgentData.getHighEntropyValues(['model'])`) — como as redes sociais fazem — porque no User-Agent o Chrome moderno manda só “K”. (3) **Localização aproximada** (cidade · região) pelo IP, mostrada no painel junto do IP (`📍`), via serviço gratuito sem cadastro (fica 24 h em cache no aparelho; se falhar, simplesmente não aparece). Migration `20260929_08_gate_por_ip.sql` |
| 31 | **Bloqueado = site indisponível + painel sem “Voltar à fila”** | no painel cada registro tem só **✅ Liberar · ⛔ Bloquear · 🗑️ Excluir** (o “⏳ Voltar à fila” saiu: como é **1 registro por IP**, quem for excluído e pedir de novo aparece como pedido novo; para desfazer um bloqueio basta **Liberar**). No aparelho **bloqueado** a tela de acesso fica **sem botão nenhum** — o site simplesmente não abre para ele; a checagem segue em ritmo lento (20 s) e, se você liberar, ele entra sozinho |
| 32 | **Ajustes sem o painel de download** | o painel **“Bíblia offline (conteúdo)”** saiu dos Ajustes (barra de %, “Toque em ‘Descarregar Aplicativo’”, Baixar Bíblia completa / Cancelar) — **baixar e verificar já é o botão do cabeçalho** na tela principal (com o % no próprio botão e cancelamento pelo mesmo toque). Também saíram: o texto “Toque em ‘Descarregar Aplicativo’” (`descreverEstado`) e o atalho “Ir para Ajustes” na tela de capítulo indisponível. Também saiu o painel **“Armazenamento local”** (MB em uso/cota, versículos locais, livros com índice, persistência, **Sincronizar favoritos**, **Apagar conteúdo local** e **Pedir persistência**): atualização do app é o **puxar de cima para baixo** e os favoritos sincronizam sozinhos quando a rede/app voltam. No **Sobre** ficou só a nota legal em uma linha (+ a “Versão”, que é o gatilho dos 7 toques) — saiu o “Último download: —”, que misturava o rastreio de download com a licença. Também saíram os subtítulos técnicos do cabeçalho: **Ajustes** (“Offline · IA · armazenamento”, desatualizado) e **Favoritos** (“UUID anônimo …”) — agora nenhuma tela mostra subtítulo. O painel **“Sobre”** saiu por inteiro (título, nota legal e “Versão 1.0.0”) — e o **segredo do modo avançado** (7 toques) passou para o **título “Ajustes” do cabeçalho** |
| 33 | **Cabeçalho sem o chip + barra de fonte arrastável** | (1) o chip **“Online/Offline” saiu** do cabeçalho — a barra ficou só com os botões e o **progresso do download aparece no próprio botão** (selinho com a %); (2) a **barra de fonte** volta a aparecer também ao retomar a leitura pela rota “Continuar” (antes sumia) e agora é **arrastável**: arraste na vertical para posicionar, arraste contra a borda para **encostar** (some e sobra uma **alça**), toque ou puxe a alça para trazê-la de volta, e atravessar a tela troca de lado — lado/posição/estado ficam salvos no aparelho (`src/utils/railFlutuante.js`); (3) o **splash de abertura** ficou só com ✝ + “Bíblia ARC” (saiu o aviso “Indexando dados locais…” e o CSS dele). Ajuste na barra de fonte: ela **sempre abre visível** (encostar na lateral é gesto do momento, não estado salvo — ninguém fica com ela escondida sem saber), o **toque** não encosta mais a barra (só o arrasto contra a borda) e a **alça** ficou maior/brilhante (e a barra agora fica **sempre visível** — Home inclusive; ela não some mais ao sair da leitura, só no bloqueio). A **Home também acompanha o tamanho**: nomes dos livros, metas e legendas crescem junto (proporções calibradas para o padrão de 18 px — sem mudança visual até você usar o + / –) |
| 34 | **Sair com dois toques (padrão Android)** | na **Home** e no **Painel** (telas-raiz) o primeiro “voltar” mostra o aviso flutuante **“Aperte novamente para sair”**; o segundo, em até **2 s**, sai de verdade — no navegador fecha o site e, no app instalado (PWA), o Android fecha o app. Feito com uma **entrada-guarda no histórico** (`armarGuardaDeSaida` em `main.js`), sem mexer no `historico.js` (os 29 testes seguem passando) |
| 35 | **Chave de IA do site (Google Gemini)** | o dono grava **uma chave só** no banco e **todo aparelho aprovado** na portaria recebe ela sozinho — o “✨ Estudar” já funciona, sem colar chave em cada aparelho. A tabela `ia_config` é **fechada** (sem leitura direta: `revoke` + RLS) e a RPC `rpc_ia_chave` só devolve para `status = 'permitido'` (testado: aparelho aprovado → recebe · não aprovado → vazio). A chave **não fica no repositório** — é gravada direto no banco. Chave colada à mão continua mandando: a do site entra como **reserva** (se for a única, vira a principal) e aparece em Ajustes → Chaves de IA como **“Google Gemini (do site)”**. Trocar/atualizar: `update public.ia_config set chave = 'NOVA_CHAVE', atualizado_em = now() where id = 'gemini';` (o app já pega na próxima abertura). De brinde: o provedor Gemini passou a usar **`gemini-flash-latest`** — o `gemini-2.0-flash` foi **descontinuado** pelo Google (404) e o apelido “latest” acompanha o modelo atual. Migration `20260929_09_ia_chave.sql` | `src/services/gate.js` (`buscarChaveIA`) · `src/main.js` (`aplicarChaveIA`, no boot) · `src/services/aiService.js` (campo `origem` da chave) |
| 36 | **Painel e Ajustes sem sobras** | (1) a **barra de fonte** (aumentar/diminuir letra) não aparece mais no **painel do dono** (`/painel`) — lá não há texto de leitura, então ela não fazia nada; continua em todas as telas do app (Home, leitura, favoritos…); (2) **“Instalar aplicativo” saiu** das *Configurações técnicas* (Ajustes → modo avançado) — a instalação do PWA continua no **botão do cabeçalho** do app, que só aparece quando o navegador oferece. `src/main.js` (rota `painel` oculta a barra) + `src/components/Settings.js` (bloco de instalação removido) |
| 37 | **Painel é independente no “voltar”** | no `/painel`, o **botão físico de voltar** (Android) agora mostra **“Aperte novamente para sair”** em vez de jogar o dono de volta para a Bíblia. Causa: a entrada-guarda de saída era armada **uma vez por sessão** (na Home) e ficava *embaixo* do painel — o “voltar” caía nela (e o histórico terminava redesenhando a Home). Agora a guarda vale **por tela-raiz** (`guardaRota`): ao chegar no painel, uma guarda nova vai para o **topo** do histórico; e o `popstate` passou a acompanhar em qual guarda o histórico parou — 1º toque avisa, 2º (até 2 s) sai de verdade, igual à Home. `src/main.js` (`armarGuardaDeSaida` + handler de `popstate`) |
| 38 | **Painel 100% independente (e sem barra de fonte nas telas de dono)** | (1) em **Configurações técnicas** (aberta pelo painel) a **barra de fonte** não aparece mais — como no painel, não há texto de leitura para ajustar; (2) **navegação do painel corrigida na raiz do problema**: ao empilhar uma tela a partir da rota limpa `/painel`, o motor de histórico **forçava a URL para `/`** — isso trocava o documento e o “voltar” caía na **Bíblia**. Agora a pasta é preservada (`/painel#/ajustes`), então: painel → Configurações técnicas → **voltar** volta para a **tela inicial do painel** ✓; na tela inicial, o 1º “voltar” avisa **“Aperte novamente para sair”** e o 2º sai ✓. `src/utils/historico.js` (`lancarBase` preserva a rota limpa) + `src/main.js` (barra de fonte fora de `painel`/`ajustes`) + `scripts/testar-navegacao.mjs` (29 verificações atualizadas) |
| 39 | **Temas: app (dia/noite) × leitura (dia/noite/kindle)** | o **Modo Kindle** saiu da barra do app (era global e pintava o app inteiro) e virou **tema da leitura**: na tela de leitura há os três botões **☀ Dia · 🌙 Noite · 📖 Kindle**, escolhidos ali e **salvos como foram deixados**. As telas principais e o painel ganharam um botão com **dia/noite** (ícone sol/lua) que deixa o **app/painel** claro ou escuro. Os dois são **independentes**: dá para ficar no modo dia no app/painel e no kindle na leitura (e vice-versa) — cada tema de leitura traz os tokens completos, sem depender do tema do app. Compatibilidade: quem já usava o Kindle continua no Kindle. `src/main.js` (`aplicarTema`/`aplicarTemaLeitura` + prefs `tema`/`temaLeitura`) · `src/components/Reader.js` (os três botões) · `src/styles/main.css` (tema claro do app) · `src/styles/reader.css` (os três temas da leitura) · `index.html` (`#btn-tema`) |
| 40 | **IA mais resistente à cota grátis (repetição + cache)** | com a cota gratuita curta, o app ficou mais econômico e mais paciente: (1) antes de trocar de chave, **repete UMA vez a mesma** quando o provedor responde **429/503/529** (limite por minuto/fila de sobrecarga) — espera 3 s e tenta de novo (o rastro da consulta mostra 🔁); (2) **cache de respostas**: a mesma pergunta + o mesmo versículo sai do cache, **sem gastar cota** (selo “resposta salva (cache) · sem gastar cota”) — até 80 respostas por aparelho, as mais antigas saem primeiro; (3) quando o failover acaba por limite, o log **avisa o que fazer** (“aguarde alguns minutos ou cadastre uma 2ª chave, ex.: Groq”). `src/services/aiService.js` (`esperar`/`valeRepetir`/`chaveDoCacheIA` + repetição no failover) · `src/components/BottomSheet.js` (rastro 🔁 e selo) |
| 41 | **Status honesto da chave: “Instável” ≠ “Erro”** | quando o provedor responde **429/503/529/408** ou a rede cai (tudo **passageiro**), a chave não fica mais vermelha de “Erro”: passa a **🟡 Instável** (“provedor ocupado — tenta de novo sozinho”), com o motivo no detalhe. 🔴 **Erro** fica reservado para problema de verdade (**401/403/404**). O *health check* segue igual (200 → 🟢) e a chave instável **continua na fila** do failover. `src/services/aiService.js` (`erroPassageiro` + status em `enviarRequisicaoEstudo`, `verificarSaude` e `statusVisual`) |
| 42 | **O controle de LEITURA fica dentro do livro (e o do app, fora dele)** | dentro do livro, o botão da barra passa a ser o **tema da LEITURA** (☀ dia · 🌙 noite · 📖 **kindle** — toque para alternar, ícone mostra o tema atual); fora do livro (Home, painel, ajustes…) o botão é o do **app** (☀ dia / 🌙 noite). O botão do app **não aparece mais dentro do livro**, e o da leitura **não aparece fora** dele. Kindle = papel sépia + serifada (o modo confortável que já existia), salvo como você deixou. A linha de três botões no fim do capítulo continua (agora quebra linha em vez de cortar). `index.html` (`#btn-tema-leitura`) · `src/main.js` (troca por rota no `render`) · `src/styles/reader.css` (`.leitura-temas`) |
| 43 | **2ª chave no site: Groq (failover de verdade)** | a chave compartilhada virou **lista**: a portaria entrega **todas** as chaves cadastradas — hoje **Google Gemini** (`gemini-flash-latest`) e **Groq** (`openai/gpt-oss-120b`) — para aparelhos aprovados (`rpc_ia_chave` devolve uma linha por provedor) e o app cadastra uma chave por provedor (“… (do site)”), então quando uma bate no limite/cota a outra responde. As chaves ficam **fora do repositório** (gravadas direto no banco). O preset do Groq no app passou para `openai/gpt-oss-120b` (o `llama-3.3-70b-versatile` não existe mais na conta). Migration `20260929_10_ia_chaves.sql` · `src/services/gate.js` (`buscarChavesIA`) · `src/main.js` (`aplicarChaveIA` percorre a lista) |
| 44 | **Notificações sem susto: no navegador o painel não “pula” para o app** | ao tocar em ativar notificações **no navegador**, o Android podia entregar a navegação ao **app instalado** (efeito do pedido de permissão, não do nosso código — conferido: nada no app navega nesse fluxo). Agora o painel **detecta** que você está no navegador e que o app está instalado (`navigator.getInstalledRelatedApps` — o manifesto ganhou `related_applications` para isso) e, nesse caso, mostra o aviso *“Você está no navegador e o aplicativo está instalado…”* e troca o botão por **📲 Abrir o aplicativo** (abertura de propósito, escolha sua) em vez de pedir a permissão ali. Dentro do app o fluxo continua igual (🔔 Ativar ⇄ 🔕 Desativar). `src/components/Painel.js` (`noNavegadorComApp`) · `src/utils/install.js` (`appInstaladoNoAparelho`) · `public/manifest.json` · `src/styles/main.css` (`.painel__aviso`) |
| 45 | **Trocar o tema da LEITURA pelo botão do cabeçalho** | dentro do livro, o botão da barra abre um **menu com os três temas** (☀ **Dia** · 🌙 **Noite** · 📖 **Kindle**) — escolha direta, com ✓ no atual, fechando ao tocar fora/Esc, e o ícone do botão mostra o tema em uso. A linha de botões que ficava no **fim do capítulo foi removida** (o lugar certo é o cabeçalho). Fora do livro nada muda: o botão é o do app (☀/🌙) e o menu nem existe. `src/main.js` (`alternarMenuTemaLeitura`/`fecharMenuTemaLeitura`) · `src/components/Reader.js` (linha removida) · `src/styles/main.css` (`.menu-tema`) · `src/styles/reader.css` (`.leitura-temas` removido) |
| 46 | **Gemini fora — só Groq** | a pedido, o Google Gemini saiu de tudo: no **Cline** ficou só o **Groq** (`openai/gpt-oss-120b`, já como padrão; o arquivo antigo tem backup em `providers.json.bak-gemini`), a **chave compartilhada do site** agora tem **apenas o Groq** (a linha `gemini` foi apagada do banco) e o **app** não tem mais o provedor Gemini na lista. A chave antiga “Google Gemini (do site)” **some sozinha** do aparelho: ao abrir o app, o que veio do servidor e não é mais entregue é removido (`aplicarChaveIA`) — e `buscarChavesIA` agora distingue “servidor sem chaves” de “não deu para consultar”, justamente para **nunca apagar chave por engano**. `src/services/aiService.js` (preset removido) · `src/services/gate.js` (`buscarChavesIA` devolve `null` quando falha) · `src/main.js` (`aplicarChaveIA` limpa as antigas) |
| 47 | **Atualização do app agora é automática (Service Worker carimbado)** | causa raiz do “só funciona depois de puxar para atualizar”: o Service Worker tinha **versão fixa** (`SW_VERSION = '1.0.4'`) — o arquivo **nunca mudava** entre builds, então o navegador não enxergava atualização, o SW antigo continuava servindo o app do cache e o aparelho ficava preso na versão velha (escapava só com o gesto de recarregar). Agora o build **carimba o SW com o selo da build** (`vite.config.js`, no mesmo lugar que grava o `dist/version.json`), então: build nova → SW novo → ele instala, assume o controle (`skipWaiting` + `clients.claim`) e o app **se recarrega sozinho** — e o selo em `version.json` (buscado com `no-store`) continua como segunda rede de segurança ao voltar para o primeiro plano. De brinde, o cache dos **dados bíblicos** ganhou versão própria (não é refeito a cada build). `vite.config.js` (`seloDaBuild`) · `public/service-worker.js` (`SW_VERSION`/`DATA_VERSION`) |
| 48 | **HTML sempre novo — fim do “puxar para recarregar”** | continuação do item 47, agora no lado do HTML: o **Service Worker** passou a buscar **toda navegação com `cache: 'no-store'`** (o HTML é pequeno e é ele que aponta para os arquivos com hash da build atual; sem isso o navegador/CDN devolvia HTML velho e o app ficava preso na versão antiga) — com queda para o cache quando não há rede (offline segue igual). E o site ganhou **`_headers`** (o Render lê na pasta publicada): `index.html`, `/painel`, `service-worker.js`, `version.json` e `manifest.json` **nunca** ficam em cache; `/assets/*` (hash no nome) ficam para sempre. `public/service-worker.js` (`handleNavigation`) · `public/_headers` |
| 49 | **Menu dos temas à prova de falha + diagnóstico na tela** | para o item 45 nunca “não ir”: (1) o menu ganhou **fundo próprio** (tocar fora fecha) em vez de depender de listener no `document`; (2) se por qualquer motivo o botão de leitura não estiver visível, o **botão do app** (☀/🌙) dentro do livro abre o **mesmo menu** dos três temas — nunca mais “só dia/noite no livro”; (3) o `?debug=1` agora mostra **tema do app**, **tema da leitura**, o **`data-leitura`** aplicado, a **rota** e se o **botão do livro** está visível — dá para conferir no aparelho, sem DevTools. `src/main.js` (`alternarMenuTemaLeitura`/`fecharMenuTemaLeitura`, handler do `#btn-tema`, `ativarDebugSePedido`) · `src/styles/main.css` (`.menu-tema__fundo`) |
| 50 | **Botão de download fora do livro** | dentro do livro aberto o **baixar/verificar saiu da barra** (ali o fluxo é ler, favoritar e ajustar o texto — não fazia sentido ficar visível); fora do livro ele volta como sempre e, quando há download em andamento, o progresso continua aparecendo no mesmo botão. A barra ganhou **dono único** (`atualizarBotoesDaBarra`) para não haver dois lugares brigando por `.hidden`: dentro do livro = favoritos + tema da leitura; fora = baixar/verificar + tema do app. `src/main.js` (`atualizarBotoesDaBarra`; chamado em `render` e `atualizarBotoesDeAdmin`) |
| 51 | **Livro aberto respeita o tema da LEITURA (bug do “abre no modo dia”)** | causa: `abrirLivro()` empilha a rota e chama `renderLeitor()` **direto** — e `empilhar()` não renderiza (por design) — então o `render()` não rodava e o contexto de leitura **não era aplicado**: com o app no modo **dia**, o livro abria claro (em vez do **Kindle** salvo) e o botão errado (do app) ficava na barra, obrigando a escolher o Kindle a cada vez. Agora `renderLeitor()` aplica o contexto logo no início (`aplicarTemaDeLeituraNaTela` + `atualizarBotoesDaBarra`), cobrindo **todos** os caminhos: abrir livro, trocar capítulo, “Continuar” e pulo por referência. `src/main.js` (`renderLeitor`) |
| 52 | **Abertura instantânea, sem recarga no meio da leitura e com a posição salva** | (1) **fim da cruz de 15 s**: o app abre **na hora** quando o aparelho já estava liberado (estado lembrado nele) e a portaria é **revalidada em segundo plano** — se o acesso cair, a tela de acesso volta sozinha (`revalidarPortaria`); quem nunca foi liberado continua vendo a portaria como sempre. (2) **atualização nunca interrompe a leitura**: quando chega build nova, o app **não recarrega mais no meio do livro** — avisa “Atualização pronta…” e aplica quando você sai da leitura (`recarregarQuandoDer`). (3) **posição de leitura salva**: livro + capítulo + **versículo visível** + rolagem são guardados (ao rolar, ao sair do app e ao trocar de capítulo) e restaurados ao abrir/recarregar — inclusive depois de atualização (`guardarPosicaoDeLeitura`/`restaurarPosicaoDeLeitura`). `src/services/gate.js` (`acessoLembrado`) · `src/main.js` (bootstrap, `recarregarQuandoDer`, posição de leitura) |
| 53 | **Linguagem de gente na IA (fim do “failover” e do “pg_trgm”)** | os textos que só programador entende saíram da cara do usuário: ao pedir o estudo, em vez de *“Consultando IA com failover… / Enviando a pergunta e testando as chaves na ordem de prioridade…”* aparece **“Consultando…” + “Só um instante — preparando a resposta…”**, com o andamento em **⏳ Consultando… / 🔁 Tentando mais uma vez… / ✅ Pronto** e, no fim, um selo simples (**“Respondido em 1,2 s”**, **“Resposta salva no aparelho”** ou **“Resposta feita no aparelho”**) — sem nome de chave, modelo, “ms” ou “tentativas”. Nas listas de similares/referências, **“pg_trgm (servidor)”/“busca local”** viraram **“online”/“no aparelho”**, e o selo das capas dos livros ficou **“baixado”** em vez de “offline”. O detalhe técnico continua onde deve: **Ajustes → Configurações técnicas** (chaves, modelos, latência e log). `src/components/BottomSheet.js` · `src/components/Home.js` |
| 54 | **Referências cruzadas funcionando (e com conteúdo de verdade)** | eram dois problemas: (1) a consulta do app ainda usava o nome **antigo** da coluna (`versiculo_id`, renomeada para `versiculo_origem_id`) — a busca falhava e a tela dizia “sem referências”; (2) a tabela só tinha **25 linhas de exemplo**. Agora: consulta corrigida (com `versiculo_destino_id`) e a tabela é populada com o **TSK — Treasury of Scripture Knowledge (OpenBible.info, CC-BY)**, a mesma base que Bíblias de estudo usam — pelo `scripts/seed-referencias.mjs` (baixa a base, converte OSIS → nossos versículos via `livros.ordem` e carrega com `\copy`; idempotente, sem duplicar). A tela mostra o **rótulo amigável** (ex.: “Jo 3:16” em vez de “tipo: cruzada”) e a mensagem vazia ficou humana: “Este versículo ainda não tem referências cruzadas cadastradas.” `scripts/seed-referencias.mjs` · `src/services/bibliaService.js` (`buscarReferencias`) · `src/components/BottomSheet.js` |
| 55 | **Posição de leitura restaurada de verdade + recargas educadas + splash com teto** | três consertos ligados ao mesmo relato: (1) **a leitura voltava ao começo do capítulo** porque o próprio `renderLeitor` gravava `setLastPosition({livro_id, capitulo})` — e essa função **substitui** o registro inteiro — apagando o **versículo** e a **rolagem** salvos. Agora quem cuida disso é `guardarPosicaoDeLeitura`/`restaurarPosicaoDeLeitura` (com `pagehide` a mais, para salvar quando o Android encerra o app). (2) **a recarga do Service Worker** também passa pela guarda `definirGuardaDeRecarga(() => !estaLendo())`: se o usuário estiver lendo, a atualização fica **adiada** e entra ao sair do livro (`aplicarRecargaAdiada`). (3) **a cruz nunca passa de 2,5 s**: se rede/IndexedDB demorarem, o app aparece com a Home em “Carregando os livros…” e se completa sozinha. `src/main.js` · `src/utils/registerSw.js` |
| 56 | **Citação copiada sem assinatura de desenvolvimento** | ao tocar em “⧉ Copiar”, o texto saía com o versículo + referência **+ “Bíblia ARC — Projeto Bíblia PWA”** ✗ — assinatura de desenvolvimento, não da Bíblia. Agora a citação termina em **versão + ano, simples**: `"E a terra era sem forma e vazia…" (Gênesis 1:2)` / **Bíblia ARC 1948** ✓. De quebra, o contexto do teste de IA (Configurações técnicas) deixou de citar o projeto. `src/utils/clipboard.js` (`citarVersiculo`) · `src/components/HealthChecker.js` |
| 57 | **Referências: com o texto do versículo e clicáveis** | duas melhorias na tela de Referências: (1) cada referência agora traz **o texto do versículo de destino** (resolvido pelo **id** aqui no aparelho, sem baixar nada de novo) — não fica mais só “Is 45:18” seco como na maioria das linhas; (2) **tocar na referência abre o versículo** (pula e destaca) pelo mesmo caminho da busca/similares; se o destino não estiver baixado, o item aparece só com o rótulo (sem prometer o que não tem). `src/services/bibliaService.js` (`buscarReferencias` + `comDestinoDaReferencia`) · `src/components/BottomSheet.js` |
| 58 | **Referências com texto também em instalação nova / aba anônima** | o item 57 resolvia o texto do versículo de destino pelo **id no aparelho** — perfeito com a Bíblia baixada, mas em **aba anônima** (ou primeira abertura, com o IndexedDB vazio) não havia o que achar e as linhas voltavam a ficar só com o rótulo. Agora: procura no aparelho **e o que faltar vai numa única consulta** ao servidor (`versiculos?id=in.(…)`, uma chamada para todas as referências), ficando cacheado já com o texto. Sem gravar capítulos incompletos no banco local (não bagunça o estado de “baixado”). `src/services/bibliaService.js` (`completarComDestinos`) |
| 59 | **“Referências do capítulo” no fim de cada capítulo** | como nas Bíblias impressas: no fim do capítulo há um bloco recolhível **“Referências do capítulo”** com uma linha por versículo e os rótulos das passagens relacionadas (ex.: `1 · Is 45:18 · Ap 4:11 · Jo 1:1 · Hb 1:10 · Cl 1:16-17`) — e cada rótulo é um **chip clicável** que abre o versículo de destino. Vem de **uma única consulta** para o capítulo inteiro (`buscarReferenciasDoCapitulo`, com o destino já resolvido e cacheado), entra **depois** da leitura pintada (não trava nada) e só aparece se ainda estiver no mesmo capítulo. Offline aproveita o que já foi cacheado; sem nada, o bloco simplesmente não aparece. Em Gênesis 1 isso são **426 referências em 27 versículos**, numa chamada só. `src/services/bibliaService.js` · `src/components/Reader.js` (`definirReferencias`) · `src/main.js` · `src/styles/reader.css` |
| 60 | **Ping diário para o Supabase não pausar** | o projeto **gratuito** do Supabase pausa depois de **7 dias sem atividade** (e demora a acordar quando alguém abre o app). Para nunca passar por isso, o GitHub Actions faz todo dia uma **consulta minúscula** (1 registro em `livros`) usando a **chave publicável** (a mesma que já vai no bundle — pública de propósito; nada de segredo novo). Também dá para rodar à mão (`workflow_dispatch`). `.github/workflows/ping-supabase.yml` |
| 61 | **“Acesso restrito” momentâneo em aparelho já liberado (corrigido)** | efeito colateral do item 52: o app abre na hora com o estado **lembrado** e revalida a portaria em segundo plano — se essa revalidação respondesse “pendente” por um tropeço (troca de IP/rede, registro novo), a **tela de acesso aparecia** mesmo para um aparelho já liberado (e voltava ao normal depois). Agora, antes de mostrar a tela: (1) **tenta de novo** 1,5 s depois e (2) se for aparelho **do dono** (tem a senha do painel), **aprova a si mesmo** de novo — só então a tela de acesso aparece. Quem não está liberado continua vendo a tela como antes. `src/main.js` (`revalidarPortaria`) |
| 62 | **Barra de fonte esticada + recargas “do nada” (dois bugs de uma vez)** | (1) **a barra lateral esticava** ao ser levada para a esquerda: a regra base do `.font-rail` tem `right` e o JS escreve `left`, então ela ficava presa **nos dois lados**. Agora existe `.font-rail[data-lado="esquerda"] { right: auto; left: … }` — ela **gruda** na borda esquerda igual à direita, com o encosto funcionando nos dois lados. (2) **recarga a cada volta ao app**: a checagem de build passou a buscar `version.json` com **cache-buster** (`?b=<hora>`) — antes o CDN podia devolver selos diferentes entre nós de borda e o app entendia “build nova” a cada volta — e guarda **um selo aplicado** em `biblia.buildAplicada`, então a mesma atualização **nunca** recarrega duas vezes (fim do laço), sempre respeitando “não recarregar durante a leitura”. `src/styles/reader.css` · `src/main.js` (`verificarVersaoDoServidor`) |
| 63 | **Portaria por APARELHO (fim da “herança pelo IP”) + notificações do painel normalizadas** | (1) a portaria “reaproveitava o registro do IP”: um aparelho **novo** na mesma rede **herdava o status liberado** — foi assim que um segundo celular (SM-A256E) entrou sem aprovação e o painel ficou com o **IP repetido** em dois registros. Agora a identidade é o **aparelho (UUID)**: cada um tem seu registro e seu status, aparelho novo nasce **pendente** (testado: aparelho novo no IP do dono → `pendente` ✓) e o mesmo aparelho trocando de IP continua com **um** registro. O IP segue gravado (ajuda a identificar), só não concede mais nada. (2) o botão de notificações do painel voltou ao normal — **🔔 Ativar / 🔕 Desativar** ali mesmo, sem “Abrir o aplicativo”: **painel é painel** (Chrome), **app é app**; cada um ativa as notificações onde está. Migration `20260929_11_portaria_por_aparelho.sql` · `src/components/Painel.js` · `src/utils/install.js` · `src/styles/main.css` |
| 64 | **Diferença do Textus Receptus (em %) + rótulo honesto em “Passagens semelhantes”** | a tela de Similaridade misturava duas coisas: (a) o **Textus Receptus** do versículo (grego · transliteração · tradução literal · Strong) e (b) a lista **“Passagens semelhantes”**, que é a semelhança **entre versículos da própria ARC** (não com o Textus). Agora o painel do Textus traz a **diferença em porcentagem** — *“Diferença do Textus Receptus: 23%”* (0% = idêntico em palavras) — comparando o texto lido com a `traducao_literal` do Textus; **sem tradução em português cadastrada ele não inventa número** (a linha simplesmente não aparece). A lista ganhou a legenda explicando que a semelhança é **entre versículos da edição** e que o Textus está acima. `src/services/bibliaService.js` (`semelhancaEntreTextos`/`diferencaDoTextus`, `buscarTextus`) · `src/components/BottomSheet.js` |
| 65 | **Textus Receptus em TODO o Novo Testamento (feito)** | fonte **byztxt/greektext-textus-receptus** (Scrivener 1894 ✓ **domínio público**, *copy freely*): os 27 livros do NT com **Strong** e morfologia. O `scripts/seed-textus.mjs` baixa, mapeia para os nossos versículos (casamento **exato**: 7.958 no banco ✓ 28 livros ✓ média de **14,3 Strong por versículo** ✓ — conferido em Mt 5:1, Jo 3:16 e Ap 22:21) e carrega com `\copy`. **As colunas `texto_grego` e `traducao_literal` ficam vazias de propósito** e está documentado no script por quê: (a) a base do byztxt é **transliterada** (letras latinas) — converter “no escuro” poderia grafar errado o texto sagrado; (b) a tradução literal **por IA foi testada e reprovada** (alucinação real: *κλητός* saiu como “filho de Cleto”). Então a linha **“Diferença do Textus Receptus: X%”** aparece **somente** nos versículos que já têm um texto português fiel ao TR (hoje os curados) — e o app mostra transliteração + Strong em **todos** os 7.957 do NT. Migration 12 deixou `texto_grego` opcional. `scripts/seed-textus.mjs` · `data/migrations/20260929_12_textus_grego_opcional.sql` · `src/components/BottomSheet.js` |
| 66 | **A comparação com o Textus Receptus, agora legível — em todo o NT (7.958 / 7.958)** | o bloco do Textus abria com a **transliteração** (*“idwn de touv oclouv…”*), que ninguém lê, e a **%** só existia nos 6 versículos curados — daí a impressão de que “a comparação sumiu”. Agora o bloco **“Textus Receptus × ARC”** vem na ordem que serve: **“Como o Textus diz (em português)”** → **“Como está nesta edição (ARC)”** → **“Diferença entre os dois: X%”** (0% = idêntico palavra por palavra) — e só **depois** o grego, com a legenda **“Grego transliterado: …”**, o **Strong** (teto de 12 códigos, com “+N”) e a fonte. A leitura em português do TR foi carregada para **todos os 7.958 versículos do NT** ✓ pelo `scripts/seed-textus-portugues.mjs`, que usa a **Almeida (edição atualizada)** — mesma família da ARC, texto humano (nada de IA) — mapeando por **posição** (66 livros, sem depender de nomes), preenchendo **apenas onde estava vazio** (os 6 curados foram preservados ✓) e **completando do arquivo-texto da mesma edição** os 45 versículos que faltam no JSON (1 João 4–5 + Mt 2:23, 27:66 e Lc 22:71). Exemplos reais: **Rm 3:23 = 0%** ✓ (idêntico) e **Ap 22:21** ✓ (ARC: “A graça de nosso Senhor Jesus Cristo seja com todos vós. Amém.” × TR: “A graça do Senhor Jesus seja com todos.”). ⚠️ A edição usada tem **direitos autorais**: **uso privado** neste app — para trocar a fonte é um caminho só (`seed-textus-portugues.mjs`). `scripts/seed-textus-portugues.mjs` · `src/components/BottomSheet.js` |
| 67 | **“Voltar” da referência caía na tela inicial dos livros (corrigido)** | o clique numa referência chamava `fechar()` da gaveta — que desfaz a entrada dela com `history.back()` — **e na mesma batida** navegava para o destino com `replaceState`. O “voltar” pendente chegava **depois** da troca de rota: a tela mostrava o destino, o histórico parava no capítulo de origem, e o primeiro “‹”/voltar do Android caía direto na **tela inicial dos livros**. Agora o clique navega **primeiro** e só então fecha a gaveta **sem mexer no histórico** (`fechar({ semVoltarNoHistorico: true })`): a rota nova **substitui** a entrada da gaveta, a trilha fica `Home → capítulo de origem → destino` e o “voltar” cai **no capítulo de onde a referência foi aberta**, com a posição salva — voltando ao versículo que a pessoa estava lendo. Os chips de **“Referências do capítulo”** (fora da gaveta) agora **empilham** a rota pelo mesmo motivo (`irParaVersiculo(..., { novaEntrada: true })`). De brinde, um segundo bug do mesmo caminho: `guardarPosicaoDeLeitura()` rodava **depois** de `estado.capitulo` já ter mudado, gravando a posição no capítulo errado (a restauração nunca casava e a pessoa voltava para o topo) — agora ele é chamado **antes** da troca, em `abrirLivro` e `irCapitulo`. `src/components/BottomSheet.js` · `src/main.js` · `scripts/testar-navegacao.mjs` (+7 verificações novas — **36 OK**) |
| 68 | **Voltar de capítulo caía no versículo 1 (memória de posição POR CAPÍTULO)** | virar a página (swipe/botões/seletor) trocava de capítulo e o app só lembrava da **última** posição — que o próprio `renderLeitor` acabava de sobrescrever com o começo do capítulo novo. Resultado: quem virava a página sem querer e voltava, caía no **versículo 1**. Agora cada capítulo tem a **sua** posição em `biblia.posicoes_por_capitulo` (`src/utils/device.js`: `salvarPosicaoDoCapitulo`/`getPosicaoDoCapitulo`, guardando os **60 capítulos mais recentes** em LRU), gravada junto com a posição geral em cada rolagem/troca (`guardarPosicaoDeLeitura`). O `renderLeitor()` passou a **sempre** tentar restaurar — memória do capítulo → posição salva (só se for do mesmo livro **e** capítulo) → senão, começo — e, no quadro seguinte, registra a posição do capítulo; o parâmetro `restaurarPosicao` deixou de existir (o comportamento agora é o mesmo em todos os caminhos: abrir livro, virar capítulo, seletor, “Continuar”, recarga). Bônus do mesmo ajuste: ao voltar por referência, a pessoa cai no **versículo exato** em que estava. `src/utils/device.js` · `src/main.js` · `scripts/testar-navegacao.mjs` (+5 verificações — **41 OK**) |
| 69 | **Gaveta numa sub-tela: “voltar” devolve as OPÇÕES antes de fechar** | com a gaveta aberta em **🔗 Referências**, **⚖ Similaridade** ou **✨ Estudar**, um “voltar” (o “‹” ou o botão do Android) **fechava tudo** — quem estava lendo as referências perdia o contexto e precisava tocar de novo no versículo. Agora a gaveta sabe onde está (`vista: 'acoes' \| 'sub'`): o primeiro “voltar” **devolve a grade de opções** (com a linha “Cor” e o estado do ★) **sem consumir o histórico**, e só o **próximo** fecha a gaveta — tanto pelo “‹” (via `nav.registrarCamada`) quanto pelo voltar do sistema (`fecharViaHistorico` re-arma a entrada da gaveta com `empilharEntradaNoHistorico()`, o mesmo padrão da entrada-guarda de saída). **✕**, toque no fundo, **Esc** e arrastar-para-baixo continuam fechando de uma vez (são gestos explícitos de fechar). `src/components/BottomSheet.js` · `src/main.js` · `scripts/testar-navegacao.mjs` (+4 verificações — **45 OK**) |
| 70 | **✕ da gaveta com o comportamento errado — estado separado e TESTADO** | a rodada anterior deixou o **✕** fazendo o papel do “voltar” de um jeito instável (numa sub-tela devolvia as opções, mas o 2º ✗ terminava na **tela inicial** ✗). Causa: ✕ e voltar da pessoa terminam os dois num `popstate`, e nada distinguia **quem** pediu. A decisão saiu da UI e virou um módulo **sem DOM, testável**: `src/utils/gavetaEstado.js` (aberta? em opções ou sub-tela? o pedido veio da própria gaveta?) — e o registro da entrada do histórico passou a acompanhar cada `popstate` (sem isso a re-armadura não acontecia e o 2º “voltar” saía da tela ✗). Além do conserto: o **motivo de cada função** ficou escrito no código (cabeçalho “quem faz o quê” + JSDoc com “por quê”), para ninguém reintroduzir o vai-e-vem. `src/utils/gavetaEstado.js` (novo) · `src/components/BottomSheet.js` · `src/main.js` · `scripts/testar-navegacao.mjs` (§12) |
| 71 | **Gaveta: o ✕ e o “‹” andam JUNTOS, passo a passo (regra final)** | fechado o comportamento de cada gesto, ficou assim: **✕ do cabeçalho · “‹” da barra · botão físico do Android** → **passo a passo** dentro da gaveta (*sub-tela → OPÇÕES → fecha*, e a pessoa **segue no capítulo**; o 3º “voltar” é que sai da tela) · **toque no fundo · Esc · arrastar para baixo** → **fecham de uma vez** (são “dispensar”, valem mesmo numa sub-tela; o arrasto foi mudado para passo a passo no item 88) · **clique numa referência/passagem que navega** → fecha e vai para o destino, e o “voltar” cai **no versículo de onde a pessoa clicou**. O ✕ passou a usar `voltarUmPasso()` (mesma função do “‹”), então **não existe mais** caminho em que o ✕ feche tudo de uma vez por engano — e a matriz em `scripts/testar-navegacao.mjs` §12 cobre cada transição (**57 OK**). `src/utils/gavetaEstado.js` (`pedirVoltar`) · `src/components/BottomSheet.js` (`voltarUmPasso`) · `src/main.js` |
| 72 | **Similaridade demorava (“Buscando passagens semelhantes e o Textus Receptus…”) — agora abre em ETAPAS** | a ação esperava as **duas** consultas juntas (`Promise.all`): o Textus (rápido) ficava preso atrás da busca de passagens, que é a parte pesada — medi o caminho real: **347 ms** de consulta no servidor (o índice `idx_versiculos_texto_trgm` existe e está em uso ✓) + PostgREST/rede → **1,1–1,7 s** no total (mais no celular), com a gaveta parada em “Buscando…”. Agora a tela abre **imediatamente** e cada bloco chega quando fica pronto: (1) o **Textus** aparece assim que responde; (2) as **passagens do aparelho** (IndexedDB, instantâneas) entram em seguida; (3) quando o servidor responde, a lista é **trocada pela versão online** (mais completa) — nada segura nada, e uma guarda (`isConnected`) evita pintar numa tela que já mudou. De brinde: **cache de sessão** das passagens online (`buscarSimilares`) — reabrir o mesmo versículo é instantâneo — e `buscarSimilaresLocal` ficou exportado como caminho rápido. `src/services/bibliaService.js` · `src/components/BottomSheet.js` (`desenharTextus`/`desenharSimilares`) |
| 73 | **“Aperte novamente para sair” disparava com o app no meio da leitura (regra reescrita)** | o “voltar” rápido dentro do livro (com gaveta/sub-telas abertas) **fechava o app** ✗. Duas causas: (1) a guarda de saída decidia pelas **URLs** (`rotaAtual()`) se estava numa tela-raiz — mas a URL fica **desalinhada** depois de fechar a gaveta/trocar de rota; (2) os toques dados **dentro do app** somavam para o “sair” ✗ (dois ou três toques rápidos e o PWA fechava). Agora a regra está escrita e isolada em `src/utils/guardaSaida.js` (sem DOM, **testado**): o app **só fecha** quando a tela **DESENHADA** não tem para onde voltar — **Home** (lista de livros), **Painel** (tela inicial independente) e **tela de autorização** (“acesso restrito”). Em qualquer outra tela (leitura, favoritos, ajustes…) o “voltar” é **sempre** navegação interna, e o contador do aviso **zera** a cada volta interna — toques rápidos dentro do app **nunca** somam para sair ✓. A guarda também é **desarmada** ao sair das telas-raiz (uma guarda que ficou para trás no histórico não pode mais disparar ✓). O `main.js` só liga as pontas: `guarda.definirTela()` dentro do `render()` (a fonte da verdade é a tela desenhada, nunca o URL) + o `pushState`/`popstate` da guarda. `src/utils/guardaSaida.js` (novo) · `src/main.js` · `scripts/testar-navegacao.mjs` (§13, com a matriz completa — **72 OK**) |
| 74 | **“nullnullnull” no bloco do Textus (versículos do Antigo Testamento) — corrigido** | abrindo **Similaridade** num versículo do **Antigo Testamento** (ex.: Gn 4:13), o bloco mostrava **`null` escrito na tela** (uma linha no meio e mais sete colados no fim) e ainda exibia a nota “leitura em português ainda não cadastrada” — que ali não faz sentido: o Textus Receptus cobre **só o Novo Testamento**. Causa: os filhos condicionais do bloco iam num `alvo.append(...)` **cru**, e `Element.append(null)` escreve o **texto “null”** (o `el()` do projeto filtra `null`; o `append` não — agora está documentado no próprio código, com um ⚠️). Correção: os itens condicionais entram numa lista com **`.filter(Boolean)`** antes do `append`, e o bloco ganhou o **caso “Antigo Testamento”** explícito — **uma linha só** (“O Textus Receptus (grego) cobre só o Novo Testamento — este versículo é do Antigo.”) e **sem chamada de rede** (não vale a viagem: `livro_id < 40` já responde na hora). `src/components/BottomSheet.js` (`desenharTextus` + a Similaridade) |
| 75 | **“Aperte novamente para sair” e fechamento do app DENTRO do livro — regra revisada e blindada** | mesmo depois do item 73, o aviso **ainda aparecia dentro do livro** e dois “voltar” rápidos (com a gaveta/“abas” abertas) **fechavam o app** ✗. Causa encontrada: a guarda decidia pela tela desenhada, mas **só o `render()` da rota avisava qual era essa tela** — e a leitura abre por outro caminho (`abrirLivro` → `empilhar` + `renderLeitor`, por design, **sem** `render()`), então a guarda continuava “achando” que a **Home** estava na tela com o livro aberto: o 1º toque avisava “Aperte novamente para sair” na leitura e o 2º mandava sair (`history.back()`), o que no aparelho **fecha o app**. Correções: (1) **todo desenho de tela** passa por um único `marcarTelaDesenhada()` no `main.js` (rota no `<main>`, marca de diagnóstico e a guarda) — incluindo `renderLeitor`, `renderFavoritosView`, `renderAjustesView` e `renderPainelView`, que antes desenhavam “calados”; (2) **piso da trilha**: com uma tela que tem para onde voltar, o app garante **ao menos uma entrada acima da base** do histórico (sem isto o 1º “voltar” num **link direto** para o capítulo já caía fora do app — a base do histórico *é* o capítulo); (3) se um “voltar” cair na **base** do app com uma tela de dentro, a resposta agora é **`'home'`**: o app vai para a Home em vez de deixar a pessoa ser empurrada para fora da leitura; (4) guarda antiga no caminho **conta como toque** (não “engole” mais o toque na Home) e, depois do “sair” autorizado, a guarda **não re-arma** — é isso que deixa o sistema **de fato** fechar o app (antes o app empilhava uma entrada nova e nunca chegava ao fim da trilha ✗). Resultado: **o app só fecha** na Home, na tela inicial do Painel e na tela de autorização — na leitura, com gaveta, com “abas” ou com pulo por referência, o “voltar” anda **passo a passo** e, no fim, cai na **Home** ✓. Prova: a suíte ganhou a **§14 “fim a fim”**, que junta navegação + guarda + gaveta + tela desenhada como no `main.js` e reproduz os toques relatados (**95 OK**). `src/utils/guardaSaida.js` (regra + `'home'` + `saindo`) · `src/main.js` (`marcarTelaDesenhada`, o `popstate` e o piso) · `scripts/testar-navegacao.mjs` (§13 reescrita + §14 nova) |
| 76 | **Ainda fechava dentro do livro — agora com invariante provada e sem `history.back()` cru** | o relato continuava: com o livro aberto, dois “voltar” rápidos **fechavam o app**. Fui atrás do mecanismo real: no Android (PWA instalado), **um `history.back()` com a WebView no fim da trilha é o que FECHA o app** — e o app tinha **quatro** lugares que pediam volta ao histórico, sendo que **dois ficavam dentro da gaveta** (`BottomSheet.fechar()` dos gestos de dispensar e `BottomSheet.voltarUmPasso()` do ✕/“‹”), fora do controle da guarda. Correções: (1) o app passou a ter **UM** caminho de volta, `voltarNoHistorico()` no `main.js`, que **recusa** a volta quando a trilha já acabou (avisa quem chamou para fazer outra coisa — fechar a gaveta direto, ir para a Home) e é **injetado na gaveta** (`criarBottomSheet({ voltarNoHistorico })`); nenhuma camada chama `history.back()` cru — a única exceção, documentada, é o “sair” confirmado na tela-raiz (é ele que deve fechar); (2) a suíte ganhou a **§15 — INVARIANTE**: para cada cenário (livro aberto sem `render()`, gaveta numa sub-tela, gesto de dispensar, **link direto no capítulo**, capítulos empilhados por referência, painel → Configurações), ela confere **a cada toque** que a trilha **nunca** acaba fora da raiz **e** que o app **nunca** pediu volta com a trilha no fim — exatamente o que fecha o app; (3) para separar “bug” de “app antigo em cache”, o **selo da build em uso** agora aparece em **Ajustes** (com aviso quando há atualização pronta esperando a leitura terminar). **127 verificações OK** (`check` 46 · `importador` 17 · dados íntegros). `src/main.js` (`voltarNoHistorico` + selo em Ajustes) · `src/components/BottomSheet.js` (caminho seguro injetado) · `scripts/testar-navegacao.mjs` (§15) |
| 77 | **O conserto “não chegava” no celular — atualização forçável + auto-cura da trilha** | o relato voltou com uma sequência exata (*Similaridade → voltar · Referências → voltar · voltar → em vez de fechar a aba de opções, fechou tudo*) — e essa descrição bate com **o comportamento ANTIGO** (2 toques em até 2 s = sair), não com o código publicado. Investigando o caminho da atualização, achei o furo real: `atualizarAgora()` existia no código desde sempre e **não era chamado por nenhuma tela** — ou seja, **não havia como forçar a atualização pelo app**, e um PWA instalado podia ficar **preso na build antiga** guardada em cache, fazendo um bug já corrigido “continuar aparecendo”. Correções: (1) **Ajustes → “Atualização do app”** (sempre visível): mostra a **build em uso** + se há atualização pronta, e traz dois botões — *Atualizar agora* e **Limpar cache e recarregar** (novo `forcarAtualizacaoTotal()`: limpa os caches do SW, desregistra o Service Worker e recarrega; **os livros baixados continuam guardados** no IndexedDB); (2) **auto-cura da trilha** (`garantirPisoDaTrilha()`): com uma tela que tem para onde voltar, o app garante — **no desenho da tela e agora também depois de cada `popstate`** — que existe entrada acima da base do histórico; se a trilha ficou no fim (link direto, restauração, trilha desalinhada por qualquer motivo), o piso é **reposto na hora**, então o próximo toque nunca cai fora do app; (3) a **§15 da suíte** ganhou a sequência relatada **passo a passo** (Similaridade → voltar · Referências → voltar · 3º voltar **fecha a gaveta e a pessoa segue no capítulo**, sem aviso e sem sair) e um cenário de **auto-cura** (`pisoAutomatico: false` simulando trilha vinda de fora): **141 verificações OK**. `src/components/Settings.js` (`painelAtualizacao`) · `src/utils/registerSw.js` (`forcarAtualizacaoTotal`) · `src/main.js` (`garantirPisoDaTrilha` em todo `popstate`) · `scripts/testar-navegacao.mjs` (§15: sequência do relato + auto-cura) |
| 78 | **“Aperte novamente para sair” DENTRO do livro — eliminado por construção** | depois de desinstalar o PWA e abrir no Chrome, o relato persistiu e ficou preciso: *livro → versículo → Similaridade → “voltar” (volta às opções, certo) → “voltar” → **fecha tudo***. Ou seja, o “aperte novamente” estava disparando **dentro do livro** — o oposto da regra. Causa: uma **entrada-guarda “esquecida” no topo do histórico** é lida pela guarda como “toque de saída”; com a leitura desenhada, o 1º toque avisava e o 2º mandava sair (`history.back()` → o sistema fecha). Além disso, o “sair” só fecha de verdade quando a trilha chega ao **fim** — e o app re-armava a guarda, então o fechamento ia parar no fim da trilha com o livro na tela. Correções (todas por construção, sem depender de estado): (1) **`tirarGuardaDoTopo()`** — sempre que a tela desenhada NÃO é raiz (no desenho e **depois de cada `popstate`**), uma marca `saida` que esteja no topo é convertida em entrada comum; era exatamente esse estado que fazia o aviso aparecer no livro; (2) a guarda passou a tratar como **BASE do app** também a entrada **sem marca** (`!state.app`) — não só a marcada como raiz: cair nela com uma tela de dentro agora responde **`'home'`** (vai para a Home), nunca “nada” (que deixaria o toque seguinte sem trilha = app fechando); (3) **Diagnóstico “Últimos toques de ‘voltar’”** em Ajustes (tela + decisão dos 8 toques recentes) — se algum dia um `avisar` acontecer fora da Home/Painel/autorização, aparece ali. A **§15** ganhou o cenário da **guarda esquecida no topo** (estado que uma build antiga em cache deixava): nada avisa, nada fecha, e o app termina na Home. **148 verificações OK.** `src/main.js` (`tirarGuardaDoTopo` + `home` ampliado no `popstate`) · `src/utils/guardaSaida.js` (base sem marca) · `src/components/Settings.js` (rastro do “voltar”) · `scripts/testar-navegacao.mjs` (§13 + §15) |
| 79 | **REVERT: volta para `88095d5` (antes do botão “Sou o dono” e de toda a mexida em rotas)** | o dono reportou que o app ficou quebrado (o **Modo Kindle** sumiu) e pediu: *“volte para a versão antes de aparecer aquele ‘sou dono do app’ embaixo do verificar — umas 2 versões antes — original sem faltar nada”*. O botão entrou em **`4335a27`**; **duas versões antes** é **`88095d5`**, que é exatamente a árvore restaurada aqui (`git checkout 88095d5 -- .`, com remoção dos arquivos que não existiam nela: `src/utils/trilha.js`, `src/utils/pushRota.js`, `src/utils/diagnostico.js`, `data/migrations/20261002_01_diagnosticos.sql`). O ponto de retorno ficou na branch **`backup-antes-do-revert`** (= `29e1d85`), caso alguma coisa de lá precise ser recuperada depois. ⚠️ Handoff: as mudanças dos itens **80–90** (tela de acesso, rotas por caminho real, diagnóstico no banco) **não** estão nesta versão — se forem retomadas, fazer **uma por vez, com teste no aparelho** entre elas, e **nunca** junto de mexidas no histórico/rotas. Estado validado após o revert: `check` 46 arquivos/0 erros · `test:navegacao` **148 OK** · `test:importador` 17/17 · dados íntegros · build ok · `Modo Kindle` presente ✓ |
| 80 | **Antigo Testamento com o ORIGINAL HEBRAICO (era só uma nota vazia)** | no Antigo Testamento o bloco “Similaridade” mostrava apenas *“O Textus Receptus (grego) cobre só o Novo Testamento — este versículo é do Antigo.”* (pedido do dono: *“queria que tivesse no velho testamento também”*). Agora o Antigo Testamento tem o **seu original**: hebraico do **Códice de Leningrado (WLC 4.20 · STEPBible TAHOT, CC BY 4.0)** — **16.628 versículos** carregados, com **texto hebraico (vogais e acentos), transliteração e Strong (H####)** por versículo. Zero mudança de banco/RPC: entra na MESMA tabela `textus_receptus` (coluna `texto_grego` = “texto original”; `strong_codes`; `fonte`) e o app já busca por `rpc_textus` ✓. No app: título passa a **“Original hebraico × ARC”** (NT segue “Textus Receptus × ARC”), o hebraico é exibido com `dir="rtl"` + `lang="he"` e fonte própria (RTL e niqqud/te‘amim), e a legenda diz o que existe: **“Leitura em português do hebraico não está disponível”** — a comparação “% em comum” continua **só no NT**, porque só ali há tradução humana em português (gerar por IA foi reprovado no projeto). Importador novo `scripts/seed-textus-hebraico.mjs` com **autoteste do parser** (7 OK: linhas de exibição, variantes Qere, maqqef, Strong H9xxx fora) e carga por staging + upsert por posição. `scripts/seed-textus-hebraico.mjs` (novo) · `src/components/BottomSheet.js` · `src/styles/reader.css` |
| 81 | **PALAVRA — o versículo vira linha do tempo (data + texto)** | pedido do dono: durante a leitura, salvar o versículo como **“Palavra”** e ter uma **linha do tempo** com a data em que cada trecho foi lido. Entregue: na **gaveta do versículo**, ação **“✝ Palavra”** logo após Favoritar; cada Palavra guarda **texto, referência, livro/capítulo/versículo e o dia**. Regra: **uma Palavra por versículo POR DIA** — tocar de novo no mesmo dia avisa “já salva” (sem duplicar); noutro dia, cria **novo item**. Tela **“Minhas Palavras”** (`#/palavras`): lista da mais recente para a mais antiga, data em cada item, selo “aguardando sincronização” para o que ainda não subiu, botão **Sincronizar agora** (enviados/recebidos) e toque no item **abre o capítulo no versículo** (com destaque). Acesso: **atalho fixo no cabeçalho do app** (ícone de relógio, ao lado de Favoritos — mesmo gate da tela de acesso) **+ painel na Home** (“Minhas Palavras · N Palavras · última em …”) que só aparece quando há Palavras salvas — **painel removido no item 85** (o acesso agora é só pelo cabeçalho). Offline-first como o resto: grava primeiro no IndexedDB (**store novo `palavras` — banco sobe para v3**, migração aditiva que preserva tudo) e sincroniza com o Supabase quando há rede (**tabela `palavras`**, migration `20261018_01_palavras.sql` **já aplicada**; mesmo UUID anônimo dos favoritos; `unique (user_id, versiculo_id, dia)` garante a regra no servidor também; RLS `user_id is not null`). De passagem, restaurada **`semelhancaEntreTextos()`** em `bibliaService.js` — a refatoração não commitada a havia derrubado e a Similaridade ficava muda de novo (voltou com o mesmo Jaccard de `palavrasDeConteudo`). Estado: `check` **50 arquivos/0 erros** · `test:navegacao` **148 OK** · `test:importador` 17/17 · build ok. `src/services/localDb.js` · `src/services/bibliaService.js` · `src/components/BottomSheet.js` · `src/components/Home.js` · `src/main.js` · `data/migrations/20261018_01_palavras.sql` (novo, aplicado) · `schema.sql` · `README.md` |
| 82 | **PALAVRA — clicar de novo REMOVE (alternar)** | pedido do dono: *“ao clicar na opção deveria poder clicar novamente para remover”*. A ação **✝ Palavra** da gaveta agora **alterna**: o 1º toque salva (rótulo vira **“Salva”**), o 2º **remove** (rótulo volta a “Palavra”; toast “Palavra removida”). Ao reabrir a gaveta num versículo que já tem a Palavra de hoje, o botão **já nasce “Salva”** (novo `palavraDeHoje()` consulta o IndexedDB). Regra mantida: **uma Palavra por versículo POR DIA** — remover e salvar de novo no mesmo dia é a mesma linha; noutro dia, item novo. Remoção offline-first: sem rede o item sai da lista na hora e fica uma **marca de remoção (tombstone)** no IndexedDB; o `sincronizarPalavras()` apaga no Supabase e no aparelho quando houver rede, e o pull **pula** o que ainda não subiu — sem isto a linha removida “ressuscitaria” na primeira sincronia. Estado: `check` 47/0 · `test:navegacao` 148 OK · `test:importador` 17/17 · build ok. `src/services/bibliaService.js` (`alternarPalavra` + `palavraDeHoje` + sync de remoções) · `src/services/localDb.js` (`palavrasRemovidasPendentes`; listas ignoram removidas) · `src/components/BottomSheet.js` (estado inicial + toggle) · `src/main.js` (`onPalavraSalva` ciente de remoção) |
| 83 | **ESTUDAR — já pesquisa ao abrir (sem “Consultando…” de mentira)** | pedido do dono: *“ao apertar em um versículo e apertar em ‘estudar’ aparece ‘Consultando… Só um instante — preparando a resposta…’, porém não é verdade, pois preciso ainda clicar em ‘Perguntar’ para que funcione (…) remova esses indicativos e faça com que, ao apertar em estudar, automaticamente já pesquise — mas mantenha a opção ‘Perguntar’ apenas para caso eu ajuste a pergunta”*. Agora tocar em **✨ Estudar** dispara a consulta **na hora**, com a pergunta padrão (“Explique {referência} em profundidade, destacando contexto e aplicação.”), e a tela só mostra o que é real: o **rastro** de progresso (⏳/🔁/✅ conforme as tentativas de fato acontecem) e a resposta quando chega — o texto fixo “Só um instante — preparando a resposta…” foi **removido**. O campo de pergunta + botão **Perguntar** continuam ali só para ajustar a pergunta e pedir de novo (o botão fica desabilitado enquanto uma consulta está em andamento, sem disparar duas). Caminho único de consulta (`executar`) usado pela pesquisa automática e pelo “Perguntar”; cache/failover/heurística offline seguem iguais. Estado: `check` 47/0 · `test:navegacao` 148 OK · `test:importador` 17/17 · build ok. `src/components/BottomSheet.js` (`abrirEstudo`) · `README.md` |
| 84 | **Código único por PERFIL (recuperar progresso após limpar dados/aba anônima)** | cada perfil ganha **um código de 10 caracteres** (ex.: `K7M4P-9QXR2`), visível pelo **ícone de chave** do cabeçalho. Na portaria, **“Já tenho um código”** valida o código, libera o aparelho e troca o perfil para o mesmo `user_id` — favoritos, Palavras e progresso voltam (o progresso também sobe a lista `capitulos_concluidos` e é **puxado** no boot). O servidor guarda **só o hash SHA-256** em `codigos_acesso` (tabela fechada: RLS sem policies; acesso apenas por `rpc_codigo_criar`/`rpc_codigo_usar`). **O código é imutável e único por perfil**: um segundo `rpc_codigo_criar` para o mesmo `user_id` devolve `codigo_existente`; perder o código é perder a recuperação daquele perfil. Aparelho **bloqueado** no painel não é liberado pelo código. Backend: `data/migrations/20261024_02_codigo_acesso.sql` + `data/migrations/20261024_03_codigo_por_atividade_da_conta.sql` + `data/migrations/20261024_04_limpeza_perfis.sql` · UI: `src/components/CodigoAcesso.js` · serviço: `src/services/codigoAcesso.js` · identidade: `src/utils/device.js` |
| 85 | **Perfil inativo por 3 meses · aviso antes de apagar · progresso antigo preservado · Home sem “Minhas Palavras”** | (1) o prazo passou a ser do **perfil**: **3 meses (calendário)** sem nenhum acesso. A qualquer momento antes disso, um boot/volta ao app com o código renova `perfis.ultimo_acesso` e cancela o aviso. Na janela de **75 dias** o GitHub Actions envia, para quem ativou **“Avisar antes de apagar”**, um Web Push avisando que o progresso e o código serão apagados; aos **3 meses** a limpeza diária apaga **progresso, favoritos, Palavras, inscrições e o código** daquele perfil. Quem tem inscrição de aviso só é apagado depois de um envio bem-sucedido (com 1 dia de folga); sem inscrição, não há como avisar e a limpeza normal vale. A criação também conta como acesso; se o perfil já venceu, `rpc_codigo_criar` limpa os dados antigos e cria um código novo (`rpc_codigo_criar`/`rpc_codigo_usar` na migration `20261024_04_limpeza_perfis.sql`). (2) **os 20 capítulos de Gênesis não são mais zerados**: abrir/virar capítulo só atualiza a posição e **não recalcula** a contagem a partir de uma lista antiga incompleta; registros legados preservam `capitulos_lidos`/`porcentagem`, o sync nunca deixa um servidor zerado apagar o progresso local, e um upsert com lista incompleta envia **só a posição** (não sobrescreve a lista completa do servidor). O progresso de Gênesis do dono foi reconstruído com os capítulos 1–20. (3) o painel **“Minhas Palavras · N Palavras · última em …”** saiu da Home; a linha do tempo continua no **botão de relógio do cabeçalho**. `src/main.js` · `src/services/bibliaService.js` · `src/components/Home.js` · `src/components/CodigoAcesso.js` · `src/services/codigoAcesso.js` · `src/services/avisos.js` · `scripts/limpeza-perfis.mjs` · `.github/workflows/limpeza-perfis.yml` · `data/migrations/20261024_04_limpeza_perfis.sql` |
| 86 | **Guia anônima não repete pedido nem notificação** | cada abertura anônima perdia o UUID do aparelho, criava outro pedido **pendente** e disparava outro Web Push. Agora `rpc_gate_verificar` reaproveita um pedido **pendente** do mesmo **IP + User-Agent** criado nos últimos **30 min** (depois ampliado para **1 hora** no item 87); o app adota o `device` devolvido, então as abas atualizam o **mesmo** registro. Pedido já **liberado/bloqueado** nunca é reaproveitado — a aprovação continua por aparelho. O trigger de push tem intervalo mínimo de **10 min** por IP + User-Agent, e o painel ganhou **“🧹 Limpar repetidos”** (remove pendentes duplicados, mantém o mais recente; pedidos decididos não são tocados). Trade-off documentado: duas pessoas no mesmo IP com o **mesmo** navegador/versão podem compartilhar um pedido pendente; é um gate social e o dono continua aprovando. `src/services/gate.js` · `src/utils/device.js` · `src/components/Painel.js` · `data/migrations/20261024_05_gate_pedidos_repetidos.sql` |
| 87 | **Pedido pendente vale só 1 hora** | se o dono não aceitar em **1 hora**, o pedido **desaparece** da fila e do banco. `rpc_gate_expirar_pendentes()` apaga `acessos` com `status='pendente'` e `criado_em` há mais de 1h; ela roda **na hora** em `rpc_gate_verificar`, `rpc_gate_listar`, `rpc_gate_resumo`, `rpc_gate_definir` e `rpc_gate_limpar_repetidos`, e o workflow **`.github/workflows/expirar-portaria.yml`** repete a limpeza a cada **15 min** (só `service_role`). O reaproveitamento de guia anônima (IP + User-Agent) passou de 30 min para **1 hora**, junto com a vida do pedido. No app, a tela de portaria **para de consultar sozinha** ao completar 1h e mostra **“Pedido expirado”**; só o toque em **“Pedir acesso novamente”** cria outro (sem isso, o polling de 5 s recriaria o pedido logo após a limpeza). O painel mostra **“expira em N min”** em cada pendente e avisa que a validade é de 1 hora; “voltar à fila” reinicia o relógio. `src/components/Gate.js` · `src/services/gate.js` · `src/components/Painel.js` · `src/styles/main.css` · `data/migrations/20261025_01_portaria_pendente_1h.sql` · `.github/workflows/expirar-portaria.yml` |
| 88 | **Gaveta: arrastar para baixo fecha UMA camada por vez** | pedido do dono: *“quero poder fechar esse menu de opção apenas arrastando para baixo (…) cada telinha fecha individualmente (…) se eu fechar a segunda a primeira não fecha (…) e o botão de voltar também, 1 toque para cada volta”*. Agora o arrasto pode começar no **cabeçalho** ou no **corpo** da gaveta (não só no grabber). Se o corpo estiver rolado, o primeiro gesto **rola para cima**; no topo, descer além do limite executa o **mesmo passo** do ✕/“‹”/Android: numa sub-tela (Referências/Similaridade/Estudar) **volta às opções** e mantém a gaveta aberta; nas opções **fecha a gaveta** e a pessoa continua no capítulo. Só o próximo gesto/voltar sai da leitura. O toque no fundo e `Esc` continuam fechando tudo de uma vez (são “dispensar”). O gesto ignora campos de texto e o modo de reordenar botões, e suprime o clique acidental ao soltar. `src/components/BottomSheet.js` · `src/styles/reader.css` · `src/utils/gavetaEstado.js` · `src/main.js` · `scripts/testar-navegacao.mjs` (§12) |
| 89 | **Similaridade/Referências: a grade de opções não fica mais empilhada acima da sub-tela** | ao tocar em **⚖ Similaridade**, a tela abria com a **grade de ações e a linha “Cor” da tela anterior** por cima do conteúdo (e o mesmo acontecia em **🔗 Referências**). Causa: o handler limpava o corpo e logo reanexava `base`/`grade`, que são exatamente as opções. Agora Similaridade e Referências começam **limpas**, só com o próprio conteúdo; o “voltar” (✕/“‹”/Android/arrastar) é que reconstrói a grade de opções. `src/components/BottomSheet.js` · E2E mobile (Similaridade sem `.acoes-grade`/`.cores-linha`, arrasto de volta às opções) |
| 90 | **Barra de fonte lembra quando está embutida** | a barra flutuante de **A+/A−** sempre reabria exposta porque o estado `encostada` era fixo em `false`; quem a arrastava para a lateral precisava fazer isso de novo a cada abertura. Agora o estado é salvo em `biblia.prefs.railEncostada`: arrastar contra a borda grava `true`, puxar/tocar a alça grava `false`, e o boot restaura o mesmo estado — com a alça continuando visível para reabrir. `src/utils/railFlutuante.js` · E2E mobile (arrastar → recarregar → continua embutida; tocar a alça → recarregar → continua aberta) |
| 91 | **“Continuar leitura” não troca mais de livro sozinho · rail não dispara F5** | dois bugs ligados ao mesmo fluxo: (1) o sync remoto gravava **todos** os registros de progresso com `Date.now()`; o cartão da Home escolhia o último registro do sync (um livro aleatório) em vez de onde a pessoa parou. Agora `salvarProgresso` **preserva o carimbo da última leitura** (o maior entre local e servidor), só `registrarProgresso` carimba “agora”, e a Home usa primeiro `getLastPosition()` — o progresso sincronizado fica só como fallback de aparelho novo. (2) o gesto de arrastar a barra de fonte podia ser capturado pelo “puxar para atualizar” e recarregava o app no meio do ajuste; `pullRefresh` agora ignora `.font-rail`. Como reforço, recargas automáticas (Service Worker ou `version.json`) são limitadas a **uma por sessão** via `sessionStorage`, evitando o efeito “f5” repetido quando o controlador/selo oscila. `src/services/localDb.js` · `src/services/bibliaService.js` · `src/main.js` · `src/utils/pullRefresh.js` · `src/utils/registerSw.js` · E2E mobile (posição mantida após sync; arrasto no rail não recarrega) |
| 92 | **Painel Edge compacto — cabeçalho fora, grade de ícones reordenável** | o cabeçalho do app foi **removido por completo** (`#app-bar` não existe mais). No lugar entrou uma **alça cega, fixa e discreta no canto inferior direito** (sem texto/ícone, 12×50 px), que abre um painel de vidro **compacto** (menos da metade da largura; altura pelo conteúdo) ao **puxar o dedo para a esquerda** (toque curto também). O painel não tem título, contexto, textos, contador nem rodapé: só **quadrados com ícones de traço** em grade (3 colunas; 2 em telas estreitas), incluindo o **Voltar** fixo no primeiro quadrado. As ações mantêm os **mesmos IDs** (`#btn-tema`, `#btn-baixar`, `#btn-favoritos`, `#btn-palavras`, `#btn-capitulos`, `#btn-tema-leitura`, `#btn-codigo`) e continuam contextuais. **Segurar uma ação e arrastar** reordena a grade (clone flutuante + encaixe tracejado; ordem em `biblia.prefs.edgeOrdem`; `Alt+↑/↓` também). O painel entra como **uma camada real do histórico**: ✕/fundo/Esc/“voltar” do sistema fecham só ele; **puxar o topo do painel para a direita** também fecha; o **Voltar** quadrado fecha o painel e depois a rota. Tem foco preso, `aria-modal`, bloqueio de rolagem do fundo e fechamento seguro quando a portaria aparece. A **barra de fonte continua separada** (lado direito, preferência `railEncostada`), e o `pullRefresh` ignora alça/painel/fundo. O segredo de 7 toques dos Ajustes agora fica na **pista de arrasto** do painel. `index.html` · `src/components/PainelEdge.js` · `src/styles/edge.css` · `src/main.js` · `src/utils/dom.js` · `src/utils/pullRefresh.js` · `src/styles/main.css` · E2E mobile (alça curta/alta, painel < metade, só ícones, puxão para abrir/fechar, reordenar/persistir, voltar, Esc/fundo, portaria e independência do rail) |

































---

## 1. Objetivo


| Item | Descrição |
|---|---|
| **Produto** | PWA (Progressive Web App) de leitura bíblica, instalável na tela inicial do Android/iOS |
| **Versão** | **ARC — Almeida Revista e Corrigida** (a tradução usada pela CCB), com **2.078 perícopes** oficiais em `titulo_subtitulo` |
| **Princípio** | **Offline-first**: o conteúdo vive no aparelho (IndexedDB); a rede é acelerador, nunca pré-requisito |
| **Sem login** | Identidade por **UUID anônimo** gerado no primeiro acesso e guardado no LocalStorage |
| **Uso alvo** | Celular comum, redes lentas/instáveis, leitura longa no escuro (Material 3 Dark) e no Modo Kindle |

### Escopo de funcionalidades

1. **Leitura offline** — capítulos disponíveis mesmo em modo avião, servidos do IndexedDB.
2. **Download em lotes** — botão “Descarregar Aplicativo” grava os 66 livros **livro por livro**, com barra de progresso e ETA, sem travar a *Main Thread*.
3. **Swipe com threshold de ângulo** — troca de capítulo apenas quando o gesto é **claramente horizontal** (rolagem vertical nunca troca de capítulo).
4. **Modo Kindle** — fundo `#F5F1E6`, fonte serifada (Georgia/Baskerville), `line-height: 1.5`.
5. **Barra lateral de fonte** — botões flutuantes `+` / `-` com aplicação em tempo real (14–30 px), persistidos.
6. **Progresso de leitura** — barra de progresso nos cards da Home + “Continuar leitura”.
7. **Favoritos** — gravados localmente (funcionam offline) e sincronizados com o Supabase quando há rede (UUID anônimo como `user_id`).
8. **Gaveta inferior do versículo** — Favoritar · Palavra · Estudar · Similaridade · Referências · Copiar (Clipboard API com fallback).
9. **Estudo com IA + failover** — múltiplas chaves por aparelho, rotação automática em 401/429/5xx/rede e **Health Checker** visual (🟢 ativa / 🟡 reserva / 🔴 erro com log). **Estudar já pesquisa ao abrir** (pergunta padrão); **Perguntar** é só para ajustar a pergunta e pedir de novo.
10. **Textus Receptus** — grego, transliteração, tradução literal, códigos Strong e observação de variante.
11. **Palavra (linha do tempo)** — no menu do versículo, “✝ Palavra” guarda o versículo **com a data** (uma por versículo por dia; **clicar de novo remove**); a tela “Minhas Palavras” (atalho no cabeçalho, sem painel na Home) mostra a linha do tempo, funciona offline e sincroniza com o Supabase.

---

## 2. Arquitetura

```
┌──────────────────────── CELULAR (PWA instalado) ────────────────────────┐
│  index.html + src/main.js  ── estado global / roteador por hash         │
│        │                                                                │
│        ├── components/  Home · Reader · BottomSheet · Settings ·        │
│        │                HealthChecker                                   │
│        ├── services/    bibliaService · localDb(IndexedDB) ·            │
│        │                supabaseClient · aiService(failover)            │
│        ├── utils/       downloader(lotes) · swipe(ângulo) · dom ·       │
│        │                clipboard · device(UUID) · registerSw           │
│        └── styles/      main.css (Material 3 Dark) · reader.css (Kindle)│
│                                                                         │
│  Cache API ⇄ public/service-worker.js (Cache-First de assets estáticos) │
└──────────────┬──────────────────────────────────────────────────────────┘
               │ HTTPS (somente quando existe rede)
               ├────────────► Supabase (PostgREST + RPCs: pg_trgm, TR, refs)
               └────────────► Provedores de LLM (DeepSeek, OpenAI, Groq, …)
                               └── falha 401/429/5xx ⇒ próxima chave, em ms
```

### Camadas de dados (offline-first em 3 níveis)

| Ordem | Fonte | Latência | Quando é usada |
|---|---|---|---|
| 1º | **IndexedDB** (`biblia-arc`) | instantânea | capítulo já baixado/visitado |
| 2º | **Supabase** (REST/RPC) | ~100–600 ms | capítulo novo **e** com internet |
| 3º | **`/data/livros/<slug>.json`** | ~30 ms | fallback empacotado na build (cacheado no SW) |

> Todo dado obtido de (2) ou (3) é **persistido** no IndexedDB — a próxima abertura já é offline.

### Stack e versões (verificadas neste repositório)

| Camada | Tecnologia | Versão |
|---|---|---|
| Build/dev | Vite (Rolldown) | 8.3.1 |
| PWA | vite-plugin-pwa (`injectManifest`) | 1.3.0 |
| Banco | `@supabase/supabase-js` | 2.117.2 |
| Runtime | Vanilla JS (ESM), sem framework | — |
| Banco de dados | PostgreSQL (Supabase) + `pgcrypto` + `pg_trgm` | 15+ |
| Hospedagem | Render — *Static Site* (`npm run build` → `dist`) | — |
| Armazenamento | IndexedDB (wrapper próprio) + LocalStorage + Cache API | — |

---

## 3. Estrutura de arquivos

```
Projeto Biblia/
├── index.html                   # shell da PWA (App Bar, splash, gaveta, toasts)
├── vite.config.js               # build → dist, injectManifest + guarda de integridade do SW
├── render.yaml                  # Blueprint do Render (build/publish/headers/rewrite)
├── schema.sql                   # DDL + RLS + RPCs (idempotente)
├── .env.example                 # modelo de variáveis (.env e .env.local são ignorados)
├── data/
│   ├── livros.json              # metadados dos 66 livros (1.189 capítulos)
│   ├── gabarito-versoes.json    # quantos versículos cada capítulo deve ter (auditoria/lacunas)
│   ├── amostra-arc.json         # referências cruzadas + Textus Receptus (o seed usa só isso)
│   └── migrations/              # SQL de migração (renomeações de coluna etc.)
├── public/
│   ├── manifest.json            # manifest Material 3 (standalone, maskable)
│   ├── service-worker.js        # SW próprio: Cache-First de assets estáticos
│   ├── offline.html             # tela sem conexão
│   ├── icons/                   # SVG + PNGs (scripts/generate-icons.mjs)
│   └── data/                    # dados estáticos servidos pelo SW (/data/**)
├── scripts/
│   ├── apply-schema.mjs         # aplica schema.sql no Supabase remoto
│   ├── seed-arc.mjs             # popula versículos/perícopes/refs/TR (lotes de 500)
│   ├── importar-biblia.mjs      # JSON completo (chapters/verses) → public/data/livros
│   ├── baixar-ccb-1948.mjs      # ARC 1948 (edição da CCB) do leitor oficial → public/data/livros
│   ├── seed-completo.mjs        # sobe os 66 livros para o Supabase em lotes de 500
│   ├── generate-icons.mjs       # PNGs do PWA (sem dependências)
│   ├── check-sintaxe.mjs        # `node --check` em todo o código
│   ├── testar-navegacao.mjs     # testes do histórico/“voltar” (roda em Node puro)
│   ├── render-deploy.mjs        # cria/atualiza serviço no Render via API
│   └── sincronizar.sh           # ponte /sdcard ⇄ ~/projeto-biblia (Termux)
└── src/
    ├── main.js                  # estado, rotas, atalhos, bootstrap, PWA
    ├── components/              # Home, Reader, BottomSheet, Settings, HealthChecker
    ├── services/                # bibliaService, localDb, supabaseClient, aiService
    ├── styles/                  # main.css (M3 Dark), reader.css (leitura/Kindle)
    └── utils/                   # downloader, swipe, device, dom, clipboard, registerSw,
                                 # historico.js (histórico real) e install.js (instalar PWA)
```

### Scripts npm

| Comando | O que faz |
|---|---|
| `npm run dev` | servidor de desenvolvimento (SW ativo em `devOptions`) |
| `npm run build` | build de produção em `dist/` (assets + precache do SW) |
| `npm run preview` | serve o `dist/` localmente para conferir o PWA |
| `npm run check` | valida a sintaxe de todos os `.js/.mjs` do projeto |
| `npm run verificar:dados` | **auditoria** dos 66 JSONs (capítulos, numeração, HTML, selos, perícopes) |
| `npm run test:navegacao` | testa o histórico/“voltar”, a gaveta, a guarda de saída e a invariante da trilha (148 verificações, sem DOM) |
| `npm run test:importador` | testa o parser da ARC 1948 (17 verificações, sem internet) |
| `npm run icons` | gera os PNGs do manifesto (192/512/maskable/180/64) |
| `npm run data:import` | converte uma Bíblia completa em JSON (`chapters`/`verses`) para `public/data/livros/*.json` |
| `npm run data:baixar:ccb1948` | **raspa a ARC 1948** do leitor oficial da CCB (`--pagina=`, `--lacunas`, `--limite=`) |
| `npm run db:seed:completo` | envia os 66 livros (31.105 versículos) ao Supabase em lotes de 500 |
| `npm run db:apply` | aplica `schema.sql` no Supabase (PAT `sbp_` ou `DATABASE_URL`) |
| `npm run db:migrar` | aplica as migrations de `data/migrations/` (renomeações, etc.) |
| `npm run db:seed` | popula livros/versículos/perícopes/referências/TR |
| `npm run deploy:render` | cria/atualiza o Static Site no Render e dispara o deploy |
| `bash scripts/sincronizar.sh build` | espelha o projeto no home, instala deps, compila e devolve o `dist` |

---

## 4. Modelagem de dados (Supabase)

`schema.sql` é **idempotente** (`create ... if not exists`, `create or replace`), então pode ser reaplicado sem risco.

### 4.1 Tabelas

| Tabela | Papel | Destaques |
|---|---|---|
| `livros` | metadados dos 66 livros | `slug`, `abrev`, `testamento` (`VT`/`NT`), `capitulos`, `ordem` (PK `id` 1..66) |
| `versiculos` | texto ARC | `livro_id → livros(id) on delete cascade`, **`titulo_subtitulo`** (perícope ARC), `paragrafo`, `unique (livro_id, capitulo, numero)` |
| `favoritos` | favoritos do leitor | `user_id UUID` (anônimo do aparelho), `versiculo_id → versiculos(id)`, `nota`, `cor`, `tags[]`, `unique (user_id, versiculo_id)` |
| `palavras` | “Palavra” — linha do tempo | versículo salvo **com a data** (`dia`), `texto` + `referencia` gravados junto, `unique (user_id, versiculo_id, dia)` = uma por versículo **por dia** |
| `referencias` | referências cruzadas | `versiculo_id`, `tipo` (`cruzada/profecia/paralelo/nota/harmonia`), `rotulo` (ex. `Rm 5:8`), `destino_versiculo_id`, `peso` |
| `textus_receptus` | texto grego | `grego`, `transliteracao`, `traducao_literal`, `strong_codes text[]`, `variante`, `fonte`; `unique (livro_id, capitulo, numero)` |
| `progresso_leitura` | barra de progresso da Home | PK composta `(user_id, livro_id)`, `capitulo`, `versiculo`, `porcentagem` |

Índices relevantes:

```sql
idx_versiculos_livro_capitulo        (livro_id, capitulo, numero)      -- leitura por capítulo
idx_versiculos_texto_trgm            gin (texto gin_trgm_ops)          -- similaridade textual
idx_favoritos_user                   (user_id, criado_em desc)
idx_palavras_user                    (user_id, criado_em desc)
idx_textus_livro_capitulo            (livro_id, capitulo)
```

> 📊 **Como a porcentagem de leitura sobe:** `porcentagem = (capítulos concluídos) ÷ (total de capítulos)`.
> Um capítulo só conta **quando o leitor chega ao fim do texto** (rola até o final) — abrir não conta —
> e revisitar um capítulo já concluído não soma de novo (lista local `capitulos_concluidos`). Ex.: concluiu
> 12 dos 50 capítulos de Gênesis ⇒ **24%**; **100%** somente com todos concluídos. `capitulos_lidos` guarda a
> contagem (mesma coluna do schema) e `capitulo` a posição atual (“Continuar leitura”). Ao concluir, o app
> avisa (“Capítulo X concluído”). Registros de versões antigas **preservam a contagem e a porcentagem**; abrir
> um capítulo não recalcula nem zera o progresso a partir de uma lista incompleta. Se a lista antiga não existir,
> o número continua valendo e o sync só a substitui pela lista completa de outro aparelho.
> Gravado primeiro no IndexedDB (offline) e sincronizado quando há rede — `src/services/bibliaService.js`.

### 4.2 Identidade anônima + código de recuperação

```
1ª execução → src/utils/device.js:getUserId()
   ├── lê localStorage['biblia.user_id']
   ├── se não existir/inválido → crypto.randomUUID() (fallback getRandomValues)
   └── grava e passa a usar como `user_id` em favoritos, palavras e progresso_leitura

Aparelho aprovado → rpc_codigo_criar() (uma vez por perfil)
   ├── gera 10 caracteres (ex.: K7M4P-9QXR2) e guarda só o hash SHA-256 em `codigos_acesso`
   ├── devolve o código uma única vez → localStorage['biblia.codigo_acesso']
   └── a partir daí, todo boot/volta ao app chama rpc_codigo_usar() para renovar o perfil

“Já tenho um código” na portaria → rpc_codigo_usar()
   ├── acha o perfil pelo hash, marca ESTE aparelho como `permitido` na portaria
   ├── troca o `user_id` local para o do código
   └── o app baixa favoritos, Palavras e progresso daquele perfil
```

* O UUID nunca é enviado para terceiros; viaja apenas para o **seu** projeto Supabase.
* `progresso_leitura` usa esse UUID como parte da chave primária → o progresso acompanha o perfil.
* **O código é a credencial de recuperação.** Cada **perfil** tem **um único código, imutável**.
  Um segundo `rpc_codigo_criar` para o mesmo `user_id` devolve `codigo_existente`; o app orienta a
  usar o código que foi guardado. (O banco ainda aceita o mesmo `user_id` em outras tabelas, mas a
  constraint `codigos_acesso_um_por_perfil` garante um código por perfil.)
* **Expiração e limpeza:** o código **não vence sozinho**. O prazo é do **perfil**: **3 meses**
  (calendário) sem **nenhum** acesso. Qualquer boot/volta ao app com o código renova
  `perfis.ultimo_acesso` e cancela o aviso pendente. Aos **75 dias**, quem ativou o aviso recebe
  um Web Push; aos **3 meses**, a limpeza diária apaga **código, progresso, favoritos, Palavras e
  inscrições** daquele perfil. Se o perfil tem inscrição, a exclusão espera um envio bem-sucedido
  (com 1 dia de folga); sem inscrição, não há como avisar. Quem abrir o app antes dos 3 meses
  mantém tudo.
* **Aviso opcional:** no modal do código, **“🔔 Avisar antes de apagar”** pede permissão de
  notificação e liga a inscrição de Web Push ao perfil. Sem essa permissão não há como garantir o
  aviso (não coletamos e-mail/telefone); a limpeza continua valendo. O envio é feito pelo GitHub
  Actions diário (`.github/workflows/limpeza-perfis.yml` + `scripts/limpeza-perfis.mjs`) e a
  inscrição fica em `avisos_inscricoes` (tabela fechada; só RPCs com o código válido).
  **Limite do Web Push:** a inscrição e o envio estão implementados; a entrega real depende do
  navegador/aparelho e do serviço de push. No iPhone, só funciona com o app instalado na tela
  inicial; sem permissão, não há aviso.
* **Limite honesto:** se os dados do navegador forem apagados e você não tiver guardado o código em
  lugar nenhum, o perfil antigo não é recuperável (o servidor guarda só o hash, não o código).
* Ao entrar com um código de **outro** perfil, o app limpa favoritos/Palavras/progresso locais e
  desliga o aviso do perfil anterior antes de baixar os dados do código — nada de misturar dois perfis.
* Limpar os dados do site sem código gera **nova identidade**; os dados antigos ficam órfãos no
  servidor e são removidos pela limpeza de 3 meses.

### 4.3 RPCs (`src/services/bibliaService.js` consome via `supabase.rpc(...)`)

| Função | Assinatura | Uso na UI |
|---|---|---|
| `rpc_progresso_livro(p_user uuid)` | retorna livro + `porcentagem` | alimentar cards da Home (alternativa server-side) |
| `rpc_similaridade(p_texto, p_limite, p_excluir, p_fonte)` | `pg_trgm` ordenado por `similarity` | ação **Similaridade** da gaveta |
| `rpc_textus(p_livro, p_capitulo, p_numero)` | linha do Textus Receptus | bloco **Textus Receptus** da gaveta |

> Fallback local: se não houver rede, `buscarSimilares()` usa similaridade de **Jaccard por tokens** sobre os versículos já baixados, e `buscarTextus()` lê do store `textus` do IndexedDB.

**Código de acesso (credencial de perfil):**

| Função | Assinatura | Uso na UI |
|---|---|---|
| `rpc_codigo_criar(p_device, p_user_id, p_modelo)` | só para aparelho `permitido`; devolve o código **uma vez** e recusa um segundo código para o mesmo perfil (`codigo_existente`) | gera o código do perfil no boot e no botão do cabeçalho |
| `rpc_codigo_usar(p_codigo, p_device, p_modelo, p_user_agent, p_local)` | valida o hash, renova `perfis.ultimo_acesso`, libera o aparelho e devolve o `user_id` | “Já tenho um código” na portaria; revalidação no boot |
| `rpc_aviso_config()` | devolve a chave pública VAPID e se o push está ligado | modal do código (carregar o botão de aviso) |
| `rpc_aviso_estado(p_codigo, p_device)` | diz se este aparelho está inscrito e quantos dias faltam | modal do código |
| `rpc_aviso_inscrever(p_codigo, p_device, endpoint, p256dh, auth, modelo, plataforma)` | liga o Web Push ao perfil do código | botão **🔔 Avisar antes de apagar** |
| `rpc_aviso_remover(p_codigo, p_device)` | desliga a inscrição deste aparelho | botão **🔕 Desativar aviso** |
| `rpc_limpeza_avisar()` | lista perfis com **75+ dias** sem aviso e com inscrição (só `service_role`) | GitHub Actions diário |
| `rpc_limpeza_marcar_aviso(p_user_id)` | grava `perfis.aviso_em` depois de um envio bem-sucedido | GitHub Actions diário |
| `rpc_limpeza_executar()` | apaga os perfis com 3 meses sem acesso e devolve as contagens | GitHub Actions diário |

As RPCs do app são `SECURITY DEFINER`; `codigos_acesso`, `perfis` e `avisos_inscricoes` não têm policy
nem `GRANT` para `anon`. As três RPCs de limpeza são exclusivas de `service_role` (a chave secreta
fica só nos secrets do GitHub, nunca no bundle).

### 4.4 RLS (Row Level Security)

| Tabela | Leitura (`anon`) | Escrita (`anon`) |
|---|---|---|
| `livros`, `versiculos`, `referencias`, `textus_receptus` | ✅ `using (true)` | ❌ (apenas `service_role` — seed/admin) |
| `favoritos`, `progresso_leitura`, `palavras` | ✅ | ✅ com `user_id is not null` (política `all`) |
| `codigos_acesso` | ❌ (sem policies: só as RPCs `SECURITY DEFINER`) | ❌ |
| `perfis`, `avisos_inscricoes` | ❌ (sem policies: só RPCs; limpeza só com `service_role`) | ❌ |

⚠️ **Tradeoff documentado:** sem autenticação real, o isolamento é por um UUID v4 não sequencial.
Migração recomendada (README §8) é ativar Supabase Auth e trocar as policies por `user_id = auth.uid()`.

### 4.5 Estado aplicado no Supabase (verificado em 28/09/2026 · reconferido em 24/10/2026)

| Item | Valor |
|---|---|
| Projeto | `svuviaayzrkaoykzdnly` → `https://svuviaayzrkaoykzdnly.supabase.co` |
| Conexão usada para DDL | **pooler IPv4** `aws-0-us-west-2.pooler.supabase.com:6543` (usuário `postgres.<ref>`, TLS) — o host direto `db.<ref>.supabase.co` é **IPv6-only** e não tem rota em Termux/proot sem IPv6 |
| `schema.sql` | ✅ aplicado via `DATABASE_URL=... npm run db:apply` (idempotente; reaplicado após ajuste dos RPCs) |
| Objetos criados | **15 tabelas** (`palavras` entrou em 18/10/2026 · `codigos_acesso` em 24/10/2026 · `perfis` e `avisos_inscricoes` em 24/10/2026) · policies RLS · índices · 1 trigger · RPCs de leitura/portaria/push/IA + `rpc_codigo_criar`/`rpc_codigo_usar` + aviso/limpeza (`rpc_aviso_*`, `rpc_limpeza_*`) |
| Conteúdo | `livros` **66** · `versiculos` **31.105** (ARC 1948, Bíblia inteira) · perícopes **1.935** · `referencias` **344.739** (referências cruzadas do TSK) · `textus_receptus` **7.958** (todo o Novo Testamento: grego + transliteração + Strong + leitura em português) |

**Testes executados contra o banco real**

| Teste | Resultado |
|---|---|
| RLS como `anon` (psql `set role anon`) | `livros` 66 e `versiculos` 192 visíveis; insert/delete em `favoritos` permitido com `user_id` |
| `rpc_textus(43,3,16)` via **REST** | ✅ retorna o grego do TR: `Οὕτως γὰρ ἠγάπησεν ὁ θεὸς τὸν κόσμον…` |
| `rpc_similaridade(…, 'arc')` | ✅ `João 3:16` (51%) e `João 3:17` (36%) |
| `rpc_similaridade(…, 'textus')` | ✅ retorna o grego (`João 3:17`, 35%) |
| `GET /rest/v1/livros` | ✅ 66 livros ordenados (Gn 50 cap., Êx 40…) |
| `GET /rest/v1/versiculos?livro_id=eq.43&capitulo=eq.3` | ✅ `Jo 3:1` com `titulo_subtitulo = "Jesus e Nicodemos"` |
| Upsert em `favoritos` (`Prefer: resolution=merge-duplicates`) | ✅ idempotente por `(user_id, versiculo_id)` |
| **Código de acesso (24/10/2026)** | ✅ criar em aparelho aprovado · usar em outro aparelho/aba anônima (libera a portaria e recupera favoritos/Palavras/progresso) · aparelho **bloqueado** recusa · segundo código para o mesmo perfil retorna `codigo_existente` · perfil com **100 dias** sem acesso retorna `expirado` e a criação limpa os dados antigos e gera outro código · aparelho pendente **não** cria código (`sem_acesso`) |
| **Aviso e limpeza (24/10/2026)** | ✅ perfil com **76 dias** entra em `rpc_limpeza_avisar` · inscrição via código (`rpc_aviso_inscrever`) · `rpc_limpeza_marcar_aviso` grava `aviso_em` · uso do código antes dos 3 meses renova e cancela o aviso · `rpc_limpeza_executar` com **100 dias + aviso de 2 dias** apaga perfil, código, favoritos, Palavras, progresso e inscrição · perfil com inscrição **sem aviso** é preservado · aviso atrasado alcança perfil com mais de 3 meses · perfil **sem inscrição** é apagado aos 3 meses · desligar o aviso não renova o perfil |
| **RLS de `codigos_acesso` / `perfis` / `avisos_inscricoes`** | ✅ `set role anon; select …` → `permission denied` (só as RPCs `SECURITY DEFINER` acessam; limpeza só com `service_role`) |
| **Chave publicável** (`sb_publishable_…`) via REST | ✅ `GET /livros` 200 · `POST /rpc/rpc_textus` 200 · `POST /rpc/rpc_similaridade` 200 (`Jo 3:16` 51%) · `POST /favoritos` 201 |
| **Segurança:** `POST /livros` e `PATCH /versiculos` com a chave publicável | ✅ bloqueados pelo RLS (`42501` / 0 linhas afetadas — o texto permaneceu intacto) |

**Ajuste técnico necessário:** os RPCs que recebem posição passaram de `smallint` para **`integer`** —
o PostgREST envia números JSON como `int4`, e `rpc_textus(int2,int2,int2)` não casava com a chamada
(erro `PGRST202 / function does not exist`). O `schema.sql` já faz `drop function if exists … (smallint…)`
antes de recriar, evitando *overloads* ambíguos.

> 🔑 **Chave pública do frontend:** o app precisa da **chave publicável** do projeto
> (`sb_publishable_...` ou o *legacy* anon JWT) para falar com o Supabase.
> Há **dois caminhos** para configurá-la e ambos já estão implementados:
>
> 1. **Pelo próprio app (sem novo deploy)** — Ajustes → **Conexão Supabase**:
>    cole `Project URL` + chave publicável, toque em *Salvar e testar*. O app valida,
>    grava no LocalStorage do aparelho (a chave publicável é pública por definição) e
>    recarrega catálogo/favoritos. Chave secreta é **recusada automaticamente**.
> 2. **No build** — defina `VITE_SUPABASE_ANON_KEY` nas variáveis do Render (Settings → Environment)
>    para que todo mundo já abra conectado.
>
> A chave `sb_secret_...` **nunca** deve ir para o navegador: ela ignora o RLS (acesso total).
> Sem uma chave publicável o app roda em modo *bundle estático* (catálogo + amostra ARC) — nada quebra.
>
> ✅ **Status: conectado.** A chave publicável está em `VITE_SUPABASE_ANON_KEY` no Render
> (e no `.env` local, ambos fora do Git), então o PWA publicado já abre falando com o backend.
> O painel dos Ajustes continua disponível para trocar de projeto **sem novo deploy**.

### 4.6 Versão do texto bíblico — **ARC 1948** (a edição usada pela CCB)

| Item | Valor |
|---|---|
| Tradução | **João Ferreira de Almeida — Revista e Corrigida, edição de 1948** |
| Origem | leitor oficial da CCB — `bibliaccb.com.br/livro/<livro>/<capítulo>` |
| Importação | `npm run data:baixar:ccb1948` (raspa capítulo a capítulo, 350 ms entre requisições, retomável) |
| Versículos | **31.102** (contagem canônica da ARC) |
| Perícopes | cabeçalhos centralizados do leitor → `titulo_subtitulo` |
| Higienização | remove HTML, entidades e selos de similaridade `(57%)`; 1ª palavra em CAIXA ALTA (marca de parágrafo) → Capitalizada, **preservando o nome divino** (SENHOR/DEUS…) |
| Tipografia | as **MAIÚSCULAS internas** (“E **ACONTECEU**”, “E **SUCEDEU**”, “veio a **PALAVRA** do **SENHOR**”) reproduzem os **versaletes** da edição impressa e são mantidas por fidelidade |
| Invalidação | trocar de edição exige limpar o que já foi baixado no aparelho: o IndexedDB é migrado para **v2** (limpa `livros`, `versiculos`, `capitulos`, `textus`, `referencias`) e o app limpa os **caches do Service Worker**, avisando “Texto atualizado para a edição 1948” |

**Como distinguir a 1948 da 2009 (provado nos dados importados):**

| Versículo | ARC **1948** (esta) | ARC 2009 |
|---|---|---|
| Gn 1:1 | “No princípio criou Deus os céus e a terra.” (**sem vírgula**) | “No princípio**,** criou Deus…” |
| Jo 3:1 | “…um homem**,** chamado Nicodemos…” | “…um homem chamado Nicodemos…” |
| Sl 23:1 | “O SENHOR é o meu pastor**:** nada me faltará.” | “…meu pastor**;** nada me faltará.” |
| Mt 6:13 | “…livra-nos do mal; porque teu é o reino, e o poder, e a glória, para sempre. Amém.” | idem (doxologia TR mantida) |
| 1Jo 5:7 | “…o Pai, a Palavra, e o Espírito Santo; e estes três são um.” | idem (cláusula TR mantida) |

> ⚠️ **Licenciamento:** o texto da ARC é © Sociedade Bíblica do Brasil. Este projeto guarda a
> cópia **para uso pessoal de leitura**; mantenha o repositório privado e/ou o app restrito
> (ou obtenha licença da SBB antes de distribuir publicamente). Para trocar de edição sem
> mexer no código: `npm run data:import -- --entrada=/caminho/outra-versao.json`.

> 🗑️ **Descartado:** a **ARC 2009** (que eu havia importado de um app *terceiro*: SQLite
> `biblia_arc.db`, script `importar-ccb.mjs`) **não é a edição da CCB** — foi testada, reprovada
> na comparação acima e **removida do projeto e do disco**. Não procure por ela: o texto oficial
> vem do leitor da CCB (`data:baixar:ccb1948`) e a única referência que ficou é o gabarito
> `data/gabarito-versoes.json`, gerado dos próprios dados auditados.

---

## 5. Como cada etapa foi implementada

### ETAPA 1 — Estrutura e documentação

* `npm init` + **Vite 8.3.1** + **vite-plugin-pwa 1.3.0**; build em `dist/` (`build.outDir`).
* Pastas: `src/{components,services,styles,utils}`, `public/`, `scripts/`, `data/`.
* Scripts npm versionados para dev, build, dados, schema, seed, ícones, deploy.

### ETAPA 2 — Dados e conexão

* `schema.sql` com integridade referencial (`on delete cascade`, `unique`, `check`) e RPCs.
* `src/services/supabaseClient.js` lê **apenas** `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` (públicas, prefixo `VITE_`).
  * Inclui guarda que **avisa no console** se alguém colar uma `sb_secret_...` no lugar da chave pública.
* UUID anônimo conforme §4.2.

### ETAPA 3 — Motor offline-first

* `public/manifest.json` Material 3 (`display: standalone`, `theme_color #121318`, ícones `any` + `maskable`, *shortcuts* para Continuar/Favoritos/Download).
* `public/service-worker.js` **Cache-First** para assets estáticos (`.js/.css/.woff2/.svg/.png/.json`) com `stale-while-revalidate` em background, **Network-First** para navegação (fallback `offline.html`), **network-only** para APIs externas (Supabase/LLM) e *trim* de cache (500 entradas).
  * O precache real é injetado no build (`self.__WB_MANIFEST`) pelo `vite-plugin-pwa` em modo `injectManifest`.
  * Guarda de integridade no `vite.config.js` (`biblia:sw-integrity`) evita que a cópia crua de `public/` sobrescreva o SW final em `dist/`.
* `src/services/localDb.js` — IndexedDB `biblia-arc` v1 com stores `livros`, `versiculos`, `favoritos`, `referencias`, `textus`, `progresso`, `capitulos`, `meta`; índices compostos `['livro_id','capitulo','numero']` e API `putEmLotes()`.
* `src/utils/downloader.js` — **Regra de Ouro**: um livro por vez, gravação em lotes de 400 registros/transação, `await cederControle()` (usa `requestIdleCallback`) entre lotes, barra de progresso com % / livros prontos / versículos / **ETA** e log por livro. Cancelável (`AbortController`) e **retomável** (`livro_pronto_<id>` em `meta`).

### ETAPA 4 — Failover e rotação de IA

* `src/services/aiService.js` guarda as chaves em `localStorage['biblia.ai.keys']` (nunca no código):
  `{ id, provedor, nome, baseUrl, modelo, apiKey, papel: 'prioritaria'|'backup', status, ultimoErro, ultimaLatenciaMs, cooldownAte }`.
* Provedores pré-configurados: DeepSeek, OpenAI, Groq, OpenRouter, Mistral, Gemini e Ollama local.
* `enviarRequisicaoEstudo({ pergunta, contexto, historico, onTentativa })`:
  1. monta o *prompt* de sistema (assistente evangélico, textual, 5 tópicos, sem inventar citações);
  2. percorre `chavesEmOrdem()` (prioritária → reservas → em *cooldown*);
  3. em **401/402/403/404/408/422/429/5xx/timeout/rede**: grava no log, marca `status='erro'`, aplica *cooldown* de 60 s em 429/529 e **já tenta a próxima chave**;
  4. na primeira resposta válida: marca `status='ativa'`, mede a latência e devolve `{ resposta, chave, tentativas, ms, origem }`;
  5. se **todas** falharem → `estudoOffline()` gera um roteiro heurístico no aparelho (degradação elegante, sem erro para o usuário).
* **Health Checker** (`src/components/HealthChecker.js` + `verificarSaude*`): `GET {baseUrl}/models` leve, com timeout de 8 s, atualizando o semáforo:
  * 🟢 **Verde / Ativa** — última requisição funcionou (mostra latência);
  * 🟡 **Amarelo / Reserva** — pronta para assumir no failover;
  * 🔴 **Vermelho / Erro** — mostra o motivo e o **log** (colapsável, últimas 30 entradas).
  Botões: *Testar*, *Priorizar*, *Remover*, *Testar todas*, *Testar pergunta real* (exercita o failover ponta a ponta) e *Limpar log*.

### ETAPA 5 — Interface de leitura e gestos

* `src/components/Reader.js` + `src/styles/reader.css` com **Material 3 Dark** nativo (tokens `--md-*`).
* **Home** (`Home.js`): cards dos 66 livros com nome, capítulos, selo `offline`, **barra de progresso** de leitura, “Continuar leitura”, busca textual local e filtro por testamento em **Todos · Antigo · Novo**.
* **Modo Kindle**: `data-kindle="true"` no `<html>` ⇒ `--reading-bg:#F5F1E6`, `Georgia/Baskerville`, `line-height:1.5` (persistido em prefs) — inclui ajuste do App Bar, chips e botões para manter contraste.
* **Swipe** (`src/utils/swipe.js`): `touchstart/touchmove/touchend` com
  `distanciaMinima: 50px`, `distanciaMaximaVertical: 90px`, **`anguloMaximoGraus: 35°`** (calculado por `atan2(|dy|,|dx|)`), `tempoMaximoMs: 900`
  e `margemBordaPx: 26` (toques nas bordas pertencem ao gesto do sistema — voltar/avançar).
  Gesto vertical (ou diagonal > 35° ou lento) é **ignorado** e a página rola normalmente; o movimento válido aplica `transform: translateX()` proporcional (`followUp`) e dispara a troca de capítulo com animação.
  O `.leitor` usa **`touch-action: pan-y`** para o navegador não “roubar” o gesto horizontal.
* **Barra lateral de fonte**: `+` / `-` flutuantes aplicando `--reading-font-size` (14–30 px) em tempo real e salvando a preferência.

### ETAPA 6 — Integração geral, gaveta e deploy

* `src/components/BottomSheet.js` (gaveta inferior arrastável pelo cabeçalho ou corpo, backdrop, `Esc`): **Favoritar** (UUID local + sync), **Estudar** (aiService com failover e rastro das tentativas), **Similaridade** (Textus Receptus + `pg_trgm`/Jaccard), **Referências** (cruzadas), **Copiar** (Clipboard API + fallback `execCommand`).
* `src/main.js` integra tudo: estado único, rotas por hash (`#/`, `#/livro/<id>/<cap>`, `#/favoritos`, `#/ajustes`, `#/download`, `#/continuar`), atalhos de teclado (← →), chip de conexão, barra de “nova versão” do SW, sincronização de favoritos em `online`/`visibilitychange` e o bootstrap com splash.
* `render.yaml` + `scripts/render-deploy.mjs` para o deploy automatizado (build `npm install && npm run build`, publish `dist`).

---

## 6. Como executar

### 6.1 Requisitos

* **Node.js ≥ 20.19** (o Vite 8 exige essa faixa) e npm 10+.
* Navegador com suporte a IndexedDB + Service Worker (Chrome/Edge/Firefox/Safari modernos).
* Opcional: projeto Supabase (para conteúdo remoto e favoritos sincronizados).

### 6.2 Ambiente de desenvolvimento

```bash
npm install
cp .env.example .env        # preencha VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
npm run dev                 # http://localhost:5173
npm run build               # gera dist/
npm run preview             # serve dist/ e valida o PWA
npm run check               # valida a sintaxe de todos os JS/MJS
```

Testar o modo offline: abra `dist/` com `npm run preview`, navegue por um capítulo,
depois ative **Offline** no DevTools (Network) e recarregue — a leitura continua do IndexedDB.

### 6.3 Termux / Android (importante)

A pasta interna (`/sdcard/Download/...`) é um sistema de arquivos **FUSE** que **não permite symlinks**;
o `npm install` falha ali ao criar `node_modules/.bin`. Por isso o projeto usa dois lugares:

```
/sdcard/Download/Projeto Biblia/   ← TODOS os arquivos-fonte (canônico, versionado)
~/projeto-biblia/                  ← workspace de build (node_modules + dist)
```

```bash
cd "/sdcard/Download/Projeto Biblia"
bash scripts/sincronizar.sh build      # espelha → instala → compila → devolve dist/
bash scripts/sincronizar.sh status     # compara os dois lados
bash scripts/sincronizar.sh para-sdcard  # devolve código/dist após editar no home
```

> 🔒 **`public/data/` nunca volta do mirror**: esse diretório é a *fonte* dos dados
> (downloads de capítulos, importações) e o build apenas o copia para `dist/`. Assim,
> rodar `build` no meio de um download não sobrescreve os livros já baixados.

> Se você clonar o repositório **direto no home** do Termux (`~/…`), ignore o passo acima: tudo funciona normalmente.

### 6.4 Popular os dados

```bash
# 1) Schema (DDL + RLS + RPCs)
npm run db:apply -- --dry-run            # confere sem enviar
SUPABASE_ACCESS_TOKEN=sbp_xxx SUPABASE_PROJECT_REF=abcdefghijklmnop npm run db:apply
#   ou
DATABASE_URL="postgresql://postgres.<ref>:SENHA@aws-0-<região>.pooler.supabase.com:6543/postgres" npm run db:apply

# 2) Conteúdo (amostra ARC: Gn 1-3, Jo 1/3/21 + refs + Textus Receptus)
SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SECRET_KEY=sb_secret_xxx npm run db:seed
#   (aceita --dry-run)

# 3) Bíblia completa — dois caminhos:
#    a) ler do leitor oficial da CCB (ARC 1948) e gravar em public/data/livros/
npm run data:baixar:ccb1948 -- --lacunas
#    b) converter outro JSON (chapters/verses) para o formato do app
npm run data:import -- --entrada=/caminho/biblia.json
# 4) enviar para o Supabase (upsert em lotes)
npm run db:seed:completo
```

> ⚠️ **Sobre as credenciais do arquivo `Tokens-biblia.md`:**
> o token `sb_secret_...` é uma **Project Secret Key**: serve para a API REST/RPC do projeto
> (`https://<ref>.supabase.co`), **mas não aplica DDL** (o Management API exige um PAT `sbp_...`).
> Sem o `project-ref` (ou um PAT/conexão direta), o `schema.sql` não pode ser aplicado por via remota —
> o `scripts/apply-schema.mjs` explica exatamente o que falta e lista as alternativas.
> Cole o `schema.sql` no **SQL Editor** do painel Supabase se preferir aplicar manualmente.

---

## 7. Deploy

### 7.1 Supabase (backend)

1. Crie o projeto em <https://supabase.com/dashboard> e copie **Project URL** + **anon public key**.
2. Aplique o schema: `npm run db:apply` (PAT/conexão direta) **ou** cole o `schema.sql` no SQL Editor.
3. Popule o conteúdo: `npm run data:baixar:ccb1948` (ARC 1948 do leitor da CCB) → `npm run db:seed:completo`. Alternativa: `npm run data:import -- --entrada=…`.
4. Confira em *Table Editor*: `livros` (66), `versiculos`, `referencias`, `textus_receptus`.

### 7.2 GitHub (código)

```bash
cd "/sdcard/Download/Projeto Biblia"
git init -b main                  # já inicializado neste projeto
git add -A && git commit -m "feat: PWA Bíblia ARC offline-first (Vite + IndexedDB + Supabase + Render)"
git remote add origin https://github.com/<usuario>/<repo>.git   # se ainda não houver
git push -u origin main
```

> `.gitignore` já bloqueia `.env`, `.env.local`, `node_modules/`, `dist/` e `Tokens-biblia.md`.
> **Nunca** coloque tokens em HTML/JS: o bundle do Vite é público.

### 7.3 Render (hospedagem) — deploy automático

**Opção A (Blueprint, recomendada):** *New → Blueprint* apontando para o repositório;
o `render.yaml` descreve o serviço, build, publish, headers e o rewrite da SPA.

**Opção B (API, automatizada por script):**

```bash
RENDER_API_KEY=rnd_xxx GITHUB_REPO=usuario/repo npm run deploy:render
# --dry-run mostra o payload sem chamar a API
# --nome=outro-nome  cria/atualiza com outro nome de serviço
```

O script: lista workspaces → cria (ou atualiza) o **Static Site** → dispara o deploy → acompanha o status até `live`.

**Configuração verificada neste projeto:**

| Item | Valor |
|---|---|
| Serviço | `biblia-projeto` (`srv-dat578rncjis73d5hbjg`) |
| Tipo | `static_site` (plano starter, IP allow list liberada) |
| Repositório | `https://github.com/meu-projeto-biblia/biblia-projeto` · branch `main` |
| Build | `npm run build` |
| Publish | `dist` |
| URL | <https://biblia-projeto.onrender.com> |
| Deploy automático | `autoDeploy: yes` (todo push em `main` builda e publica) |

**Variáveis de ambiente no Render** (Settings → Environment):
`NODE_VERSION=20.19.0`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
Sem as chaves do Supabase o app sobe em modo “pacote estático” (offline com a amostra).

**Headers de cache** (também no `render.yaml`): `service-worker.js` com `no-store`,
`index.html` com `no-cache`, `/assets/*` imutável por 1 ano, `/data/*` por 1 dia.
Sem isso, o Service Worker antigo continuaria servindo o app velho.

> ℹ️ **Observação prática:** o serviço `biblia-projeto` foi criado pelo painel (não por Blueprint),
> então o Render aplica o `cache-control` padrão dele (`max-age=0, s-maxage=300`) e ignora os
> *headers* enviados via API. Para usar exatamente os headers do `render.yaml`, abra
> **Render → Blueprint → Sync** apontando para este repositório (ou cole os headers no painel).

### 7.4 Deploy verificado (evidências)

| Verificação | Resultado |
|---|---|
| Deploy final | `dep-dbah37gae00c739p4fdg` — status **`live`** (commit `f6ebf39`, push em `main` — feature **Palavra**) |
| Deploy anterior | `dep-davuh2vf3r2c73ag8keg` — `deactivated` (commit `d8d91c5`, original hebraico no VT) |
| `GET /` | `HTTP 200` · 5.104 bytes · asset `assets/index-B5de9kNe.js` |
| `GET /manifest.json` | `HTTP 200` · 2.068 bytes |
| `GET /service-worker.js` | `HTTP 200` · 6.700 bytes · **17 entradas de precache** |
| `GET /data/livros/geneis` → `genesis.json` | `HTTP 200` · 16.546 bytes (Gn 1-3) |
| `GET /data/livros/joao.json` | `HTTP 200` · 21.656 bytes (Jo 1, 3, 21) |
| `GET /icons/icon-192.png` e `maskable-512` | `HTTP 200` |
| Precache do SW em produção | `assets/index-*.js`, `assets/style-*.css`, `assets/supabase-*.js`, `data/livros.json`, `index.html`, `manifest.json`, `offline.html`, ícones |
| Deploy automático | ✅ confirmado: cada push em `main` cria um novo deploy no Render |

---

## 8. Segurança

| Regra | Como é cumprida |
|---|---|
| Nenhum segredo no frontend | Só entram no bundle variáveis com prefixo `VITE_`; `supabaseClient.js` bloqueia/avisa se detectar `sb_secret_`/`service_role` |
| Segredos fora do Git | `.gitignore` cobre `.env`, `.env.local`, `Tokens-biblia.md`, `.render-secrets`, `*.pem` |
| Tokens de deploy | Usados apenas por scripts Node executados localmente (nunca em `dist/`) |
| Chaves de IA | Ficam **no LocalStorage do aparelho**; nunca são enviadas ao Supabase nem versionadas |
| Banco | RLS habilitado em todas as tabelas; escrita do conteúdo bíblico só com `service_role` |
| Isolamento do leitor | `user_id` = UUID v4 anônimo não sequencial (tradeoff documentado em §4.4) |
| Código de recuperação | Guardado só como **hash SHA-256** no servidor; a tabela não é legível pelo cliente; **um código por perfil**, imutável. Depois de **3 meses sem nenhum acesso**, o perfil inteiro (código, progresso, favoritos e Palavras) é apagado; aos 75 dias quem ativou o aviso recebe Web Push. Quem tem o código entra no perfil — trate como senha |

**Recomendações para produção**

1. Migrar para **Supabase Auth** (login anônimo ou *magic link*) e trocar as policies por `user_id = auth.uid()`.
2. **Não** chamar provedores de LLM direto do cliente em produção: a chave fica visível no DevTools.
   Use o `VITE_AI_PROXY_URL` (previsto no `.env.example`) para um proxy próprio (Supabase Edge Function
   ou serviço no Render) que guarda as chaves no servidor e aplica *rate limit*.
3. Habilitar **HTTPS + CSP** (a PWA já exige HTTPS; o Render fornece TLS automático).
4. Rotacionar imediatamente qualquer token que tenha sido exibido em logs/prints.

---

## 9. Troubleshooting

| Sintoma | Causa provável | Solução |
|---|---|---|
| `npm install` falha com `EPERM: symlink` | pasta em `/sdcard` (FUSE não cria symlinks) | use `bash scripts/sincronizar.sh build` (workspace no home) |
| Build falha com `manualChunks is not a function` | Vite 8 (Rolldown) exige função | já corrigido em `vite.config.js` (`manualChunks: (id) => …`) |
| App antigo continua abrindo após deploy | página “viva” em memória, Service Worker/caches antigos do **navegador** (desinstalar o app **não** limpa) | o app se **autoatualiza** (selo `version.json`); para conferir a versão real use **aba anônima** ou uma URL inédita (`?v=…`); para limpar de vez: cadeado ao lado do endereço → “Cookies e dados do site” → Excluir (ou Configurações → Sites → o site → Limpar e redefinir) |
| **Texto bíblico “antigo” depois de trocar de edição** | capítulos ficaram no IndexedDB/SW da edição anterior | a partir da v2 o app invalida sozinho (limpa IndexedDB + caches e avisa). Para forçar na mão: **Ajustes → Apagar conteúdo local** e depois **Descarregar Aplicativo** |
| “Capítulo indisponível offline” | nem IndexedDB, nem Supabase, nem bundle têm o capítulo | rode o seed, faça o download completo ou abra um capítulo da amostra (Gn 1-3, Jo 1/3/21) |
| Erro `PGRST202` / `function not found` | RPCs não aplicadas | aplique o `schema.sql` (as funções `rpc_*` são criadas no fim do arquivo) |
| Favoritos não sincronizam | Supabase não configurado, sem rede ou RLS bloqueando | confira `VITE_SUPABASE_*` no Render, a policy `favoritos_por_usuario` e o log em Ajustes |
| Semaforo vermelho no Health Checker | 401 (chave inválida), 429 (limite) ou rede | veja o log do próprio painel; 429 entra em *cooldown* de 60 s |
| Chamada de IA bloqueada por CORS | provedor não libera requisições do navegador | use um provedor compatível (DeepSeek/Groq/OpenRouter) ou um proxy (`VITE_AI_PROXY_URL`) |
| `psql: command not found` | cliente ausente no Termux | `pkg install postgresql` ou use o PAT `sbp_` |
| `fatal: dubious ownership` no Git | dono do FUSE é outro usuário | `git config --global --add safe.directory '/sdcard/Download/Projeto Biblia'` |

### Verificações rápidas

```bash
npm run check                      # sintaxe de todos os arquivos
npm run verificar:dados            # integridade dos 66 JSONs (auditoria completa)
npm run test:importador            # parser da ARC 1948 (17 verificações, offline)
npm run test:navegacao             # histórico/“voltar” + gaveta + guarda de saída + invariante (148 verificações, offline)
npm run db:apply -- --dry-run      # lista tabelas/funções/policies e mostra as credenciais presentes
npm run db:seed -- --dry-run       # valida e conta a amostra sem enviar nada
npm run deploy:render -- --dry-run # mostra o payload do Render sem chamar a API
```

---

## 10. Roadmap sugerido

* ~~**Dados**: importar a ARC completa e gerar as perícopes de todos os capítulos.~~
  ✅ **Concluído**: ARC **1948** (edição da CCB) — 31.105 versículos e 1.935 perícopes (`data:baixar:ccb1948`).
* **Auth real**: Supabase Auth anônimo → policies `auth.uid()`; migração do `user_id` local.
* **Estudo**: histórico de conversas no IndexedDB, exportação em Markdown/PDF e notas por versículo.
* **Busca**: índice invertido (`texto_norm`) em Web Worker para busca instantânea nos 31 mil versículos.
* **Sync inteligente**: *background sync* + resolução de conflitos em favoritos/progresso.
* **Textus Receptus completo**: importar o TR (Scrivener 1894) com *Strong* e paralelos de variantes.
* **Perícopes faltantes**: a ARC impressa traz alguns cabeçalhos que o leitor online não expõe — dá para complementar via `titulo_subtitulo` (edição manual assistida).
* **Acessibilidade**: leitura por voz (Web Speech API) e ajuste de contraste dinâmico.

---

## 11. Créditos e licença

* **Código** deste PWA: MIT (uso livre, inclusive comercial).
* **Texto bíblico ARC**: Almeida Revista e Corrigida — verifique a licença da edição antes de redistribuir
  comercialmente; para produção, use uma fonte autorizada (Sociedade Bíblica) ou uma tradução de domínio público.
* **Textus Receptus**: Scrivener 1894 (domínio público).
* **Decisão de licenciamento (29/09/2026) — registrada:** este projeto fica em **uso pessoal/privado** com a
  **ARC 1948**; **não publicar aberto ao público** com esse texto (© SBB/CCB). Se um dia for abrir, trocar a
  edição por uma de domínio público/licença livre (**Almeida 1911**, **Bíblia Livre/BLIVRE**) ou obter
  licença — o app já suporta a troca (§12.5, "Trocar de versão/edição").
* Feito para rodar bem em celular modesto, com rede ruim e à luz de velas digitais. 📖

---

## 12. Handoff — como continuar em outra sessão/IA

> **Leia primeiro:** §0 (conformidade com a diretriz) → §4.6 (versão do texto) → §12 (este).
> Tudo que uma sessão nova precisa para não repetir erros já resolvidos.

### 12.1 Onde está cada coisa

| O quê | Onde |
|---|---|
| **Projeto canônico** (todos os arquivos) | `/sdcard/Download/Projeto Biblia/` |
| Workspace de build (`node_modules` + `dist`) | `~/projeto-biblia/` (no proot: `/root/projeto-biblia`) |
| Segredos (fora do repositório) | `/root/.secrets/biblia.env` (chmod 600) · `.env` e `.env.local` no projeto (no `.gitignore`) |
| Gabarito de contagem (do projeto) | `data/gabarito-versoes.json` (9,5 KB · regenerável com `verificar:dados --atualizar-gabarito`) |
| Logs de diagnóstico | `/tmp/baixar1948.log`, `/tmp/pipeline-final.log`, `/tmp/pos-*.log` |
| Repositório privado | `github.com/meu-projeto-biblia/biblia-projeto` (branch `main`) |
| App publicado | <https://biblia-projeto.onrender.com> — Render Static Site `srv-dat578rncjis73d5hbjg` |
| Supabase | projeto `svuviaayzrkaoykzdnly` · DDL via pooler IPv4 `aws-0-us-west-2.pooler.supabase.com:6543` (o host direto `db.<ref>` é IPv6-only) |

### 12.2 Estado atual (verificado)

| Item | Valor |
|---|---|
| Texto | **ARC 1948** (a edição usada pela CCB) — 66 livros · **31.105 versículos** · **1.935 perícopes** |
| Supabase | `livros=66 · versiculos=31105 · pericopes=1935 · referencias=344739 · textus_receptus=7958` |
| Nomenclatura | idêntica à diretriz (`abreviacao`, `total_capitulos`, `versiculo`, `versiculo_origem_id`, `versiculo_destino_id`, `texto_grego`) |
| App | IndexedDB **v3** (store `palavras`) · SW com 20 precaches · Modo Kindle, swipe, seletor de capítulos, gaveta com 6 ações (inclui **✝ Palavra**) · Home em **grade/lista** · **código de acesso por perfil** (ver/inserir no cabeçalho e na portaria; aviso opcional antes da limpeza) · **instalar app → conteúdo offline** (Ajustes) |
| Qualidade | `check` 52 arquivos · `test:navegacao` 148 · `test:importador` 17 · `verificar:dados` íntegro · SQL de código/aviso/limpeza/portaria 1h · workflow de expiração a cada 15 min · Firefox E2E do modal, da portaria, da gaveta (arrasto/voltar passo a passo e sub-telas sem a grade antiga), da barra de fonte (estado embutido persistente e sem pull-to-refresh) e do “Continuar leitura” (posição preservada após sync) · deploy `live` |

### 12.3 Comandos do dia a dia

```bash
cd "/sdcard/Download/Projeto Biblia"

bash scripts/sincronizar.sh build         # compila (espelha → build → devolve dist)
npm run check && npm run verificar:dados  # sintaxe + integridade dos dados
npm run test:importador && npm run test:navegacao

npm run data:baixar:ccb1948 -- --pagina=apoc/3            # espia 1 capítulo do leitor oficial
npm run data:baixar:ccb1948 -- --lacunas   # usa data/gabarito-versoes.json por padrão
npm run db:seed:completo                  # reenvia a Bíblia ao Supabase (upsert idempotente)
npm run deploy:render                     # cria/atualiza o serviço no Render e dispara o deploy
```

### 12.4 Armadilhas já mapeadas (não perca tempo de novo)

| # | Armadilha | Regra |
|---|---|---|
| 1 | `/sdcard` é FUSE e **não cria symlink** → `npm install` falha | instale/compile sempre no home (`sincronizar.sh build`) |
| 2 | Cópia do mirror sobrescrevendo dados | **`sincronizar.sh` preserva `public/data`** (só o `dist/` volta) |
| 3 | Leitor da CCB devolve página “shell” (bloqueio) e o capítulo é perdido em silêncio | use `--lacunas` (detecção + retry com backoff) e sempre rode `npm run verificar:dados` |
| 4 | CDN do Render guarda HTML/dados ~5 min (`s-maxage=300`) | valide com `?cb=$(date +%s)` |
| 5 | Trocar de edição do texto sem invalidar cache → aparelho continua com o texto antigo | **suba `DB_VERSION`** (IndexedDB) — o app limpa os caches do SW e avisa na tela |
| 6 | Alterar nome de parâmetro/coluna de saída de RPC | `CREATE OR REPLACE` **não** aceita: faça `drop function if exists …` antes |
| 7 | Token `sb_secret_` no frontend | nunca — o `supabaseClient` recusa; a secret key é só para scripts |
| 8 | Texto ARC é © SBB | mantenha o repositório **privado** / uso pessoal (ou licencie) |
| 9 | Git no `/sdcard` reclama de *dubious ownership* | `git config --global --add safe.directory '/sdcard/Download/Projeto Biblia'` |
| 10 | `pkill -f 'nome.sh'` mata o próprio shell | use `pgrep -af '[n]ome.sh'` / `kill <pid>` |
| 11 | Procurar a base de terceiros (SQLite `biblia_arc.db` / ARC 2009) ou o script `importar-ccb.mjs` | foram **removidos de propósito** (outra edição, não é a da CCB). O texto oficial vem do leitor da CCB; a contagem de referência é `data/gabarito-versoes.json` |
| 12 | Elemento com `hidden` que continua visível | CSS do autor (`display: flex/grid`, ex.: `.icon-btn`) sobrescreve o `hidden` do navegador | regra global `[hidden] { display: none !important; }` no `main.css` — não remova |
| 13 | PWA “vivo” em memória não pega a build nova | o selo `dist/version.json` + a checagem ao voltar ao primeiro plano recarregam o app sozinhos; **não** precacheie `version.json` (o SW o busca sempre na rede) |
| 14 | Conferir “qual versão está no ar” no aparelho | o navegador pode restaurar a aba da memória sem baixar a build nova | use **aba anônima** ou uma URL inédita (`?v=<n>`); desinstalar o PWA **não** apaga SW/caches do navegador — limpe os dados do site |

### 12.5 Receitas para tarefas comuns

| Quero… | Faça |
|---|---|
| **Conferir um versículo** contra a fonte | `npm run data:baixar:ccb1948 -- --pagina=<slug>/<cap>` |
| **Corrigir um capítulo** | rode o comando acima; se o dado local estiver diferente, apague a chave do capítulo no JSON e rode `--lacunas` |
| **Trocar de versão/edição** | `npm run data:import -- --entrada=…` (ou `data:baixar:ccb1948`) → **subir `DB_VERSION`** → `npm run db:seed:completo` → build/commit |
| **Testar o app localmente** | `npm run dev` (SW ativo) ou `bash scripts/sincronizar.sh build && npm run preview` |
| **Mexer na UI** | `src/components/*` + `src/styles/*`; valide com `npm run check` e um build |
| **Publicar** | commit + `git push` → o Render builda sozinho; confira em *Deploys* (`live`) |
| **Debug de rota/“voltar”/saída** | `npm run test:navegacao` (§13–§14) e os módulos `src/utils/historico.js` · `gavetaEstado.js` · `guardaSaida.js` |
| **Backup dos dados** | copie `public/data/` (é a fonte) e/ou `pg_dump` do Supabase |

### 12.6 Checklist para encerrar a sessão

```bash
cd "/sdcard/Download/Projeto Biblia"
npm run check && npm run verificar:dados            # 1) código e dados íntegros
npm run test:importador && npm run test:navegacao   # 2) testes verdes
bash scripts/sincronizar.sh build                   # 3) build passa
git status --short                                  # 4) nada pendente de commit
git log --oneline -3                                # 5) histórico coerente
```
Depois: `git push` (se houver commits) e confirme o deploy `live` no Render.
Atualize **§0/§4.5/§12** deste README com qualquer mudança de estado — é o contrato de passagem.
