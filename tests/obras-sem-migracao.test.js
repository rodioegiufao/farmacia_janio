// Se o código for publicado antes de rodar supabase/obras-situacao.sql, o
// Supabase responde "column obras.situacao does not exist". As consultas de
// obra devem repetir sem a coluna, e o site continua funcionando.
const assert = require("node:assert/strict");
const path = require("node:path");

const consultas = [];
const authPath = path.join(__dirname, "../api/_auth.js");
const erroColuna = () => Object.assign(new Error("column obras.situacao does not exist"), { statusCode: 400 });
const linhas = [{ id: "11111111-1111-4111-8111-111111111111", codigo: "OBR-000001", nome: "TCE", nome_normalizado: "tce", ativo: true }];
const falso = async (tabela, query) => { consultas.push(query); if (/situacao/.test(query)) throw erroColuna(); return linhas; };
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { supabaseRequest: falso, supabaseRequestTodos: falso } };

const obras = require("../api/_obras");
(async () => {
  const lista = await obras.listarObras({ somenteAtivas: false });
  assert.equal(lista.length, 1);
  assert.equal(lista[0].situacao, "em_andamento", "sem a coluna, toda obra conta como em andamento");
  assert.equal(obras.situacaoDisponivel(), false);
  const umaObra = await obras.localizarObraPorId(linhas[0].id);
  assert.equal(umaObra.nome, "TCE");
  assert.equal(consultas.filter((q) => /situacao/.test(q)).length, 1, "só a primeira consulta tenta a coluna; as seguintes já vão sem ela");
  await assert.rejects(obras.atualizarSituacaoObras([{ obraId: linhas[0].id, situacao: "pausada" }]), /obras-situacao\.sql/, "gravar situação pede a migração");
  console.log("obras-sem-migracao.test.js: ok");
})().catch((erro) => { console.error(erro); process.exit(1); });
