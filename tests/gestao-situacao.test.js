// Gestão: situação da obra, obras internas e novas regras de aviso.
const assert = require("node:assert/strict");
const G = require("../api/_gestao");
const { projetosDisciplinaPendentes } = require("../api/_obra-projetos");
const { completudeFicha, obterPendenciasFicha } = require("../api/_obra-ficha");
const { mapearObra, SITUACOES_OBRA } = require("../api/_obras");

const obra = (extra = {}) => ({ id: "o1", nome: "TCE", ativo: true, tipo: "cliente", situacao: "em_andamento", diasSemMovimentacao: 0, ultimaMovimentacao: "2026-12-01", coberturaPlanner: 95, benchmarkPendente: true, lancamentosSemClassificacao: [], ...extra });
const tipos = (o) => G.construirAlertasGestao(o).map((a) => a.tipo);

// 1. Sem movimentação: só cliente em andamento, a partir de 7 dias
assert.deepEqual(tipos(obra({ diasSemMovimentacao: 7 })), ["SEM_MOVIMENTACAO"]);
assert.deepEqual(tipos(obra({ diasSemMovimentacao: 6 })), []);
["aguardando_cliente", "pausada"].forEach((situacao) => assert.deepEqual(tipos(obra({ situacao, diasSemMovimentacao: 90 })), [], situacao));
assert.deepEqual(tipos(obra({ tipo: "interno", diasSemMovimentacao: 90 })), [], "obra interna nunca gera aviso");
assert.deepEqual(tipos(obra({ ultimaMovimentacao: null, diasSemMovimentacao: null, diasDesdeCriacao: 30 })), ["SEM_ATIVIDADES"]);
assert.deepEqual(tipos(obra({ ultimaMovimentacao: null, diasSemMovimentacao: null, diasDesdeCriacao: 2 })), [], "obra criada há pouco ainda não alerta");

// 2. Benchmark: pendência de cadastro, só para obra entregue ou encerrada
assert.deepEqual(tipos(obra({ situacao: "entregue", diasSemMovimentacao: 40 })), [], "benchmark não é ação da semana");
assert.equal(G.benchmarkACobrar(obra({ situacao: "entregue" })), true);
assert.equal(G.benchmarkACobrar(obra({ situacao: "encerrada", benchmarkPendente: false })), false);
assert.equal(G.benchmarkACobrar(obra({ situacao: "em_andamento" })), false, "obra em andamento não cobra benchmark");
assert.equal(G.benchmarkACobrar(obra({ situacao: "entregue", tipo: "interno" })), false);

// 3. Cobertura e lançamentos sem fase/item
assert.deepEqual(tipos(obra({ coberturaPlanner: 60 })), ["BAIXA_COBERTURA_PLANNER"]);
assert.deepEqual(tipos(obra({ coberturaPlanner: null })), []);
const semFase = G.construirAlertasGestao(obra({ lancamentosSemClassificacao: [{ id: "a1" }, { id: "a2" }] }));
assert.equal(semFase[0].tipo, "SEM_FASE_ITEM"); assert.match(semFase[0].mensagem, /2 lançamentos/); assert.equal(semFase[0].lancamentos.length, 2);

// 4. Sugestão de classificação
["Reunião Coordenação", "TI", "Licença Qibuilder", "IFC_tools", "Contato com Suporte AltoQi", "Serviços gerais", "3D", "Estagiária"].forEach((nome) => assert.equal(G.pareceObraInterna(nome), true, nome));
["TCE", "FIOCRUZ", "Hospital Ortopédico", "Posto de gasolina", "Sesc - Centro ecológico", "Escola Aquilino", "Thiago - Solar"].forEach((nome) => assert.equal(G.pareceObraInterna(nome), false, nome));
assert.deepEqual(G.sugerirClassificacao({ nome: "TCE", diasSemMovimentacao: 5 }), { tipo: "cliente", situacao: "em_andamento" });
assert.deepEqual(G.sugerirClassificacao({ nome: "LACEN", diasSemMovimentacao: 134 }), { tipo: "cliente", situacao: "entregue" });
assert.deepEqual(G.sugerirClassificacao({ nome: "hospital", diasSemMovimentacao: null }), { tipo: "cliente", situacao: "pausada" });
assert.equal(G.sugerirClassificacao({ nome: "Reunião", diasSemMovimentacao: 200 }).tipo, "interno");

// 5. Projetos detectados: só disciplinas reconhecidas, sem repetir o que já está na ficha
const pendentes = projetosDisciplinaPendentes({
  atividades: [{ projeto: "Elétrico Baixa Tensão" }, { projeto: "Todos" }, { projeto: "Outros" }, { projeto: "Site" }, { projeto: "SPDA" }, { projeto: "Projetos Elétricos de Baixa Tensão" }],
  planner: [{ projeto: "Lógica", codigo_projeto: "PRJ-LOG" }],
  cadastrados: [{ projeto: "SPDA", projeto_chave: "spda" }]
});
assert.deepEqual(pendentes.map((p) => p.projeto).sort(), ["Elétrico Baixa Tensão", "Lógica"]);
assert.deepEqual(projetosDisciplinaPendentes({ atividades: [{ projeto: "Elétrico Baixa Tensão" }], cadastrados: [{ projeto: "Projeto elétrico", codigo_projeto: "PRJ-ELE", projeto_chave: "prj-ele" }] }), [], "reconhece pelo código");

// 6. Ficha: completude só com o essencial; interna não tem pendência
const tipologias = [{ segmento: "Saúde", tipologia: "Hospital", principal: true }];
assert.equal(completudeFicha({ categoria_registro: "empreendimento", area_intervencao: 1000 }, tipologias, [], [{ projeto: "SPDA" }]), 100, "sem natureza, intervenção, pavimentos ou observações já está completa");
assert.equal(completudeFicha({ categoria_registro: "interno" }), 100);
assert.deepEqual(obterPendenciasFicha({ categoria_registro: "interno" }), []);
assert.deepEqual(obterPendenciasFicha(null).map((p) => p.campo), ["categoria_registro", "tipologia", "area_intervencao", "projetos"]);

// 7. Situação da obra
assert.equal(mapearObra({ id: "1", situacao: "entregue" }).situacao, "entregue");
assert.equal(mapearObra({ id: "1" }).situacao, "em_andamento", "antes da migração tudo conta como em andamento");
assert.equal(mapearObra({ id: "1", situacao: "xyz" }).situacao, "em_andamento");
assert.deepEqual(Object.keys(SITUACOES_OBRA), ["em_andamento", "aguardando_cliente", "pausada", "entregue", "encerrada"]);

console.log("gestao-situacao.test.js: ok");
