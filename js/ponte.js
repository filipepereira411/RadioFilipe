'use strict';

// Ponte: liga a Rádio Filipe com servidor à versão de ficheiro único, nos dois sentidos.
// O áudio do estúdio entra por uma ligação WebRTC e sai por outra: este separador tem de
// ficar aberto. Os códigos RF1-… são os mesmos da versão sem servidor (base64 de { sdp, criado }).
(() => {
  const { el, criarCanal, parametro } = Radio;
  const ICES = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const LIMITE_ICE = 4000;
  const SALA_POR_OMISSAO = { a: 'radiofilipe', b: 'ponte' };

  const estado = {
    modo: 'a',
    canal: null,
    ligado: false,
    sala: '',
    fluxo: null,
    idEmissor: null,
    entrada: null, // ligação que recebe o áudio do estúdio
    pendentesEntrada: [],
    saida: null, // modo A: ligação oferecida ao ouvinte do ficheiro único
    ligacoes: new Map(), // modo B: id do ouvinte -> { pc, pendentes }
    ouvintes: new Map(), // modo B: id -> nome
  };

  // ------------------------------------------------------------ utilitários

  function temAudio() {
    return Boolean(estado.fluxo && estado.fluxo.getAudioTracks().length);
  }

  function novoPc() {
    return new RTCPeerConnection({ iceServers: ICES });
  }

  function codificar(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let binario = '';
    for (const b of bytes) binario += String.fromCharCode(b);
    return btoa(binario);
  }

  function descodificar(texto) {
    const limpo = String(texto || '').trim().replace(/^RF1-(OFERTA|RESPOSTA)-/i, '').replace(/\s+/g, '');
    if (!limpo) throw new Error('código vazio');
    const binario = atob(limpo);
    const bytes = Uint8Array.from(binario, (c) => c.charCodeAt(0));
    const dados = JSON.parse(new TextDecoder().decode(bytes));
    if (!dados || !dados.sdp) throw new Error('código inválido');
    return dados;
  }

  function esperarICE(pc, limite = LIMITE_ICE) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((ok) => {
      let temporizador = null;
      const terminar = () => {
        pc.removeEventListener('icegatheringstatechange', verificar);
        if (temporizador) clearTimeout(temporizador);
        ok();
      };
      const verificar = () => {
        if (pc.iceGatheringState === 'complete') terminar();
      };
      temporizador = setTimeout(terminar, limite);
      pc.addEventListener('icegatheringstatechange', verificar);
    });
  }

  async function copiar(texto, botao) {
    if (!texto) return;
    try {
      await navigator.clipboard.writeText(texto);
    } catch {
      const area = document.createElement('textarea');
      area.value = texto;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      try {
        document.execCommand('copy');
      } catch {
        /* sem cópia */
      }
      area.remove();
    }
    if (botao) {
      const original = botao.textContent;
      botao.textContent = 'Copiado';
      setTimeout(() => {
        botao.textContent = original;
      }, 1200);
    }
  }

  function aviso(texto, tipo = 'erro') {
    const caixa = el('aviso');
    if (!caixa) return;
    caixa.textContent = texto;
    caixa.className = 'aviso visivel ' + tipo;
  }

  function limparAviso() {
    const caixa = el('aviso');
    if (!caixa) return;
    caixa.textContent = '';
    caixa.className = 'aviso';
  }

  function detalhe(texto) {
    const alvo = el('estado-detalhe');
    if (alvo) alvo.textContent = texto;
  }

  // ------------------------------------------------------------ pintura

  function pintar() {
    const noModoA = estado.modo === 'a';
    el('estado-servidor').textContent = estado.ligado ? 'ligado' : 'desligado';
    el('estado-audio').textContent = temAudio() ? 'a receber' : 'sem áudio';
    el('estado-ouvintes').textContent = String(estado.ouvintes.size);

    el('botao-ligar').disabled = estado.ligado;
    el('botao-desligar').disabled = !estado.ligado;
    el('input-sala').disabled = estado.ligado;

    el('botao-convite').disabled = !(noModoA && estado.ligado && temAudio());
    el('botao-ligar-ficheiro').disabled = !(estado.saida && el('resposta-recebida').value.trim());
    el('botao-aceder').disabled = !(estado.ligado && !noModoA);

    el('passo-a1').classList.toggle('feito', estado.ligado && noModoA);
    el('passo-a2').classList.toggle('feito', Boolean(el('convite-gerado').value));
    el('passo-a3').classList.toggle('feito', Boolean(estado.saida && estado.saida.remoteDescription));
    el('passo-b1').classList.toggle('feito', estado.ligado && !noModoA);
    el('passo-b2').classList.toggle('feito', Boolean(el('resposta-estudio').value));
    el('passo-b3').classList.toggle('feito', temAudio() && !noModoA);
  }

  function pintarOuvintes() {
    el('estado-ouvintes').textContent = String(estado.ouvintes.size);
    const lista = el('lista-ouvintes');
    if (!lista) return;
    lista.textContent = '';
    if (!estado.ouvintes.size) {
      const vazio = document.createElement('li');
      vazio.className = 'vazio';
      vazio.textContent = 'Sem ouvintes ligados.';
      lista.append(vazio);
      return;
    }
    for (const [id, nome] of estado.ouvintes) {
      const item = document.createElement('li');
      if (estado.ligacoes.has(id)) item.classList.add('atual');
      const ponto = document.createElement('span');
      ponto.className = 'ponto';
      ponto.setAttribute('aria-hidden', 'true');
      item.append(ponto, document.createTextNode(nome));
      lista.append(item);
    }
  }

  function definirFluxo(fluxo) {
    estado.fluxo = fluxo && fluxo.getAudioTracks().length ? fluxo : null;
    const monitor = el('monitor');
    if (monitor) monitor.srcObject = estado.fluxo;
    if (temAudio()) {
      detalhe(estado.modo === 'a'
        ? 'Áudio do estúdio a chegar. Já podes gerar o convite para o ficheiro único.'
        : 'Áudio do estúdio a chegar. A ponte já oferece som aos ouvintes desta sala.');
    } else {
      detalhe('Sem áudio do estúdio.');
    }
    pintar();
    if (estado.modo === 'b') ligarTodos();
  }

  // ------------------------------------------------------------ ligações

  function fecharEntrada() {
    const pc = estado.entrada;
    estado.entrada = null;
    estado.pendentesEntrada = [];
    estado.idEmissor = null;
    estado.fluxo = null;
    if (pc) {
      try {
        pc.close();
      } catch {
        /* ignorar */
      }
    }
    if (estado.saida) {
      try {
        estado.saida.close();
      } catch {
        /* ignorar */
      }
      estado.saida = null;
    }
    for (const id of [...estado.ligacoes.keys()]) fecharLigacao(id);
    const monitor = el('monitor');
    if (monitor) monitor.srcObject = null;
    el('convite-gerado').value = '';
    el('copiar-convite').disabled = true;
    el('resposta-estudio').value = '';
    el('copiar-resposta').disabled = true;
    pintar();
  }

  function fecharLigacao(id, pc) {
    const ligacao = estado.ligacoes.get(id);
    if (!ligacao || (pc && ligacao.pc !== pc)) return;
    try {
      ligacao.pc.close();
    } catch {
      /* ignorar */
    }
    estado.ligacoes.delete(id);
    pintarOuvintes();
  }

  /** Liga o áudio de entrada a um ouvinte que entrou na sala (modo B). */
  async function ligarOuvinte(id) {
    if (estado.modo !== 'b' || !temAudio() || estado.ligacoes.has(id)) return;
    const pc = novoPc();
    const ligacao = { pc, pendentes: [] };
    estado.ligacoes.set(id, ligacao);

    for (const faixa of estado.fluxo.getAudioTracks()) pc.addTrack(faixa, estado.fluxo);

    pc.onicecandidate = (evento) => {
      if (evento.candidate) {
        estado.canal?.enviar({ tipo: 'para', para: id, dados: { candidato: evento.candidate } });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fecharLigacao(id, pc);
    };

    try {
      const oferta = await pc.createOffer();
      await pc.setLocalDescription(oferta);
      estado.canal?.enviar({ tipo: 'para', para: id, dados: { sdp: pc.localDescription } });
    } catch {
      fecharLigacao(id, pc);
    }
    pintarOuvintes();
  }

  function ligarTodos() {
    if (estado.modo !== 'b' || !temAudio()) return;
    for (const id of estado.ouvintes.keys()) ligarOuvinte(id);
  }

  // ------------------------------------------------------------ sinalização

  async function sinalEntrada(de, sinal) {
    if (sinal.sdp && sinal.sdp.type === 'offer') {
      fecharEntrada();
      estado.idEmissor = de;
      const pc = novoPc();
      estado.entrada = pc;

      pc.ontrack = (evento) => {
        const fluxo = evento.streams[0] || new MediaStream([evento.track]);
        definirFluxo(fluxo);
      };

      pc.onicecandidate = (evento) => {
        if (evento.candidate && estado.idEmissor) {
          estado.canal?.enviar({ tipo: 'para', para: estado.idEmissor, dados: { candidato: evento.candidate } });
        }
      };

      pc.onconnectionstatechange = () => {
        if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && estado.entrada === pc) {
          fecharEntrada();
        }
      };

      try {
        await pc.setRemoteDescription(sinal.sdp);
        for (const candidato of estado.pendentesEntrada.splice(0)) {
          await pc.addIceCandidate(candidato).catch(() => {});
        }
        const resposta = await pc.createAnswer();
        await pc.setLocalDescription(resposta);
        estado.canal?.enviar({ tipo: 'para', para: estado.idEmissor, dados: { sdp: pc.localDescription } });
        detalhe('A ouvir o estúdio do servidor. Falta oferecer este som ao ficheiro único.');
      } catch {
        aviso('Não foi possível responder ao estúdio do servidor.');
        fecharEntrada();
      }
      pintar();
      return;
    }

    if (sinal.candidato) {
      if (estado.entrada && estado.entrada.remoteDescription) {
        await estado.entrada.addIceCandidate(sinal.candidato).catch(() => {});
      } else {
        estado.pendentesEntrada.push(sinal.candidato);
      }
    }
  }

  async function sinalOuvinte(de, sinal) {
    const ligacao = estado.ligacoes.get(de);
    if (!ligacao) return;
    try {
      if (sinal.sdp) {
        await ligacao.pc.setRemoteDescription(sinal.sdp);
        for (const candidato of ligacao.pendentes.splice(0)) {
          await ligacao.pc.addIceCandidate(candidato).catch(() => {});
        }
      } else if (sinal.candidato) {
        if (ligacao.pc.remoteDescription) await ligacao.pc.addIceCandidate(sinal.candidato).catch(() => {});
        else ligacao.pendentes.push(sinal.candidato);
      }
    } catch {
      /* sinal inválido: ignora */
    }
  }

  function tratarSinal(dados) {
    const sinal = dados.dados || {};
    return estado.modo === 'a' ? sinalEntrada(dados.de, sinal) : sinalOuvinte(dados.de, sinal);
  }

  function tratarMensagem(dados) {
    switch (dados.tipo) {
      case 'bem-vindo':
        el('estado-servidor').textContent = 'ligado';
        detalhe(estado.modo === 'a'
          ? 'À espera do estúdio do servidor na sala «' + dados.sala + '».'
          : 'És o emissor da sala «' + dados.sala + '». Cola agora o convite do estúdio do ficheiro único.');
        break;
      case 'emissor-presente':
        detalhe('Estúdio encontrado, a negociar o áudio…');
        break;
      case 'sem-emissor':
        detalhe('Ainda não há estúdio no servidor nesta sala.');
        break;
      case 'emissor-saiu':
        fecharEntrada();
        detalhe('O estúdio do servidor saiu. Fica ligado: retoma quando ele voltar.');
        break;
      case 'ouvinte-entrou':
        estado.ouvintes.set(dados.id, dados.nome || 'Ouvinte');
        pintarOuvintes();
        ligarOuvinte(dados.id);
        break;
      case 'ouvinte-saiu':
        estado.ouvintes.delete(dados.id);
        fecharLigacao(dados.id);
        pintarOuvintes();
        break;
      case 'de':
        tratarSinal(dados);
        break;
      case 'erro':
        if (dados.codigo === 'emissor-ocupado' && estado.modo === 'b' && estado.ligado) {
          // A sala ainda tem o socket antigo registado: espera e volta a tentar.
          aviso('A sala «' + estado.sala + '» já tem um emissor — pode ser a ligação anterior a fechar. A tentar de novo em 5 s.', 'info');
          el('estado-servidor').textContent = 'à espera da sala';
          if (estado.canal) {
            estado.canal.fechar();
            estado.canal = null;
          }
          setTimeout(() => {
            if (estado.ligado) abrirCanal(estado.sala);
          }, 5000);
          break;
        }
        aviso(dados.mensagem || 'A sala recusou a ligação.');
        sair();
        break;
      default:
        break;
    }
    pintar();
  }

  // ------------------------------------------------------------ modo A

  async function gerarConvite() {
    if (!temAudio()) {
      return aviso('Ainda não há áudio do estúdio do servidor. Liga-te à sala do estúdio e espera que ele entre no ar.');
    }
    if (estado.saida) {
      try {
        estado.saida.close();
      } catch {
        /* ignorar */
      }
      estado.saida = null;
    }

    const pc = novoPc();
    estado.saida = pc;
    for (const faixa of estado.fluxo.getAudioTracks()) pc.addTrack(faixa, estado.fluxo);

    pc.onconnectionstatechange = () => {
      if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && estado.saida === pc) {
        estado.saida = null;
        pintar();
      }
    };

    try {
      const oferta = await pc.createOffer();
      await pc.setLocalDescription(oferta);
      await esperarICE(pc);
      const codigo = 'RF1-OFERTA-' + codificar({ sdp: pc.localDescription, criado: Date.now() });
      el('convite-gerado').value = codigo;
      el('copiar-convite').disabled = false;
      detalhe('Convite pronto (' + Math.round(codigo.length / 1024) + ' KB). Cola-o no ouvinte do ficheiro único.');
      aviso('Convite gerado. Cola-o em «Colar o convite do estúdio» no ficheiro único e traz de volta a resposta.', 'info');
    } catch {
      aviso('Não foi possível gerar o convite.');
    }
    pintar();
  }

  async function ligarFicheiro() {
    if (!estado.saida) return aviso('Gera primeiro o convite para o ficheiro único.');
    let dados;
    try {
      dados = descodificar(el('resposta-recebida').value);
    } catch {
      return aviso('O código de resposta não parece válido. Confirma que colaste tudo.');
    }
    if (!dados.sdp || dados.sdp.type !== 'answer') return aviso('Esse código não é uma resposta de ouvinte.');

    try {
      await estado.saida.setRemoteDescription(dados.sdp);
      el('resposta-recebida').value = '';
      detalhe('Ouvinte do ficheiro único ligado. Gera novo convite para outro ouvinte.');
      aviso('Ouvinte ligado. O som já segue para o ficheiro único.', 'info');
    } catch {
      aviso('Não foi possível ligar este ouvinte. Pede-lhe um convite novo.');
    }
    pintar();
  }

  // ------------------------------------------------------------ modo B

  async function acederConvite() {
    let dados;
    try {
      dados = descodificar(el('convite-estudio').value);
    } catch {
      return aviso('O convite não parece válido. Confirma que colaste o código completo.');
    }
    if (!dados.sdp || dados.sdp.type !== 'offer') return aviso('Esse código não é um convite de estúdio.');

    fecharEntrada();
    const pc = novoPc();
    estado.entrada = pc;

    pc.ontrack = (evento) => {
      const fluxo = evento.streams[0] || new MediaStream([evento.track]);
      definirFluxo(fluxo);
    };

    pc.onconnectionstatechange = () => {
      if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && estado.entrada === pc) {
        fecharEntrada();
        detalhe('A ponte perdeu o estúdio do ficheiro único. Pede um convite novo.');
      }
    };

    try {
      await pc.setRemoteDescription(dados.sdp);
      const resposta = await pc.createAnswer();
      await pc.setLocalDescription(resposta);
      await esperarICE(pc);
      const codigo = 'RF1-RESPOSTA-' + codificar({ sdp: pc.localDescription });
      el('resposta-estudio').value = codigo;
      el('copiar-resposta').disabled = false;
      detalhe('Resposta pronta (' + Math.round(codigo.length / 1024) + ' KB). Cola-a no estúdio do ficheiro único.');
      aviso('Resposta gerada. Cola-a no estúdio do ficheiro único e clica em «Ligar este ouvinte».', 'info');
    } catch {
      aviso('Não foi possível aceitar o convite.');
      fecharEntrada();
    }
    pintar();
  }

  // ------------------------------------------------------------ entrar / sair

  function abrirCanal(sala) {
    estado.canal = criarCanal({
      sala,
      papel: estado.modo === 'a' ? 'ouvinte' : 'emissor',
      nome: 'Ponte',
      reconectar: true,
      aoMensagem: tratarMensagem,
      aoFechar: () => {
        if (estado.ligado) el('estado-servidor').textContent = 'a reconectar…';
      },
      aoFalha: () => aviso('Não foi possível abrir a ligação ao servidor.'),
    });
  }

  function entrar() {
    if (estado.ligado) return;
    if (!window.RTCPeerConnection) return aviso('Este browser não suporta WebRTC.');

    const sala = (el('input-sala').value || SALA_POR_OMISSAO[estado.modo]).trim();
    estado.ligado = true;
    estado.sala = sala;
    limparAviso();

    const url = new URL(location.href);
    url.searchParams.set('sala', sala);
    url.searchParams.set('modo', estado.modo);
    history.replaceState(null, '', url);

    el('estado-servidor').textContent = 'a ligar…';
    detalhe(estado.modo === 'a'
      ? 'A entrar na sala «' + sala + '» como ouvinte.'
      : 'A entrar na sala «' + sala + '» como emissor.');

    abrirCanal(sala);
    pintar();
  }

  function sair() {
    estado.ligado = false;
    estado.sala = '';
    if (estado.canal) {
      estado.canal.fechar();
      estado.canal = null;
    }
    fecharEntrada();
    estado.ouvintes.clear();
    pintarOuvintes();

    el('convite-gerado').value = '';
    el('resposta-recebida').value = '';
    el('convite-estudio').value = '';
    el('resposta-estudio').value = '';
    el('copiar-convite').disabled = true;
    el('copiar-resposta').disabled = true;
    el('estado-servidor').textContent = 'desligado';
    detalhe('Escolhe o modo e liga ao servidor.');
    pintar();
  }

  function mudarModo(modo) {
    if (modo === estado.modo) return;
    if (estado.ligado) sair();
    estado.modo = modo;
    const noModoA = modo === 'a';
    el('painel-a').hidden = !noModoA;
    el('painel-b').hidden = noModoA;
    el('cartao-ouvintes').hidden = noModoA;
    el('input-sala').value = SALA_POR_OMISSAO[modo];
    el('nota-sala').textContent = noModoA
      ? 'No modo A é a sala do estúdio do servidor. A ponte entra como ouvinte.'
      : 'No modo B a ponte passa a ser o emissor desta sala: usa uma sala livre (ex.: «ponte»), senão o estúdio do servidor é recusado.';
    detalhe('Escolhe o modo e liga ao servidor.');
    pintar();
  }

  // ------------------------------------------------------------ arranque

  if (!window.RTCPeerConnection) {
    aviso('Este browser não suporta WebRTC.');
  }

  estado.modo = parametro('modo', 'a') === 'b' ? 'b' : 'a';
  el('input-sala').value = parametro('sala', SALA_POR_OMISSAO[estado.modo]);
  el('painel-a').hidden = estado.modo !== 'a';
  el('painel-b').hidden = estado.modo === 'a';
  el('cartao-ouvintes').hidden = estado.modo === 'a';

  for (const radio of document.querySelectorAll('input[name="modo"]')) {
    radio.checked = radio.value === estado.modo;
    radio.addEventListener('change', () => {
      if (radio.checked) mudarModo(radio.value);
    });
  }

  el('botao-ligar')?.addEventListener('click', entrar);
  el('botao-desligar')?.addEventListener('click', sair);
  el('botao-convite')?.addEventListener('click', gerarConvite);
  el('botao-ligar-ficheiro')?.addEventListener('click', ligarFicheiro);
  el('botao-aceder')?.addEventListener('click', acederConvite);
  el('copiar-convite')?.addEventListener('click', () => copiar(el('convite-gerado').value, el('copiar-convite')));
  el('copiar-resposta')?.addEventListener('click', () => copiar(el('resposta-estudio').value, el('copiar-resposta')));
  el('resposta-recebida')?.addEventListener('input', pintar);

  window.addEventListener('beforeunload', () => {
    if (estado.ligado) sair();
  });

  pintarOuvintes();
  pintar();
})();
