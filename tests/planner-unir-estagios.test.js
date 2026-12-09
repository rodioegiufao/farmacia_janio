// União de estágios do Planner: o nome é corrigido nos lançamentos e as horas
// de cada atividade continuam as mesmas.
const assert = require("node:assert/strict");
const { _test } = require("../api/_planner-unir-estagios");
const { gerarChaveItemPlanner } = require("../api/_planner-sync");

const contexto = (origem, destino, alvo, projeto = "todos") => ({
  chaves: new Set([gerarChaveItemPlanner(...origem), gerarChaveItemPlanner(...destino)]), alvo, projetoChecklist: projeto
});
const ctx = contexto(["Demanda", "Hosp Ortopédico"], ["Demanda", "Hospital ortopédico"], { fase: "Demanda", item: "Hospital Ortopédico" });

// 1. Classificação com o nome errado é corrigida; as outras ficam
const plano = _test.planejarCorrecaoAtividade({ id: "a1", projeto: "Todos", fase: "Demanda", item: "Hosp Ortopédico · SENAC", atividade_classificacoes: [
  { id: "c1", fase: "Demanda", item: "Hosp Ortopédico", item_outro: "Hosp Ortopédico", minutos_dedicados: 20 },
  { id: "c2", fase: "Demanda", item: "SENAC", item_outro: "SENAC", minutos_dedicados: 10 }
] }, ctx);
assert.deepEqual(plano.atualizar, [{ id: "c1", fase: "Demanda", item: "Hospital Ortopédico", item_outro: "Hospital Ortopédico", minutos_dedicados: 20 }]);
assert.deepEqual(plano.apagar, []);
assert.deepEqual(plano.atividade, { item: "Hospital Ortopédico · SENAC" });
assert.equal(plano.bloqueio, "");

// 2. O estágio que fica também é renomeado (ortopédico → Ortopédico)
const renomeia = _test.planejarCorrecaoAtividade({ id: "a2", projeto: "Todos", fase: "Demanda", item: "Hospital ortopédico", atividade_classificacoes: [{ id: "c3", fase: "Demanda", item: "Hospital ortopédico", minutos_dedicados: 15 }] }, ctx);
assert.equal(renomeia.atualizar[0].item, "Hospital Ortopédico");

// 3. Atividade com os dois nomes: vira uma classificação só, com a soma dos minutos
const duplicada = _test.planejarCorrecaoAtividade({ id: "a3", projeto: "Todos", fase: "Demanda", item: "Tudo · Todas", atividade_classificacoes: [
  { id: "c4", fase: "Demanda", item: "Tudo", minutos_dedicados: 12 }, { id: "c5", fase: "Demanda", item: "Todas", minutos_dedicados: 8 }
] }, contexto(["Demanda", "Tudo"], ["Demanda", "Todas"], { fase: "Demanda", item: "Todas" }));
assert.equal(duplicada.atualizar.length, 1);
assert.equal(duplicada.atualizar[0].minutos_dedicados, 20, "as horas da atividade não mudam");
assert.deepEqual(duplicada.apagar, ["c5"]);
assert.deepEqual(duplicada.atividade, { item: "Todas" });

// 4. Item da lista do projeto fica sem item_outro; nome livre fica com item_outro
const ebt = contexto(["Lançamento", "Iluminacao"], ["Lançamento", "Iluminação"], { fase: "Lançamento", item: "Iluminação" }, "eletrico baixa tensao");
const padrao = _test.planejarCorrecaoAtividade({ id: "a4", projeto: "Elétrico Baixa Tensão", fase: "Lançamento", item: "Iluminacao", atividade_classificacoes: [{ id: "c6", fase: "Lançamento", item: "Iluminacao", item_outro: "Iluminacao", minutos_dedicados: 30 }] }, ebt);
assert.equal(padrao.atualizar[0].item_outro, null);

// 5. Lançamento antigo, sem rateio por item: só o texto da atividade muda
const legado = _test.planejarCorrecaoAtividade({ id: "a5", projeto: "Todos", fase: "Demanda", item: "Hosp Ortopédico" }, ctx);
assert.deepEqual(legado, { atualizar: [], apagar: [], atividade: { item: "Hospital Ortopédico" }, bloqueio: "" });

// 6. União entre fases: a atividade passa para a fase do estágio que fica
const fases = _test.planejarCorrecaoAtividade({ id: "a6", projeto: "Todos", fase: "Demanda", item: "Relatorio", atividade_classificacoes: [{ id: "c7", fase: "Demanda", item: "Relatorio", minutos_dedicados: 5 }] },
  contexto(["Demanda", "Relatorio"], ["ART", "Relatório"], { fase: "ART", item: "Relatório" }));
assert.equal(fases.atualizar[0].fase, "ART");
assert.deepEqual(fases.atividade, { item: "Relatório", fase: "ART" });

// 7. Documentos vindos de "Todos" não são renomeados por aqui
const doc = _test.planejarCorrecaoAtividade({ id: "a7", projeto: "Todos", fase: "Link", item: "Iluminação", atividade_classificacoes: [{ id: "c8", fase: "Link", item: "Iluminação", minutos_dedicados: 5 }] },
  contexto(["Documentos", "Link"], ["Documentos", "Plotagem"], { fase: "Documentos", item: "Plotagem" }, "eletrico baixa tensao"));
assert.match(doc.bloqueio, /Todos/);

// 8. Atividade de outro projeto com o mesmo nome não é tocada
const outro = _test.planejarCorrecaoAtividade({ id: "a8", projeto: "SPDA", fase: "Demanda", item: "Hosp Ortopédico", atividade_classificacoes: [{ id: "c9", fase: "Demanda", item: "Hosp Ortopédico", minutos_dedicados: 5 }] }, ctx);
assert.deepEqual([outro.atualizar, outro.atividade], [[], null]);

console.log("planner-unir-estagios.test.js: ok");
