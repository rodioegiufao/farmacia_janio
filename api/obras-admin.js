const { parseRequestBody, requireUser, sendJson, supabaseRequest, supabaseRequestTodos } = require("./_auth");
const { atualizarSituacaoObras, listarObras, localizarObraPorId, resolverOuCriarObra } = require("./_obras");
const { cadastrarProjetosDetectados } = require("./_obra-projetos");
const { chaveProjeto, completudeFicha, exigirAdmin, obterPendenciasFicha, statusFicha, validarFicha } = require("./_obra-ficha");
const { previaMesclagem, executarMesclagem } = require("./_obra-mesclagem");

function idsFiltro(ids) { return ids.map((id) => encodeURIComponent(id)).join(","); }
async function carregarRelacionados(obras) {
  const ids = obras.map((obra) => obra.id);
  if (!ids.length) return { caracteristicas: [], tipologias: [], intervencoes: [], projetos: [], atividades: [], planner: [] };
  const filtro = `?obra_id=in.(${idsFiltro(ids)})`;
  const [caracteristicas, tipologias, intervencoes, projetos, atividades, planner] = await Promise.all([
    supabaseRequestTodos("obra_caracteristicas", `${filtro}&select=*&order=obra_id.asc`), supabaseRequestTodos("obra_tipologias", `${filtro}&select=*`),
    supabaseRequestTodos("obra_intervencoes", `${filtro}&select=*`), supabaseRequestTodos("obra_projetos", `${filtro}&select=*`),
    supabaseRequestTodos("atividades_colaboradores", `${filtro}&select=obra_id,projeto`), supabaseRequestTodos("planner_checklists", `${filtro}&select=obra_id,projeto,codigo_projeto`)
  ]);
  return { caracteristicas, tipologias, intervencoes, projetos, atividades, planner };
}
function montarObra(obra, dados) {
  const caracteristica = dados.caracteristicas.find((item) => item.obra_id === obra.id) || null;
  const tipologias = dados.tipologias.filter((item) => item.obra_id === obra.id);
  const intervencoes = dados.intervencoes.filter((item) => item.obra_id === obra.id);
  const projetos = dados.projetos.filter((item) => item.obra_id === obra.id);
  // Um mesmo projeto pode ser identificado pelo código (planner/ficha) ou só pelo nome
  // (atividades). Todos esses apelidos apontam para o mesmo projeto, evitando que
  // "Alimentador" seja detectado de novo quando a ficha o guarda pelo código.
  const apelidos = (item) => [item.projeto_chave, item.projetoChave, item.codigo_projeto, item.codigoProjeto, item.projeto].map(chaveProjeto).filter(Boolean);
  const cadastrados = new Set(projetos.flatMap(apelidos));
  const detectados = new Map(), apelidoDetectado = new Map();
  [...dados.atividades, ...dados.planner].filter((item) => item.obra_id === obra.id && item.projeto).forEach((item) => {
    const lista = apelidos(item); if (lista.some((a) => cadastrados.has(a))) return;
    const existente = lista.map((a) => apelidoDetectado.get(a)).find(Boolean);
    const chave = existente || chaveProjeto(item.codigo_projeto || item.projeto);
    const anterior = detectados.get(chave);
    detectados.set(chave, { projeto: anterior?.projeto || item.projeto, projetoChave: chave, codigoProjeto: anterior?.codigoProjeto || item.codigo_projeto || null });
    lista.forEach((a) => apelidoDetectado.set(a, chave));
  });
  const todosProjetos = new Set([...projetos.map((item) => item.projeto_chave), ...detectados.keys()]);
  return { ...obra, caracteristica, tipologias, intervencoes: intervencoes.map((item) => item.intervencao), projetos, projetosDetectados: [...detectados.values()], quantidadeProjetos: todosProjetos.size, statusFicha: statusFicha(caracteristica, tipologias, intervencoes), completude: completudeFicha(caracteristica, tipologias, intervencoes, projetos), pendenciasFicha: obterPendenciasFicha(caracteristica, tipologias, intervencoes, projetos) };
}
async function substituir(table, obraId, rows) {
  await supabaseRequest(table, `?obra_id=eq.${encodeURIComponent(obraId)}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  if (rows.length) await supabaseRequest(table, "", { method: "POST", body: JSON.stringify(rows) });
}

module.exports = async function obrasAdminHandler(req, res) {
  try {
    const user = await requireUser(req); exigirAdmin(user);
    if (req.method === "GET") {
      const id = String(req.query?.id || "");
      const obras = id ? [await localizarObraPorId(id)].filter(Boolean) : await listarObras({ somenteAtivas: false });
      if (id && !obras.length) return sendJson(res, 404, { error: "Obra não encontrada." });
      const dados = await carregarRelacionados(obras);
      const resultado = obras.map((obra) => montarObra(obra, dados));
      return sendJson(res, 200, id ? resultado[0] : resultado);
    }
    const body = parseRequestBody(req);
    if (req.method === "POST" && body.acao === "criar") {
      const obra = await resolverOuCriarObra({ nomeObra: body.nome, usuarioId: user.id, origemCriacao: "administracao" });
      return sendJson(res, 201, obra);
    }
    if (req.method === "POST" && body.acao === "previaMesclagem") {
      return sendJson(res, 200, await previaMesclagem(String(body.origemId || ""), String(body.destinoId || "")));
    }
    if (req.method === "POST" && body.acao === "mesclar") {
      const resultado = await executarMesclagem({ origemId: String(body.origemId || ""), destinoId: String(body.destinoId || ""), novoNome: body.novoNome });
      console.info(`Obras mescladas por ${user.nome || user.usuario}: ${resultado.origem.codigo} -> ${resultado.obra.codigo}`);
      return sendJson(res, 200, resultado);
    }
    // Situação de uma obra (Gestão: mudar direto na linha da obra).
    if (req.method === "POST" && body.acao === "atualizarSituacao") {
      await atualizarSituacaoObras([{ obraId: String(body.obraId || ""), situacao: String(body.situacao || "") }]);
      return sendJson(res, 200, { atualizadas: 1 });
    }
    // Classificação em lote (Gestão: "Revisar classificação"): tipo Cliente/Interno
    // na ficha e situação na obra. Depois cadastra os projetos das obras de cliente.
    if (req.method === "POST" && body.acao === "classificarObras") {
      const itens = Array.isArray(body.itens) ? body.itens : [];
      if (!itens.length || itens.length > 1000) return sendJson(res, 400, { error: "Envie de 1 a 1000 obras." });
      if (itens.some((item) => !["cliente", "interno"].includes(item.tipo))) return sendJson(res, 422, { error: "Tipo de obra inválido." });
      await atualizarSituacaoObras(itens.map((item) => ({ obraId: String(item.obraId || ""), situacao: String(item.situacao || "") })));
      const ids = itens.map((item) => String(item.obraId));
      const atuais = new Map((await supabaseRequestTodos("obra_caracteristicas", `?obra_id=in.(${idsFiltro(ids)})&select=obra_id,categoria_registro&order=obra_id.asc`)).map((c) => [String(c.obra_id), c.categoria_registro]));
      const agora = new Date().toISOString();
      const fichas = itens.map((item) => {
        const atual = atuais.get(String(item.obraId));
        const categoria = item.tipo === "interno" ? "interno" : (atual && atual !== "interno" ? atual : "empreendimento");
        return { obra_id: item.obraId, categoria_registro: categoria, atualizado_por: user.id || null, atualizado_em: agora };
      }).filter((ficha) => ficha.categoria_registro !== atuais.get(String(ficha.obra_id)));
      for (let inicio = 0; inicio < fichas.length; inicio += 200) {
        await supabaseRequest("obra_caracteristicas", "?on_conflict=obra_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(fichas.slice(inicio, inicio + 200)) });
      }
      const projetos = await cadastrarProjetosDetectados();
      return sendJson(res, 200, { classificadas: itens.length, fichasAlteradas: fichas.length, projetosCadastrados: projetos.adicionados });
    }
    if (req.method === "POST" && body.acao === "cadastrarProjetosDetectados") {
      return sendJson(res, 200, await cadastrarProjetosDetectados());
    }
    if (req.method === "POST" && body.acao === "sincronizarProjetos") {
      const obra = await localizarObraPorId(body.obraId); if (!obra) return sendJson(res, 404, { error: "Obra não encontrada." });
      const dados = await carregarRelacionados([obra]); const ficha = montarObra(obra, dados);
      const novos = ficha.projetosDetectados.map((item) => ({ obra_id: obra.id, projeto: item.projeto, projeto_chave: item.projetoChave, codigo_projeto: item.codigoProjeto, origem: "detectado" }));
      if (novos.length) await supabaseRequest("obra_projetos", "?on_conflict=obra_id,projeto_chave", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" }, body: JSON.stringify(novos) });
      return sendJson(res, 200, { adicionados: novos.length });
    }
    if (req.method === "PUT") {
      const obra = await localizarObraPorId(body.obraId); if (!obra) return sendJson(res, 404, { error: "Obra não encontrada." });
      const ficha = validarFicha(body); const agora = new Date().toISOString();
      if (body.situacao && body.situacao !== obra.situacao) await atualizarSituacaoObras([{ obraId: obra.id, situacao: String(body.situacao) }]);
      const existente = await supabaseRequest("obra_caracteristicas", `?obra_id=eq.${encodeURIComponent(obra.id)}&select=obra_id,criado_por,criado_em`);
      await supabaseRequest("obra_caracteristicas", "?on_conflict=obra_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" }, body: JSON.stringify({ ...ficha.caracteristica, obra_id: obra.id, criado_por: existente[0]?.criado_por || user.id, criado_em: existente[0]?.criado_em || agora, atualizado_por: user.id, atualizado_em: agora }) });
      await substituir("obra_tipologias", obra.id, ficha.tipologias.map((item) => ({ obra_id: obra.id, ...item })));
      await substituir("obra_intervencoes", obra.id, ficha.intervencoes.map((intervencao) => ({ obra_id: obra.id, intervencao })));
      await substituir("obra_projetos", obra.id, ficha.projetos.map((item) => ({ obra_id: obra.id, projeto: item.projeto, projeto_chave: item.projetoChave, codigo_projeto: item.codigoProjeto || null, area_intervencao: item.areaIntervencao === "" ? null : item.areaIntervencao ?? null, area_externa: item.areaExterna === "" ? null : item.areaExterna ?? null, area_cobertura: item.areaCobertura === "" ? null : item.areaCobertura ?? null, pavimentos_atendidos: item.pavimentosAtendidos === "" ? null : item.pavimentosAtendidos ?? null, observacoes: item.observacoes || null, origem: item.origem === "detectado" ? "detectado" : "manual", atualizado_em: agora })));
      return sendJson(res, 200, { mensagem: "Ficha técnica atualizada." });
    }
    return sendJson(res, 405, { error: "Método não suportado." }, { Allow: "GET, POST, PUT" });
  } catch (error) {
    console.error("Erro na API administrativa de obras:", error);
    return sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "Erro interno ao processar a ficha técnica." });
  }
};