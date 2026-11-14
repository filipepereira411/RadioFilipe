'use strict';

// Página inicial: estado ao vivo da estação.
(() => {
  const { el } = Radio;

  const estadoSala = el('estado-sala');
  const contador = el('contador-ouvintes');
  const lista = el('lista-salas');
  const atualizado = el('atualizado');
  const seloSala = el('selo-sala');

  const SALA_PRINCIPAL = 'radiofilipe';

  function pintarSelo(noAr) {
    document.body.classList.toggle('no-ar', noAr);
    if (seloSala) {
      seloSala.textContent = noAr ? 'NO AR' : 'OFFLINE';
      seloSala.classList.toggle('ativo', noAr);
    }
  }

  function pintarSalas(salas) {
    if (!lista) return;
    lista.innerHTML = '';
    if (!salas.length) {
      const vazio = document.createElement('li');
      vazio.className = 'vazio';
      vazio.textContent = 'Nenhuma sala ativa. Entra como emissor para abrir a estação.';
      lista.append(vazio);
      return;
    }
    for (const sala of salas) {
      const item = document.createElement('li');
      const nome = document.createElement('span');
      nome.className = 'sala-nome';
      nome.textContent = sala.nome;
      const info = document.createElement('span');
      info.className = 'sala-info';
      info.textContent = sala.noAr
        ? 'no ar · ' + sala.ouvintes + (sala.ouvintes === 1 ? ' ouvinte' : ' ouvintes')
        : 'sem emissor · ' + sala.ouvintes + ' à espera';
      item.append(nome, info);
      if (sala.noAr) item.classList.add('ativa');
      lista.append(item);
    }
  }

  async function atualizar() {
    try {
      const resposta = await fetch('/api/estado', { cache: 'no-store' });
      if (!resposta.ok) throw new Error('HTTP ' + resposta.status);
      const dados = await resposta.json();
      const principal = dados.salas.find((s) => s.nome === SALA_PRINCIPAL) || null;

      pintarSelo(Boolean(principal && principal.noAr));
      if (estadoSala) {
        estadoSala.textContent = principal && principal.noAr ? 'Transmissão em direto' : 'Estação fora do ar';
      }
      if (contador) contador.textContent = String(principal ? principal.ouvintes : 0);
      pintarSalas(dados.salas);
      if (atualizado) {
        atualizado.textContent = new Date(dados.agora).toLocaleTimeString('pt-PT');
      }
    } catch {
      pintarSelo(false);
      if (estadoSala) estadoSala.textContent = 'Servidor desligado';
      if (atualizado) atualizado.textContent = '—';
    }
  }

  atualizar();
  setInterval(atualizar, 5000);
})();
