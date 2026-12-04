'use strict';

// Teste de fumo do relay: arranca servidor.js numa porta isolada, exercita o
// protocolo de sinalização e verifica o estático. Node >= 22 (usa WebSocket global).

const { spawn } = require('child_process');
const path = require('path');

const PORTA = 3921;
const BASE = `http://127.0.0.1:${PORTA}`;
const WS = `ws://127.0.0.1:${PORTA}/ws`;
const SALA = 'teste-sala';

let falhas = 0;
const filhos = [];
const clientes = [];

function verificar(condicao, descricao) {
  if (condicao) {
    console.log('  ok   ' + descricao);
  } else {
    falhas++;
    console.log('  FALHA ' + descricao);
  }
}

function ligar(papel, sala = SALA, nome = papel) {
  return new Promise((resolver, rejeitar) => {
    const ws = new WebSocket(WS);
    const fila = [];
    const esperas = [];

    const cliente = {
      ws,
      esperar(tipo, limite = 3000) {
        const indice = fila.findIndex((m) => m.tipo === tipo);
        if (indice >= 0) return Promise.resolve(fila.splice(indice, 1)[0]);
        return new Promise((ok, ko) => {
          const espera = { tipo, resolver: ok };
          espera.timer = setTimeout(() => {
            const posicao = esperas.indexOf(espera);
            if (posicao >= 0) esperas.splice(posicao, 1);
            ko(new Error('timeout à espera de "' + tipo + '"'));
          }, limite);
          esperas.push(espera);
        });
      },
      enviar(mensagem) {
        ws.send(JSON.stringify(mensagem));
      },
      fechar() {
        ws.close(1000, 'fim');
      },
    };
    clientes.push(cliente);

    ws.addEventListener('message', (evento) => {
      const dados = JSON.parse(evento.data);
      const indice = esperas.findIndex((e) => e.tipo === dados.tipo);
      if (indice >= 0) {
        const espera = esperas.splice(indice, 1)[0];
        clearTimeout(espera.timer);
        espera.resolver(dados);
      } else {
        fila.push(dados);
      }
    });

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ tipo: 'ola', sala, papel, nome }));
      resolver(cliente);
    });
    ws.addEventListener('error', () => rejeitar(new Error('erro de WebSocket')));
  });
}

const atraso = (ms) => new Promise((r) => setTimeout(r, ms));

async function esperarServidor() {
  for (let i = 0; i < 50; i++) {
    try {
      const resposta = await fetch(BASE + '/api/estado');
      if (resposta.ok) return;
    } catch {
      /* ainda a arrancar */
    }
    await atraso(100);
  }
  throw new Error('o servidor não arrancou em 5s');
}

async function main() {
  const servidor = spawn(process.execPath, [path.join(__dirname, '..', 'servidor.js')], {
    env: { ...process.env, PORT: String(PORTA) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  filhos.push(servidor);
  const errosServidor = [];
  servidor.stderr.on('data', (dados) => errosServidor.push(dados.toString()));

  await esperarServidor();
  console.log('estático');

  const capa = await fetch(BASE + '/');
  const html = await capa.text();
  verificar(capa.status === 200, 'GET / devolve 200');
  verificar(html.includes('Rádio Filipe'), 'a capa menciona "Rádio Filipe"');

  for (const pagina of ['/emissor.html', '/recetor.html', '/ponte.html', '/css/radio.css', '/js/comum.js', '/js/emissor.js', '/js/recetor.js', '/js/radiofilipe.js', '/js/ponte.js']) {
    const resposta = await fetch(BASE + pagina);
    verificar(resposta.status === 200, 'GET ' + pagina + ' devolve 200');
  }

  const ponte = await (await fetch(BASE + '/ponte.html')).text();
  verificar(/ponte\.js/.test(ponte), 'a ponte carrega js/ponte.js');

  const semServidor = await fetch(BASE + '/radio-sem-servidor.html');
  verificar(semServidor.status === 200, 'GET /radio-sem-servidor.html serve o ficheiro único');

  const escondido = await fetch(BASE + '/%2e%2e/servidor.js');
  verificar(escondido.status === 403 || escondido.status === 404, 'não expõe servidor.js por travessia');

  const fonte = await fetch(BASE + '/servidor.js');
  verificar(fonte.status === 404, 'GET /servidor.js está bloqueado');

  const estadoInicial = await (await fetch(BASE + '/api/estado')).json();
  verificar(Array.isArray(estadoInicial.salas), 'GET /api/estado devolve lista de salas');

  console.log('sinalização');

  const emissor = await ligar('emissor', SALA, 'Locutor');
  const bemVindoEmissor = await emissor.esperar('bem-vindo');
  verificar(bemVindoEmissor.papel === 'emissor', 'emissor recebe bem-vindo como emissor');

  const ouvinte = await ligar('ouvinte', SALA, 'Zé');
  const bemVindoOuvinte = await ouvinte.esperar('bem-vindo');
  verificar(bemVindoOuvinte.papel === 'ouvinte', 'ouvinte recebe bem-vindo como ouvinte');

  const presente = await ouvinte.esperar('emissor-presente');
  verificar(presente.id === bemVindoEmissor.id, 'ouvinte fica a saber quem é o emissor');

  const entrou = await emissor.esperar('ouvinte-entrou');
  verificar(entrou.id === bemVindoOuvinte.id && entrou.nome === 'Zé', 'emissor é avisado do novo ouvinte');

  const estadoNoAr = await (await fetch(BASE + '/api/estado')).json();
  const salaNoAr = estadoNoAr.salas.find((s) => s.nome === SALA);
  verificar(Boolean(salaNoAr && salaNoAr.noAr && salaNoAr.ouvintes === 1), 'API mostra a sala no ar com 1 ouvinte');

  ouvinte.enviar({ tipo: 'para', para: bemVindoEmissor.id, dados: { sdp: 'resposta-falsa' } });
  const recebidoPeloEmissor = await emissor.esperar('de');
  verificar(recebidoPeloEmissor.dados.sdp === 'resposta-falsa', 'ouvinte → emissor: sinal encaminhado');

  emissor.enviar({ tipo: 'para', para: bemVindoOuvinte.id, dados: { sdp: 'oferta-falsa' } });
  const recebidoPeloOuvinte = await ouvinte.esperar('de');
  verificar(recebidoPeloOuvinte.dados.sdp === 'oferta-falsa', 'emissor → ouvinte: sinal encaminhado');

  const intruso = await ligar('emissor', SALA, 'Outro');
  const recusa = await intruso.esperar('erro');
  verificar(recusa.codigo === 'emissor-ocupado', 'segundo emissor é recusado na mesma sala');
  intruso.fechar();

  ouvinte.fechar();
  const saiu = await emissor.esperar('ouvinte-saiu');
  verificar(saiu.id === bemVindoOuvinte.id, 'emissor sabe quando o ouvinte sai');

  emissor.fechar();
  await atraso(300);
  const estadoFinal = await (await fetch(BASE + '/api/estado')).json();
  verificar(!estadoFinal.salas.some((s) => s.nome === SALA), 'sala vazia desaparece do estado');

  console.log('porta ocupada');
  const segunda = spawn(process.execPath, [path.join(__dirname, '..', 'servidor.js')], {
    env: { ...process.env, PORT: String(PORTA) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  filhos.push(segunda);
  let textoErro = '';
  segunda.stderr.on('data', (dados) => {
    textoErro += dados.toString();
  });
  const codigoSegunda = await new Promise((resolver) => segunda.on('exit', resolver));
  verificar(codigoSegunda === 1, 'segunda instância na mesma porta sai com código 1');
  verificar(/já está ocupada/.test(textoErro), 'segunda instância diz que a porta está ocupada');

  verificar(errosServidor.length === 0, 'servidor sem erros no stderr');

  for (const cliente of clientes) {
    try {
      cliente.ws.close();
    } catch {
      /* ignorar */
    }
  }
  servidor.kill();

  console.log(falhas === 0 ? '\nTodos os testes passaram.' : `\n${falhas} teste(s) falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
}

main().catch((erro) => {
  console.error('Erro inesperado: ' + erro.message);
  for (const filho of filhos) filho.kill();
  process.exit(1);
});
