'use strict';

// Utilitários partilhados pelas páginas da Rádio Filipe.
window.Radio = (() => {
  function el(id) {
    return document.getElementById(id);
  }

  function urlWebSocket() {
    const protocolo = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return protocolo + '//' + location.host + '/ws';
  }

  function parametro(nome, padrao) {
    const valor = new URLSearchParams(location.search).get(nome);
    return valor && valor.trim() ? valor.trim() : padrao;
  }

  function formatoTempo(segundos) {
    const total = Math.max(0, Math.floor(segundos));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const dois = (n) => String(n).padStart(2, '0');
    return h > 0 ? h + ':' + dois(m) + ':' + dois(s) : m + ':' + dois(s);
  }

  /**
   * Canal de sinalização com a sala.
   * Reconecta sozinho (com espera crescente) enquanto `fechar()` não for chamado.
   */
  function criarCanal(opcoes) {
    const { sala, papel, nome, reconectar = true } = opcoes;
    let ws = null;
    let ativo = true;
    let tentativas = 0;
    let temporizador = null;

    const canal = {
      get pronto() {
        return Boolean(ws && ws.readyState === WebSocket.OPEN);
      },
      enviar(mensagem) {
        if (!canal.pronto) return false;
        ws.send(JSON.stringify(mensagem));
        return true;
      },
      fechar() {
        ativo = false;
        clearTimeout(temporizador);
        if (ws) {
          try {
            ws.close(1000, 'sair');
          } catch {
            /* ignorar */
          }
        }
      },
    };

    function abrir() {
      if (!ativo) return;
      try {
        ws = new WebSocket(urlWebSocket());
      } catch {
        opcoes.aoFalha?.();
        return;
      }

      ws.onopen = () => {
        tentativas = 0;
        ws.send(JSON.stringify({ tipo: 'ola', sala, papel, nome }));
        opcoes.aoAbrir?.();
      };

      ws.onmessage = (evento) => {
        let dados;
        try {
          dados = JSON.parse(evento.data);
        } catch {
          return;
        }
        if (dados && typeof dados === 'object') opcoes.aoMensagem?.(dados);
      };

      ws.onclose = () => {
        ws = null;
        opcoes.aoFechar?.();
        if (!ativo || !reconectar) return;
        const espera = Math.min(8000, 500 * 2 ** tentativas++);
        temporizador = setTimeout(abrir, espera);
      };
    }

    abrir();
    return canal;
  }

  return { el, urlWebSocket, parametro, formatoTempo, criarCanal };
})();
