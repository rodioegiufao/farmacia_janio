(function (root) {
  "use strict";
  const URL_GESTAO = "/api/gestao-admin";
  const URL_OBRAS_ADMIN = "/api/obras-admin";
  const SITUACOES = { em_andamento: "Em andamento", aguardando_cliente: "Aguardando cliente", pausada: "Pausada", entregue: "Entregue", encerrada: "Encerrada" };
  const ENCERRADAS = new Set(["entregue", "encerrada"]);
  const LIMITE_ACOES = 8;
  let dados = null;
  let filtroSituacao = "abertas";
  let mostrarTodasAcoes = false;
  let modoClassificacao = false;
  const esc = (v) => String(v ?? "").replace(/[&<>'"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[c]);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function periodo(tipo, agora = new Date()) {
    const d = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate()), inicio = new Date(d), fim = new Date(d);
    if (tipo === "semana-atual" || tipo === "semana-anterior") { inicio.setDate(d.getDate() - ((d.getDay() + 6) % 7) - (tipo === "semana-anterior" ? 7 : 0)); fim.setTime(inicio.getTime()); fim.setDate(inicio.getDate() + 6); }
    if (tipo === "mes-atual" || tipo === "mes-anterior") { inicio.setMonth(d.getMonth() - (tipo === "mes-anterior" ? 1 : 0), 1); fim.setFullYear(inicio.getFullYear(), inicio.getMonth() + 1, 0); }
    return { inicio: iso(inicio), fim: iso(fim) };
  }
  const formatarPercentual = (v) => (v === null || v === undefined ? "—" : `${Number(v).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);
  const formatarHoras = (v) => `${Number(v || 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
  const formatarData = (data) => (data ? String(data).split("-").reverse().join("/") : "—");
  function ultima(o) { if (!o.ultimaMovimentacao) return "Nunca"; return o.diasSemMovimentacao === 0 ? "Hoje" : o.diasSemMovimentacao === 1 ? "Há 1 dia" : `Há ${o.diasSemMovimentacao} dias`; }
  function seletorSituacao(o) {
    const desativado = dados.situacaoDisponivel === false ? " disabled" : "";
    return `<select class="admin-gestao-situacao" data-situacao-obra="${esc(o.id)}" aria-label="Situação de ${esc(o.nome)}"${desativado}>${Object.entries(SITUACOES).map(([v, r]) => `<option value="${v}" ${o.situacao === v ? "selected" : ""}>${r}</option>`).join("")}</select>`;
  }
  function selosObra(o, alertasObra) {
    const selos = alertasObra.map((a) => {
      if (a.tipo === "SEM_MOVIMENTACAO") return ["warning", `${o.diasSemMovimentacao} dias parada`];
      if (a.tipo === "SEM_ATIVIDADES") return ["warning", "sem atividades"];
      if (a.tipo === "SEM_FASE_ITEM") return ["warning", `${a.lancamentos.length} sem fase/item`];
      if (a.tipo === "BAIXA_COBERTURA_PLANNER") return ["warning", `Planner ${Math.round(o.coberturaPlanner)}%`];
      return ["neutral", a.tipo];
    });
    if (o.benchmarkACobrar) selos.push(["neutral", "avaliar benchmark"]);
    return selos.length ? selos.map(([classe, texto]) => `<span class="admin-badge ${classe}">${esc(texto)}</span>`).join(" ") : '<span class="admin-gestao-muted">—</span>';
  }
  function acaoDoAlerta(a, o) {
    if (a.tipo === "SEM_MOVIMENTACAO" || a.tipo === "SEM_ATIVIDADES") return `<label class="admin-gestao-inline">Situação ${seletorSituacao(o)}</label>`;
    if (a.tipo === "SEM_FASE_ITEM") {
      const linhas = a.lancamentos.slice(0, 15).map((l) => `<li>${esc(formatarData(l.data))} · ${esc(l.colaborador || "—")} · ${esc(l.projeto || "—")} · ${esc(formatarHoras(l.horas))}</li>`).join("");
      const resto = a.lancamentos.length > 15 ? `<li>e mais ${a.lancamentos.length - 15}</li>` : "";
      return `<details class="admin-gestao-details"><summary>Ver lançamentos</summary><ul>${linhas}${resto}</ul><p>Edite cada um na tela de atividades e escolha a fase e o item.</p></details>`;
    }
    return a.href ? `<a class="admin-row-action" href="${esc(a.href)}">${esc(a.acao)}</a>` : "";
  }
  function renderizarAcoes(obrasCliente, alertas) {
    const porObra = new Map();
    alertas.forEach((a) => { if (!porObra.has(a.obraId)) porObra.set(a.obraId, []); porObra.get(a.obraId).push(a); });
    const prioridade = (o) => Math.min(...porObra.get(o.id).map((x) => x.prioridade));
    const obrasComAcao = obrasCliente.filter((o) => porObra.has(o.id)).sort((a, b) => prioridade(a) - prioridade(b) || b.horasRegistradas - a.horasRegistradas || a.nome.localeCompare(b.nome, "pt-BR"));
    if (!obrasComAcao.length) return '<p class="admin-gestao-ok"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Nenhuma obra de cliente precisa de ação agora.</p>';
    const visiveis = mostrarTodasAcoes ? obrasComAcao : obrasComAcao.slice(0, LIMITE_ACOES);
    const linhas = visiveis.map((o) => `<article class="admin-gestao-acao"><div class="admin-gestao-acao-obra"><span class="admin-work-code">${esc(o.codigo)}</span><strong>${esc(o.nome)}</strong><small>${esc(SITUACOES[o.situacao] || o.situacao)}</small></div><div class="admin-gestao-acao-itens">${porObra.get(o.id).map((a) => `<div class="admin-gestao-acao-item"><p>${esc(a.mensagem)}</p>${acaoDoAlerta(a, o)}</div>`).join("")}</div></article>`).join("");
    const mais = obrasComAcao.length > LIMITE_ACOES ? `<button type="button" class="admin-row-action admin-gestao-mais" data-gestao-toggle-acoes>${mostrarTodasAcoes ? "Mostrar menos" : `Mostrar todas (${obrasComAcao.length})`}</button>` : "";
    return `<div class="admin-gestao-acoes">${linhas}</div>${mais}`;
  }
  function renderizarTabelaObras(obrasCliente, alertas) {
    const contagem = { abertas: obrasCliente.filter((o) => !ENCERRADAS.has(o.situacao)).length, todas: obrasCliente.length };
    Object.keys(SITUACOES).forEach((s) => { contagem[s] = obrasCliente.filter((o) => o.situacao === s).length; });
    const filtros = [["abertas", "Abertas"], ...Object.entries(SITUACOES), ["todas", "Todas"]];
    const chips = filtros.map(([v, r]) => `<button type="button" class="${filtroSituacao === v ? "active" : ""}" data-gestao-situacao-filtro="${v}" aria-pressed="${filtroSituacao === v}">${esc(r)} <span>${contagem[v] || 0}</span></button>`).join("");
    const lista = obrasCliente.filter((o) => filtroSituacao === "todas" || (filtroSituacao === "abertas" ? !ENCERRADAS.has(o.situacao) : o.situacao === filtroSituacao))
      .sort((a, b) => b.horasRegistradas - a.horasRegistradas || a.nome.localeCompare(b.nome, "pt-BR"));
    const linhas = lista.map((o) => `<tr><td><span class="admin-work-code">${esc(o.codigo)}</span><strong>${esc(o.nome)}</strong></td><td>${seletorSituacao(o)}</td><td class="admin-gestao-num">${formatarHoras(o.horasRegistradas)}</td><td>${esc(ultima(o))}</td><td>${selosObra(o, alertas.filter((a) => a.obraId === o.id))}</td><td><a class="admin-row-action" href="/admin/?obra=${encodeURIComponent(o.id)}">Ficha</a></td></tr>`).join("");
    const tabela = lista.length ? `<div class="admin-responsive-table"><table><thead><tr><th>Obra</th><th>Situação</th><th>Horas no período</th><th>Último lançamento</th><th>Avisos</th><th><span class="sr-only">Ficha</span></th></tr></thead><tbody>${linhas}</tbody></table></div>` : '<p class="admin-empty">Nenhuma obra nesta situação.</p>';
    return `<div class="admin-quick-filters" role="group" aria-label="Filtrar por situação">${chips}</div>${tabela}`;
  }
  function renderizarInternas(internas) {
    if (!internas.length) return "";
    const total = internas.reduce((s, o) => s + o.horasRegistradas, 0);
    const linhas = [...internas].sort((a, b) => b.horasRegistradas - a.horasRegistradas || a.nome.localeCompare(b.nome, "pt-BR")).map((o) => `<li><span>${esc(o.nome)}</span><strong>${formatarHoras(o.horasRegistradas)}</strong></li>`).join("");
    return `<details class="admin-gestao-details admin-gestao-internas"><summary>Trabalho interno: ${internas.length} registros · ${formatarHoras(total)} no período</summary><ul>${linhas}</ul></details>`;
  }
  function renderizarCadastro(obrasCliente) {
    const abertas = obrasCliente.filter((o) => !ENCERRADAS.has(o.situacao));
    const fichas = abertas.filter((o) => o.pendenciasFicha.length);
    const projetos = obrasCliente.reduce((s, o) => s + o.projetosPendentes.length, 0);
    const tabelaFichas = fichas.length ? `<details class="admin-gestao-details"><summary>Ver fichas incompletas</summary><div class="admin-responsive-table"><table><thead><tr><th>Obra</th><th>Completude</th><th>Falta</th><th><span class="sr-only">Ação</span></th></tr></thead><tbody>${fichas.map((o) => `<tr><td><strong>${esc(o.nome)}</strong></td><td>${o.completude}%</td><td>${esc(o.pendenciasFicha.map((p) => p.label).join(", "))}</td><td><a class="admin-row-action" href="/admin/?obra=${encodeURIComponent(o.id)}&secao=identificacao">Completar</a></td></tr>`).join("")}</tbody></table></div></details>` : "";
    const botaoProjetos = projetos ? '<button type="button" class="admin-row-action" data-gestao-cadastrar-projetos>Cadastrar agora</button>' : "";
    const benchmarks = obrasCliente.filter((o) => o.benchmarkACobrar);
    const tabelaBenchmark = benchmarks.length ? `<details class="admin-gestao-details"><summary>Ver obras sem benchmark avaliado</summary><div class="admin-responsive-table"><table><thead><tr><th>Obra</th><th>Situação</th><th>Horas (total)</th><th><span class="sr-only">Ação</span></th></tr></thead><tbody>${benchmarks.map((o) => `<tr><td><strong>${esc(o.nome)}</strong></td><td>${esc(SITUACOES[o.situacao])}</td><td>${formatarHoras(o.horasTotais)}</td><td><a class="admin-row-action" href="/admin/?obra=${encodeURIComponent(o.id)}&secao=benchmark">Avaliar</a></td></tr>`).join("")}</tbody></table></div></details>` : "";
    const q = dados.qualidade || {};
    const qualidade = [["Fase classificada", q.fase], ["Item classificado", q.item], ["No Planner", q.planner], ["Intervalos válidos", q.intervalosValidos]].map(([r, v]) => `<article><span>${r}</span><strong>${formatarPercentual(v)}</strong><div class="admin-gestao-progress"><i style="width:${Math.max(0, Math.min(100, v || 0))}%"></i></div></article>`).join("");
    return `<div class="admin-gestao-cadastro"><article><strong>${fichas.length}</strong><span>fichas incompletas em obras abertas</span></article><article><strong>${projetos}</strong><span>projetos usados e ainda fora da ficha</span>${botaoProjetos}</article><article><strong>${benchmarks.length}</strong><span>obras entregues ou encerradas sem benchmark avaliado</span></article></div>${tabelaFichas}${tabelaBenchmark}<details class="admin-gestao-details admin-gestao-quality"><summary>Qualidade dos dados das obras de cliente</summary><div>${qualidade}</div></details>`;
  }
  function renderizarAvisoClassificacao(resumo) {
    if (dados.situacaoDisponivel === false) return '<p class="admin-message error">A situação das obras ainda não existe no banco. Rode o arquivo supabase/obras-situacao.sql no SQL Editor do Supabase e recarregue esta página.</p>';
    if (!resumo.classificacaoPendente) return "";
    return `<div class="admin-gestao-banner"><p><strong>${resumo.classificacaoPendente} obras ainda não tiveram tipo e situação confirmados.</strong> Até lá, todas contam como obra de cliente em andamento e geram avisos.</p><button type="button" class="primary" data-gestao-classificar>Revisar classificação</button></div>`;
  }
  function renderizarClassificacao() {
    const obras = [...dados.obras].filter((o) => o.ativo).sort((a, b) => Number(b.classificacaoPendente) - Number(a.classificacaoPendente) || a.nome.localeCompare(b.nome, "pt-BR"));
    const linhas = obras.map((o) => {
      const tipo = o.classificacaoPendente ? o.sugestao.tipo : o.tipo, situacao = o.classificacaoPendente ? o.sugestao.situacao : o.situacao;
      const sugerido = o.classificacaoPendente ? ' <span class="admin-badge blue">sugestão</span>' : "";
      return `<tr data-classificar-obra="${esc(o.id)}"><td><span class="admin-work-code">${esc(o.codigo)}</span><strong>${esc(o.nome)}</strong>${sugerido}</td><td class="admin-gestao-num">${formatarHoras(o.horasTotais)}<small>${formatarHoras(o.horasDisciplina)} em disciplinas</small></td><td>${esc(ultima(o))}</td><td><select data-campo="tipo" aria-label="Tipo de ${esc(o.nome)}"><option value="cliente" ${tipo === "cliente" ? "selected" : ""}>Cliente</option><option value="interno" ${tipo === "interno" ? "selected" : ""}>Interno</option></select></td><td><select data-campo="situacao" aria-label="Situação de ${esc(o.nome)}" ${tipo === "interno" ? "hidden" : ""}>${Object.entries(SITUACOES).map(([v, r]) => `<option value="${v}" ${situacao === v ? "selected" : ""}>${r}</option>`).join("")}</select><span class="admin-gestao-muted" ${tipo === "interno" ? "" : "hidden"}>não se aplica</span></td></tr>`;
    }).join("");
    const pendentes = obras.filter((o) => o.classificacaoPendente).length;
    return `<section class="admin-gestao-classificacao"><div class="admin-gestao-classificacao-head"><div><h3>Revisar classificação das obras</h3><p><strong>Interno</strong> é trabalho do próprio setor (reuniões, TI, treinamento, ferramentas): não gera aviso e as horas aparecem separadas. ${pendentes ? `As ${pendentes} linhas marcadas como sugestão foram preenchidas a partir do nome e do último lançamento (até 30 dias: em andamento; mais que isso: entregue). Confira antes de salvar.` : ""}</p></div><label>Buscar<input type="search" id="gestaoClassificacaoBusca" placeholder="Nome ou código"></label></div><div class="admin-responsive-table"><table><thead><tr><th>Obra</th><th>Horas (total)</th><th>Último lançamento</th><th>Tipo</th><th>Situação</th></tr></thead><tbody>${linhas}</tbody></table></div><div class="admin-gestao-classificacao-acoes"><button type="button" class="primary" data-gestao-salvar-classificacao>Salvar classificação</button><button type="button" class="secondary" data-gestao-cancelar-classificacao>Cancelar</button><span id="gestaoClassificacaoStatus" role="status"></span></div></section>`;
  }
  function renderizar() {
    const alvo = document.getElementById("gestaoConteudo");
    if (!dados || !alvo) return;
    if (modoClassificacao) { alvo.innerHTML = renderizarClassificacao(); return; }
    const filtro = document.getElementById("gestaoObra").value;
    const obras = dados.obras.filter((o) => o.ativo && (!filtro || o.id === filtro));
    const ids = new Set(obras.map((o) => o.id));
    const clientes = obras.filter((o) => o.tipo === "cliente"), internas = obras.filter((o) => o.tipo === "interno");
    const alertas = dados.atencao.filter((a) => ids.has(a.obraId));
    const r = dados.resumo;
    const horasObras = clientes.reduce((s, o) => s + o.horasRegistradas, 0), horasInternas = internas.reduce((s, o) => s + o.horasRegistradas, 0);
    const obrasComAcao = new Set(alertas.map((a) => a.obraId)).size;
    const metricas = [
      [clientes.filter((o) => o.situacao === "em_andamento").length, "Obras de cliente em andamento", ""],
      [formatarHoras(horasObras), "Horas em obras no período", ""],
      [formatarHoras(horasInternas), "Horas internas no período", ""],
      [obrasComAcao, "Obras que precisam de ação", obrasComAcao ? "warning" : "success"],
      [formatarPercentual(filtro ? clientes[0]?.coberturaPlanner : r.coberturaPlanner), "Horas com fase e item no Planner", ""]
    ];
    alvo.innerHTML = `${renderizarAvisoClassificacao(r)}<div class="admin-gestao-metrics">${metricas.map(([v, rot, c]) => `<article class="admin-gestao-metric ${c}"><strong>${esc(v)}</strong><span>${esc(rot)}</span></article>`).join("")}</div>`
      + `<section><h3>Precisa de ação</h3>${renderizarAcoes(clientes, alertas)}</section>`
      + `<section><h3>Obras de cliente</h3>${renderizarTabelaObras(clientes, alertas)}${renderizarInternas(internas)}</section>`
      + `<section><div class="admin-gestao-section-head"><h3>Cadastro</h3>${r.classificacaoPendente ? "" : '<button type="button" class="admin-row-action" data-gestao-classificar>Revisar classificação</button>'}</div>${renderizarCadastro(clientes)}</section>`;
  }
  async function postarObras(corpo) {
    const resposta = await fetch(URL_OBRAS_ADMIN, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
    const json = await resposta.json().catch(() => ({}));
    if (!resposta.ok) throw new Error(json.error || json.mensagem || "Não foi possível salvar.");
    return json;
  }
  function avisar(mensagem, erro = false) { if (typeof root.mostrarToast === "function") root.mostrarToast(mensagem, erro); }
  async function alterarSituacao(select) {
    const anterior = dados.obras.find((o) => o.id === select.dataset.situacaoObra)?.situacao;
    select.disabled = true;
    try {
      await postarObras({ acao: "atualizarSituacao", obraId: select.dataset.situacaoObra, situacao: select.value });
      avisar(`Situação alterada para ${SITUACOES[select.value]}.`);
      await carregar();
    } catch (erro) { if (anterior) select.value = anterior; select.disabled = false; avisar(erro.message, true); }
  }
  async function salvarClassificacao(botao) {
    const status = document.getElementById("gestaoClassificacaoStatus");
    const itens = [...document.querySelectorAll("[data-classificar-obra]")].map((linha) => {
      const tipo = linha.querySelector('[data-campo="tipo"]').value;
      return { obraId: linha.dataset.classificarObra, tipo, situacao: tipo === "interno" ? "em_andamento" : linha.querySelector('[data-campo="situacao"]').value };
    });
    botao.disabled = true; status.textContent = "Salvando…";
    try {
      const r = await postarObras({ acao: "classificarObras", itens });
      modoClassificacao = false;
      avisar(`${r.classificadas} obras classificadas${r.projetosCadastrados ? `; ${r.projetosCadastrados} projetos cadastrados nas fichas` : ""}.`);
      await carregar();
    } catch (erro) { status.textContent = erro.message; botao.disabled = false; }
  }
  async function cadastrarProjetos(botao) {
    botao.disabled = true; botao.textContent = "Cadastrando…";
    try { const r = await postarObras({ acao: "cadastrarProjetosDetectados" }); avisar(`${r.adicionados} projetos cadastrados nas fichas.`); await carregar(); }
    catch (erro) { avisar(erro.message, true); botao.disabled = false; botao.textContent = "Cadastrar agora"; }
  }
  function tratarClique(event) {
    const alvo = event.target;
    const filtro = alvo.closest("[data-gestao-situacao-filtro]"); if (filtro) { filtroSituacao = filtro.dataset.gestaoSituacaoFiltro; renderizar(); return; }
    if (alvo.closest("[data-gestao-toggle-acoes]")) { mostrarTodasAcoes = !mostrarTodasAcoes; renderizar(); return; }
    if (alvo.closest("[data-gestao-classificar]")) { modoClassificacao = true; renderizar(); document.getElementById("gestaoConteudo").scrollIntoView({ block: "start" }); return; }
    if (alvo.closest("[data-gestao-cancelar-classificacao]")) { modoClassificacao = false; renderizar(); return; }
    const salvar = alvo.closest("[data-gestao-salvar-classificacao]"); if (salvar) { salvarClassificacao(salvar); return; }
    const projetos = alvo.closest("[data-gestao-cadastrar-projetos]"); if (projetos) cadastrarProjetos(projetos);
  }
  function tratarMudanca(event) {
    const situacao = event.target.closest("[data-situacao-obra]"); if (situacao) { alterarSituacao(situacao); return; }
    const linha = event.target.closest("[data-classificar-obra]"); if (!linha) return;
    linha.querySelector(".admin-badge.blue")?.remove();
    if (event.target.matches('[data-campo="tipo"]')) {
      const interno = event.target.value === "interno";
      linha.querySelector('[data-campo="situacao"]').hidden = interno;
      linha.querySelector(".admin-gestao-muted").hidden = !interno;
    }
  }
  function tratarBusca(event) {
    if (event.target.id !== "gestaoClassificacaoBusca") return;
    const termo = event.target.value.trim().toLowerCase();
    document.querySelectorAll("[data-classificar-obra]").forEach((linha) => { linha.hidden = Boolean(termo) && !linha.textContent.toLowerCase().includes(termo); });
  }
  async function carregar() {
    const tipo = document.getElementById("gestaoPeriodo").value, personalizado = tipo === "personalizado";
    document.querySelectorAll(".gestao-personalizado").forEach((x) => { x.hidden = !personalizado; });
    const p = personalizado ? { inicio: document.getElementById("gestaoInicio").value, fim: document.getElementById("gestaoFim").value } : periodo(tipo);
    if (!p.inicio || !p.fim) return;
    if (!dados) document.getElementById("gestaoConteudo").innerHTML = '<p class="admin-empty">Carregando indicadores...</p>';
    const response = await fetch(`${URL_GESTAO}?inicio=${p.inicio}&fim=${p.fim}`), json = await response.json(); if (!response.ok) throw new Error(json.error || "Não foi possível carregar a Gestão.");
    dados = json; root.GESTAO_ADMIN_DADOS = json;
    const select = document.getElementById("gestaoObra"), atual = select.value; select.innerHTML = '<option value="">Todas</option>' + json.obras.filter((o) => o.ativo).map((o) => `<option value="${esc(o.id)}">${esc(o.nome)}</option>`).join(""); select.value = atual;
    renderizar();
  }
  function inicializar() {
    ["gestaoPeriodo", "gestaoInicio", "gestaoFim"].forEach((id) => document.getElementById(id)?.addEventListener("change", () => carregar().catch(exibirErro)));
    document.getElementById("gestaoObra")?.addEventListener("change", renderizar);
    const conteudo = document.getElementById("gestaoConteudo");
    conteudo?.addEventListener("click", tratarClique);
    conteudo?.addEventListener("change", tratarMudanca);
    conteudo?.addEventListener("input", tratarBusca);
  }
  function exibirErro(e) { document.getElementById("gestaoConteudo").innerHTML = `<p class="admin-message error">${esc(e.message)}</p>`; }
  root.GESTAO_ADMIN = { carregar, inicializar, periodo, renderizar };
})(globalThis);
