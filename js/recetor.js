'use strict';

// Recetor: liga-se à sala e reproduz o áudio que o emissor envia por WebRTC.
(() => {
  const { el, formatoTempo } = Radio;

  const estado = {
    ativo: false,
    canal: null,
    pc: null,
    pendentes: [],
    emissor: null,
    inicio: 0,
    relogio: null,
    querOuvir: false,
    aTocar: false,
  };

  const ICES = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const audio = el('saida');

  function pintarEstado(principal, detalhe, classe) {
    const alvo = el('estado');
    if (alvo) alvo.textContent = principal;
    const sub = el('estado-detalhe');
    if (sub) sub.textContent = detalhe || '';
    document.body.classList.remove('a-tocar', 'a-espera', 'offline');
    if (classe) document.body.classList.add(classe);
  }

  function pintarRelogio() {
    const alvo = el('tempo');
    if (alvo) alvo.textContent = estado.aTocar ? formatoTempo((Date.now() - estado.inicio) / 1000) : '0:00';
  }

  function mostrarBotaoTocar(mostrar) {
    const botao = el('botao-tocar');
    if (botao) botao.hidden = !mostrar;
  }

  async function tentarTocar() {
    if (!audio || !audio.srcObject) return;
    try {
      await audio.play();
      estado.aTocar = true;
      mostrarBotaoTocar(false);
      pintarEstado('NO AR', 'A receber o áudio do emissor', 'a-tocar');
    } catch {
      estado.aTocar = false;
      mostrarBotaoTocar(true);
      pintarEstado('PRONTO', 'Clica em "Ouvir agora" para começar', 'a-espera');
    }
  }

  function fecharLigacao() {
    if (estado.pc) {
      try {
        estado.pc.close();
      } catch {
        /* ignorar */
      }
      estado.pc = null;
    }
    estado.pendentes = [];
    if (audio) audio.srcObject = null;
    estado.aTocar = false;
    mostrarBotaoTocar(false);
    if (estado.relogio) {
      clearInterval(estado.relogio);
      estado.relogio = null;
    }
    pintarRelogio();
  }

  async function receberOferta(descricao) {
    fecharLigacao();

    const pc = new RTCPeerConnection({ iceServers: ICES });
    estado.pc = pc;

    const fluxo = new MediaStream();

    pc.ontrack = (evento) => {
      fluxo.addTrack(evento.track);
      if (audio) audio.srcObject = fluxo;
      estado.inicio = Date.now();
      if (!estado.relogio) estado.relogio = setInterval(pintarRelogio, 1000);
      if (estado.querOuvir) tentarTocar();
      else pintarEstado('PRONTO', 'Clica em "Ouvir agora" para começar', 'a-espera');
    };

    pc.onicecandidate = (evento) => {
      if (evento.candidate && estado.emissor) {
        estado.canal?.enviar({ tipo: 'para', para: estado.emissor, dados: { candidato: evento.candidate } });
      }
    };

    try {
      await pc.setRemoteDescription(descricao);
      for (const candidato of estado.pendentes.splice(0)) {
        await pc.addIceCandidate(candidato).catch(() => {});
      }
      const resposta = await pc.createAnswer();
      await pc.setLocalDescription(resposta);
      if (estado.emissor) {
        estado.canal?.enviar({ tipo: 'para', para: estado.emissor, dados: { sdp: pc.localDescription } });
      }
    } catch {
      pintarEstado('ERRO', 'Não foi possível responder ao emissor', 'a-espera');
    }
  }

  function tratarSinal(dados) {
    const sinal = dados.dados || {};
    estado.emissor = dados.de;
    if (sinal.sdp && sinal.sdp.type === 'offer') {
      receberOferta(sinal.sdp);
    } else if (sinal.candidato) {
      if (estado.pc && estado.pc.remoteDescription) {
        estado.pc.addIceCandidate(sinal.candidato).catch(() => {});
      } else {
        estado.pendentes.push(sinal.candidato);
      }
    }
  }

  function tratarMensagem(dados) {
    switch (dados.tipo) {
      case 'bem-vindo':
        pintarEstado('A LIGAR…', 'Sala "' + dados.sala + '"', 'a-espera');
        break;
      case 'emissor-presente':
        pintarEstado('A LIGAR…', 'Emissor encontrado, a negociar áudio', 'a-espera');
        break;
      case 'sem-emissor':
        pintarEstado('SEM EMISSOR', 'Aguardando que a estação entre no ar', 'a-espera');
        break;
      case 'emissor-saiu':
        fecharLigacao();
        pintarEstado('EMISSOR SAIU', 'Fica ligado: voltamos ao ar em breve', 'a-espera');
        break;
      case 'de':
        tratarSinal(dados);
        break;
      case 'erro':
        pintarEstado('ERRO', dados.mensagem || 'A sala recusou a ligação', 'offline');
        break;
      default:
        break;
    }
  }

  function entrar() {
    if (estado.ativo) return;
    estado.ativo = true;
    estado.querOuvir = true;

    const sala = (el('input-sala').value || 'radiofilipe').trim();
    const url = new URL(location.href);
    url.searchParams.set('sala', sala);
    history.replaceState(null, '', url);

    const botaoEntrar = el('botao-entrar');
    if (botaoEntrar) botaoEntrar.disabled = true;
    const botaoSair = el('botao-sair');
    if (botaoSair) botaoSair.disabled = false;
    if (el('input-sala')) el('input-sala').disabled = true;

    pintarEstado('A LIGAR…', 'A contactar o servidor', 'a-espera');

    estado.canal = Radio.criarCanal({
      sala,
      papel: 'ouvinte',
      nome: (el('input-nome')?.value || 'Ouvinte').trim(),
      reconectar: true,
      aoMensagem: tratarMensagem,
      aoFechar: () => {
        if (estado.ativo) pintarEstado('A RECONECTAR…', 'Ligação ao servidor perdida', 'a-espera');
      },
      aoFalha: () => pintarEstado('ERRO', 'Não foi possível abrir a ligação ao servidor', 'offline'),
    });
  }

  function sair() {
    estado.ativo = false;
    estado.querOuvir = false;
    if (estado.canal) {
      estado.canal.fechar();
      estado.canal = null;
    }
    fecharLigacao();
    const botaoEntrar = el('botao-entrar');
    if (botaoEntrar) botaoEntrar.disabled = false;
    const botaoSair = el('botao-sair');
    if (botaoSair) botaoSair.disabled = true;
    if (el('input-sala')) el('input-sala').disabled = false;
    pintarEstado('DESLIGADO', 'Entra na sala para ouvir a rádio', 'offline');
  }

  // ------------------------------------------------------------- arranque

  const salaPedida = Radio.parametro('sala', 'radiofilipe');
  if (el('input-sala')) el('input-sala').value = salaPedida;

  el('botao-entrar')?.addEventListener('click', entrar);
  el('botao-sair')?.addEventListener('click', sair);
  el('botao-tocar')?.addEventListener('click', () => {
    estado.querOuvir = true;
    tentarTocar();
  });

  el('volume')?.addEventListener('input', (evento) => {
    if (audio) audio.volume = Number(evento.target.value) / 100;
    const rotulo = el('volume-valor');
    if (rotulo) rotulo.textContent = evento.target.value + '%';
  });

  if (audio) audio.volume = Number(el('volume')?.value || 80) / 100;

  window.addEventListener('beforeunload', () => {
    if (estado.ativo) sair();
  });

  pintarEstado('DESLIGADO', 'Entra na sala para ouvir a rádio', 'offline');
  pintarRelogio();

  if (!window.RTCPeerConnection) {
    pintarEstado('SEM SUPORTE', 'Este browser não suporta WebRTC', 'offline');
  }
})();
