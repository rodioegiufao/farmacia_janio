// Exportação completa dos dados do controle de atividades (somente administradores).
// GET /api/exportar-dados            -> .zip com um CSV por tabela + calendario.csv + LEIA-ME.txt
// GET /api/exportar-dados?tabela=X   -> apenas o CSV da tabela X (chave da lista TABELAS)
const PizZip = require("pizzip");
const { requireProfiles, sendJson, supabaseRequestTodos, USER_PROFILES } = require("./_auth");

// arquivo: nome do CSV; tabela: tabela no Supabase; select: colunas; ordem: ordenação estável para paginar.
const TABELAS = [
  { chave: "atividades", arquivo: "atividades.csv", tabela: "atividades_colaboradores", ordem: "id.asc", descricao: "Atividades registradas pelos colaboradores (aba Atividade)." },
  { chave: "fases_itens", arquivo: "atividades_fases_itens.csv", tabela: "atividade_classificacoes", ordem: "id.asc", descricao: "Fases e Itens de cada atividade, com os minutos do rateio." },
  { chave: "semanais", arquivo: "atividades_semanais.csv", tabela: "atividades_semanais", ordem: "id.asc", descricao: "Planejamento semanal (aba Semana)." },
  { chave: "planner_tarefas", arquivo: "planner_tarefas.csv", tabela: "planner_checklists", ordem: "id.asc", descricao: "Tarefas do Planner (cards por obra e projeto)." },
  { chave: "planner_estagios", arquivo: "planner_estagios.csv", tabela: "planner_checklist_itens", ordem: "id.asc", descricao: "Estágios (lista de verificação) de cada tarefa do Planner." },
  { chave: "planner_vinculos", arquivo: "planner_vinculos_atividades.csv", tabela: "atividade_planner_itens", ordem: "atividade_id.asc,item_id.asc", descricao: "Ligação entre atividades registradas e estágios do Planner." },
  { chave: "obras", arquivo: "obras.csv", tabela: "obras", ordem: "id.asc", descricao: "Cadastro de obras (código e nome)." },
  { chave: "obras_caracteristicas", arquivo: "obras_caracteristicas.csv", tabela: "obra_caracteristicas", ordem: "obra_id.asc", descricao: "Ficha técnica das obras (áreas, pavimentos, benchmark)." },
  { chave: "obras_tipologias", arquivo: "obras_tipologias.csv", tabela: "obra_tipologias", ordem: "id.asc", descricao: "Tipologias de cada obra." },
  { chave: "obras_intervencoes", arquivo: "obras_intervencoes.csv", tabela: "obra_intervencoes", ordem: "id.asc", descricao: "Tipos de intervenção de cada obra." },
  { chave: "obras_projetos", arquivo: "obras_projetos.csv", tabela: "obra_projetos", ordem: "id.asc", descricao: "Projetos (disciplinas) cadastrados na ficha de cada obra." },
  { chave: "entregas", arquivo: "obras_entregas.csv", tabela: "obra_entregas", ordem: "id.asc", descricao: "Entregas e revisões registradas no Relatório de entrega da obra." },
  { chave: "entregas_projetos", arquivo: "obras_entregas_projetos.csv", tabela: "obra_entrega_projetos", ordem: "id.asc", descricao: "Disciplinas incluídas em cada entrega." },
  // Sem senha_hash: a exportação nunca leva senhas.
  { chave: "usuarios", arquivo: "usuarios.csv", tabela: "usuarios_setor", ordem: "id.asc", select: "id,nome,usuario,perfil,ativo,criado_em,atualizado_em", descricao: "Usuários do sistema (sem senhas)." }
];

const DIAS_SEMANA = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];

function valorCsv(valor) {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "number") return Number.isInteger(valor) ? String(valor) : String(valor).replace(".", ",");
  if (typeof valor === "boolean") return valor ? "sim" : "não";
  if (typeof valor === "object") return JSON.stringify(valor);
  return String(valor);
}

function gerarCsv(linhas, colunasPreferidas = []) {
  const colunas = [...colunasPreferidas];
  linhas.forEach((linha) => Object.keys(linha || {}).forEach((coluna) => { if (!colunas.includes(coluna)) colunas.push(coluna); }));
  const celula = (valor) => `"${valorCsv(valor).replace(/"/g, '""')}"`;
  const corpo = [colunas.map(celula).join(";"), ...linhas.map((linha) => colunas.map((coluna) => celula(linha?.[coluna])).join(";"))];
  // BOM para o Excel abrir acentos corretamente; ";" e vírgula decimal seguem o padrão pt-BR.
  return `﻿${corpo.join("\r\n")}\r\n`;
}

async function lerTabela(definicao) {
  const select = definicao.select || "*";
  try {
    return await supabaseRequestTodos(definicao.tabela, `?select=${select}&order=${definicao.ordem}`);
  } catch (erro) {
    // Tabela sem a coluna de ordenação esperada: tenta pela data de criação antes de desistir.
    if (erro.statusCode === 400 && !/criado_em/.test(definicao.ordem)) {
      return supabaseRequestTodos(definicao.tabela, `?select=${select}&order=criado_em.asc`);
    }
    throw erro;
  }
}

function minutosEntre(atividade) {
  if (!atividade.data_inicio || !atividade.hora_inicio || !atividade.data_termino || !atividade.hora_termino) return null;
  const inicio = Date.parse(`${atividade.data_inicio}T${atividade.hora_inicio}`);
  const fim = Date.parse(`${atividade.data_termino}T${atividade.hora_termino}`);
  return Number.isFinite(inicio) && Number.isFinite(fim) && fim > inicio ? Math.round((fim - inicio) / 60000) : null;
}

// Visão "calendário": uma linha por atividade, ordenada por dia e hora, como a grade da aba Calendário.
function gerarCalendario(atividades = [], obras = []) {
  const codigoObra = new Map(obras.map((obra) => [String(obra.id), obra.codigo || ""]));
  const linhas = atividades
    .filter((atividade) => atividade.data_inicio)
    .map((atividade) => {
      const minutos = minutosEntre(atividade);
      const dia = new Date(`${atividade.data_inicio}T12:00:00`);
      return {
        data: atividade.data_inicio,
        dia_semana: Number.isNaN(dia.getTime()) ? "" : DIAS_SEMANA[dia.getDay()],
        hora_inicio: String(atividade.hora_inicio || "").slice(0, 5),
        data_termino: atividade.data_termino || "",
        hora_termino: String(atividade.hora_termino || "").slice(0, 5),
        duracao_horas: minutos === null ? null : Math.round((minutos / 60) * 100) / 100,
        colaborador: atividade.colaborador,
        obra_codigo: codigoObra.get(String(atividade.obra_id)) || "",
        obra: atividade.obra,
        projeto: atividade.projeto,
        etapa: atividade.etapa,
        trabalhos: atividade.trabalhos,
        status: atividade.status,
        prioridade: atividade.prioridade,
        atividade_id: atividade.id
      };
    })
    .sort((a, b) => `${a.data} ${a.hora_inicio} ${a.colaborador}`.localeCompare(`${b.data} ${b.hora_inicio} ${b.colaborador}`));
  return gerarCsv(linhas, ["data", "dia_semana", "hora_inicio", "data_termino", "hora_termino", "duracao_horas", "colaborador", "obra_codigo", "obra", "projeto", "etapa", "trabalhos", "status", "prioridade", "atividade_id"]);
}

function dataHoje() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Boa_Vista", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function gerarLeiaMe(resultados, geradoPor) {
  const agora = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Boa_Vista", dateStyle: "short", timeStyle: "short" }).format(new Date());
  const linhas = [
    "EXPORTAÇÃO DO CONTROLE DE ATIVIDADES",
    `Gerado em ${agora} por ${geradoPor}.`,
    "",
    "Arquivos CSV separados por ponto e vírgula, em UTF-8, prontos para abrir no Excel.",
    "Os nomes das colunas são os mesmos das tabelas do Supabase. Datas no formato AAAA-MM-DD.",
    "",
    "calendario.csv — Uma linha por atividade, ordenada por dia e hora (mesma informação da aba Calendário).",
    ...resultados.map((item) => `${item.arquivo} — ${item.descricao} ${item.erro ? `NÃO EXPORTADO: ${item.erro}` : `(${item.total} linha${item.total === 1 ? "" : "s"})`}`)
  ];
  return linhas.join("\r\n");
}

module.exports = async function exportarDadosHandler(req, res) {
  try {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Método não suportado." });
      return;
    }
    const user = await requireProfiles(req, [USER_PROFILES.ADMIN]);
    const tabelaPedida = String(req.query?.tabela || "").trim();
    const hoje = dataHoje();

    if (tabelaPedida) {
      if (tabelaPedida === "calendario") {
        const [atividades, obras] = await Promise.all([lerTabela(TABELAS[0]), lerTabela(TABELAS.find((t) => t.chave === "obras"))]);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="calendario-${hoje}.csv"`);
        res.status(200).send(gerarCalendario(atividades, obras));
        return;
      }
      const definicao = TABELAS.find((item) => item.chave === tabelaPedida);
      if (!definicao) {
        sendJson(res, 400, { error: `Tabela desconhecida. Use uma destas: calendario, ${TABELAS.map((item) => item.chave).join(", ")}.` });
        return;
      }
      const linhas = await lerTabela(definicao);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${definicao.arquivo.replace(".csv", `-${hoje}.csv`)}"`);
      res.status(200).send(gerarCsv(linhas));
      return;
    }

    // Tabelas lidas em paralelo; a falha de uma não impede o download das demais (fica anotada no LEIA-ME).
    const resultados = await Promise.all(TABELAS.map(async (definicao) => {
      try {
        const linhas = await lerTabela(definicao);
        return { ...definicao, linhas, total: linhas.length };
      } catch (erro) {
        return { ...definicao, linhas: [], total: 0, erro: erro.message || "erro desconhecido" };
      }
    }));
    if (resultados.every((item) => item.erro)) throw Object.assign(new Error(`Nenhuma tabela pôde ser lida: ${resultados[0].erro}`), { statusCode: 503 });

    const zip = new PizZip();
    const porChave = Object.fromEntries(resultados.map((item) => [item.chave, item]));
    zip.file("calendario.csv", gerarCalendario(porChave.atividades.linhas, porChave.obras.linhas));
    resultados.filter((item) => !item.erro).forEach((item) => zip.file(item.arquivo, gerarCsv(item.linhas)));
    zip.file("LEIA-ME.txt", gerarLeiaMe(resultados, user.nome || user.usuario));

    const buffer = zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="dados-atividades-${hoje}.zip"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(buffer);
  } catch (error) {
    console.error("Erro ao exportar dados:", error);
    sendJson(res, error.statusCode || 500, { error: error.message || "Erro interno ao exportar os dados." });
  }
};

module.exports._test = { TABELAS, gerarCsv, gerarCalendario, valorCsv };
