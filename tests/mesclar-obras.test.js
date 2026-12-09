// Mesclagem de obras: correspondência de tarefas do Planner e de estágios.
const assert = require("node:assert/strict");
process.env.AUTH_SECRET ||= "teste";
const { _test } = require("../api/_obra-mesclagem.js");

// Tarefas do mesmo projeto (mesmo código) são unificadas; as demais só mudam de obra.
const plano = _test.planoPlanner(
  [{ id: "o1", codigo_projeto: "PRJ-ELE", projeto: "Elétrico Baixa Tensão" }, { id: "o2", codigo_projeto: "PRJ-ILUX", projeto: "Iluminação Externa" }, { id: "o3", codigo_projeto: "", projeto: "Todos" }],
  [{ id: "d1", codigo_projeto: "prj-ele", projeto: "Elétrico Baixa Tensão" }, { id: "d3", codigo_projeto: null, projeto: "todos" }]
);
assert.deepEqual(plano.map((p) => [p.origem.id, p.destino?.id || null]), [["o1", "d1"], ["o2", null], ["o3", "d3"]]);

// Estágios equivalentes: pela chave de sincronização ou por etapa + atividade (sem acento/caixa).
assert.equal(_test.chaveItem({ etapa: "Lançamento", atividade: "Câmeras Dome" }), _test.chaveItem({ etapa: "lancamento", atividade: "camEras dome" }));
assert.equal(_test.chaveItem({ chave_sincronizacao: "lancamento::tomadas", etapa: "x", atividade: "y" }), "lancamento::tomadas");

// Responsáveis em JSON, texto separado por vírgula ou lista.
assert.deepEqual(_test.listarResponsaveis('["Hellen","Rodrigo"]'), ["Hellen", "Rodrigo"]);
assert.deepEqual(_test.listarResponsaveis("Hellen, Bruno"), ["Hellen", "Bruno"]);
assert.deepEqual(_test.listarResponsaveis(null), []);

console.log("mesclar-obras.test.js: ok");
