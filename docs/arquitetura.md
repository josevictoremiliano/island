# Arquitetura

## Janelas

| Janela | Rótulo | Como é |
|---|---|---|
| Ilha | `island` | 720×560, sem borda, **transparente**, sempre no topo, fora da barra de tarefas, centralizada no topo do monitor principal |
| Configurações | `settings` | Janela normal, criada sob demanda (bandeja, engrenagem, segunda instância) |

A janela da ilha é bem maior que a pílula visível. Para os cliques passarem pela parte vazia, `hover.rs` confere a posição do mouse a cada 40 ms e liga/desliga `set_ignore_cursor_events`. A interface informa quais retângulos são "a ilha" e "os cartões de aviso" com `set_hit_rects`. Só repousar o mouse sobre **a ilha** a abre; os cartões são só clicáveis.

## Backend (`src-tauri/src`)

| Módulo | Faz |
|---|---|
| `main.rs` | Inicia o app, plugins, janelas, ícone da bandeja e registra os comandos chamados pela interface |
| `core.rs` | O estado central: sessões das IAs, permissões esperando resposta, histórico, uso, avisos (`notice`) e configurações |
| `config.rs` | `Config` salva em `%APPDATA%\dev.ilha.desktop\config.json` (todos os campos têm padrão) |
| `server.rs` | Servidor HTTP em `127.0.0.1:47900`: `/hook` (Claude Code), `/codex`, `/status` (status line). Exige o token |
| `permissions.rs` | Fila de decisões dos hooks: identifica cada pedido, mantém aprovações paralelas e rejeita cliques em pedidos encerrados |
| `codex_reply.rs` | Envia texto via `codex queue` ao UUID verificado da conversa e acompanha o recebimento pelo registro local; recibos ficam na memória |
| `claude.rs` / `codex.rs` | Liga e desliga os ganchos em `~/.claude/settings.json` e `~/.codex/hooks.json` |
| `codex_activity.rs` | Traduz ferramentas, patches, falhas e interrupções do Codex para o estado das sessões |
| `hover.rs` | Clique atravessando a parte vazia da janela |
| `media.rs` | Música (controles de mídia do Windows, WinRT): título, capa, posição, tocar/pausar/pular |
| `lyrics.rs` | Letras do lrclib.net |
| `system.rs` | CPU, RAM, bateria, esconder em tela cheia, aviso de bateria baixa |
| `volume.rs` | Volume principal (Core Audio) para a barra de volume |
| `net.rs` | Wi‑Fi e Bluetooth (WinRT Radios) e a rede atual |
| `clipboard.rs` | Histórico de cópias (só na memória, ignora conteúdo marcado como privado) |
| `shelf.rs` | Bandeja de arquivos (guarda só caminhos) e arrastar para fora (`drag`) |
| `links.rs` | Seus próprios sites e programas |
| `focus.rs` | Guarda do Foco (título da janela em primeiro plano) |
| `calendar.rs` | Agenda iCal (eventos repetidos via `rrule`), descrição e link da reunião, aviso 10 min antes; só abre links http(s) |
| `weather.rs` | Clima pelo Open-Meteo |
| `account_usage.rs` | Opcional: uso do plano Claude pelo login do Claude Code (só se você ligar) |
| `codex_lifecycle.rs` | Ciclo de vida exclusivo do Codex: turnos, deduplicação, filtro de sessões internas e confirmação de término pelos registros locais |
| `codex_usage.rs` | Uso do plano do Codex lido dos arquivos de sessão dele |
| `agent_presence.rs` | Detecta janelas abertas do Codex e do Claude a cada 2 segundos, incluindo minimizadas; processos em segundo plano sem janela não mantêm o uso visível |
| `updater.rs` | Atualização automática pelo GitHub Releases |

Cada módulo que observa algo roda numa **thread própria** (ou tarefa assíncrona) e manda o resultado para a interface com `app.emit("nome", dados)`. Os módulos guardam o último valor numa `static Mutex`, para a interface pedir com `get_*` ao abrir.

## Interface (`src/`)

HTML, CSS e JavaScript puros, sem bundler. A API do Tauri vem de `window.__TAURI__` (`withGlobalTauri`).

- **Comandos** (`invoke('nome', {...})`): a interface pede algo ao Rust (`decide`, `save_config`, `media_control`…).
- **Eventos** (`listen('nome', ...)`): o Rust avisa mudanças (`state`, `media`, `notice`, `update`…).

O evento `state` carrega o `Snapshot` inteiro (sessões, uso, histórico, config). Os outros carregam só o próprio assunto.

### Arquivos da ilha (`src/island/`)

Scripts comuns (não módulos), carregados em ordem pelo `island.html`. Eles dividem os mesmos nomes de topo, então `core.js` vem primeiro e `boot.js` (ouvintes, carga inicial e cliques gerais) por último.

| Arquivo | Parte |
|---|---|
| `logic.js` | Regras sem tela (barra, agenda, notas, abas), testadas com `npm test` |
| `core.js` | Estado, utilitários, `focusSession`, toast, som |
| `../markdown.js` / `../markdown.css` | Respostas formatadas com Marked e sanitização nativa, ou DOMPurify em WebView2 antigo; bibliotecas locais em `src/vendor`, atualizadas por `npm install` |
| `bar.js` | A barra compacta |
| `ai.js` | Aba IA e uso dos planos |
| `reply.js` | Campo de resposta ao Codex, destino explícito, rascunhos por conversa e recibos; o editor permanece no DOM durante atualizações |
| `music.js` | Música e letra |
| `tray.js` | Bandeja de arquivos, área de transferência, rede, seus apps |
| `calendar.js` | Agenda |
| `shell.js` | Guarda do foco, cabeçalho, aparência, abrir/fechar, abas, área clicável |
| `notices.js` | Cartões de aviso e download da atualização |
| `timer.js` / `notes.js` | Timer de foco e notas |
| `boot.js` | Início: ouvintes do Rust e cliques |

## Ver a ilha no navegador

`dev/mock.html` carrega o `src/island.html` de verdade com um Tauri de mentira e a mesma CSP do app. Sirva a raiz do repositório (qualquer servidor estático) e abra `/dev/mock.html?s=calm|ai|meeting|music|busy|notes`.

## Avisos

Tudo que avisa passa por `Core::notice(id, título, texto)`. A escolha por tipo (cartão, Windows ou desligado) fica em `config.notices`. Com a ilha escondida (tela cheia), um cartão vira notificação do Windows. A lista de tipos está em `settings.js` (`NOTICES`) e as cores/ícones em `src/island/notices.js` (`NOTICE`).
