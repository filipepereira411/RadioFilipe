'use strict';

// Página inicial: estado ao vivo da estação, cartão "no ar" e grelha do dia.
(() => {
  const { el } = Radio;

  const estadoSala = el('estado-sala');
  const contador = el('contador-ouvintes');
  const lista = el('lista-salas');
  const atualizado = el('atualizado');
  const seloSala = el('selo-sala');
  const vivoEtiqueta = el('vivo-etiqueta');
  const vivoTitulo = el('vivo-titulo');
  const vivoDescricao = el('vivo-descricao');
  const barraEstado = el('barra-estado');

  const SALA_PRINCIPAL = 'radiofilipe';

  function pintarSelo(noAr) {
    document.body.classList.toggle('no-ar', noAr);
    if (seloSala) {
      seloSala.textContent = noAr ? 'NO AR' : 'OFFLINE';
      seloSala.classList.toggle('ativo', noAr);
    }
    if (vivoEtiqueta) vivoEtiqueta.textContent = noAr ? 'No ar agora' : 'Em pausa';
    if (vivoTitulo) vivoTitulo.textContent = noAr ? 'Rádio Filipe em direto' : 'A estação está fora do ar';
    if (vivoDescricao) {
      vivoDescricao.textContent = noAr
        ? 'Há um emissor no ar. Abre o recetor para ouvires a emissão.'
        : 'Abre o estúdio para começares a emitir.';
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

  function pintarGreja() {
    const agora = new Date();
    const minutos = agora.getHours() * 60 + agora.getMinutes();
    for (const programa of document.querySelectorAll('.programa[data-inicio]')) {
      const inicio = Number(programa.dataset.inicio);
      const fim = Number(programa.dataset.fim);
      const dentro = fim > inicio ? minutos >= inicio && minutos < fim : minutos >= inicio || minutos < fim;
      programa.classList.toggle('agora', dentro);
    }
  }

  async function atualizar() {
    try {
      const resposta = await fetch('/api/estado', { cache: 'no-store' });
      if (!resposta.ok) throw new Error('HTTP ' + resposta.status);
      const dados = await resposta.json();
      const principal = dados.salas.find((s) => s.nome === SALA_PRINCIPAL) || null;
      const noAr = Boolean(principal && principal.noAr);
      const ouvintes = principal ? principal.ouvintes : 0;

      pintarSelo(noAr);
      if (estadoSala) estadoSala.textContent = noAr ? 'Transmissão em direto' : 'Estação fora do ar';
      if (contador) contador.textContent = String(ouvintes);
      if (barraEstado) {
        barraEstado.textContent = noAr
          ? 'No ar · ' + ouvintes + (ouvintes === 1 ? ' ouvinte' : ' ouvintes')
          : 'Fora do ar · abre o estúdio para emitir';
      }
      pintarSalas(dados.salas);
      if (atualizado) atualizado.textContent = new Date(dados.agora).toLocaleTimeString('pt-PT');
    } catch {
      pintarSelo(false);
      if (estadoSala) estadoSala.textContent = 'Servidor desligado';
      if (barraEstado) barraEstado.textContent = 'Servidor desligado · sem ligação à estação';
      if (atualizado) atualizado.textContent = '—';
      pintarSalas([]);
    }
  }

  pintarGreja();
  atualizar();
  setInterval(atualizar, 5000);
  setInterval(pintarGreja, 60000);
})();
