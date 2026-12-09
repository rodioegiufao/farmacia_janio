const { chaveProjeto, completudeFicha, obterPendenciasFicha } = require("./_obra-ficha");
const { projetoExigeFaseItem } = require("../atividades/fase-item");

const DIAS_SEM_MOVIMENTACAO_ATENCAO = 7;
const COBERTURA_PLANNER_BOA = 90;
const COBERTURA_PLANNER_ATENCAO = 70;
const DIA_MS = 86400000;

function dataAtividade(atividade) {
  const termino = String(atividade?.data_termino || atividade?.dataTermino || "");
  const inicio = String(atividade?.data_inicio || atividade?.dataInicio || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(termino) ? termino : (/^\d{4}-\d{2}-\d{2}$/.test(inicio) ? inicio : null);
}
function calcularUltimaMovimentacao(atividades = []) {
  return atividades.map(dataAtividade).filter(Boolean).sort().at(-1) || null;
}
function diferencaDias(data, hoje = new Date().toISOString().slice(0, 10)) {
  if (!data) return null;
  return Math.max(0, Math.floor((Date.parse(`${hoje}T00:00:00Z`) - Date.parse(`${data}T00:00:00Z`)) / DIA_MS));
}
function intervaloValido(atividade) {
  const di = atividade.data_inicio || atividade.dataInicio, hi = atividade.hora_inicio || atividade.horaInicio;
  const dt = atividade.data_termino || atividade.dataTermino, ht = atividade.hora_termino || atividade.horaTermino;
  if (!di || !hi || !dt || !ht) return null;
  const inicio = new Date(`${di}T${hi}`), fim = new Date(`${dt}T${ht}`), minutos = (fim - inicio) / 60000;
  return Number.isFinite(minutos) && minutos > 0 ? { minutos, inicio, fim } : null;
}
function atividadesUnicas(atividades = []) {
  const mapa = new Map();
  atividades.forEach((a, i) => mapa.set(String(a.id || [a.data_inicio, a.hora_inicio, a.data_termino, a.hora_termino, a.obra_id, a.projeto, i].join("|")), a));
  return [...mapa.values()];
}
function calcularCoberturaPlanner(atividades = [], idsEstruturados = new Set()) {
  const validas = atividadesUnicas(atividades).map((atividade) => ({ atividade, intervalo: intervaloValido(atividade) })).filter((x) => x.intervalo);
  const minutosTotais = validas.reduce((s, x) => s + x.intervalo.minutos, 0);
  const minutosPlanner = validas.filter((x) => idsEstruturados.has(String(x.atividade.id))).reduce((s, x) => s + x.intervalo.minutos, 0);
  return { horasTotais: minutosTotais / 60, horasPlanner: minutosPlanner / 60, cobertura: minutosTotais ? minutosPlanner / minutosTotais * 100 : null };
}
function classificarCoberturaPlanner(valor) { return valor === null ? "nao_aplicavel" : valor >= COBERTURA_PLANNER_BOA ? "boa" : valor >= COBERTURA_PLANNER_ATENCAO ? "atencao" : "baixa"; }
function compararProjetosDetectadosCadastrados(detectados = [], cadastrados = []) {
  const apelidos = (p) => (typeof p === "string" ? [p] : [p.projeto_chave, p.codigo_projeto, p.projeto]).map(chaveProjeto).filter(Boolean);
  const cadastradas = new Set(cadastrados.map((p) => chaveProjeto(p.projeto_chave || p.codigo_projeto || p.projeto || p)));
  const apelidosCadastrados = new Set(cadastrados.flatMap(apelidos));
  const mapa = new Map();
  detectados.forEach((p) => { const chave = chaveProjeto(p.projeto_chave || p.codigo_projeto || p.projeto || p); if (chave && !apelidos(p).some((a) => apelidosCadastrados.has(a))) mapa.set(chave, typeof p === "string" ? p : p.projeto); });
  return { detectados: new Set(detectados.map((p) => chaveProjeto(p.codigo_projeto || p.projeto || p)).filter(Boolean)).size, cadastrados: cadastradas.size, pendentes: [...mapa].map(([chave, projeto]) => ({ chave, projeto })) };
}
// Alertas da semana. Só obra de cliente gera aviso; obra interna (reunião, TI,
// treinamento…) nunca. Ficha, projetos e benchmark não geram aviso por obra:
// aparecem como pendências de cadastro na tela.
const SITUACOES_ENCERRADAS = new Set(["entregue", "encerrada"]);
function construirAlertasGestao(obra) {
  if (obra.tipo === "interno" || obra.ativo === false) return [];
  const alertas = [], link = (secao) => `/admin/?obra=${encodeURIComponent(obra.id)}&secao=${secao}`;
  const situacao = obra.situacao || "em_andamento";
  const base = { obraId: obra.id, obra: obra.nome };
  if (situacao === "em_andamento" && obra.diasSemMovimentacao !== null && obra.diasSemMovimentacao >= DIAS_SEM_MOVIMENTACAO_ATENCAO) {
    alertas.push({ ...base, tipo: "SEM_MOVIMENTACAO", prioridade: 1, mensagem: `Em andamento e sem lançamentos há ${obra.diasSemMovimentacao} dias.`, acao: "Mudar situação" });
  }
  if (situacao === "em_andamento" && obra.ultimaMovimentacao === null && (obra.diasDesdeCriacao ?? DIAS_SEM_MOVIMENTACAO_ATENCAO) >= DIAS_SEM_MOVIMENTACAO_ATENCAO) {
    alertas.push({ ...base, tipo: "SEM_ATIVIDADES", prioridade: 1, mensagem: "Em andamento e sem nenhuma atividade registrada.", acao: "Mudar situação" });
  }
  if (obra.lancamentosSemClassificacao?.length) {
    const n = obra.lancamentosSemClassificacao.length;
    alertas.push({ ...base, tipo: "SEM_FASE_ITEM", prioridade: 2, mensagem: `${n} ${n === 1 ? "lançamento" : "lançamentos"} do período sem fase e item.`, acao: "Ver lançamentos", lancamentos: obra.lancamentosSemClassificacao });
  }
  if (obra.coberturaPlanner !== null && obra.coberturaPlanner !== undefined && obra.coberturaPlanner < COBERTURA_PLANNER_ATENCAO) {
    alertas.push({ ...base, tipo: "BAIXA_COBERTURA_PLANNER", prioridade: 3, mensagem: `Só ${Math.round(obra.coberturaPlanner)}% das horas com fase e item estão no Planner.`, acao: "Análise temporal", href: link("analise-temporal") });
  }
  return alertas;
}
// Benchmark não é ação da semana: vira pendência de cadastro, e só para obra
// que já terminou (entregue ou encerrada).
function benchmarkACobrar(obra) {
  return obra.tipo !== "interno" && obra.ativo !== false && SITUACOES_ENCERRADAS.has(obra.situacao || "em_andamento") && Boolean(obra.benchmarkPendente);
}

// Sugestão para a primeira classificação (revisada pelo administrador antes de
// gravar). Interna: nome com termo típico de trabalho do setor. Situação: obra
// de cliente com lançamento nos últimos 30 dias fica em andamento; parada há
// mais tempo, entregue; sem nenhum lançamento, pausada.
const TERMOS_INTERNOS = ["reuniao", "coordenacao", "treinamento", "ti", "servidor", "computador", "licenca", "suporte", "site", "codigo", "escritorio", "empresa", "estagiari", "setor", "organizacional", "atividades", "revit", "3d", "ifc", "iluminancia", "laser", "memorial", "relatorio", "carimbo", "assinatura", "criacao", "viabilidade", "exame", "sow", "servicos gerais", "software", "dynamo", "manutencao"];
const normalizarTexto = (valor) => String(valor ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function pareceObraInterna(nome) {
  const texto = normalizarTexto(nome), palavras = texto.split(" ");
  return TERMOS_INTERNOS.some((termo) => termo.includes(" ") ? texto.includes(termo) : palavras.some((p) => (termo.length <= 4 ? p === termo : p.startsWith(termo))));
}
function sugerirClassificacao(obra) {
  const tipo = pareceObraInterna(obra.nome) ? "interno" : "cliente";
  if (tipo === "interno") return { tipo, situacao: "em_andamento" };
  const dias = obra.diasSemMovimentacao;
  return { tipo, situacao: dias === null || dias === undefined ? "pausada" : dias <= 30 ? "em_andamento" : "entregue" };
}

function calcularQualidadeDados(atividades, obras, idsPlanner) {
  const validas = atividadesUnicas(atividades).map((a) => ({ a, i: intervaloValido(a) }));
  const horas = (f) => validas.filter((x) => x.i && f(x.a)).reduce((s, x) => s + x.i.minutos, 0);
  const total = horas(() => true), totalClassificavel = horas((a) => projetoExigeFaseItem(a.projeto));
  const pct = (n, d = total) => d ? n / d * 100 : null;
  const elegiveis = obras.filter((o) => o.benchmarkElegivel);
  return { fase: pct(horas((a) => projetoExigeFaseItem(a.projeto) && String(a.fase || "").trim()), totalClassificavel), totalClassificavel: totalClassificavel / 60, item: pct(horas((a) => projetoExigeFaseItem(a.projeto) && String(a.item || "").trim()), totalClassificavel), planner: pct(horas((a) => projetoExigeFaseItem(a.projeto) && idsPlanner.has(String(a.id))), totalClassificavel), intervalosValidos: pct(validas.filter((x) => x.i).length, validas.length), fichasCaracterizadas: pct(obras.filter((o) => !o.pendenciasFicha.length).length, obras.length), benchmarkAvaliado: pct(elegiveis.filter((o) => !o.benchmarkPendente).length, elegiveis.length) };
}

module.exports = { SITUACOES_ENCERRADAS, benchmarkACobrar, pareceObraInterna, sugerirClassificacao, COBERTURA_PLANNER_ATENCAO, COBERTURA_PLANNER_BOA, DIAS_SEM_MOVIMENTACAO_ATENCAO, atividadesUnicas, calcularCoberturaPlanner, calcularQualidadeDados, calcularUltimaMovimentacao, classificarCoberturaPlanner, compararProjetosDetectadosCadastrados, construirAlertasGestao, diferencaDias, intervaloValido, completudeFicha, obterPendenciasFicha };