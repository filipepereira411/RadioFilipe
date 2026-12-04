'use strict';

// Rádio Filipe — servidor de estático + relay de sinalização WebSocket.
// Sem dependências: WebSocket (RFC 6455) implementado à mão e WebRTC no browser.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORTA = Number(process.env.PORT) || 4000;
const RAIZ = __dirname;
const GUIA_WS = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MENSAGEM = 256 * 1024;
const BLOQUEADOS = [/^\/servidor\.js$/i, /^\/package(-lock)?\.json$/i, /^\/README\.md$/i, /^\/testes(\/|$)/i, /^\/\./];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------------------------------------------------------------- salas

/** @type {Map<string, {nome: string, emissor: any, ouvintes: Map<string, any>}>} */
const salas = new Map();
let proximoId = 1;

function salaVazia(sala) {
  return !sala.emissor && sala.ouvintes.size === 0;
}

function obterSala(nome) {
  let sala = salas.get(nome);
  if (!sala) {
    sala = { nome, emissor: null, ouvintes: new Map() };
    salas.set(nome, sala);
  }
  return sala;
}

function limparNome(valor, maximo = 32) {
  if (typeof valor !== 'string') return '';
  return valor.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, maximo);
}

function estado() {
  const lista = [];
  for (const sala of salas.values()) {
    lista.push({
      nome: sala.nome,
      noAr: Boolean(sala.emissor),
      ouvintes: sala.ouvintes.size,
      emissor: sala.emissor ? sala.emissor.nome : null,
    });
  }
  lista.sort((a, b) => Number(b.noAr) - Number(a.noAr) || b.ouvintes - a.ouvintes);
  return { agora: new Date().toISOString(), salas: lista };
}

// ---------------------------------------------------------------- estático

function responder(res, codigo, tipo, corpo, extra = {}) {
  const corpoBuffer = Buffer.isBuffer(corpo) ? corpo : Buffer.from(String(corpo), 'utf8');
  res.writeHead(codigo, {
    'Content-Type': tipo,
    'Content-Length': corpoBuffer.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  });
  res.end(corpoBuffer);
}

function servirEstatico(req, res) {
  let caminho;
  try {
    caminho = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return responder(res, 400, 'text/plain; charset=utf-8', 'Pedido inválido');
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Método não permitido');
  }

  if (caminho === '/api/estado') {
    return responder(res, 200, 'application/json; charset=utf-8', JSON.stringify(estado()) + '\n');
  }

  if (caminho === '/') caminho = '/radiofilipe.html';
  if (BLOQUEADOS.some((regra) => regra.test(caminho)) || caminho.split('/').some((p) => p.startsWith('.'))) {
    return responder(res, 404, 'text/plain; charset=utf-8', 'Não encontrado');
  }

  const alvo = path.join(RAIZ, caminho);
  if (alvo !== RAIZ && !alvo.startsWith(RAIZ + path.sep)) {
    return responder(res, 403, 'text/plain; charset=utf-8', 'Acesso negado');
  }

  fs.stat(alvo, (erro, info) => {
    if (erro || !info.isFile()) {
      return responder(res, 404, 'text/plain; charset=utf-8', 'Página não encontrada');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(alvo).toLowerCase()] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'microphone=(self)',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(alvo).pipe(res);
  });
}

const servidor = http.createServer(servirEstatico);

// ---------------------------------------------------------------- websocket: escrita

function moldura(opcode, carga) {
  const tamanho = carga.length;
  let cabecalho;
  if (tamanho < 126) {
    cabecalho = Buffer.from([0x80 | opcode, tamanho]);
  } else if (tamanho < 65536) {
    cabecalho = Buffer.alloc(4);
    cabecalho[0] = 0x80 | opcode;
    cabecalho[1] = 126;
    cabecalho.writeUInt16BE(tamanho, 2);
  } else {
    cabecalho = Buffer.alloc(10);
    cabecalho[0] = 0x80 | opcode;
    cabecalho[1] = 127;
    cabecalho.writeBigUInt64BE(BigInt(tamanho), 2);
  }
  return Buffer.concat([cabecalho, carga]);
}

function criarCliente(socket) {
  const cliente = {
    id: 'c' + proximoId++,
    socket,
    sala: null,
    papel: null,
    nome: '',
    buffer: Buffer.alloc(0),
    fragmentos: [],
    vivo: true,
    enviar(mensagem) {
      if (!cliente.vivo) return;
      try {
        socket.write(moldura(0x1, Buffer.from(JSON.stringify(mensagem), 'utf8')));
      } catch {
        cliente.encerrar();
      }
    },
    encerrar(codigo = 1000) {
      if (!cliente.vivo) return;
      cliente.vivo = false;
      removerDaSala(cliente);
      try {
        const carga = Buffer.alloc(2);
        carga.writeUInt16BE(codigo, 0);
        socket.write(moldura(0x8, carga));
        socket.end();
      } catch {
        socket.destroy();
      }
    },
  };
  return cliente;
}

// ---------------------------------------------------------------- websocket: leitura

function lerFrames(cliente, pedaco) {
  cliente.buffer = Buffer.concat([cliente.buffer, pedaco]);

  for (;;) {
    const buffer = cliente.buffer;
    if (buffer.length < 2) return;

    const primeiro = buffer[0];
    const segundo = buffer[1];
    const fin = (primeiro & 0x80) !== 0;
    const opcode = primeiro & 0x0f;
    const mascarado = (segundo & 0x80) !== 0;
    let tamanho = segundo & 0x7f;
    let deslocamento = 2;

    if (tamanho === 126) {
      if (buffer.length < 4) return;
      tamanho = buffer.readUInt16BE(2);
      deslocamento = 4;
    } else if (tamanho === 127) {
      if (buffer.length < 10) return;
      const grande = buffer.readBigUInt64BE(2);
      if (grande > BigInt(MAX_MENSAGEM)) return cliente.encerrar(1009);
      tamanho = Number(grande);
      deslocamento = 10;
    }

    if (tamanho > MAX_MENSAGEM) return cliente.encerrar(1009);

    let mascara = null;
    if (mascarado) {
      if (buffer.length < deslocamento + 4) return;
      mascara = buffer.subarray(deslocamento, deslocamento + 4);
      deslocamento += 4;
    }
    if (!mascarado) return cliente.encerrar(1002); // clientes têm de mascarar
    if (buffer.length < deslocamento + tamanho) return;

    const carga = Buffer.from(buffer.subarray(deslocamento, deslocamento + tamanho));
    for (let i = 0; i < carga.length; i++) carga[i] ^= mascara[i & 3];
    cliente.buffer = buffer.subarray(deslocamento + tamanho);

    if (opcode === 0x8) return cliente.encerrar(1000);
    if (opcode === 0x9) {
      cliente.socket.write(moldura(0xa, carga));
      continue;
    }
    if (opcode === 0xa) continue;

    if (opcode === 0x0) {
      cliente.fragmentos.push(carga);
      if (!fin) continue;
      const completo = Buffer.concat(cliente.fragmentos);
      cliente.fragmentos = [];
      tratarMensagem(cliente, completo.toString('utf8'));
      continue;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (!fin) {
        cliente.fragmentos = [carga];
        continue;
      }
      tratarMensagem(cliente, carga.toString('utf8'));
      continue;
    }

    return cliente.encerrar(1003); // opcode não suportado
  }
}

// ---------------------------------------------------------------- protocolo

function tratarMensagem(cliente, texto) {
  let dados;
  try {
    dados = JSON.parse(texto);
  } catch {
    return;
  }
  if (!dados || typeof dados !== 'object') return;

  if (dados.tipo === 'ola') return registar(cliente, dados);
  if (dados.tipo === 'para') return encaminhar(cliente, dados);
  if (dados.tipo === 'sair') return cliente.encerrar(1000);
}

function registar(cliente, dados) {
  if (cliente.sala) return;

  const nomeSala = limparNome(dados.sala, 40) || 'radiofilipe';
  const papel = dados.papel === 'emissor' ? 'emissor' : 'ouvinte';
  const nome = limparNome(dados.nome) || (papel === 'emissor' ? 'Emissor' : 'Ouvinte');
  const sala = obterSala(nomeSala);

  if (papel === 'emissor') {
    if (sala.emissor) {
      return cliente.enviar({
        tipo: 'erro',
        codigo: 'emissor-ocupado',
        mensagem: 'Já existe um emissor no ar nesta sala.',
      });
    }
    sala.emissor = cliente;
  } else {
    sala.ouvintes.set(cliente.id, cliente);
  }

  cliente.sala = sala;
  cliente.papel = papel;
  cliente.nome = nome;
  cliente.enviar({
    tipo: 'bem-vindo',
    id: cliente.id,
    sala: sala.nome,
    papel,
    ouvintes: sala.ouvintes.size,
  });

  if (papel === 'emissor') {
    for (const ouvinte of sala.ouvintes.values()) {
      cliente.enviar({ tipo: 'ouvinte-entrou', id: ouvinte.id, nome: ouvinte.nome });
    }
  } else if (sala.emissor) {
    sala.emissor.enviar({ tipo: 'ouvinte-entrou', id: cliente.id, nome });
    cliente.enviar({ tipo: 'emissor-presente', id: sala.emissor.id, nome: sala.emissor.nome });
  } else {
    cliente.enviar({ tipo: 'sem-emissor' });
  }
}

function encaminhar(cliente, dados) {
  const sala = cliente.sala;
  if (!sala || typeof dados.para !== 'string') return;

  let destino = null;
  if (cliente.papel === 'emissor') {
    destino = sala.ouvintes.get(dados.para) || null;
  } else if (sala.emissor && sala.emissor.id === dados.para) {
    destino = sala.emissor;
  }
  if (!destino) return;

  destino.enviar({ tipo: 'de', de: cliente.id, dados: dados.dados });
}

function removerDaSala(cliente) {
  const sala = cliente.sala;
  if (!sala) return;
  cliente.sala = null;

  if (cliente.papel === 'emissor') {
    if (sala.emissor === cliente) sala.emissor = null;
    for (const ouvinte of sala.ouvintes.values()) {
      ouvinte.enviar({ tipo: 'emissor-saiu' });
    }
  } else {
    sala.ouvintes.delete(cliente.id);
    if (sala.emissor) {
      sala.emissor.enviar({ tipo: 'ouvinte-saiu', id: cliente.id, ouvintes: sala.ouvintes.size });
    }
  }

  if (salaVazia(sala)) salas.delete(sala.nome);
}

// ---------------------------------------------------------------- upgrade

servidor.on('upgrade', (req, socket) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return socket.destroy();
  }

  const chave = req.headers['sec-websocket-key'];
  if (url.pathname !== '/ws' || req.headers.upgrade?.toLowerCase() !== 'websocket' || !chave) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return socket.destroy();
  }

  const aceite = crypto.createHash('sha1').update(chave + GUIA_WS).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${aceite}\r\n\r\n`
  );
  socket.setNoDelay(true);

  const cliente = criarCliente(socket);
  socket.on('data', (pedaco) => {
    if (cliente.vivo) lerFrames(cliente, pedaco);
  });
  socket.on('error', () => cliente.encerrar(1011));
  socket.on('close', () => cliente.encerrar(1000));
});

// ping periódico para manter ligações vivas e detetar quedas
setInterval(() => {
  for (const sala of salas.values()) {
    const todos = [...sala.ouvintes.values()];
    if (sala.emissor) todos.push(sala.emissor);
    for (const cliente of todos) {
      try {
        cliente.socket.write(moldura(0x9, Buffer.alloc(0)));
      } catch {
        cliente.encerrar(1001);
      }
    }
  }
}, 25000).unref();

servidor.on('error', (erro) => {
  if (erro.code === 'EADDRINUSE') {
    console.error(`Porta ${PORTA} já está ocupada — parece haver outra Rádio Filipe a correr.`);
    console.error(`  Usa a que está viva:      http://localhost:${PORTA}/`);
    console.error('  Ou arranca noutra porta:  $env:PORT=4100; node servidor.js');
  } else if (erro.code === 'EACCES') {
    console.error(`Sem permissão para abrir a porta ${PORTA}.`);
    console.error('  Escolhe outra:            $env:PORT=4100; node servidor.js');
  } else {
    console.error('Não foi possível arrancar o servidor: ' + erro.message);
  }
  process.exit(1);
});

servidor.listen(PORTA, () => {
  console.log('Rádio Filipe');
  console.log(`  Estação  http://localhost:${PORTA}/`);
  console.log(`  Estúdio  http://localhost:${PORTA}/emissor.html`);
  console.log(`  Recetor  http://localhost:${PORTA}/recetor.html`);
  console.log(`  Estado   http://localhost:${PORTA}/api/estado`);
  console.log('  Ctrl+C para parar');
});
