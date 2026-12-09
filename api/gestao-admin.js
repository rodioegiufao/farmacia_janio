const { requireUser, sendJson, supabaseRequestTodos } = require("./_auth");
const { SITUACOES_OBRA, listarObras, situacaoDisponivel } = require("./_obras");
const { projetosDisciplinaPendentes } = require("./_obra-projetos");
const { projetoExigeFaseItem } = require("../atividades/fase-item");
const { exigirAdmin } = require("./_obra-ficha");
const G = require("./_gestao");

function noPeriodo(a, inicio, fim) {
  const data = a.data_termino || a.data_inicio;
  return (!inicio || data >= inicio) && (!fim || (a.data_inicio || data) <= fim);
}
function arredondar(valor) { return valor === null || valor === undefined ? null : Number(Number(valor).toFixed(1)); }

module.exports = async function gestaoAdminHandler(req, res) {
  try {
    const user = await requireUser(req); exigirAdmin(user);
    if (req.method !== "GET") return sendJson(res, 405, { error: "Método não suportado." }, { Allow: "GET" });
    const url = new URL(req.url, "http://localhost"), inicio = url.searchParams.get("inicio") || "", fim = url.searchParams.get("fim") || "";
    const obras = await listarObras({ somenteAtivas: false }), ids = obras.map((o) => o.id);
    const filtro = ids.length ? `?obra_id=in.(${ids.map(encodeURIComponent).join(",")})&select=*` : "?select=*";
    const [caracteristicas, tipologias, intervencoes, projetos, atividades, checklists, vinculos] = await Promise.all([
      supabaseRequestTodos("obra_caracteristicas", `${filtro}&order=obra_id.asc`), supabaseRequestTodos("obra_tipologias", filtro), supabaseRequestTodos("obra_intervencoes", filtro),
      supabaseRequestTodos("obra_projetos", filtro), supabaseRequestTodos("atividades_colaboradores", filtro),
      supabaseRequestTodos("planner_checklists", ids.length ? `?obra_id=in.(${ids.map(encodeURIComponent).join(",")})&select=id,obra_id,projeto,codigo_projeto` : "?select=id,obra_id,projeto,codigo_projeto"),
      supabaseRequestTodos("atividade_planner_itens", "?select=atividade_id,item_id&order=atividade_id.asc,item_id.asc")
    ]);
    const idsPlanner = new Set((vinculos || []).map((v) => String(v.atividade_id)));
    const atividadesPeriodo = (atividades || []).filter((a) => noPeriodo(a, inicio, fim));
    const hoje = url.searchParams.get("hoje") || new Date().toISOString().slice(0, 10);
    const temFaseItem = (a) => String(a.fase || "").trim() && String(a.item || "").trim();
    const horasDe = (lista) => G.atividadesUnicas(lista).reduce((s, a) => s + (G.intervaloValido(a)?.minutos || 0), 0) / 60;
    const resultadoObras = obras.map((obra) => {
      const c = caracteristicas.find((x) => x.obra_id === obra.id) || null, ts = tipologias.filter((x) => x.obra_id === obra.id), ints = intervencoes.filter((x) => x.obra_id === obra.id), ps = projetos.filter((x) => x.obra_id === obra.id);
      const todas = atividades.filter((x) => x.obra_id === obra.id), periodo = atividadesPeriodo.filter((x) => x.obra_id === obra.id);
      const tipo = c?.categoria_registro === "interno" ? "interno" : "cliente";
      // Cobertura do Planner só sobre o que pode ir para o Planner: projeto de
      // disciplina com fase e item. "Outros" e lançamentos antigos sem
      // classificação ficam fora (e os segundos viram aviso próprio).
      const classificaveis = periodo.filter((a) => projetoExigeFaseItem(a.projeto) && temFaseItem(a));
      const cobertura = G.calcularCoberturaPlanner(classificaveis, idsPlanner), ultima = G.calcularUltimaMovimentacao(todas);
      const semClassificacao = tipo === "cliente" ? G.atividadesUnicas(periodo).filter((a) => projetoExigeFaseItem(a.projeto) && !temFaseItem(a) && G.intervaloValido(a))
        .map((a) => ({ id: a.id, data: a.data_inicio, colaborador: a.colaborador, projeto: a.projeto, horas: arredondar(G.intervaloValido(a).minutos / 60) })).sort((a, b) => String(b.data).localeCompare(String(a.data))) : [];
      const pendentes = tipo === "cliente" ? projetosDisciplinaPendentes({ atividades: todas, planner: checklists.filter((x) => x.obra_id === obra.id), cadastrados: ps }) : [];
      const pendencias = G.obterPendenciasFicha(c, ts, ints, ps), benchmarkElegivel = tipo === "cliente" && !c?.caracterizacao_nao_aplicavel;
      const diasSemMovimentacao = G.diferencaDias(ultima, hoje);
      const base = { ...obra, tipo, completude: G.completudeFicha(c, ts, ints, ps), pendenciasFicha: pendencias, ultimaMovimentacao: ultima, diasSemMovimentacao, diasDesdeCriacao: G.diferencaDias(String(obra.criadoEm || "").slice(0, 10) || null, hoje),
        horasRegistradas: arredondar(horasDe(periodo)), horasClassificaveis: arredondar(cobertura.horasTotais), horasPlanner: arredondar(cobertura.horasPlanner), coberturaPlanner: arredondar(cobertura.cobertura), classificacaoCobertura: G.classificarCoberturaPlanner(cobertura.cobertura),
        lancamentosSemClassificacao: semClassificacao, projetosCadastrados: ps.length, projetosPendentes: pendentes, projetosMovimentados: new Set(periodo.map((a) => a.projeto).filter(Boolean)).size,
        horasTotais: arredondar(horasDe(todas)), horasDisciplina: arredondar(horasDe(todas.filter((a) => projetoExigeFaseItem(a.projeto) && !/^todos$/i.test(String(a.projeto || "").trim())))),
        benchmarkStatus: c?.benchmark_status || "nao_avaliado", benchmarkElegivel, benchmarkPendente: benchmarkElegivel && (!c?.benchmark_status || c.benchmark_status === "nao_avaliado"),
        classificacaoPendente: !obra.situacaoAtualizadaEm };
      return { ...base, benchmarkACobrar: G.benchmarkACobrar(base), sugestao: G.sugerirClassificacao(base) };
    });
    const ativas = resultadoObras.filter((o) => o.ativo), clientes = ativas.filter((o) => o.tipo === "cliente"), internas = ativas.filter((o) => o.tipo === "interno");
    const alertas = clientes.flatMap(G.construirAlertasGestao).sort((a, b) => a.prioridade - b.prioridade || a.obra.localeCompare(b.obra));
    const abertas = clientes.filter((o) => !G.SITUACOES_ENCERRADAS.has(o.situacao));
    const somaClassificaveis = clientes.reduce((s, o) => s + o.horasClassificaveis, 0), somaPlanner = clientes.reduce((s, o) => s + o.horasPlanner, 0);
    const resumo = {
      obrasEmAndamento: clientes.filter((o) => o.situacao === "em_andamento").length,
      obrasPorSituacao: clientes.reduce((m, o) => ({ ...m, [o.situacao]: (m[o.situacao] || 0) + 1 }), {}),
      obrasCliente: clientes.length, obrasInternas: internas.length,
      horasObras: arredondar(clientes.reduce((s, o) => s + o.horasRegistradas, 0)), horasInternas: arredondar(internas.reduce((s, o) => s + o.horasRegistradas, 0)),
      precisamAcao: alertas.length, obrasComAcao: new Set(alertas.map((a) => a.obraId)).size,
      fichasPendentes: abertas.filter((o) => o.pendenciasFicha.length).length,
      projetosNaoCadastrados: clientes.reduce((s, o) => s + o.projetosPendentes.length, 0),
      benchmarkPendentes: clientes.filter(G.benchmarkACobrar).length,
      classificacaoPendente: ativas.filter((o) => o.classificacaoPendente).length,
      coberturaPlanner: somaClassificaveis ? arredondar(somaPlanner / somaClassificaveis * 100) : null
    };
    const qualidade = G.calcularQualidadeDados(atividadesPeriodo.filter((a) => clientes.some((o) => o.id === a.obra_id)), clientes, idsPlanner); Object.keys(qualidade).forEach((k) => { qualidade[k] = arredondar(qualidade[k]); });
    return sendJson(res, 200, { periodo: { inicio, fim }, resumo, qualidade, atencao: alertas, obras: resultadoObras, situacaoDisponivel: situacaoDisponivel(), situacoes: SITUACOES_OBRA });
  } catch (error) { console.error("Erro na Central de Gestão:", error); return sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "Erro interno ao calcular indicadores de gestão." }); }
};

module.exports._test = { noPeriodo };