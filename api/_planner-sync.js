const { supabaseRequest, supabaseRequestTodos } = require("./_auth");
const { normalizarChavePlanner, normalizarProjetoPlanner, obterProjetoPlanner, obterCodigoProjetoPlanner, obterBucketModeloPlanner } = require("../atividades/planner-modelos");
const { separarItens, taxonomiaPlannerCompleta, projetoExigeFaseItem, agruparDestinosPlanner, destinoPlannerDaClassificacao, ehProjetoTodos } = require("../atividades/fase-item");
const { duracaoAtividadeMinutos, minutosDaClassificacao, obterClassificacoesAtividade } = require("../atividades/classificacoes");

const CHECKLISTS_TABLE = "planner_checklists";
const ITEMS_TABLE = "planner_checklist_itens";
const LINKS_TABLE = "atividade_planner_itens";
const ITEM_ALIASES = new Map([
  ["eletrocalhas", "eletrocalha"], ["perfilados", "perfilado"], ["cabos pp", "cabo pp"],
  ["tomadas de uso especifico", "tomada de uso especifico"], ["pontos de it-medico", "it-medico"]
]);

function obterCodigoProjetoDaAtividade(projeto) {
  const meta = obterProjetoPlanner(projeto);
  if (!meta || !projetoExigeFaseItem(meta.projeto)) return "";
  return obterCodigoProjetoPlanner(meta.projeto) || `PRJ-${meta.projeto.replace(/[^A-Za-z0-9]/g, "").slice(0, 3).toUpperCase() || "GER"}`;
}
function ehProjetoBaixaTensao(projeto) { return normalizarProjetoPlanner(projeto) === normalizarProjetoPlanner("Elétrico Baixa Tensão"); }
function gerarChavePlanner(obraId, codigoProjeto) { return `${String(obraId || "").trim()}::${String(codigoProjeto || "").trim().toUpperCase()}`; }
function normalizarItemPlanner(valor) {
  const chave = normalizarChavePlanner(valor).replace(/\s+/g, " ");
  return ITEM_ALIASES.get(chave) || chave;
}
function gerarChaveItemPlanner(fase, item) { return `${normalizarChavePlanner(fase)}::${normalizarItemPlanner(item)}`; }
function classificacoesDaAtividade(atividade) {
  return obterClassificacoesAtividade(atividade).filter((c) => normalizarChavePlanner(c.item) !== "outros");
}
function itensDaAtividade(atividade) {
  const classificacoes = classificacoesDaAtividade(atividade);
  return classificacoes.length ? classificacoes.map((c) => c.item) : separarItens(atividade.item).filter((item) => normalizarChavePlanner(item) !== "outros");
}
function minutosDaAtividade(atividade) {
  if (!atividade.data_inicio || !atividade.hora_inicio || !atividade.data_termino || !atividade.hora_termino) return 0;
  const inicio = new Date(`${atividade.data_inicio}T${atividade.hora_inicio}`);
  const fim = new Date(`${atividade.data_termino}T${atividade.hora_termino}`);
  const minutos = Math.round((fim - inicio) / 60000);
  return Number.isFinite(minutos) && minutos > 0 ? minutos : 0;
}

// `projetoChecklist` é o projeto do Planner ao qual o item pertence. Uma
// atividade "Todos" pode estar vinculada a Planners de várias disciplinas, e o
// item Documentos › Link do Elétrico Baixa Tensão recebe só os minutos de
// Iluminação, Tomadas etc., e não os de Lógica.
function minutosDoVinculoPlanner(atividade, itemPlanner, projetoChecklist) {
  if (ehProjetoTodos(atividade?.projeto) && projetoChecklist && !ehProjetoTodos(projetoChecklist)) {
    const chave = gerarChaveItemPlanner(itemPlanner?.etapa, itemPlanner?.atividade || itemPlanner?.estagio);
    const alvo = normalizarProjetoPlanner(projetoChecklist);
    return agruparDestinosPlanner(atividade.projeto, obterClassificacoesAtividade(atividade))
      .filter((grupo) => grupo.redirecionado && normalizarProjetoPlanner(grupo.projeto) === alvo)
      .flatMap((grupo) => grupo.classificacoes)
      .filter((c) => gerarChaveItemPlanner(c.fase, c.item) === chave)
      .reduce((total, c) => total + c.minutosDedicados, 0);
  }
  return minutosDaClassificacao(atividade, itemPlanner?.etapa, itemPlanner?.atividade || itemPlanner?.estagio, {
    normalizarFase: normalizarChavePlanner,
    normalizarItem: normalizarItemPlanner
  });
}
function agregarVinculosPlanner(links = [], projetoPorChecklist = new Map()) {
  const mapa = new Map();
  for (const link of links) {
    const a = link.atividade, item = link.item;
    if (!a || !item) continue;
    const minutosRateados = minutosDoVinculoPlanner(a, item, projetoPorChecklist.get(String(link.checklist_id ?? "")) || link.checklist?.projeto || "");
    // Um vínculo sem classificação correspondente é obsoleto: não pode herdar a
    // duração integral nem continuar contribuindo depois de uma edição do rateio.
    if (minutosRateados <= 0) continue;
    const atual = mapa.get(link.item_id) || { atividadeCount: 0, minutosRegistrados: 0, colaboradores: [], ultimaAtividade: "", atividades: [] };
    atual.atividadeCount += 1;
    atual.minutosRegistrados += minutosRateados;
    if (a.colaborador && !atual.colaboradores.includes(a.colaborador)) atual.colaboradores.push(a.colaborador);
    atual.ultimaAtividade = [atual.ultimaAtividade, a.data_termino || a.data_inicio || ""].sort().pop();
    atual.atividades.push({ ...a, minutosRateados, plannerItemId: link.item_id });
    mapa.set(link.item_id, atual);
  }
  return mapa;
}

async function localizarOuCriarPlanner(atividade, user, checklistEscolhidoId) {
  const codigo = obterCodigoProjetoDaAtividade(atividade.projeto);
  const chave = gerarChavePlanner(atividade.obra_id, codigo);
  const porChave = await supabaseRequest(CHECKLISTS_TABLE, `?chave_sincronizacao=eq.${encodeURIComponent(chave)}&select=*`);
  if (porChave?.[0]) {
    const checklist = porChave[0]; const responsaveis = new Set(listarResponsaveis(checklist.responsavel));
    if (atividade.colaborador && !responsaveis.has(atividade.colaborador)) { responsaveis.add(atividade.colaborador); await supabaseRequest(CHECKLISTS_TABLE, `?id=eq.${encodeURIComponent(checklist.id)}`, { method: "PATCH", body: JSON.stringify({ responsavel: JSON.stringify([...responsaveis]) }) }); checklist.responsavel = JSON.stringify([...responsaveis]); }
    return { checklist, criado: false };
  }
  const candidatos = await supabaseRequestTodos(CHECKLISTS_TABLE, `?obra_id=eq.${encodeURIComponent(atividade.obra_id)}&codigo_projeto=eq.${encodeURIComponent(codigo)}&select=*`);
  let escolhido = checklistEscolhidoId ? candidatos.find((item) => String(item.id) === String(checklistEscolhidoId)) : null;
  if (!escolhido && candidatos.length === 1) escolhido = candidatos[0];
  if (!escolhido && candidatos.length > 1) return { ambigua: true, candidatos: candidatos.map((item) => ({ id: item.id, nomeTarefa: item.nome_tarefa, tipo: item.tipo })) };
  if (escolhido) {
    const responsaveis = new Set(listarResponsaveis(escolhido.responsavel)); responsaveis.add(atividade.colaborador);
    const rows = await supabaseRequest(CHECKLISTS_TABLE, `?id=eq.${encodeURIComponent(escolhido.id)}`, { method: "PATCH", body: JSON.stringify({ chave_sincronizacao: chave, origem: escolhido.origem === "atividade" ? "atividade" : "hibrido", responsavel: JSON.stringify([...responsaveis].filter(Boolean)) }) });
    return { checklist: rows[0] || escolhido, criado: false };
  }
  const meta = obterProjetoPlanner(atividade.projeto);
  const projetoCanonico = meta?.projeto || atividade.projeto;
  const novo = { obra_id: atividade.obra_id, obra: atividade.obra, projeto: projetoCanonico, codigo_projeto: codigo, tipo: null,
    nome_tarefa: projetoCanonico, status: "Em andamento", prioridade: atividade.prioridade || "P1", data_inicio: atividade.data_inicio || null,
    data_conclusao: atividade.data_prevista || null, bucket: obterBucketModeloPlanner(projetoCanonico, codigo) || "Outros", responsavel: JSON.stringify([atividade.colaborador].filter(Boolean)),
    origem: "atividade", chave_sincronizacao: chave, configuracao_automatica_concluida: false, criado_por: user?.id || null, criado_por_nome: user?.nome || atividade.colaborador };
  try {
    const rows = await supabaseRequest(CHECKLISTS_TABLE, "", { method: "POST", body: JSON.stringify(novo) });
    return { checklist: rows[0], criado: true };
  } catch (error) {
    if (!/duplicate|unique|23505/i.test(error.message || "") && error.statusCode !== 409) throw error;
    const concorrente = await supabaseRequest(CHECKLISTS_TABLE, `?chave_sincronizacao=eq.${encodeURIComponent(chave)}&select=*`);
    if (!concorrente?.[0]) throw error;
    return { checklist: concorrente[0], criado: false };
  }
}
function listarResponsaveis(valor) {
  if (Array.isArray(valor)) return valor;
  try { const parsed = JSON.parse(valor || "[]"); if (Array.isArray(parsed)) return parsed; } catch (_) { /* legado */ }
  return String(valor || "").split(/\s*(?:·|,|;|\|)\s*/).filter(Boolean);
}
async function localizarOuCriarItemPlanner(checklistId, fase, item, ordem) {
  const chave = gerarChaveItemPlanner(fase, item);
  const existentes = await supabaseRequestTodos(ITEMS_TABLE, `?checklist_id=eq.${encodeURIComponent(checklistId)}&select=*`);
  let existente = existentes.find((row) => row.chave_sincronizacao === chave || gerarChaveItemPlanner(row.etapa, row.atividade || row.estagio) === chave);
  if (existente) {
    if (!existente.chave_sincronizacao) await supabaseRequest(ITEMS_TABLE, `?id=eq.${encodeURIComponent(existente.id)}&chave_sincronizacao=is.null`, { method: "PATCH", body: JSON.stringify({ chave_sincronizacao: chave }) }).catch(() => null);
    return { item: existente, criado: false };
  }
  try {
    const rows = await supabaseRequest(ITEMS_TABLE, "", { method: "POST", body: JSON.stringify({ checklist_id: checklistId, etapa: fase, atividade: item, texto: `${fase} — ${item}`, ordem, origem: "atividade", chave_sincronizacao: chave }) });
    return { item: rows[0], criado: true };
  } catch (error) {
    if (!/duplicate|unique|23505/i.test(error.message || "") && error.statusCode !== 409) throw error;
    const rows = await supabaseRequestTodos(ITEMS_TABLE, `?checklist_id=eq.${encodeURIComponent(checklistId)}&chave_sincronizacao=eq.${encodeURIComponent(chave)}&select=*`);
    if (!rows?.[0]) throw error;
    return { item: rows[0], criado: false };
  }
}
async function removerVinculosAtividade(atividadeId) {
  const antigos = await supabaseRequestTodos(LINKS_TABLE, `?atividade_id=eq.${encodeURIComponent(atividadeId)}&select=item_id&order=atividade_id.asc,item_id.asc`);
  await supabaseRequest(LINKS_TABLE, `?atividade_id=eq.${encodeURIComponent(atividadeId)}`, { method: "DELETE" });
  return antigos || [];
}
async function limparItensOrfaos(vinculos) {
  const ids = [...new Set((vinculos || []).map((vinculo) => vinculo.item_id).filter(Boolean))];
  if (!ids.length) return;
  const filtro = ids.map(encodeURIComponent).join(",");
  const restantes = await supabaseRequestTodos(LINKS_TABLE, `?item_id=in.(${filtro})&select=item_id&order=atividade_id.asc,item_id.asc`);
  const vinculados = new Set((restantes || []).map((item) => String(item.item_id)));
  const candidatos = ids.filter((id) => !vinculados.has(String(id)));
  if (!candidatos.length) return;
  const filtroCandidatos = candidatos.map(encodeURIComponent).join(",");
  const itens = await supabaseRequestTodos(ITEMS_TABLE, `?id=in.(${filtroCandidatos})&origem=eq.atividade&data_prevista=is.null&hora_prevista=is.null&responsavel=is.null&observacoes=is.null&select=id,checklist_id,concluido`);
  // Em "Todos" os estágios só existem por causa das atividades (Demanda › TCE
  // etc.): sem atividade, saem mesmo marcados como concluídos. Nos demais
  // projetos, um estágio concluído é mantido.
  const concluidos = (itens || []).filter((item) => item.concluido);
  const checklistsTodos = new Set();
  if (concluidos.length) {
    const ids = [...new Set(concluidos.map((item) => item.checklist_id))].map(encodeURIComponent).join(",");
    (await supabaseRequestTodos(CHECKLISTS_TABLE, `?id=in.(${ids})&select=id,projeto&order=id.asc`)).filter((c) => ehProjetoTodos(c.projeto)).forEach((c) => checklistsTodos.add(String(c.id)));
  }
  const orfaos = (itens || []).filter((item) => !item.concluido || checklistsTodos.has(String(item.checklist_id))).map((item) => item.id).filter(Boolean);
  if (orfaos.length) await supabaseRequest(ITEMS_TABLE, `?id=in.(${orfaos.map(encodeURIComponent).join(",")})`, { method: "DELETE" });
}

function itemPorChave(itens) {
  return new Map((itens || []).map((item) => [item.chave_sincronizacao || gerarChaveItemPlanner(item.etapa, item.atividade || item.estagio), item]));
}

async function localizarOuCriarItensEmLote(checklistId, classificacoes) {
  let existentes = await supabaseRequestTodos(ITEMS_TABLE, `?checklist_id=eq.${encodeURIComponent(checklistId)}&select=*`);
  let porChave = itemPorChave(existentes);
  const faltantes = classificacoes.map((classificacao, ordem) => ({ classificacao, ordem, chave: gerarChaveItemPlanner(classificacao.fase, classificacao.item) })).filter(({ chave }) => !porChave.has(chave));
  if (faltantes.length) {
    const payload = faltantes.map(({ classificacao, ordem, chave }) => ({ checklist_id: checklistId, etapa: classificacao.fase, atividade: classificacao.item, texto: `${classificacao.fase} — ${classificacao.item}`, ordem, origem: "atividade", chave_sincronizacao: chave }));
    try {
      const criados = await supabaseRequest(ITEMS_TABLE, "", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(payload) });
      existentes = existentes.concat(criados || []);
    } catch (error) {
      if (!/duplicate|unique|23505/i.test(error.message || "") && error.statusCode !== 409) throw error;
      existentes = await supabaseRequestTodos(ITEMS_TABLE, `?checklist_id=eq.${encodeURIComponent(checklistId)}&select=*`);
    }
    porChave = itemPorChave(existentes);
  }
  const itens = classificacoes.map((classificacao) => porChave.get(gerarChaveItemPlanner(classificacao.fase, classificacao.item))).filter(Boolean);
  if (itens.length !== classificacoes.length) throw new Error("Não foi possível localizar todos os itens do Planner.");
  return { itens, itensCriados: faltantes.filter(({ chave }) => porChave.has(chave)).length };
}
async function sincronizarAtividadeComPlanner(atividade, { user, checklistId } = {}) {
  if (!projetoExigeFaseItem(obterProjetoPlanner(atividade.projeto)?.projeto || atividade.projeto)) { const antigos = await removerVinculosAtividade(atividade.id); await limparItensOrfaos(antigos); return { status: "ignorado" }; }
  const classificacoes = classificacoesDaAtividade(atividade);
  if (!atividade.obra_id || !atividade.id || !classificacoes.length) return { status: "ignorado" };
  // Um grupo por Planner de destino. Fora de "Todos" há sempre um só grupo, o do
  // próprio projeto; em "Todos", cada disciplina das fases documentais vai para
  // o Planner dela, e o restante (ART, Demanda, itens livres) continua em "Todos".
  // Uma disciplina que ficou com 0 min no rateio (ex.: 7 min divididos entre 12
  // itens) não ganha vínculo: o total continua batendo e o Planner não mostra
  // estágios de 0h. Atividade ainda em aberto (sem duração) vincula tudo.
  const comDuracao = duracaoAtividadeMinutos(atividade) > 0;
  const grupos = agruparDestinosPlanner(atividade.projeto, classificacoes)
    .map((grupo) => ({ ...grupo, classificacoes: comDuracao ? grupo.classificacoes.filter((c) => c.minutosDedicados > 0) : grupo.classificacoes }))
    .filter((grupo) => grupo.classificacoes.length);
  if (!grupos.length) { const antigos = await removerVinculosAtividade(atividade.id); await limparItensOrfaos(antigos); return { status: "ignorado" }; }
  const localizados = [];
  for (const grupo of grupos) {
    const localizado = await localizarOuCriarPlanner({ ...atividade, projeto: grupo.projeto }, user, checklistId);
    if (localizado.ambigua) return { status: "ambigua", projeto: grupo.projeto, candidatos: localizado.candidatos };
    localizados.push({ grupo, ...localizado });
  }
  const [antigos, ...itensPorGrupo] = await Promise.all([
    supabaseRequestTodos(LINKS_TABLE, `?atividade_id=eq.${encodeURIComponent(atividade.id)}&select=item_id&order=atividade_id.asc,item_id.asc`),
    ...localizados.map((l) => localizarOuCriarItensEmLote(l.checklist.id, l.grupo.classificacoes))
  ]);
  const vinculos = localizados.flatMap((l, i) => itensPorGrupo[i].itens.map((item) => ({ atividade_id: atividade.id, checklist_id: l.checklist.id, item_id: item.id })));
  const desejados = new Set(vinculos.map((v) => String(v.item_id)));
  const removidos = (antigos || []).filter((v) => !desejados.has(String(v.item_id)));
  if (removidos.length) await supabaseRequest(LINKS_TABLE, `?atividade_id=eq.${encodeURIComponent(atividade.id)}&item_id=in.(${removidos.map((v) => encodeURIComponent(v.item_id)).join(",")})`, { method: "DELETE" });
  await supabaseRequest(LINKS_TABLE, "?on_conflict=atividade_id,item_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify(vinculos) });
  await limparItensOrfaos(removidos);
  // Planners que só recebem documentos vindos de "Todos" não abrem a janela de
  // configuração: ela aparece quando chegar a primeira atividade da disciplina.
  const checklists = localizados.map((l) => ({ checklistId: l.checklist.id, projeto: l.grupo.projeto, redirecionado: l.grupo.redirecionado, criado: l.criado,
    precisaConfigurar: !l.grupo.redirecionado && (l.criado || !l.checklist.configuracao_automatica_concluida) }));
  const principal = checklists.find((c) => !c.redirecionado) || checklists[0];
  const itens = localizados.flatMap((l, i) => l.grupo.classificacoes.map((c, j) => ({ id: itensPorGrupo[i].itens[j].id, checklistId: l.checklist.id, projeto: l.grupo.projeto, fase: c.fase, item: c.item, minutosDedicados: c.minutosDedicados })));
  return { status: "sincronizado", checklistId: principal.checklistId, itemIds: vinculos.map((v) => v.item_id), plannerCriado: checklists.some((c) => c.criado),
    itensCriados: itensPorGrupo.reduce((total, r) => total + r.itensCriados, 0), precisaConfigurar: principal.precisaConfigurar, checklists, itens };
}
// Estágios do Planner "Todos" que pertencem a uma disciplina (Link › Iluminação
// etc.), com o destino deles: Elétrico Baixa Tensão › Documentos › Link.
async function estagiosTodosComDestino({ todos = false } = {}) {
  const planners = await supabaseRequestTodos(CHECKLISTS_TABLE, "?projeto=eq.Todos&select=*&order=id.asc");
  const itens = [];
  for (let inicio = 0; inicio < planners.length; inicio += 75) {
    const ids = planners.slice(inicio, inicio + 75).map((p) => encodeURIComponent(p.id)).join(",");
    itens.push(...await supabaseRequestTodos(ITEMS_TABLE, `?checklist_id=in.(${ids})&select=*&order=id.asc`));
  }
  const comDestino = itens.map((item) => ({ ...item, destino: destinoPlannerDaClassificacao("Todos", item.etapa, item.atividade || item.estagio) })).filter((item) => todos || item.destino.redirecionado);
  const vinculados = new Set();
  for (let inicio = 0; inicio < comDestino.length; inicio += 100) {
    const ids = comDestino.slice(inicio, inicio + 100).map((i) => encodeURIComponent(i.id)).join(",");
    (await supabaseRequestTodos(LINKS_TABLE, `?item_id=in.(${ids})&select=item_id&order=atividade_id.asc,item_id.asc`)).forEach((v) => vinculados.add(String(v.item_id)));
  }
  return { planners, itens: comDestino.map((item) => ({ ...item, vinculado: vinculados.has(String(item.id)) })) };
}
// Antes de mover as atividades: o que estava concluído em "Todos" fica concluído
// no destino. Documentos › Link do Elétrico só é marcado quando todos os estágios
// de origem usados (Link › Iluminação, Link › Tomadas…) estavam concluídos.
async function transferirConclusoesTodos(user) {
  const { planners, itens } = await estagiosTodosComDestino();
  const porPlanner = new Map(planners.map((p) => [String(p.id), p]));
  const grupos = new Map();
  for (const item of itens) {
    if (!item.concluido && !item.vinculado) continue;
    const chave = `${item.checklist_id}|${normalizarChavePlanner(item.destino.projeto)}|${gerarChaveItemPlanner(item.destino.fase, item.destino.item)}`;
    if (!grupos.has(chave)) grupos.set(chave, { planner: porPlanner.get(String(item.checklist_id)), destino: item.destino, fontes: [] });
    grupos.get(chave).fontes.push(item);
  }
  // Em paralelo por Planner de destino (obra + projeto) e em série dentro de cada
  // um, para que dois estágios não criem o mesmo Planner ao mesmo tempo.
  const filas = new Map();
  for (const grupo of grupos.values()) {
    if (!grupo.planner?.obra_id || !grupo.fontes.every((f) => f.concluido)) continue;
    const chave = `${grupo.planner.obra_id}|${normalizarChavePlanner(grupo.destino.projeto)}`;
    if (!filas.has(chave)) filas.set(chave, []);
    filas.get(chave).push(grupo);
  }
  let transferidas = 0;
  const pendentes = [...filas.values()];
  await Promise.all(Array.from({ length: Math.min(6, pendentes.length) }, async () => {
    for (let fila = pendentes.shift(); fila; fila = pendentes.shift()) { const feitas = await transferirFila(fila, user); transferidas += feitas; }
  }));
  return transferidas;
}
async function transferirFila(fila, user) {
  let transferidas = 0;
  for (const { planner, destino, fontes } of fila) {
    const localizado = await localizarOuCriarPlanner({ obra_id: planner.obra_id, obra: planner.obra, projeto: destino.projeto, colaborador: listarResponsaveis(planner.responsavel)[0] || "", prioridade: planner.prioridade, data_inicio: planner.data_inicio, data_prevista: null }, user);
    if (localizado.ambigua) continue;
    const { item } = await localizarOuCriarItemPlanner(localizado.checklist.id, destino.fase, destino.item, 900);
    if (item.concluido) continue;
    const ultima = [...fontes].sort((a, b) => String(a.concluido_em || "").localeCompare(String(b.concluido_em || ""))).pop();
    await supabaseRequest(ITEMS_TABLE, `?id=eq.${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify({ concluido: true, concluido_em: ultima.concluido_em || new Date().toISOString(), concluido_por: ultima.concluido_por || null, concluido_por_nome: ultima.concluido_por_nome || null }) });
    transferidas += 1;
  }
  return transferidas;
}
// Depois de mover as atividades: apaga de "Todos" os estágios de disciplina que
// ficaram sem atividade. Os que têm prazo, responsável ou observação ficam.
async function limparEstagiosTodosMovidos() {
  // Todos os estágios de "Todos" sem atividade (documentos movidos e sobras
  // como Demanda › TCE de 0h), exceto os com prazo, responsável ou observação.
  const { itens } = await estagiosTodosComDestino({ todos: true });
  const ids = itens.filter((i) => !i.vinculado && !i.data_prevista && !i.hora_prevista && !String(i.responsavel || "").trim() && !String(i.observacoes || "").trim()).map((i) => i.id);
  for (let inicio = 0; inicio < ids.length; inicio += 100) await supabaseRequest(ITEMS_TABLE, `?id=in.(${ids.slice(inicio, inicio + 100).map(encodeURIComponent).join(",")})`, { method: "DELETE" });
  return { removidos: ids.length, mantidos: itens.filter((i) => !i.vinculado).length - ids.length };
}
// Reaplica a sincronização às atividades "Todos" já lançadas, em lotes, para
// levar os documentos antigos aos Planners das disciplinas. Ao terminar, apaga
// os Planners "Todos" criados automaticamente que ficaram sem nenhum item.
async function reorganizarPlannerTodos({ user, apos = "", limite = 10, etapa = "" } = {}) {
  // Primeiro passo, numa chamada própria: levar as conclusões, antes que as
  // atividades saiam dos estágios antigos.
  if (etapa === "conclusoes") return { etapa, processadas: 0, ultimoId: "", concluido: false, conclusoesTransferidas: await transferirConclusoesTodos(user) };
  const tamanho = Math.max(1, Math.min(50, Math.trunc(Number(limite)) || 10));
  const filtroApos = apos ? `&id=gt.${encodeURIComponent(apos)}` : "";
  const rows = await supabaseRequest("atividades_colaboradores", `?projeto=eq.Todos&obra_id=not.is.null${filtroApos}&select=*,atividade_classificacoes(*)&order=id.asc&limit=${tamanho}`);
  const resumo = { sincronizadas: 0, ignoradas: 0, ambiguas: 0, erros: 0, conclusoesTransferidas: 0, estagiosRemovidos: 0, estagiosMantidos: 0 };
  for (const row of rows || []) {
    const { atividade_classificacoes: classificacoes, ...atividade } = row;
    try {
      const r = await sincronizarAtividadeComPlanner({ ...atividade, classificacoes }, { user });
      if (r.status === "sincronizado") resumo.sincronizadas += 1; else if (r.status === "ambigua") resumo.ambiguas += 1; else resumo.ignoradas += 1;
    } catch (error) { console.error("Falha ao reorganizar atividade", atividade.id, error); resumo.erros += 1; }
  }
  const concluido = (rows || []).length < tamanho;
  let plannersRemovidos = 0;
  if (concluido) {
    const limpeza = await limparEstagiosTodosMovidos();
    resumo.estagiosRemovidos = limpeza.removidos; resumo.estagiosMantidos = limpeza.mantidos;
    const plannersTodos = await supabaseRequestTodos(CHECKLISTS_TABLE, "?projeto=eq.Todos&origem=eq.atividade&select=id&order=id.asc");
    for (const planner of plannersTodos || []) {
      const itens = await supabaseRequest(ITEMS_TABLE, `?checklist_id=eq.${encodeURIComponent(planner.id)}&select=id&limit=1`);
      if ((itens || []).length) continue;
      await supabaseRequest(CHECKLISTS_TABLE, `?id=eq.${encodeURIComponent(planner.id)}`, { method: "DELETE" });
      plannersRemovidos += 1;
    }
  }
  return { processadas: (rows || []).length, ultimoId: rows?.length ? rows[rows.length - 1].id : apos, concluido, plannersRemovidos, ...resumo };
}
async function agregarAtividadesDosItens(checklistIds, projetoPorChecklist) {
  if (!checklistIds.length) return new Map();
  if (!(projetoPorChecklist instanceof Map)) {
    const rows = await supabaseRequestTodos(CHECKLISTS_TABLE, `?id=in.(${checklistIds.map(encodeURIComponent).join(",")})&select=id,projeto&order=id.asc`);
    projetoPorChecklist = new Map((rows || []).map((row) => [String(row.id), row.projeto]));
  }
  // `planner_checklist_itens` stores the stage name in `atividade`. Requesting
  // the legacy/nonexistent `estagio` column makes PostgREST reject the entire
  // Planner request with HTTP 400 before the board or Gantt can be rendered.
  const links = await supabaseRequestTodos(LINKS_TABLE, `?checklist_id=in.(${checklistIds.map(encodeURIComponent).join(",")})&select=item_id,checklist_id,item:planner_checklist_itens(etapa,atividade),atividade:atividades_colaboradores(*,atividade_classificacoes(*))&order=atividade_id.asc,item_id.asc`);
  return agregarVinculosPlanner(links || [], projetoPorChecklist);
}
async function configurarPlannerAutomatico({ checklistId, modo, tipo, selecao, user }) {
  const rows = await supabaseRequest(CHECKLISTS_TABLE, `?id=eq.${encodeURIComponent(checklistId)}&select=*`); const checklist = rows?.[0];
  if (!checklist) throw Object.assign(new Error("Planner não encontrado."), { statusCode: 404 });
  if (user?.perfil !== "admin" && !listarResponsaveis(checklist.responsavel).some((n) => normalizarChavePlanner(user.nome).includes(normalizarChavePlanner(n)))) throw Object.assign(new Error("Sem permissão para configurar este Planner."), { statusCode: 403 });
  const grupos = modo === "completo" ? taxonomiaPlannerCompleta(obterProjetoPlanner(checklist.projeto)?.projeto || checklist.projeto) : modo === "personalizado" ? (selecao || []) : [];
  let ordem = 1000; for (const grupo of grupos) for (const item of grupo.estagios || grupo.itens || []) { await localizarOuCriarItemPlanner(checklist.id, grupo.etapa || grupo.fase, item, ordem++); }
  await supabaseRequest(CHECKLISTS_TABLE, `?id=eq.${encodeURIComponent(checklist.id)}`, { method: "PATCH", body: JSON.stringify({ tipo: tipo || null, configuracao_automatica_concluida: true }) });
  return { status: "sincronizado", checklistId: checklist.id };
}

module.exports = { agregarAtividadesDosItens, agregarVinculosPlanner, classificacoesDaAtividade, configurarPlannerAutomatico, ehProjetoBaixaTensao, projetoExigeFaseItem, gerarChaveItemPlanner, gerarChavePlanner, itemPorChave, itensDaAtividade, limparItensOrfaos, minutosDaAtividade, minutosDoVinculoPlanner, normalizarItemPlanner, obterCodigoProjetoDaAtividade, removerVinculosAtividade, reorganizarPlannerTodos, sincronizarAtividadeComPlanner };