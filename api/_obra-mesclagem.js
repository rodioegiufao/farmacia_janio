// Mesclagem de obras duplicadas (Administração > Obras).
// Tudo o que aponta para a obra de ORIGEM passa para a obra de DESTINO; a origem é apagada no final.
// Sem transação no PostgREST: cada passo é idempotente, então repetir a mesclagem conclui uma execução interrompida.
const { supabaseRequest, supabaseRequestTodos } = require("./_auth");
const { localizarObraPorId, localizarObraPorNome, normalizarNomeObra } = require("./_obras");
const { chaveProjeto } = require("./_obra-ficha");

const enc = encodeURIComponent;
const erro = (mensagem, statusCode = 422) => Object.assign(new Error(mensagem), { statusCode });
const texto = (valor) => String(valor ?? "").trim();
const normalizar = (valor) => texto(valor).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ");

// Mesma chave usada pela sincronização do Planner (api/_planner-sync.js)
function chavePlanner(obraId, codigoProjeto) { return `${texto(obraId)}::${texto(codigoProjeto).toUpperCase()}`; }
function chaveItem(item) { return item.chave_sincronizacao || `${normalizar(item.etapa)}::${normalizar(item.atividade || item.texto)}`; }
function identidadeChecklist(checklist) { return texto(checklist.codigo_projeto).toUpperCase() || `projeto:${normalizar(checklist.projeto)}`; }

function listarResponsaveis(valor) {
  if (Array.isArray(valor)) return valor.map(texto).filter(Boolean);
  const bruto = texto(valor);
  if (!bruto) return [];
  try { const lista = JSON.parse(bruto); if (Array.isArray(lista)) return lista.map(texto).filter(Boolean); } catch (_e) { /* texto simples */ }
  return bruto.split(/[,;·]/).map(texto).filter(Boolean);
}

async function carregarObras(origemId, destinoId) {
  if (!origemId || !destinoId) throw erro("Escolha a obra que será incorporada e a obra que vai permanecer.", 400);
  if (origemId === destinoId) throw erro("Escolha duas obras diferentes.", 400);
  const [origem, destino] = await Promise.all([localizarObraPorId(origemId), localizarObraPorId(destinoId)]);
  if (!origem) throw erro("A obra que será incorporada não foi encontrada.", 404);
  if (!destino) throw erro("A obra que vai permanecer não foi encontrada.", 404);
  return { origem, destino };
}

async function lerDados(obraId) {
  const filtro = `?obra_id=eq.${enc(obraId)}`;
  const [atividades, semanais, checklists, entregas, entregaProjetos, projetos, caracteristicas, tipologias, intervencoes] = await Promise.all([
    supabaseRequestTodos("atividades_colaboradores", `${filtro}&select=id`),
    supabaseRequestTodos("atividades_semanais", `${filtro}&select=id`),
    supabaseRequestTodos("planner_checklists", `${filtro}&select=*`),
    supabaseRequestTodos("obra_entregas", `${filtro}&select=id,revisao,data_entrega`),
    supabaseRequestTodos("obra_entrega_projetos", `${filtro}&select=id`),
    supabaseRequestTodos("obra_projetos", `${filtro}&select=*`),
    supabaseRequestTodos("obra_caracteristicas", `${filtro}&select=*&order=obra_id.asc`),
    supabaseRequestTodos("obra_tipologias", `${filtro}&select=*`),
    supabaseRequestTodos("obra_intervencoes", `${filtro}&select=*`)
  ]);
  return { atividades, semanais, checklists, entregas, entregaProjetos, projetos, caracteristicas, tipologias, intervencoes };
}

function planoPlanner(checklistsOrigem, checklistsDestino) {
  const porIdentidade = new Map();
  checklistsDestino.forEach((c) => { if (!porIdentidade.has(identidadeChecklist(c))) porIdentidade.set(identidadeChecklist(c), c); });
  return checklistsOrigem.map((origem) => ({ origem, destino: porIdentidade.get(identidadeChecklist(origem)) || null }));
}

async function previaMesclagem(origemId, destinoId) {
  const { origem, destino } = await carregarObras(origemId, destinoId);
  const [dadosOrigem, dadosDestino] = await Promise.all([lerDados(origem.id), lerDados(destino.id)]);
  const plano = planoPlanner(dadosOrigem.checklists, dadosDestino.checklists);
  const revisoesDestino = new Set(dadosDestino.entregas.map((e) => texto(e.revisao).toUpperCase()));
  return {
    origem: { id: origem.id, codigo: origem.codigo, nome: origem.nome },
    destino: { id: destino.id, codigo: destino.codigo, nome: destino.nome },
    mover: {
      atividades: dadosOrigem.atividades.length,
      atividadesSemanais: dadosOrigem.semanais.length,
      tarefasPlanner: plano.filter((p) => !p.destino).length,
      tarefasPlannerUnificadas: plano.filter((p) => p.destino).map((p) => p.destino.projeto || p.destino.nome_tarefa),
      entregas: dadosOrigem.entregas.length,
      projetosFicha: dadosOrigem.projetos.length
    },
    avisos: [
      ...dadosOrigem.entregas.filter((e) => revisoesDestino.has(texto(e.revisao).toUpperCase())).map((e) => `A revisão ${e.revisao} existe nas duas obras; o histórico de entregas terá duas ${e.revisao}.`),
      ...(dadosOrigem.caracteristicas.length && dadosDestino.caracteristicas.length ? ["As duas obras têm ficha técnica; fica a ficha da obra que permanece."] : [])
    ]
  };
}

async function patch(tabela, filtro, corpo) { return supabaseRequest(tabela, filtro, { method: "PATCH", body: JSON.stringify(corpo), headers: { Prefer: "return=minimal" } }); }
async function apagar(tabela, filtro) { return supabaseRequest(tabela, filtro, { method: "DELETE", headers: { Prefer: "return=minimal" } }); }

// Junta a tarefa de origem na tarefa de destino (mesmo projeto): estágios, vínculos com atividades e responsáveis.
async function unificarChecklist(origem, destino) {
  const [itensOrigem, itensDestino] = await Promise.all([
    supabaseRequestTodos("planner_checklist_itens", `?checklist_id=eq.${enc(origem.id)}&select=*`),
    supabaseRequestTodos("planner_checklist_itens", `?checklist_id=eq.${enc(destino.id)}&select=*`)
  ]);
  const destinoPorChave = new Map(itensDestino.map((item) => [chaveItem(item), item]));
  let ordem = itensDestino.reduce((maior, item) => Math.max(maior, Number(item.ordem) || 0), 0);
  for (const item of itensOrigem) {
    const correspondente = destinoPorChave.get(chaveItem(item));
    if (!correspondente) {
      ordem += 1;
      await patch("planner_checklist_itens", `?id=eq.${enc(item.id)}`, { checklist_id: destino.id, ordem });
      await patch("atividade_planner_itens", `?item_id=eq.${enc(item.id)}`, { checklist_id: destino.id });
      continue;
    }
    // Estágio igual nos dois: os vínculos passam para o estágio de destino, sem duplicar atividade.
    const [vinculosOrigem, vinculosDestino] = await Promise.all([
      supabaseRequestTodos("atividade_planner_itens", `?item_id=eq.${enc(item.id)}&select=atividade_id,item_id&order=atividade_id.asc,item_id.asc`),
      supabaseRequestTodos("atividade_planner_itens", `?item_id=eq.${enc(correspondente.id)}&select=atividade_id,item_id&order=atividade_id.asc,item_id.asc`)
    ]);
    const jaVinculadas = new Set(vinculosDestino.map((v) => String(v.atividade_id)));
    const repetidas = vinculosOrigem.filter((v) => jaVinculadas.has(String(v.atividade_id))).map((v) => v.atividade_id);
    if (repetidas.length) await apagar("atividade_planner_itens", `?item_id=eq.${enc(item.id)}&atividade_id=in.(${repetidas.map(enc).join(",")})`);
    await patch("atividade_planner_itens", `?item_id=eq.${enc(item.id)}`, { item_id: correspondente.id, checklist_id: destino.id });
    const ajuste = {};
    if (item.concluido && !correspondente.concluido) Object.assign(ajuste, { concluido: true, concluido_em: item.concluido_em, concluido_por: item.concluido_por, concluido_por_nome: item.concluido_por_nome });
    ["data_prevista", "hora_prevista", "responsavel", "observacoes"].forEach((campo) => { if (!correspondente[campo] && item[campo]) ajuste[campo] = item[campo]; });
    if (Object.keys(ajuste).length) await patch("planner_checklist_itens", `?id=eq.${enc(correspondente.id)}`, ajuste);
    await apagar("planner_checklist_itens", `?id=eq.${enc(item.id)}`);
  }
  const responsaveis = [...new Set([...listarResponsaveis(destino.responsavel), ...listarResponsaveis(origem.responsavel)])];
  const ajusteTarefa = { responsavel: JSON.stringify(responsaveis) };
  if (origem.data_inicio && (!destino.data_inicio || origem.data_inicio < destino.data_inicio)) ajusteTarefa.data_inicio = origem.data_inicio;
  if (origem.data_conclusao && (!destino.data_conclusao || origem.data_conclusao > destino.data_conclusao)) ajusteTarefa.data_conclusao = origem.data_conclusao;
  const notas = [texto(destino.anotacoes), texto(origem.anotacoes)].filter(Boolean);
  if (notas.length > 1 && notas[0] !== notas[1]) ajusteTarefa.anotacoes = notas.join("\n\n");
  await patch("planner_checklists", `?id=eq.${enc(destino.id)}`, ajusteTarefa);
  await apagar("planner_checklists", `?id=eq.${enc(origem.id)}`);
}

async function executarMesclagem({ origemId, destinoId, novoNome }) {
  const { origem, destino } = await carregarObras(origemId, destinoId);
  let nomeFinal = destino.nome;
  if (texto(novoNome) && texto(novoNome) !== destino.nome) {
    const conflito = await localizarObraPorNome(novoNome);
    if (conflito && ![origem.id, destino.id].includes(conflito.id)) throw erro("Já existe outra obra com esse nome.", 409);
    nomeFinal = texto(novoNome).replace(/\s+/g, " ");
  }
  const [dadosOrigem, dadosDestino] = await Promise.all([lerDados(origem.id), lerDados(destino.id)]);
  const resumo = { atividades: dadosOrigem.atividades.length, atividadesSemanais: dadosOrigem.semanais.length, tarefasMovidas: 0, tarefasUnificadas: 0, entregas: dadosOrigem.entregas.length };

  // 1) Planner: tarefas do mesmo projeto são unificadas; as demais mudam de obra.
  for (const { origem: tarefa, destino: alvo } of planoPlanner(dadosOrigem.checklists, dadosDestino.checklists)) {
    if (alvo) { await unificarChecklist(tarefa, alvo); resumo.tarefasUnificadas += 1; continue; }
    const novaChave = tarefa.chave_sincronizacao && tarefa.codigo_projeto ? chavePlanner(destino.id, tarefa.codigo_projeto) : tarefa.chave_sincronizacao;
    await patch("planner_checklists", `?id=eq.${enc(tarefa.id)}`, { obra_id: destino.id, obra: nomeFinal, chave_sincronizacao: novaChave || null });
    resumo.tarefasMovidas += 1;
  }

  // 2) Registros que só precisam trocar de obra
  const filtroOrigem = `?obra_id=eq.${enc(origem.id)}`;
  await Promise.all([
    patch("atividades_colaboradores", filtroOrigem, { obra_id: destino.id, obra: nomeFinal }),
    patch("atividades_semanais", filtroOrigem, { obra_id: destino.id, obra: nomeFinal }),
    patch("obra_entregas", filtroOrigem, { obra_id: destino.id }),
    patch("obra_entrega_projetos", filtroOrigem, { obra_id: destino.id })
  ]);

  // 3) Ficha técnica: prevalece a da obra que permanece; da origem, entra só o que falta.
  const chavesDestino = new Set(dadosDestino.projetos.map((p) => chaveProjeto(p.projeto_chave || p.codigo_projeto || p.projeto)));
  for (const projeto of dadosOrigem.projetos) {
    const chave = chaveProjeto(projeto.projeto_chave || projeto.codigo_projeto || projeto.projeto);
    if (chavesDestino.has(chave)) await apagar("obra_projetos", `?id=eq.${enc(projeto.id)}`);
    else { await patch("obra_projetos", `?id=eq.${enc(projeto.id)}`, { obra_id: destino.id }); chavesDestino.add(chave); }
  }
  if (dadosOrigem.caracteristicas.length) {
    if (dadosDestino.caracteristicas.length) await apagar("obra_caracteristicas", filtroOrigem);
    else await patch("obra_caracteristicas", filtroOrigem, { obra_id: destino.id });
  }
  if (dadosDestino.tipologias.length) await apagar("obra_tipologias", filtroOrigem);
  else await patch("obra_tipologias", filtroOrigem, { obra_id: destino.id });
  const intervencoesDestino = new Set(dadosDestino.intervencoes.map((i) => normalizar(i.intervencao)));
  for (const intervencao of dadosOrigem.intervencoes) {
    if (intervencoesDestino.has(normalizar(intervencao.intervencao))) await apagar("obra_intervencoes", `?id=eq.${enc(intervencao.id)}`);
    else await patch("obra_intervencoes", `?id=eq.${enc(intervencao.id)}`, { obra_id: destino.id });
  }

  // 4) Apaga a obra de origem; se algo ainda a referenciar, ela fica só desativada.
  let origemRemovida = true;
  try { await apagar("obras", `?id=eq.${enc(origem.id)}`); }
  catch (_e) {
    // Libera o nome normalizado para que a obra que permanece possa usar a grafia correta.
    origemRemovida = false;
    await patch("obras", `?id=eq.${enc(origem.id)}`, { ativo: false, nome_normalizado: `${origem.nomeNormalizado || normalizarNomeObra(origem.nome)}__mesclada_${origem.codigo || origem.id}` });
  }

  // 5) Nome final (permite corrigir erros de digitação, como "Fecormércio")
  if (nomeFinal !== destino.nome) {
    await patch("obras", `?id=eq.${enc(destino.id)}`, { nome: nomeFinal, nome_normalizado: normalizarNomeObra(nomeFinal) });
    await Promise.all(["atividades_colaboradores", "planner_checklists", "atividades_semanais"].map((tabela) => patch(tabela, `?obra_id=eq.${enc(destino.id)}`, { obra: nomeFinal })));
  }
  return { ...resumo, origemRemovida, obra: { id: destino.id, codigo: destino.codigo, nome: nomeFinal }, origem: { codigo: origem.codigo, nome: origem.nome } };
}

module.exports = { previaMesclagem, executarMesclagem, _test: { planoPlanner, chaveItem, listarResponsaveis, identidadeChecklist } };
