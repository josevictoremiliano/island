# Integração com o Claude Code e o Codex

Nenhuma das duas IAs precisa de plugin: as duas sabem chamar **ganchos** (hooks) em momentos do trabalho. A Ilha só se registra como um desses ganchos.

## Claude Code

Ao ligar em **Configurações → Conexões**, `claude.rs` acrescenta em `~/.claude/settings.json`:

- **Ganchos HTTP** para `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `Stop`, `StopFailure` e `SessionEnd`, todos apontando para `http://127.0.0.1:47900/hook?agent=claude` com o cabeçalho `X-Island-Token`.
- Uma **status line** (`curl.exe … /status`) que manda os limites de 5 h e da semana, só se você ainda não tiver uma status line sua.

Regras:

- Só as entradas que apontam para o servidor da Ilha são tocadas; seus ganchos continuam como estão. Um backup é feito uma vez em `settings.json.ilha-backup`.
- Ao desligar, só os ganchos da Ilha saem.
- Toda resposta é um JSON válido. `{}` quer dizer "não decido nada, siga normalmente". Uma resposta vazia fazia o Claude Code avisar *"A hook gave no usable answer"*.

### Permissões

O `PermissionRequest` é o único gancho que **espera**: o servidor segura a resposta (até ~10 min) enquanto você decide na ilha.

| Botão | Resposta ao Claude Code |
|---|---|
| Permitir | `{"behavior":"allow"}` |
| Sempre permitir | `allow` + `updatedPermissions` com as regras que o próprio Claude Code sugeriu |
| Negar | `{"behavior":"deny","message":…}` |
| (respondeu no terminal) | a conexão fecha e o cartão some da ilha |

Se a Ilha estiver **fechada**, o gancho não tem quem responda; o Claude Code segue normalmente, mas pode mostrar um aviso. Por isso vale ligar *Iniciar com o Windows*.

### Uso do plano (anéis)

A status line só roda no **terminal**. Na aba Code do app Claude ela não roda; por isso existe a opção *Ler o uso pela sua conta* (`account_usage.rs`), que só funciona com o login do Claude Code do terminal (`claude` → `/login`).

## Codex

O Codex lê `~/.codex/hooks.json`, no mesmo formato, mas só aceita ganchos de **comando**. `codex.rs` registra, para `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`, `SessionEnd`, `Interrupt`, `PreCompact`, `PostCompact`, `SubagentStart` e `SubagentStop`:

```
curl.exe -s -m 3 --noproxy 127.0.0.1 -H X-Island-Token:<token> -H Content-Type:application/json -d@- http://127.0.0.1:47900/codex
```

Sem aspas, sem `&` e sem `@` no começo de uma palavra, porque versões antigas do Codex e o PowerShell quebram com isso. Os ganchos aguardam somente o POST local (limite de 3 segundos no `curl`). O ciclo de vida do Codex usa o `turn_id` para rejeitar eventos duplicados ou atrasados, sem depender da ordem de chegada dos envios. A resposta da Ilha é vazia (`{}`) e não decide permissões: **as permissões do Codex são respondidas no próprio Codex**; a Ilha mostra a verificação como atividade, sem aviso ou som de pergunta. O evento também ocorre em aprovações automáticas; perguntas explícitas de `request_user_input` continuam gerando aviso.

`codex_activity.rs` interpreta os nomes e entradas próprios do Codex: `Bash` (nome usado pelos hooks para comandos, inclusive `exec_command`), `apply_patch`, planejamento, subagentes, perguntas e ferramentas MCP. Também aceita nomes nativos como `exec_command` e `shell_command`. Os cabeçalhos de `apply_patch` identificam todos os arquivos alterados, incluindo criação, remoção e movimentação, e a contagem só é atualizada após sucesso. O `tool_response` do Codex é o texto que o modelo lê: no `apply_patch` ele começa com `Exit code: N`, e isso marca o passo como falho (erros estruturados, como os de MCP, também). No `Bash` a resposta é só a saída do comando, sem código de saída, então a ilha não tem como saber se ele falhou; ferramentas paralelas mantêm visível a ação que ainda está rodando.

`Interrupt` retira a sessão do estado trabalhando sem anunciar uma conclusão bem-sucedida. `PreCompact` e `PostCompact` mostram a compactação de contexto. O campo `model` alimenta a identificação do modelo. Subagentes usam o `session_id` do pai, então ficam na sessão do chat principal: `SubagentStart` abre um passo "Subagente" e `SubagentStop` o conclui, sem aviso nem entrada no histórico. A conclusão do chat principal é confirmada pelo registro local `event_msg/task_complete` do mesmo `turn_id`, depois da execução dos hooks de `Stop`. O hook `Stop` sozinho não comprova que o turno acabou, pois outros hooks podem pedir uma continuação.

`codex_lifecycle.rs` lê apenas o cabeçalho e o trecho final dos arquivos locais de sessão indicados pelos hooks, dentro de `$CODEX_HOME/sessions` ou `archived_sessions`. O cabeçalho identifica e exclui sessões internas (como Guardian, memória e subagentes). Os arquivos de tarefas já acompanhadas são conferidos a cada segundo, com cache de tamanho/data para não reler arquivos inalterados. Isso recupera uma conclusão mesmo se o POST de `Stop` se perder, usando o horário registrado pelo Codex para encerrar o cronômetro. Não há busca de conclusões históricas para gerar avisos.

Cada tarefa termina e avisa no máximo uma vez. Eventos de ferramentas de uma tarefa encerrada não a reabrem, e eventos de um turno anterior não substituem o atual. Perguntas do Codex vêm de `request_user_input`, sem inferir uma pergunta pela pontuação da resposta final. Sessões sem metadados locais verificáveis não iniciam novos cartões; os arquivos de transcrição são um formato interno do Codex e podem mudar. Se um `Stop` não tiver confirmação, a Ilha para de indicar pensamento após 2 segundos, sem anunciar sucesso. Se o acompanhamento local se perder durante uma tarefa, ela é retirada de “Pensando” após 2 minutos sem eventos, também sem aviso de sucesso. Tarefas longas com acompanhamento disponível não têm esse limite.

Depois de atualizar uma Ilha já conectada, desligue e ligue **Configurações → Conexões → Codex** para substituir os hooks antigos. A atualização preserva os ganchos de outras integrações. Abra um chat novo após revisar a confiança dos hooks.

Conforme a [documentação oficial dos hooks](https://learn.chatgpt.com/docs/hooks), o Codex pede para você **confiar** em ganchos novos: no Codex, digite `/hooks` e confie nos da Ilha.

O uso do plano do Codex vem dos arquivos de sessão dele (`~/.codex/sessions/AAAA/MM/DD/rollout-*.jsonl`, campo `rate_limits`); `codex_usage.rs` lê o mais recente. O rodapé mostra uma linha por aplicativo conectado com janela aberta: Codex primeiro, Claude abaixo. `agent_presence.rs` verifica as janelas a cada 2 segundos; minimizar mantém a linha, fechar ou deixar só processos sem janela a oculta. Isso também vale para os indicadores compactos. O histórico de sessões e limites salvos não mantém uma linha visível sozinho. Se a janela de 5 h reiniciou, o uso é mostrado como zero enquanto o aplicativo continua aberto. Para mostrar os números do Claude pelo app, ative **Configurações → Conexões → Ler o uso pela sua conta Claude**; sem dados, a linha mostra essa orientação, ou o erro da consulta, em vez de inventar uma porcentagem.

## Testar sem uma IA de verdade

Com a Ilha aberta, mande um evento como o Claude Code mandaria:

```powershell
$t = Get-Content "$env:APPDATA\dev.ilha.desktop\token"
'{"hook_event_name":"UserPromptSubmit","session_id":"teste","cwd":"C:/projeto","prompt":"Olá"}' |
  curl.exe -s -H "X-Island-Token: $t" -H "Content-Type: application/json" --data-binary '@-' "http://127.0.0.1:47900/hook?agent=claude"
'{"hook_event_name":"Stop","session_id":"teste","cwd":"C:/projeto","last_assistant_message":"Pronto."}' |
  curl.exe -s -H "X-Island-Token: $t" -H "Content-Type: application/json" --data-binary '@-' "http://127.0.0.1:47900/hook?agent=claude"
```

### Exibição das respostas

Respostas e perguntas na Ilha são formatadas em Markdown (títulos, listas, negrito, código, citações e tabelas). O texto passa pelo sanitizador nativo do WebView2, com DOMPurify como fallback em versões anteriores. HTML vindo da resposta é exibido como texto; links e imagens mantêm o rótulo, sem navegação ou carregamento externo. Comandos de pedidos de permissão continuam em texto literal.

Ao ativar o Codex, Conexões mostra o passo a passo para autorizar os hooks em **Configurações → Hooks** no aplicativo Codex, ou por `/hooks` no terminal. A orientação permanece disponível após a conexão receber eventos.
