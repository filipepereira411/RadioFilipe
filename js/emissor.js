'use strict';

// Estúdio: capta o áudio (microfone ou playlist) e envia-o aos ouvintes por WebRTC.
(() => {
  const { el, formatoTempo } = Radio;

  const estado = {
    noAr: false,
    canal: null,
    contexto: null,
    destino: null,
    analisador: null,
    animacao: null,
    nivel: 0,
    entradaMusica: null,
    ganho: null,
    elementoMusica: el('audio-musica'),
    streamMicrofone: null,
    streamMusica: null,
    streamEnvio: null,
    ligacoes: new Map(),
    ouvintes: new Map(),
    playlist: [],
    indice: 0,
    urlAtual: null,
    inicio: 0,
    relogio: null,
  };

  const ICES = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

  // ------------------------------------------------------------- interface

  const barras = [];
  (function criarBarras() {
    const caixa = el('vu');
    if (!caixa) return;
    for (let i = 0; i < 20; i++) {
      const barra = document.createElement('span');
      caixa.append(barra);
      barras.push(barra);
    }
  })();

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

  function pintarEstado(principal, detalhe) {
    const alvo = el('estado');
    if (alvo) alvo.textContent = principal;
    const sub = el('estado-detalhe');
    if (sub) sub.textContent = detalhe || '';
    document.body.classList.toggle('no-ar', estado.noAr);
  }

  function pintarOuvintes() {
    const total = estado.ouvintes.size;
    const contador = el('contador-ouvintes');
    if (contador) contador.textContent = String(total);

    const lista = el('lista-ouvintes');
    if (!lista) return;
    lista.innerHTML = '';
    if (!total) {
      const vazio = document.createElement('li');
      vazio.className = 'vazio';
      vazio.textContent = estado.noAr ? 'Ainda sem ouvintes.' : 'Entra no ar para receber ouvintes.';
      lista.append(vazio);
      return;
    }
    for (const [id, nome] of estado.ouvintes) {
      const item = document.createElement('li');
      item.dataset.id = id;
      const ponto = document.createElement('span');
      ponto.className = 'ponto';
      item.append(ponto, document.createTextNode(nome));
      lista.append(item);
    }
  }

  function atualizarRelogio() {
    const alvo = el('tempo-no-ar');
    if (!alvo) return;
    alvo.textContent = estado.noAr ? formatoTempo((Date.now() - estado.inicio) / 1000) : '0:00';
  }

  function atualizarMedidor() {
    const ativas = Math.round(estado.nivel * barras.length);
    barras.forEach((barra, i) => barra.classList.toggle('ativa', i < ativas));
  }

  function animarMedidor() {
    if (estado.animacao || !estado.analisador) return;
    const amostras = new Uint8Array(estado.analisador.fftSize);

    const passo = () => {
      if (!estado.analisador) {
        estado.animacao = null;
        estado.nivel = 0;
        atualizarMedidor();
        return;
      }
      estado.analisador.getByteTimeDomainData(amostras);
      let soma = 0;
      for (let i = 0; i < amostras.length; i++) {
        const desvio = (amostras[i] - 128) / 128;
        soma += desvio * desvio;
      }
      const rms = Math.sqrt(soma / amostras.length);
      estado.nivel = Math.min(1, rms * 3.4);
      atualizarMedidor();
      estado.animacao = requestAnimationFrame(passo);
    };

    estado.animacao = requestAnimationFrame(passo);
  }

  // ------------------------------------------------------------- áudio

  function garantirContexto() {
    if (estado.contexto) return estado.contexto;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    estado.contexto = new Ctx();
    return estado.contexto;
  }

  function ligarMedidor(origem) {
    const contexto = garantirContexto();
    const analisador = contexto.createAnalyser();
    analisador.fftSize = 256;
    analisador.smoothingTimeConstant = 0.7;
    if (origem instanceof MediaStream) {
      contexto.createMediaStreamSource(origem).connect(analisador);
    } else {
      origem.connect(analisador);
    }
    estado.analisador = analisador;
    animarMedidor();
  }

  async function prepararMicrofone() {
    const jaVivo = estado.streamMicrofone && estado.streamMicrofone.getAudioTracks().some((t) => t.readyState === 'live');
    if (jaVivo) return estado.streamMicrofone;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('este browser não expõe o microfone (precisa de http://localhost ou https)');
    }
    estado.streamMicrofone = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    ligarMedidor(estado.streamMicrofone);
    return estado.streamMicrofone;
  }

  function prepararMusica() {
    if (estado.streamMusica) return estado.streamMusica;
    const contexto = garantirContexto();
    estado.elementoMusica.loop = false;
    estado.entradaMusica = contexto.createMediaElementSource(estado.elementoMusica);
    estado.ganho = contexto.createGain();
    estado.destino = contexto.createMediaStreamDestination();

    estado.entradaMusica.connect(estado.ganho);
    estado.ganho.connect(contexto.destination); // o locutor ouve
    estado.ganho.connect(estado.destino); // e os ouvintes também
    estado.streamMusica = estado.destino.stream;

    ligarMedidor(estado.entradaMusica);
    return estado.streamMusica;
  }

  function aplicarVolume() {
    const valor = Number(el('volume') ? el('volume').value : 80) / 100;
    if (estado.ganho) estado.ganho.gain.value = valor;
  }

  function renderPlaylist() {
    const lista = el('lista-faixas');
    if (lista) {
      lista.innerHTML = '';
      if (!estado.playlist.length) {
        const vazio = document.createElement('li');
        vazio.className = 'vazio';
        vazio.textContent = 'Nenhum ficheiro carregado.';
        lista.append(vazio);
      }
      estado.playlist.forEach((ficheiro, i) => {
        const item = document.createElement('li');
        item.textContent = ficheiro.name;
        item.title = ficheiro.name;
        if (i === estado.indice && estado.noAr) item.classList.add('atual');
        lista.append(item);
      });
    }
    const atual = el('faixa-atual');
    if (atual) {
      atual.textContent = estado.playlist.length ? estado.playlist[estado.indice].name : 'Sem faixa';
    }
  }

  function tocarFaixa(indice) {
    if (!estado.playlist.length) return;
    estado.indice = (indice + estado.playlist.length) % estado.playlist.length;
    const ficheiro = estado.playlist[estado.indice];
    if (estado.urlAtual) URL.revokeObjectURL(estado.urlAtual);
    estado.urlAtual = URL.createObjectURL(ficheiro);
    estado.elementoMusica.src = estado.urlAtual;
    estado.elementoMusica.play().catch(() => {
      aviso('O browser bloqueou a reprodução. Clica de novo em "Entrar no ar".', 'aviso');
    });
    renderPlaylist();
  }

  // ------------------------------------------------------------- WebRTC (emissor → ouvinte)

  async function ligarOuvinte(id) {
    if (!estado.noAr || !estado.streamEnvio || estado.ligacoes.has(id)) return;

    const pc = new RTCPeerConnection({ iceServers: ICES });
    const ligacao = { pc, pendentes: [] };
    estado.ligacoes.set(id, ligacao);

    for (const faixa of estado.streamEnvio.getAudioTracks()) {
      const transmissor = pc.addTrack(faixa, estado.streamEnvio);
      try {
        const parametros = transmissor.getParameters();
        if (!parametros.encodings || !parametros.encodings.length) parametros.encodings = [{}];
        parametros.encodings[0].maxBitrate = 128000;
        await transmissor.setParameters(parametros);
      } catch {
        /* alguns browsers não permitem; segue com o valor por omissão */
      }
    }

    pc.onicecandidate = (evento) => {
      if (evento.candidate) {
        estado.canal?.enviar({ tipo: 'para', para: id, dados: { candidato: evento.candidate } });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fecharLigacao(id);
    };

    try {
      const oferta = await pc.createOffer();
      await pc.setLocalDescription(oferta);
      estado.canal?.enviar({ tipo: 'para', para: id, dados: { sdp: pc.localDescription } });
    } catch {
      fecharLigacao(id);
    }
  }

  function fecharLigacao(id) {
    const ligacao = estado.ligacoes.get(id);
    if (!ligacao) return;
    try {
      ligacao.pc.close();
    } catch {
      /* ignorar */
    }
    estado.ligacoes.delete(id);
  }

  async function tratarSinal(dados) {
    const ligacao = estado.ligacoes.get(dados.de);
    if (!ligacao) return;
    const sinal = dados.dados || {};
    try {
      if (sinal.sdp) {
        await ligacao.pc.setRemoteDescription(sinal.sdp);
        for (const candidato of ligacao.pendentes.splice(0)) {
          await ligacao.pc.addIceCandidate(candidato).catch(() => {});
        }
      } else if (sinal.candidato) {
        if (ligacao.pc.remoteDescription) await ligacao.pc.addIceCandidate(sinal.candidato);
        else ligacao.pendentes.push(sinal.candidato);
      }
    } catch {
      /* sinal inválido: ignora */
    }
  }

  // ------------------------------------------------------------- sinalização

  function tratarMensagem(dados) {
    switch (dados.tipo) {
      case 'bem-vindo':
        pintarEstado('NO AR', 'Sala "' + dados.sala + '" · à espera de ouvintes');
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
        aviso(dados.mensagem || 'A sala rejeitou a ligação.');
        sairDoAr();
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------- entrar / sair

  function fonteEscolhida() {
    const escolhida = document.querySelector('input[name="fonte"]:checked');
    return escolhida ? escolhida.value : 'microfone';
  }

  function bloquearConfiguracao(bloquear) {
    for (const id of ['input-sala', 'input-nome', 'ficheiros', 'botao-escolher']) {
      const campo = el(id);
      if (campo) campo.disabled = bloquear;
    }
    for (const radio of document.querySelectorAll('input[name="fonte"]')) radio.disabled = bloquear;
    const botaoEntrar = el('botao-entrar');
    if (botaoEntrar) botaoEntrar.disabled = bloquear;
    const botaoSair = el('botao-sair');
    if (botaoSair) botaoSair.disabled = !bloquear;
  }

  async function entrarNoAr() {
    if (estado.noAr) return;
    limparAviso();

    const sala = (el('input-sala').value || 'radiofilipe').trim();
    const nome = (el('input-nome').value || 'Locutor').trim();
    const fonte = fonteEscolhida();

    if (fonte === 'playlist' && !estado.playlist.length) {
      return aviso('Escolhe pelo menos um ficheiro de música antes de entrar no ar.');
    }

    const botaoEntrar = el('botao-entrar');

    try {
      if (fonte === 'microfone') {
        estado.streamEnvio = await prepararMicrofone();
      } else {
        estado.streamEnvio = prepararMusica();
        await estado.contexto.resume();
        aplicarVolume();
        tocarFaixa(estado.indice);
      }
    } catch (erro) {
      return aviso('Sem acesso ao áudio: ' + (erro.message || erro.name));
    }

    estado.noAr = true;
    estado.inicio = Date.now();
    estado.ouvintes.clear();
    pintarOuvintes();
    pintarEstado('A LIGAR…', 'A contactar o servidor');
    bloquearConfiguracao(true);
    if (botaoEntrar) botaoEntrar.textContent = 'No ar';

    estado.relogio = setInterval(atualizarRelogio, 1000);
    atualizarRelogio();

    estado.canal = Radio.criarCanal({
      sala,
      papel: 'emissor',
      nome,
      reconectar: true,
      aoFalha: () => aviso('Não foi possível abrir a ligação ao servidor.'),
      aoMensagem: tratarMensagem,
      aoFechar: () => pintarEstado('A RECONECTAR…', 'Ligação ao servidor perdida'),
    });

    atualizarUrl(sala);
  }

  function sairDoAr() {
    for (const id of [...estado.ligacoes.keys()]) fecharLigacao(id);
    if (estado.canal) {
      estado.canal.fechar();
      estado.canal = null;
    }
    if (estado.relogio) {
      clearInterval(estado.relogio);
      estado.relogio = null;
    }
    estado.elementoMusica.pause();
    if (estado.streamMicrofone) {
      for (const faixa of estado.streamMicrofone.getTracks()) faixa.stop();
      estado.streamMicrofone = null;
    }
    estado.analisador = null;
    estado.streamEnvio = null;
    estado.noAr = false;
    estado.ouvintes.clear();
    estado.inicio = 0;
    cancelAnimationFrame(estado.animacao || 0);
    estado.animacao = null;
    estado.nivel = 0;
    atualizarMedidor();
    pintarOuvintes();
    pintarEstado('OFFLINE', 'Pronto para entrar no ar');
    bloquearConfiguracao(false);
    const botaoEntrar = el('botao-entrar');
    if (botaoEntrar) botaoEntrar.textContent = 'Entrar no ar';
    atualizarRelogio();
  }

  function atualizarUrl(sala) {
    const url = new URL(location.href);
    url.searchParams.set('sala', sala);
    history.replaceState(null, '', url);
    const ligacao = el('ligacao-rapida');
    if (ligacao) {
      const destino = new URL('recetor.html', location.href);
      destino.searchParams.set('sala', sala);
      ligacao.href = destino.toString();
      ligacao.textContent = destino.toString();
    }
  }

  // ------------------------------------------------------------- arranque

  const salaPedida = Radio.parametro('sala', 'radiofilipe');
  if (el('input-sala')) el('input-sala').value = salaPedida;
  atualizarUrl(salaPedida);

  el('botao-entrar')?.addEventListener('click', entrarNoAr);
  el('botao-sair')?.addEventListener('click', sairDoAr);
  el('volume')?.addEventListener('input', aplicarVolume);

  el('ficheiros')?.addEventListener('change', (evento) => {
    const escolhidos = [...evento.target.files].filter(
      (f) => f.type.startsWith('audio/') || /\.(mp3|ogg|wav|m4a|aac|flac|opus)$/i.test(f.name)
    );
    if (!escolhidos.length) return aviso('Nenhum ficheiro de áudio válido.');
    estado.playlist = escolhidos;
    estado.indice = 0;
    limparAviso();
    if (estado.noAr) tocarFaixa(0);
    else renderPlaylist();
  });

  el('botao-anterior')?.addEventListener('click', () => {
    if (estado.noAr) tocarFaixa(estado.indice - 1);
  });
  el('botao-seguinte')?.addEventListener('click', () => {
    if (estado.noAr) tocarFaixa(estado.indice + 1);
  });

  estado.elementoMusica?.addEventListener('ended', () => {
    if (estado.noAr) tocarFaixa(estado.indice + 1);
  });

  for (const radio of document.querySelectorAll('input[name="fonte"]')) {
    radio.addEventListener('change', () => {
      const playlist = fonteEscolhida() === 'playlist';
      el('painel-playlist')?.classList.toggle('oculto', !playlist);
      el('painel-microfone')?.classList.toggle('oculto', playlist);
    });
  }

  window.addEventListener('beforeunload', () => {
    if (estado.noAr) sairDoAr();
  });

  renderPlaylist();
  pintarOuvintes();
  atualizarRelogio();
  pintarEstado('OFFLINE', 'Pronto para entrar no ar');
  bloquearConfiguracao(false);

  if (!window.RTCPeerConnection) {
    aviso('Este browser não suporta WebRTC. Usa Chrome, Edge ou Firefox recentes.', 'aviso');
  }
})();
