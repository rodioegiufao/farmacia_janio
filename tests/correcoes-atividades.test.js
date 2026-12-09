// Testes das correções do /atividades (dez/2026) e da exportação de dados.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const raiz = path.join(__dirname, "..");
const ler = (arquivo) => fs.readFileSync(path.join(raiz, arquivo), "utf8");

// 1) Zero aparece (antes, escapeHtml(0) virava texto vazio)
{
  const script = ler("atividades/script.js");
  const trecho = script.slice(script.indexOf("function escapeHtml"), script.indexOf("}", script.indexOf("function escapeHtml")) + 200);
  assert.match(trecho, /String\(valor \?\? ""\)/, "escapeHtml deve preservar o número 0");
}

// 2) Sem colchete solto no formulário semanal e sem o erro de digitação
{
  const html = ler("atividades/index.html");
  assert.doesNotMatch(html, /<\/label>\]/, "não deve haver ']' solto após </label>");
  assert.doesNotMatch(html, /Descricionado/);
  assert.match(html, /id="btnExportarDados"/, "botão de exportação no menu de relatórios");
  assert.match(html, /id="btnExportarDadosMenu"[^>]*hidden/, "item de exportação no menu do usuário começa oculto");
  assert.match(html, /SITE_AUTH_OPCOES = \{ somentePerfil: true \}/, "Perfil usa o auth-guard sem controlar o menu");
}

// 3) Horário de finalização convertido para o fuso local (antes mostrava UTC, +4 h em Manaus)
{
  const script = ler("atividades/script.js");
  const inicio = script.indexOf("function formatarDataHoraFinalizacao");
  const fim = script.indexOf("function formatarDataHora(data, hora)");
  const original = process.env.TZ;
  process.env.TZ = "America/Manaus";
  const formatar = new Function(`return (${script.slice(inicio, fim)})`)();
  assert.equal(formatar("2026-12-08T21:00:00.000Z"), "08/12/2026 às 17:00");
  assert.equal(formatar("2026-12-08", "17:00:00"), "08/12/2026 às 17:00");
  assert.equal(formatar("2026-12-08"), "08/12/2026");
  process.env.TZ = original;
}

// 4) Atividade em aberto (sem término) com Fases e Itens é aceita; com término, o rateio continua obrigatório
{
  process.env.AUTH_SECRET ||= "teste";
  const { validarClassificacoes } = require("../api/atividades.js")._test;
  const base = { projeto: "CFTV", dataInicio: "2026-12-10", horaInicio: "08:00", classificacoes: [{ fase: "Lançamento", item: "Câmeras Dome" }, { fase: "Lançamento", item: "Câmeras Bullet" }] };
  const emAberto = validarClassificacoes({ ...base, dataTermino: "", horaTermino: "" });
  assert.equal(emAberto.length, 2);
  assert.ok(emAberto.every((item) => item.minutosDedicados === 0));
  assert.throws(() => validarClassificacoes({ ...base, dataTermino: "2026-12-10", horaTermino: "" }), /término/);
  assert.throws(() => validarClassificacoes({ ...base, dataTermino: "2026-12-10", horaTermino: "10:00" }), /tempo distribuído/);
  const dividido = validarClassificacoes({ ...base, dataTermino: "2026-12-10", horaTermino: "10:00", classificacoes: base.classificacoes.map((c) => ({ ...c, minutosDedicados: 60 })) });
  assert.deepEqual(dividido.map((item) => item.minutosDedicados), [60, 60]);
}

// 5) Exportação: CSV pt-BR, sem senhas, calendário ordenado
{
  const { TABELAS, gerarCsv, gerarCalendario, valorCsv } = require("../api/exportar-dados.js")._test;
  const usuarios = TABELAS.find((item) => item.chave === "usuarios");
  assert.ok(usuarios.select && !usuarios.select.includes("senha"), "usuários são exportados sem senha_hash");
  assert.equal(valorCsv(3.5), "3,5");
  assert.equal(valorCsv(0), "0");
  assert.equal(valorCsv(true), "sim");
  assert.equal(valorCsv({ a: 1 }), '{"a":1}');
  const csv = gerarCsv([{ nome: 'Obra "A"', horas: 1.25 }, { nome: "B", extra: null }]);
  assert.ok(csv.startsWith("﻿"));
  assert.equal(csv.split("\r\n")[0], '﻿"nome";"horas";"extra"');
  assert.equal(csv.split("\r\n")[1], '"Obra ""A""";"1,25";""');
  const calendario = gerarCalendario(
    [
      { id: "2", data_inicio: "2026-12-09", hora_inicio: "13:00:00", data_termino: "2026-12-09", hora_termino: "17:00:00", colaborador: "Ana", obra_id: "o1" },
      { id: "1", data_inicio: "2026-12-09", hora_inicio: "08:00:00", data_termino: "2026-12-09", hora_termino: "11:30:00", colaborador: "Bruno", obra_id: "o1" }
    ],
    [{ id: "o1", codigo: "OB-0001" }]
  ).split("\r\n");
  assert.match(calendario[1], /^"2026-12-09";"quarta-feira";"08:00";"2026-12-09";"11:30";"3,5";"Bruno";"OB-0001"/);
  assert.match(calendario[2], /"13:00";"2026-12-09";"17:00";"4";"Ana"/);
}

// 6) Término antes do início é recusado para qualquer projeto
{
  const { validarIntervaloAtividade } = require("../api/atividades.js")._test;
  assert.throws(() => validarIntervaloAtividade({ projeto: "Site", dataInicio: "2026-09-27", horaInicio: "15:00", dataTermino: "2026-09-27", horaTermino: "14:28" }), /posterior ao início/);
  assert.doesNotThrow(() => validarIntervaloAtividade({ dataInicio: "2026-10-18", horaInicio: "22:00", dataTermino: "2026-10-19", horaTermino: "01:00" }), "atravessar a meia-noite é permitido");
  assert.doesNotThrow(() => validarIntervaloAtividade({ dataInicio: "2026-12-10", horaInicio: "08:00", dataTermino: "", horaTermino: "" }), "atividade em aberto é permitida");
}

// 7) Gantt: barras numa única faixa (antes, atividades que atravessavam a meia-noite abriam faixas extras)
{
  const css = ler("atividades/style.css");
  const script = ler("atividades/script.js");
  assert.match(css, /\.planner-gantt-timeline > \* \{ grid-row: 1; \}/);
  assert.match(script, /grid-column:\$\{coluna\} \/ span 1/, "uma célula por dia no Gantt");
  assert.match(script, /Continuação de atividade iniciada em/);
}

console.log("correcoes-atividades.test.js: ok");
