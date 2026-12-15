"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const drafts = path.join(__dirname, "..", "fiscal", "supabase", "drafts");
const registration = fs.readFileSync(path.join(drafts, "20261215_register_pdf_import_v1.sql"), "utf8");
const combined = fs.readFileSync(path.join(drafts, "20261215_fiscal_13_pdf_clear_storage_provenance.sql"), "utf8");

test("registro PDF: RPC invoker exige owner, objeto no bucket privado e contrato Clear", () => {
  assert.match(registration, /security invoker/i);
  assert.match(registration, /v_owner uuid := auth\.uid\(\)/i);
  assert.match(registration, /storage\.objects/i);
  assert.match(registration, /bucket_id='fiscal-documents'/i);
  assert.match(registration, /p_storage_path not like v_owner::text/i);
  assert.match(registration, /p_parser is distinct from 'clear_avista_v1'/i);
  assert.match(registration, /p_parser_version is distinct from '1\.0\.1'/i);
});

test("registro PDF: cria documento, importacao e linhas aceitas numa transacao", () => {
  assert.match(registration, /insert into fiscal\.documents/i);
  assert.match(registration, /insert into fiscal\.document_imports/i);
  assert.match(registration, /insert into fiscal\.import_rows/i);
  assert.match(registration, /'aceita'/i);
  assert.match(registration, /reviewed_at, row_kind/i);
  assert.match(registration, /grant execute on function fiscal\.register_pdf_import_v1/i);
  assert.match(registration, /revoke all on function fiscal\.register_pdf_import_v1/i);
});

test("registro PDF: conjunto fechado de 11 custos e um IRRF, sem inventar página", () => {
  assert.match(registration, /v_cost_count <> 11/i);
  assert.match(registration, /v_irrf_count <> 1/i);
  assert.match(registration, /cardinality\(v_seen\) <> 12/i);
  assert.doesNotMatch(registration, /source_page.*= 1/i);
});

test("migration 13 combinada contém registro de origem e RPC V3 aditiva", () => {
  assert.match(combined, /create or replace function fiscal\.register_pdf_import_v1/i);
  assert.match(combined, /create or replace function fiscal\.create_note_v3\(/i);
  assert.match(combined, /return fiscal\.create_note_v3_impl\(/i);
  assert.match(combined, /Migration 11 permanece imut.vel/i);
  assert.match(combined, /NÃO APLICAR SEM AUTORIZAÇÃO EXPLÍCITA/i);
});

const officialPath = path.join(__dirname, "..", "fiscal", "supabase", "migrations", "20261215194402_fiscal_13_pdf_clear_storage_provenance.sql");
const official = fs.readFileSync(officialPath, "utf8");

test("Migration 13 oficial versionada contem as duas RPCs e nao contem rotulos de rascunho", () => {
  assert.match(official, /create or replace function fiscal\.register_pdf_import_v1/i);
  assert.match(official, /create or replace function fiscal\.create_note_v3\(/i);
  assert.match(official, /security invoker/i);
  assert.match(official, /security definer/i);
  assert.match(official, /fiscal\.create_note_v3_impl\(/i);
  assert.doesNotMatch(official, /RASCUNHO LOCAL|RASCUNHO DE MIGRATION/i);
  assert.match(official, /p_supersedes_id is null and \(v_doc ->> 'role'\) is distinct from 'original'/i);
});