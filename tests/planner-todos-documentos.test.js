// Lançamentos rápidos em "Todos" (Link, Plotagem, Assinaturas, Fiscalização)
// aparecem no Planner de cada disciplina, na fase Documentos.
const assert = require("node:assert/strict");
const faseItem = require("../atividades/fase-item");
const sync = require("../api/_planner-sync");
const { _test: checklistApi } = require("../api/planner-checklist");

// 1. Destino de cada classificação
const destino = (fase, item) => faseItem.destinoPlannerDaClassificacao("Todos", fase, item);
assert.deepEqual(destino("Link", "Iluminação"), { projeto: "Elétrico Baixa Tensão", fase: "Documentos", item: "Link", redirecionado: true });
assert.equal(destino("Link", "Tomadas").projeto, "Elétrico Baixa Tensão");
assert.equal(destino("Plotagem", "Tomadas de Uso Específico").projeto, "Elétrico Baixa Tensão");
assert.deepEqual(destino("Link", "Lógica"), { projeto: "Lógica", fase: "Documentos", item: "Link", redirecionado: true });
assert.equal(destino("fiscalizacao", "som").projeto, "Sonorização", "fase e item sem acento também são reconhecidos");
assert.equal(destino("Fiscalização", "Som").item, "Fiscalização");
assert.equal(destino("Assinaturas", "Alimentadores").projeto, "Alimentador");
assert.equal(destino("Plotagem", "HVAC").projeto, "Elétrico Baixa Tensão");
assert.equal(destino("Plotagem", "Fotovoltaico").projeto, "Solar");
assert.equal(destino("Demanda", "Iluminação").redirecionado, false, "Demanda continua em Todos");
assert.equal(destino("ART", "Iluminação").redirecionado, false, "ART continua em Todos");
assert.equal(destino("Link", "Gerador").redirecionado, false, "item sem disciplina conhecida continua em Todos");
assert.equal(faseItem.destinoPlannerDaClassificacao("Elétrico Baixa Tensão", "Plotagem", "Iluminação").redirecionado, false, "outros projetos não mudam");
faseItem.obterItensDoProjetoFase("Todos", "Link").filter((item) => item !== "Outros").forEach((disciplina) => {
  assert.ok(destino("Link", disciplina).redirecionado, `${disciplina} precisa de um projeto de destino`);
});

// 2. Exemplo do pedido: (Todos; Link; Iluminação, Tomadas, Lógica)
const grupos = faseItem.agruparDestinosPlanner("Todos", [
  { fase: "Link", item: "Iluminação", minutosDedicados: 4 },
  { fase: "Link", item: "Tomadas", minutosDedicados: 3 },
  { fase: "Link", item: "Lógica", minutosDedicados: 2 }
]);
assert.deepEqual(grupos.map((g) => [g.projeto, g.classificacoes.map((c) => `${c.fase}::${c.item}::${c.minutosDedicados}`)]), [
  ["Elétrico Baixa Tensão", ["Documentos::Link::7"]],
  ["Lógica", ["Documentos::Link::2"]]
]);
const misto = faseItem.agruparDestinosPlanner("Todos", [{ fase: "Plotagem", item: "SPDA", minutosDedicados: 30 }, { fase: "Demanda", item: "TCE", minutosDedicados: 10 }]);
assert.deepEqual(misto.map((g) => [g.projeto, g.redirecionado]), [["SPDA", true], ["Todos", false]]);
assert.equal(faseItem.agruparDestinosPlanner("SPDA", [{ fase: "Plotagem", item: "SPDA", minutosDedicados: 5 }]).length, 1);

// 3. Os projetos de destino têm os novos itens em Documentos
["Elétrico Baixa Tensão", "Lógica", "Sonorização", "Alimentador", "SPDA", "Mapa Chave/Situação"].forEach((projeto) => {
  const itens = faseItem.obterItensDoProjetoFase(projeto, "Documentos");
  ["Link", "Plotagem", "Assinaturas", "Fiscalização"].forEach((novo) => assert.ok(itens.includes(novo), `${projeto} › Documentos › ${novo}`));
  assert.ok(itens.includes("Memorial"), "itens anteriores continuam");
});
assert.deepEqual(faseItem.obterItensDoProjetoFase("Todos", "Link").slice(0, 3), ["Iluminação", "Tomadas", "CFTV"], "o formulário de Todos não muda");

// 4. Horas de cada item do Planner: cada projeto recebe só as suas disciplinas
const atividade = { id: "a1", projeto: "Todos", data_inicio: "2026-12-01", hora_inicio: "08:00", data_termino: "2026-12-01", hora_termino: "08:09",
  atividade_classificacoes: [{ fase: "Link", item: "Iluminação", minutos_dedicados: 4 }, { fase: "Link", item: "Tomadas", minutos_dedicados: 3 }, { fase: "Link", item: "Lógica", minutos_dedicados: 2 }] };
const projetos = new Map([["ebt", "Elétrico Baixa Tensão"], ["log", "Lógica"], ["todos", "Todos"]]);
const agregados = sync.agregarVinculosPlanner([
  { atividade, item_id: "ebt-link", checklist_id: "ebt", item: { etapa: "Documentos", atividade: "Link" } },
  { atividade, item_id: "log-link", checklist_id: "log", item: { etapa: "Documentos", atividade: "Link" } },
  { atividade, item_id: "antigo", checklist_id: "todos", item: { etapa: "Link", atividade: "Iluminação" } }
], projetos);
assert.equal(agregados.get("ebt-link").minutosRegistrados, 7);
assert.equal(agregados.get("log-link").minutosRegistrados, 2);
assert.equal(agregados.get("antigo").minutosRegistrados, 4, "vínculo antigo em Todos segue visível até a reorganização");
const legado = { id: "a2", projeto: "Todos", fase: "Plotagem", item: "Iluminação · SPDA", data_inicio: "2026-12-01", hora_inicio: "08:00", data_termino: "2026-12-01", hora_termino: "09:00" };
assert.equal(sync.minutosDoVinculoPlanner(legado, { etapa: "Documentos", atividade: "Plotagem" }, "SPDA"), 30, "lançamento antigo sem rateio é dividido igualmente");

// 5. Atividades ainda não vinculadas aparecem no projeto certo
const checklists = checklistApi.incorporarAtividadesReais([
  { id: "ebt", obraId: "o1", projeto: "Elétrico Baixa Tensão", itens: [{ id: "ebt-link", etapa: "Documentos", atividade: "Link", atividadesVinculadas: [] }] }
], [{ ...atividade, obra_id: "o1", id: "nova" }]);
assert.equal(checklists.find((c) => c.id === "ebt").itens.find((i) => i.id === "ebt-link").atividadesVinculadas[0].minutosRateados, 7);
const virtualLogica = checklists.find((c) => c.projeto === "Lógica");
assert.ok(virtualLogica?.somenteLeitura, "Lógica sem Planner aparece como projeto de execução");
assert.equal(virtualLogica.itens[0].etapa, "Documentos");
assert.ok(!checklists.some((c) => c.projeto === "Todos"), "nada desse lançamento fica em Todos");

// 6. Gantt: estágio sem atividade não vira linha de 0h00, mesmo com
// "Somente com movimentação" desmarcado
const gantt = require("../atividades/planner-gantt");
const comHoras = { id: "x1", data_inicio: "2026-12-01", hora_inicio: "08:00", data_termino: "2026-12-01", hora_termino: "09:00", minutosRateados: 60 };
const estrutura = gantt.construirEstruturaGantt([
  { id: "c1", obraId: "o1", obra: "FIOCRUZ", projeto: "Todos", itens: [{ id: "vazio", etapa: "Demanda", atividade: "TCE", concluido: true, atividadesVinculadas: [] }] },
  { id: "c2", obraId: "o1", obra: "FIOCRUZ", projeto: "Elétrico Baixa Tensão", itens: [{ id: "cheio", etapa: "Documentos", atividade: "Link", atividadesVinculadas: [comHoras] }, { id: "zero", etapa: "Documentos", atividade: "Plotagem", atividadesVinculadas: [] }] }
], { ocultarSemAtividade: false, periodo: { inicio: "2026-12-01", fim: "2026-12-31" } });
assert.equal(estrutura.length, 1);
assert.deepEqual(estrutura[0].projetos.map((p) => p.projeto), ["Elétrico Baixa Tensão"], "o Planner Todos só com estágio vazio não aparece");
assert.deepEqual(estrutura[0].projetos[0].fases[0].itens.map((i) => i.id), ["cheio"]);

console.log("planner-todos-documentos.test.js: ok");
