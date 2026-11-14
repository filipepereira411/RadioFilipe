# Rádio Filipe

Estação de rádio **em direto** feita só com HTML, CSS e JavaScript, mais um servidor
**Node.js sem dependências** (nada de `npm install`).

- **Estúdio** (`emissor.html`): fala ao microfone **ou** mete uma playlist de músicas a tocar.
- **Recetor** (`recetor.html`): ouve a emissão no browser.
- **Estação** (`radiofilipe.html`): capa, estado ao vivo, ouvintes e salas ativas.

O áudio vai do estúdio **direto para cada ouvinte por WebRTC** (áudio Opus, latência baixa).
O servidor nunca transporta som: só troca mensagens de sinalização (SDP e candidatos ICE)
por um canal WebSocket implementado à mão.

## Arrancar

Precisa de Node.js 18 ou superior (testado no 24).

```powershell
cd "C:\Users\JCPereira\Desktop\Filipe Pereira\Servidores\Remoto\radiofilipe"
node servidor.js
```

Abre depois:

| Página | URL |
| --- | --- |
| Estação (capa + estado) | <http://localhost:4000/> |
| Estúdio (emitir) | <http://localhost:4000/emissor.html> |
| Recetor (ouvir) | <http://localhost:4000/recetor.html> |

Porta **4000** por omissão (a 3000 fica para o `www.filipe.com`). Para mudar:
`$env:PORT=4100; node servidor.js` (PowerShell).

`npm start` também funciona e `npm run dev` reinicia quando guardas ficheiros.
`npm test` corre o teste de fumo do relay (estático + sinalização, Node >= 22).

## Como usar

1. Abre o **estúdio**, escolhe *Microfone* ou *Playlist de música*, autoriza o microfone
   (ou escolhe ficheiros) e clica em **Entrar no ar**.
2. Abre o **recetor** noutro separador ou noutro PC da mesma rede, escreve a mesma sala
   (`radiofilipe` por omissão) e clica em **Entrar na sala** → **Ouvir agora**.
3. No estúdio vês o vúmetro, o tempo no ar e a lista de ouvintes. Para terminar:
   **Sair do ar**.

Cada sala é uma “frequência”: qualquer pessoa pode abrir uma sala própria (o nome da sala
vai no URL, `?sala=nome`). Só pode haver **um emissor por sala**.

## Estrutura

```
radiofilipe/
├── servidor.js        # HTTP estático + relay WebSocket (RFC 6455) sem dependências
├── radiofilipe.html   # capa: estado da emissão, ouvintes, salas ativas
├── emissor.html       # estúdio
├── recetor.html       # leitor
├── css/radio.css      # tema único (escuro, rosa/ciano)
├── js/
│   ├── comum.js       # helpers + canal de sinalização com reconexão
│   ├── radiofilipe.js # painel de estado (fetch a /api/estado de 5 em 5 s)
│   ├── emissor.js     # microfone/playlist, ofertas WebRTC, vúmetro, ouvintes
│   └── recetor.js     # respostas WebRTC, leitor, volume
├── testes/relay.test.js
└── package.json
```

## API

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/api/estado` | `{ agora, salas: [{ nome, noAr, ouvintes, emissor }] }` |
| WS | `/ws` | canal único de sinalização |

Protocolo WebSocket (JSON):

| Cliente → servidor | Efeito |
| --- | --- |
| `{tipo:"ola", sala, papel:"emissor"\|"ouvinte", nome}` | entra na sala |
| `{tipo:"para", para:"<id>", dados}` | reencaminha SDP/ICE para o par |
| `{tipo:"sair"}` | fecha a ligação |

| Servidor → cliente | Quando |
| --- | --- |
| `bem-vindo` | entrada aceite (com `id`, `sala`, `papel`) |
| `ouvinte-entrou` / `ouvinte-saiu` | avisos ao emissor |
| `emissor-presente` / `sem-emissor` / `emissor-saiu` | avisos ao ouvinte |
| `de` | sinal do par (`sdp` ou `candidato`) |
| `erro` | por exemplo `emissor-ocupado` |

## Limitações (importantes)

- **Microfone só em `localhost` ou HTTPS.** Os navegadores bloqueiam `getUserMedia` em
  `http://192.168.x.x`. Para emitir de outro PC, põe um proxy HTTPS à frente (Caddy, Nginx,
  `tailscale serve`) ou um túnel.
- **Ouvir** funciona em HTTP na rede local, desde que o estúdio esteja num contexto seguro.
- **STUN público** (`stun.l.google.com`) atravessa NAT simples. Sem internet funciona só
  dentro da mesma rede.
- O modelo é “malha”: o estúdio abre uma ligação WebRTC por ouvinte. Confortável até ~10
  ouvintes; acima disso precisa de um SFU (não incluído).
- Sem gravação, sem contas, sem base de dados: o estado vive em memória (reiniciar o servidor
  corta as emissões).

## Segurança

- `servidor.js`, `package.json`, `README.md`, `testes/` e ficheiros começados por `.` não
  são servidos; travessia de caminhos é bloqueada.
- Sem scripts inline: todo o JS vive em `js/` e as páginas usam `<script src=… defer>`.
- `Permissions-Policy: microphone=(self)` e `X-Content-Type-Options: nosniff`.
- O relay só liga pares dentro da mesma sala (estúdio ↔ ouvinte); não há broadcast arbitrário.
