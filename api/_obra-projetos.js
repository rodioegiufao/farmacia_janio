// Cadastra na ficha da obra, sem intervenção manual, os projetos (disciplinas)
// que já aparecem nas atividades e no Planner. Só entram nomes reconhecidos
// como disciplina do Planner: "Todos", "Outros" e textos livres ("Site",
// "Computador") ficam de fora. Obras internas não recebem projetos.
const { supabaseRequest, supabaseRequestTodos } = require("./_auth");
const { obterProjetoPlanner } = require("../atividades/planner-modelos");
const { chaveProjeto } = require("./_obra-ficha");

const enc = encodeURIComponent;

function apelidosDisciplina(meta) {
  return [meta.projeto, meta.codigoProjeto, ...(meta.codigosProjeto || []), ...(meta.aliasesProjeto || [])].map(chaveProjeto).filter(Boolean);
}
function metaDoRegistro(item) {
  return obterProjetoPlanner(item.projeto) || obterProjetoPlanner(item.codigo_projeto || item.codigoProjeto) || null;
}

// Disciplinas que a obra usa e que ainda não estão na ficha.
function projetosDisciplinaPendentes({ atividades = [], planner = [], cadastrados = [] }) {
  const jaCadastrados = new Set();
  cadastrados.forEach((p) => {
    [p.projeto_chave, p.codigo_projeto, p.projeto].map(chaveProjeto).filter(Boolean).forEach((a) => jaCadastrados.add(a));
    const meta = metaDoRegistro(p); if (meta) apelidosDisciplina(meta).forEach((a) => jaCadastrados.add(a));
  });
  const pendentes = new Map();
  [...atividades, ...planner].forEach((item) => {
    const meta = metaDoRegistro(item);
    if (!meta || apelidosDisciplina(meta).some((a) => jaCadastrados.has(a))) return;
    const projetoChave = chaveProjeto(meta.codigoProjeto || meta.projeto);
    if (!pendentes.has(projetoChave)) pendentes.set(projetoChave, { projeto: meta.projeto, codigoProjeto: meta.codigoProjeto || null, projetoChave });
  });
  return [...pendentes.values()];
}

async function emLotes(tabela, campo, ids, select) {
  const linhas = [];
  for (let inicio = 0; inicio < ids.length; inicio += 80) {
    linhas.push(...await supabaseRequestTodos(tabela, `?${campo}=in.(${ids.slice(inicio, inicio + 80).map(enc).join(",")})&select=${select}`));
  }
  return linhas;
}

// obraIds vazio = todas as obras.
async function cadastrarProjetosDetectados({ obraIds = [] } = {}) {
  const ids = obraIds.length ? [...new Set(obraIds.filter(Boolean).map(String))] : (await supabaseRequestTodos("obras", "?select=id&order=id.asc")).map((o) => String(o.id));
  if (!ids.length) return { adicionados: 0, obras: 0 };
  const [caracteristicas, atividades, planner, cadastrados] = await Promise.all([
    emLotes("obra_caracteristicas", "obra_id", ids, "obra_id,categoria_registro&order=obra_id.asc"),
    emLotes("atividades_colaboradores", "obra_id", ids, "obra_id,projeto&order=id.asc"),
    emLotes("planner_checklists", "obra_id", ids, "obra_id,projeto,codigo_projeto&order=id.asc"),
    emLotes("obra_projetos", "obra_id", ids, "obra_id,projeto,projeto_chave,codigo_projeto&order=id.asc")
  ]);
  const internas = new Set(caracteristicas.filter((c) => c.categoria_registro === "interno").map((c) => String(c.obra_id)));
  const daObra = (lista, id) => lista.filter((x) => String(x.obra_id) === id);
  const novos = ids.filter((id) => !internas.has(id)).flatMap((id) => projetosDisciplinaPendentes({ atividades: daObra(atividades, id), planner: daObra(planner, id), cadastrados: daObra(cadastrados, id) })
    .map((p) => ({ obra_id: id, projeto: p.projeto, projeto_chave: p.projetoChave, codigo_projeto: p.codigoProjeto, origem: "detectado" })));
  for (let inicio = 0; inicio < novos.length; inicio += 200) {
    await supabaseRequest("obra_projetos", "?on_conflict=obra_id,projeto_chave", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify(novos.slice(inicio, inicio + 200)) });
  }
  return { adicionados: novos.length, obras: new Set(novos.map((n) => n.obra_id)).size };
}

module.exports = { cadastrarProjetosDetectados, projetosDisciplinaPendentes };
