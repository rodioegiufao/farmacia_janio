// Une dois estágios de uma tarefa do Planner digitados de formas diferentes
// ("Hosp Ortopédico" e "Hospital ortopédico"). Os estágios nascem do texto das
// atividades, então a união corrige também a fase/item dos lançamentos; sem
// isso, o próximo salvamento recriaria o estágio com o nome errado.
const { supabaseRequest, supabaseRequestTodos } = require("./_auth");
const { gerarChaveItemPlanner, normalizarItemPlanner } = require("./_planner-sync");
const { normalizarChavePlanner, normalizarProjetoPlanner } = require("../atividades/planner-modelos");
const { destinoPlannerDaClassificacao, obterItensDoProjetoFase, separarItens } = require("../atividades/fase-item");

const enc = encodeURIComponent;
const texto = (valor) => String(valor ?? "").trim();
const erro = (mensagem, statusCode = 422) => Object.assign(new Error(mensagem), { statusCode });
const nomeItem = (item) => texto(item.atividade || item.estagio);
const CAMPOS_PLANEJAMENTO = ["data_prevista", "hora_prevista", "responsavel", "observacoes"];

async function carregar(checklistId, origemId, destinoId) {
  if (!checklistId || !origemId || !destinoId) throw erro("Informe a tarefa e os dois estágios.", 400);
  if (String(origemId) === String(destinoId)) throw erro("Escolha dois estágios diferentes.");
  const [checklists, itens] = await Promise.all([
    supabaseRequest("planner_checklists", `?id=eq.${enc(checklistId)}&select=id,projeto,obra`),
    supabaseRequestTodos("planner_checklist_itens", `?checklist_id=eq.${enc(checklistId)}&select=*&order=id.asc`)
  ]);
  const checklist = checklists?.[0];
  if (!checklist) throw erro("Tarefa não encontrada.", 404);
  const origem = itens.find((i) => String(i.id) === String(origemId)), destino = itens.find((i) => String(i.id) === String(destinoId));
  if (!origem || !destino) throw erro("Os dois estágios precisam ser da mesma tarefa.");
  return { checklist, itens, origem, destino };
}

// Troca, dentro de uma atividade, as classificações que geram um dos estágios
// unidos pela fase/item finais. Duas classificações que viram a mesma somam os
// minutos, então o total da atividade não muda.
function planejarCorrecaoAtividade(atividade, { chaves, alvo, projetoChecklist }) {
  const geraEstagio = (fase, item) => {
    const destino = destinoPlannerDaClassificacao(atividade.projeto, fase, item);
    return { redirecionado: destino.redirecionado, casa: normalizarProjetoPlanner(destino.projeto) === projetoChecklist && chaves.has(gerarChaveItemPlanner(destino.fase, destino.item)) };
  };
  const doProjeto = (fase) => obterItensDoProjetoFase(atividade.projeto, fase);
  const classificacoes = atividade.atividade_classificacoes || [];
  const plano = { atualizar: [], apagar: [], atividade: null, bloqueio: "" };
  if (classificacoes.length) {
    const finais = new Map();
    for (const c of classificacoes) {
      const { redirecionado, casa } = geraEstagio(c.fase, c.item);
      if (casa && redirecionado) { plano.bloqueio = "Este estágio recebe documentos lançados em \"Todos\" (Link, Plotagem, Assinaturas ou Fiscalização). Corrija esses lançamentos pela própria atividade."; return plano; }
      const fase = casa ? alvo.fase : c.fase, item = casa ? alvo.item : c.item;
      const chave = `${normalizarChavePlanner(fase)}::${normalizarItemPlanner(item)}`;
      const existente = finais.get(chave);
      if (existente) {
        existente.minutos_dedicados = (Number(existente.minutos_dedicados) || 0) + (Number(c.minutos_dedicados) || 0);
        if (!plano.atualizar.includes(existente)) plano.atualizar.push(existente);
        plano.apagar.push(c.id);
        continue;
      }
      const registro = casa ? { id: c.id, fase, item, item_outro: doProjeto(fase).includes(item) ? null : item, minutos_dedicados: c.minutos_dedicados } : { id: c.id, fase: c.fase, item: c.item, item_outro: c.item_outro, minutos_dedicados: c.minutos_dedicados };
      if (casa) plano.atualizar.push(registro);
      finais.set(chave, registro);
    }
  }
  // Texto resumido da atividade (fase e itens separados por " · "), usado nas
  // listas e nos lançamentos antigos que não têm rateio por item.
  const itensTexto = separarItens(atividade.item);
  const trocados = itensTexto.map((item) => (geraEstagio(atividade.fase, item).casa ? alvo.item : item));
  const mudouItens = trocados.some((item, i) => item !== itensTexto[i]);
  if (mudouItens) {
    const todosTrocados = itensTexto.every((item) => geraEstagio(atividade.fase, item).casa);
    plano.atividade = { item: [...new Set(trocados)].join(" · "), ...(todosTrocados && texto(atividade.fase) !== alvo.fase ? { fase: alvo.fase } : {}) };
  }
  if (plano.bloqueio === "" && !classificacoes.length && itensTexto.some((item) => geraEstagio(atividade.fase, item).redirecionado && geraEstagio(atividade.fase, item).casa)) {
    plano.bloqueio = "Este estágio recebe documentos lançados em \"Todos\" (Link, Plotagem, Assinaturas ou Fiscalização). Corrija esses lançamentos pela própria atividade.";
  }
  return plano;
}

async function prepararUniao({ checklistId, origemId, destinoId, nomeFinal }) {
  const { checklist, itens, origem, destino } = await carregar(checklistId, origemId, destinoId);
  const alvo = { fase: texto(destino.etapa), item: texto(nomeFinal) || nomeItem(destino) };
  if (alvo.item.length > 200) throw erro("O nome final deve ter no máximo 200 caracteres.");
  const chaveFinal = gerarChaveItemPlanner(alvo.fase, alvo.item);
  const conflito = itens.find((i) => ![String(origem.id), String(destino.id)].includes(String(i.id)) && gerarChaveItemPlanner(i.etapa, nomeItem(i)) === chaveFinal);
  if (conflito) throw erro(`Já existe o estágio "${conflito.etapa} › ${nomeItem(conflito)}" nesta tarefa. Una com ele em vez de renomear.`, 409);
  const chaves = new Set([gerarChaveItemPlanner(origem.etapa, nomeItem(origem)), gerarChaveItemPlanner(destino.etapa, nomeItem(destino))]);
  const [vinculosOrigem, vinculosDestino] = await Promise.all([origem, destino].map((item) => supabaseRequestTodos("atividade_planner_itens", `?item_id=eq.${enc(item.id)}&select=atividade_id,item_id&order=atividade_id.asc,item_id.asc`)));
  const ids = [...new Set([...vinculosOrigem, ...vinculosDestino].map((v) => String(v.atividade_id)))];
  const atividades = [];
  for (let inicio = 0; inicio < ids.length; inicio += 80) {
    atividades.push(...await supabaseRequestTodos("atividades_colaboradores", `?id=in.(${ids.slice(inicio, inicio + 80).map(enc).join(",")})&select=id,projeto,fase,item,atividade_classificacoes(*)&order=id.asc`));
  }
  const planos = atividades.map((atividade) => ({ atividade, plano: planejarCorrecaoAtividade(atividade, { chaves, alvo, projetoChecklist: normalizarProjetoPlanner(checklist.projeto) }) }));
  const bloqueio = planos.find(({ plano }) => plano.bloqueio)?.plano.bloqueio || "";
  return { checklist, origem, destino, alvo, vinculosOrigem, vinculosDestino, planos, bloqueio };
}

async function previaUniaoEstagios(dados) {
  const p = await prepararUniao(dados);
  return {
    origem: { id: p.origem.id, etapa: p.origem.etapa, nome: nomeItem(p.origem), atividades: p.vinculosOrigem.length, concluido: Boolean(p.origem.concluido) },
    destino: { id: p.destino.id, etapa: p.destino.etapa, nome: nomeItem(p.destino), atividades: p.vinculosDestino.length, concluido: Boolean(p.destino.concluido) },
    nomeFinal: p.alvo.item,
    atividadesCorrigidas: p.planos.filter(({ plano }) => plano.atualizar.length || plano.apagar.length || plano.atividade).length,
    bloqueio: p.bloqueio
  };
}

async function unirEstagios(dados) {
  const p = await prepararUniao(dados);
  if (p.bloqueio) throw erro(p.bloqueio);
  // 1. Lançamentos: fase/item corrigidos (as horas continuam as mesmas).
  for (const { atividade, plano } of p.planos) {
    for (const c of plano.atualizar) await supabaseRequest("atividade_classificacoes", `?id=eq.${enc(c.id)}`, { method: "PATCH", body: JSON.stringify({ fase: c.fase, item: c.item, item_outro: c.item_outro, minutos_dedicados: c.minutos_dedicados, atualizado_em: new Date().toISOString() }) });
    if (plano.apagar.length) await supabaseRequest("atividade_classificacoes", `?id=in.(${plano.apagar.map(enc).join(",")})`, { method: "DELETE" });
    if (plano.atividade) await supabaseRequest("atividades_colaboradores", `?id=eq.${enc(atividade.id)}`, { method: "PATCH", body: JSON.stringify({ ...plano.atividade, atualizado_em: new Date().toISOString() }) });
  }
  // 2. Vínculos do estágio que some passam para o que fica, sem duplicar atividade.
  const jaNoDestino = new Set(p.vinculosDestino.map((v) => String(v.atividade_id)));
  const repetidas = p.vinculosOrigem.filter((v) => jaNoDestino.has(String(v.atividade_id))).map((v) => v.atividade_id);
  if (repetidas.length) await supabaseRequest("atividade_planner_itens", `?item_id=eq.${enc(p.origem.id)}&atividade_id=in.(${repetidas.map(enc).join(",")})`, { method: "DELETE" });
  if (p.vinculosOrigem.length > repetidas.length) await supabaseRequest("atividade_planner_itens", `?item_id=eq.${enc(p.origem.id)}`, { method: "PATCH", body: JSON.stringify({ item_id: p.destino.id }) });
  // 3. Estado do estágio: concluído se um dos dois estava; prazo, responsável e
  // observação do que fica, completados com os do que some.
  const ajuste = { etapa: p.alvo.fase, atividade: p.alvo.item, texto: `${p.alvo.fase} — ${p.alvo.item}`, chave_sincronizacao: gerarChaveItemPlanner(p.alvo.fase, p.alvo.item), atualizado_em: new Date().toISOString() };
  if (p.origem.concluido && !p.destino.concluido) Object.assign(ajuste, { concluido: true, concluido_em: p.origem.concluido_em, concluido_por: p.origem.concluido_por, concluido_por_nome: p.origem.concluido_por_nome });
  CAMPOS_PLANEJAMENTO.forEach((campo) => { if (!texto(p.destino[campo]) && texto(p.origem[campo])) ajuste[campo] = p.origem[campo]; });
  if (texto(p.destino.observacoes) && texto(p.origem.observacoes) && texto(p.destino.observacoes) !== texto(p.origem.observacoes)) ajuste.observacoes = `${texto(p.destino.observacoes)}\n\n${texto(p.origem.observacoes)}`;
  // O estágio que some sai antes do renome: o nome final pode ser o dele.
  await supabaseRequest("planner_checklist_itens", `?id=eq.${enc(p.origem.id)}`, { method: "DELETE" });
  const atualizados = await supabaseRequest("planner_checklist_itens", `?id=eq.${enc(p.destino.id)}`, { method: "PATCH", body: JSON.stringify(ajuste) });
  return { item: atualizados?.[0] || null, removidoId: p.origem.id, nomeFinal: p.alvo.item, atividadesCorrigidas: p.planos.filter(({ plano }) => plano.atualizar.length || plano.apagar.length || plano.atividade).length, vinculosMovidos: p.vinculosOrigem.length - repetidas.length };
}

module.exports = { previaUniaoEstagios, unirEstagios, _test: { planejarCorrecaoAtividade } };
