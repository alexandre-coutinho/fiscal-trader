"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const draftPath = path.join(
  __dirname,
  "..",
  "fiscal",
  "supabase",
  "drafts",
  "20261215_pdf_clear_v3_rpc_proposal.sql"
);

test("rascunho RPC PDF: preserva segurança da V3 sem ampliar DML direto", function () {
  const sql = fs.readFileSync(draftPath, "utf8");
  assert.match(sql, /security definer/i);
  assert.match(sql, /set search_path = ''/i);
  assert.match(sql, /v_owner\s+uuid\s*:=\s*auth\.uid\(\)/i);
  assert.match(sql, /return fiscal\.create_note_v3_impl\(/i);
  assert.doesNotMatch(sql, /\b(create|alter)\s+table\b/i);
  assert.doesNotMatch(sql, /\b(grant|revoke)\b/i);
});

test("rascunho RPC PDF: exige arquivo real e importação Clear concluída do próprio usuário", function () {
  const sql = fs.readFileSync(draftPath, "utf8");
  assert.match(sql, /join storage\.objects so/i);
  assert.match(sql, /so\.bucket_id = 'fiscal-documents'/i);
  assert.match(sql, /so\.name = d\.storage_path/i);
  assert.match(sql, /di\.owner_id = v_owner/i);
  assert.match(sql, /di\.status = 'concluida'/i);
  assert.match(sql, /di\.parser = 'clear_avista_v1'/i);
  assert.match(sql, /di\.parser_version = '1\.0\.1'/i);
  assert.match(sql, /d\.status in \('validado', 'conciliado'\)/i);
});

test("rascunho RPC PDF: valida conjunto fechado de 11 custos e proveniência das linhas", function () {
  const sql = fs.readFileSync(draftPath, "utf8");
  assert.match(sql, /jsonb_array_length\(p_costs\) <> 11/i);
  assert.match(sql, /count\(distinct c ->> 'item_key'\).*<> 11/is);
  assert.match(sql, /ir\.import_id = v_source_import/i);
  assert.match(sql, /ir\.status = 'aceita'/i);
  assert.match(sql, /ir\.row_kind = 'custo'/i);
  assert.match(sql, /ir\.normalized ->> 'component_key'/i);
  assert.match(sql, /ir\.normalized ->> 'direction' is not distinct from v_item ->> 'direction'/i);
  assert.match(sql, /v_import_row_id = any\(v_seen_import_rows\)/i);
});

test("rascunho RPC PDF: mantém IRRF separado e ligado ao documento original", function () {
  const sql = fs.readFileSync(draftPath, "utf8");
  assert.match(sql, /v_irrf_count <> 1/i);
  assert.match(sql, /ir\.row_kind = 'irrf'/i);
  assert.match(sql, /ir\.normalized ->> 'component_key' = 'irrf:irrf_operacoes'/i);
  assert.match(sql, /ir\.normalized ->> 'net_treatment' = 'separado'/i);
  assert.match(sql, /evidence_document_id/i);
  assert.match(sql, /p_documents\) <> 1/i);
  assert.match(sql, /v_doc ->> 'document_id'.*v_document_id/is);
  assert.match(sql, /v_doc ->> 'import_id'.*v_source_import/is);
});

test("rascunho RPC PDF: mantém a origem manual restrita e não muda permissões do banco", function () {
  const sql = fs.readFileSync(draftPath, "utf8");
  assert.match(sql, /if v_source = 'manual' then/i);
  assert.match(sql, /Origem manual nao aceita import_row_id em custos/i);
  assert.match(sql, /Origem manual nao aceita import_row_id\/evidence_document_id em IRRF/i);
  assert.match(sql, /Nota manual nao aceita documento com import_id/i);
  assert.match(sql, /create_note_v3 aceita source manual ou pdf_import/i);
  assert.match(sql, /-- RASCUNHO LOCAL.*NÃO APLICAR NO SUPABASE/is);
});
