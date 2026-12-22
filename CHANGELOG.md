# Changelog

Todas as mudanças da Ilha. O formato segue [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e as versões seguem [SemVer](https://semver.org/lang/pt-BR/).

## [0.3.1] - 2026-12-22

### Corrigido

- **Resposta enviada pela Ilha**: o editor fecha ao confirmar o envio, e cada resposta concluída do Codex aceita somente uma mensagem. O botão volta apenas para a próxima resposta; cliques antigos e tentativas repetidas também são rejeitados pelo backend.
- **Avisos do Claude**: notificações permanecem em cartões temporários e não criam sessões vazias nem perguntas permanentes. Conclusões, mesmo terminadas em interrogação ou sem texto, não mantêm o painel aberto.
- **Editor desatualizado**: trocar de turno fecha o campo antigo e não reaproveita seu rascunho como resposta a outra mensagem.

## [0.3.0] - 2026-12-22

### Adicionado

- **Responder ao Codex pela Ilha**: campo de texto por conversa, envio pelo UUID existente com `codex queue`, rascunhos separados e preservados durante atualizações. Mostra envio, fila e recebimento confirmado pelo registro local. Erros mantêm o rascunho e não reenviam automaticamente. Perguntas de múltipla escolha continuam no Codex.
- **Permissões do Codex pela Ilha**: Permitir e Negar devolvem a decisão ao hook. Pedidos paralelos ficam em fila por sessão; cada clique e atalho confirma o pedido exibido. Tempo esgotado ou encerramento do pedido devolve o controle ao Codex. Depois de atualizar, desligue e ligue a conexão Codex e autorize novamente os hooks.

### Corrigido

- **Altura do painel**: rolagem interna mantém o editor e os cartões acessíveis na janela da Ilha.
- **Sessões escondidas**: a aba IA mostra todas as sessões retidas e coloca permissões e perguntas primeiro. Pendências antigas são preservadas mesmo com o limite de sessões recentes atingido.
- **Perguntas sem permissão**: passam a abrir a Ilha automaticamente quando a opção está ativada, inclusive no modo linha.

## [0.2.4] - 2026-12-08

### Corrigido

- **Início e fim das tarefas do Codex**: a Ilha identifica cada turno, ignora eventos repetidos ou de tarefas anteriores e impede que uma ferramenta atrasada reabra uma tarefa concluída. O término é confirmado pelos registros locais do Codex, incluindo quando o hook de finalização não chega, e o cronômetro usa o horário real da conclusão.
- **Avisos indevidos do Codex**: sessões internas de revisão, memória e subagentes não geram cartões de tarefas nem notificações de conclusão. Tarefas históricas e respostas sem mensagem final não são anunciadas como novos sucessos.
- **Pensamento sem confirmação**: quando o acompanhamento se perde ou um fim não é confirmado, a Ilha interrompe a indicação de pensamento sem inventar uma conclusão bem-sucedida. A lógica de hooks do Claude Code permanece preservada.

## [0.2.3] - 2026-12-03

### Adicionado

- **Uso das duas IAs**: o rodapé mostra Codex e Claude em linhas separadas, nessa ordem, quando as respectivas janelas estão abertas. Ao fechar uma delas, sua linha e seus indicadores somem em até 2 segundos; janelas minimizadas continuam contando como abertas. Quando faltam os números do Claude, a linha explica como ativar a leitura pela conta em Conexões.
- **Autorizar o Codex**: ao ativar a conexão, a Ilha mostra como revisar e confiar nos hooks em Configurações → Hooks no aplicativo Codex, ou por `/hooks` no terminal. A orientação continua disponível depois que a conexão recebe eventos e explica que hooks novos ou alterados precisam de nova autorização.

### Mudado

- **Respostas formatadas**: cartões de respostas, perguntas, planos e avisos agora exibem Markdown com títulos, listas, negrito, código, citações e tabelas. Perguntas ao final de uma tarefa mostram a resposta completa disponível, em vez do resumo curto. O conteúdo é sanitizado antes da exibição; comandos de pedidos de permissão continuam como texto literal.

### Corrigido

- **Perguntas falsas do Codex**: verificações de permissão para executar comandos, inclusive aprovações automáticas, agora aparecem como atividade silenciosa, sem cartão nem som de pergunta. Perguntas explícitas continuam gerando aviso. O tratamento de perguntas e permissões do Claude Code foi preservado.

## [0.2.2] - 2026-12-03

### Corrigido
- Desligar o Claude Code ou o Codex em Configurações → Conexões agora tira as sessões dele da ilha na hora, aberta ou fechada. Um chat que já estava aberto continua mandando eventos, e a ilha passa a ignorá-los, junto com o uso e os avisos de limite desse agente.

## [0.2.1] - 2026-12-03

### Mudado
- **Codex**: a ilha entende melhor o que ele está fazendo: comandos, leituras, buscas, planejamento, ferramentas MCP e os arquivos de cada `apply_patch` (contados só se o patch deu certo). Mostra perguntas, interrupções e a compactação de contexto. Subagentes aparecem como passos do chat principal, sem avisos à parte. Depois de atualizar, desligue e ligue Configurações → Conexões → Codex.

## [0.2.0] - 2026-11-30

### Adicionado
- **Duas coisas na barra ao mesmo tempo**: a mais importante no meio e a seguinte compacta à direita (por exemplo, a reunião e a capa da música tocando, ou o timer).
- **Entrar** direto na barra quando uma reunião com link está começando, sem abrir a ilha.
- **Atalhos globais** (Configurações → Geral):
  - **Ctrl+Alt+N**: anota uma tarefa. Enter salva, Esc cancela, e o teclado volta para a janela onde você estava.
  - **Ctrl+Alt+J**: entra na reunião.
  - **Permitir / negar o pedido da IA**: vêm desligados. Pedem dois toques, e o primeiro mostra o que vai ser permitido.
- **Ordem das abas** em Configurações → Apps.
- **Escolher o monitor** da ilha em Configurações → Ilha (aparece com mais de uma tela).
- **Focar numa tarefa**: o ▶ numa tarefa da nota inicia o timer nela, e no fim a ilha pergunta se é para marcar como feita.
- Agenda: "Atualizada há…" e botão **Atualizar** na aba.
- Uma dica na primeira vez, com os gestos que ninguém descobre sozinho.

### Mudado
- A ilha abre na aba do que está acontecendo (pedido da IA, reunião, timer).
- Um "pronto" da IA sai da barra depois de 15 minutos, mesmo sem você abrir a ilha. Ele continua na aba IA.
- Esconder em tela cheia agora olha a tela onde a ilha está.

### Segurança
- A janela da ilha ganhou uma política de conteúdo (CSP).
- Salvar configurações, ligar ganchos, instalar atualização, escolher programa e sair agora só funcionam pela janela de Configurações.
- A ilha só abre os sites e programas que você cadastrou.
- Assim, texto vindo de fora (um convite de agenda, o nome de uma música), mesmo que um dia escapasse da tela, não consegue mudar suas configurações nem abrir um programa qualquer.

## [0.1.5] - 2026-11-30

### Adicionado
- Notas de verdade: várias notas, com abas no alto (o nome é a primeira linha) e **+** para criar outra.
- Tarefas dentro da nota: uma linha `- [ ] algo` vira uma caixinha de marcar. O botão **Tarefa** adiciona uma, Enter numa tarefa já começa a próxima, e embaixo aparece quantas estão feitas.
- Botões **Copiar** e **Apagar** (pede um segundo clique para apagar).

### Mudado
- Sua nota antiga vira a primeira nota da lista, e o arquivo `note.txt` continua guardado como estava.

## [0.1.4] - 2026-11-30

### Adicionado
- Agenda: clique num evento para ver a descrição. Se ele tiver link de reunião (Google Meet, Zoom, Teams…) ou qualquer link, aparecem os botões **Entrar** e **Copiar link**. Perto da hora, o botão Entrar fica direto na linha do evento.
- Clicar no evento que está na barra abre a ilha já nele.

### Mudado
- Uma reunião não toma mais o lugar da hora o tempo todo: ela aparece na barra 15 min antes e sai 10 min depois de começar. Dá para tirar antes com **Tirar da barra**.
- Por segurança, a agenda só abre links da web (nunca um programa), mesmo que o convite venha de outra pessoa.

## [0.1.3] - 2026-11-26

### Corrigido
- Ícones dos seus apps ficavam um pouco tortos: o Windows entrega o ícone dentro de um quadrado maior e fora do centro. Agora a ilha corta a borda vazia e centraliza o desenho.
- As abas do painel agora ficam sempre no meio da ilha, mesmo desligando apps (como o timer de foco).
- Repouso com "Nada" dos dois lados: a hora agora fica no centro da ilha, e não encostada num lado.
- Tocando música, os anéis de uso da IA apareciam ao lado mesmo sem nenhuma IA rodando e sem "Uso da IA" escolhido no repouso. Agora só aparecem se a IA estiver trabalhando ou se você os escolheu.

### Mudado
- Sem nada para mostrar no repouso (nada, nada e sem hora), a ilha mostra dois olhinhos que piscam e olham em volta, em vez de um ponto.

## [0.1.2] - 2026-11-25

### Corrigido
- Seus próprios apps agora aparecem na ilha com o ícone de verdade (o do programa ou do atalho, ou o do site) em vez da inicial.
- Com apps adicionados, o cabeçalho da ilha não cabia: as abas cobriam a hora e a engrenagem das Configurações saía para fora. A ilha agora fica mais larga conforme a quantidade de apps.
- Configurações → Apps: caminhos longos de programas faziam a linha sair da caixa.

## [0.1.1] - 2026-11-25

### Corrigido
- Bandeja de arquivos: soltar arquivos na ilha não funcionava. A janela da ilha era criada escondida e ficava sem o receptor de arquivos do Tauri; agora ela já nasce visível e no lugar.
- Durante um arrastar e soltar, a ilha não virava "clicável" a tempo: a rotina que segue o mouse esperava a thread principal, ocupada com o arraste. Agora ela fala direto com o Windows.

## [0.1.0] - 2026-11-25

Primeira versão.

### IA
- Acompanha o Claude Code (ganchos HTTP) e o Codex (ganchos de comando) ao vivo: o que leem, editam e rodam
- Permitir, Sempre permitir, Negar e Aprovar plano direto na ilha
- Anéis do limite de 5 h e da semana (Claude pela status line ou pela conta, Codex pelos arquivos de sessão)
- Histórico com busca, tarefas de hoje e dias seguidos

### Ilha
- Barra recolhida, painel com abas, modo linha (botão direito) e cartões de aviso embaixo da ilha
- Colada no topo (com as curvas ligando à borda da tela) ou flutuante; preta ou vidro colorido na cor da música; tamanho e transparência
- O que aparece em repouso à esquerda e à direita; relógio automático, 12 h ou 24 h
- Abre ao repousar o mouse ou ao clicar; atalho de teclado; some em tela cheia

### Apps
- Música (qualquer player do Windows) com letras sincronizadas
- Bandeja de arquivos, área de transferência, nota, timer de foco, Guarda do Foco
- Agenda por link iCal, clima, Wi‑Fi e Bluetooth, CPU/RAM/bateria, barra de volume
- Até 4 atalhos para sites e programas

### Avisos e sons
- Por tipo: cartão, notificação do Windows ou desligado
- Volume próprio e 4 pacotes de sons

### Atualizações
- Atualização automática pelo GitHub Releases, assinada, com progresso, que espera a IA terminar antes de instalar
