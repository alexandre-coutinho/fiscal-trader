# Manifesto de publicação — A2.57.4.1/.2 (A2.57.4.4)

**Data:** 12/12/2026
**Escopo:** 73 arquivos de conteúdo + 4 arquivos de controle = **77 arquivos**.
**Cobertura de hashes:** `SHA256SUMS` cobre 76 arquivos (73 + `MANIFESTO.md` + `INVENTARIO.json` + `INVENTARIO.csv`); não inclui a si próprio. `INVENTARIO.json`/`INVENTARIO.csv` cobrem 74 arquivos (73 + `MANIFESTO.md`); não incluem a si próprios, o CSV nem o `SHA256SUMS`.

## Controle

| Arquivo | Papel |
|---|---|
| `MANIFESTO.md` | Este manifesto; lista os 77 arquivos |
| `INVENTARIO.json` | Inventário legível por máquina dos 73 + este manifesto |
| `INVENTARIO.csv` | Mesmo inventário em CSV |
| `SHA256SUMS` | Checksums dos 73 + este manifesto + inventários |

## Dependências A2.57.4.3 reconciliadas

As 12 dependências que faltavam aos manifestos anteriores estão incluídas na tabela abaixo:

- `site-fiscal/fiscal-componentes.js`
- `site-fiscal/fiscal-nota-v3.js`
- `site-fiscal/fiscal-nota-v3-rpc.js`
- `site-fiscal/fiscal-nota-preparacao.js`
- `tests/fixtures/nota-v3-sintetica.js`
- `tests/fiscal_nota_v3.test.js`
- `tests/fiscal_nota_v3_rpc.test.js`
- `tests/fiscal_nota_preparacao.test.js`
- `fiscal/supabase/tests/fiscal_09_avista_v3_test.sql`
- `fiscal/supabase/tests/fiscal_10_integrity_hardening_test.sql`
- `fiscal/supabase/tests/fiscal_10_v3_concurrency.py`
- `fiscal/supabase/diagnostics/notes_identity_duplicates.sql`

## Arquivos de conteúdo

| Arquivo | Grupo | Origem | Bytes | SHA-256 |
|---|---|---|---:|---|
| `.gitattributes` | A/B | A2.57.4.1 | 996 | `019ab09682c664e38adcd363621dc011c21b46925366ded1905efdda9e8835fe` |
| `site-fiscal/auth.js` | A | A2.57.2/.4.1 | 35205 | `3d8756e69907ba0b5c6113c1a468fcc194c3e71cee5f2b9dbc17dd82696f63a5` |
| `site-fiscal/index.html` | A | A2.57.2/.3/.4.1/.4.2 | 158054 | `42eff061ea5bcc9471cdc91b74d667dcd5b329c22dd2018230c5538d373a27f2` |
| `site-fiscal/fiscal-catalogs.js` | A | A2.57.2 | 7718 | `0026a482d0c33072a7a96eacb34e9872d6443510ad99a8075b865aebe228f3c9` |
| `site-fiscal/fiscal-nota-v2.js` | A | A2.57.2 | 24502 | `5fabb7ef36a7c5d6a828836d1d7d3e9ebf1a3749002e7151e49ac9d6d259ba5d` |
| `site-fiscal/fiscal-componentes.js` | A | A2.57.3 | 3345 | `287e0ac0cbb4a14840dddc3af3dd7249f9bfa9a64b70e5fb840cf9210f9dc3d9` |
| `site-fiscal/fiscal-nota-v3.js` | A | A2.57.2 | 75359 | `77b3ca24a3339fd34b10ba457daa6d0a26528240e9abed2093fee2f741f782c5` |
| `site-fiscal/fiscal-nota-v3-rpc.js` | A | A2.57.2 | 19663 | `6ce03a64e09c50cb319e502c90993fe23f9ec5ce15bc66857b3752673b13e640` |
| `site-fiscal/fiscal-nota-rpc.js` | A | A2.57.2 | 25181 | `80b202a8a3ab6440d5c32e08eb092af538e3cf8a4fb06d289f6100b384a0a62b` |
| `site-fiscal/fiscal-nota-preparacao.js` | A | A2.57.2 | 20728 | `396689635fbdb014f13e64e271c23de7f6c8d41ccd9e42637563a7c38b301280` |
| `site-fiscal/fiscal-remoto.js` | A | A2.57.3/.4.1/.4.2 | 87002 | `cf4bb5ba888e9e7344a409e6fa399ecc7080b80e540e9636001d30a8c109eca8` |
| `site-fiscal/fiscal-reconciliacao.js` | A | A2.57.3/.4.1 | 9066 | `00e64af165c2c0df5d1cbd7f0adcbf9de3db7821d6d205aee87c95ac04762dfd` |
| `site-fiscal/fiscal-backup-integrado.js` | A | A2.57.3/.4.1/.4.2 | 23084 | `14f9a134e076d67b37fcd1cb6171e32a357ff619fb0ebd9fd42de98aea39ecbb` |
| `site-fiscal/fiscal-dry-run.js` | A | A2.57.3 | 22355 | `eef54c6a33dfccc5f2b045b23e792d5ee5fc4568ca3c612eb758058b01652c22` |
| `fiscal/supabase/migrations/20261207180000_fiscal_08_client_line_id.sql` | B | A2.19R | 44525 | `94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19` |
| `fiscal/supabase/migrations/20261210120000_fiscal_09_avista_v3.sql` | B | A2.46/.50 | 159465 | `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c` |
| `fiscal/supabase/migrations/20261210130000_fiscal_10_integrity_hardening.sql` | B | A2.50/.52 | 92557 | `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4` |
| `fiscal/supabase/migrations/20261212190000_fiscal_11_server_protections.sql` | B | A2.57.3 | 36572 | `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25` |
| `fiscal/scripts/apply_migrations.py` | B | A2.12/.19R/.57.3 | 65756 | `caddc4f7017050e8d11fc9d6bef138f635f3f21b681f82be0b188b918eac94ce` |
| `docs/fiscal/BANCO.md` | B | A2.57.4.1 | 34141 | `41814e77465e39478fad6f5560419c1d1c200e4240ccc57ede72f6036cef6fb2` |
| `docs/fiscal/APLICACAO_HOMOLOGACAO.md` | B | A2.57.4.1 | 17473 | `60f1ade854749c96099a7119fb4c9794b1918aa94624e3cbd8730cac3a70f4a4` |
| `docs/fiscal/ARQUITETURA.md` | B | A2.57.4.1 | 20652 | `f7df33ad0d9cf65fc6d56a15a57dd4c0e287ce7c4cc2896c12ec39f2d35b1266` |
| `docs/fiscal/BACKUP_RESTAURACAO.md` | B | A2.57.4.1/.4.2/.4.4 | 16641 | `e74955ee7d56e8db033b45851c51c5d3a4ea57fff3521fcf61a11bde051a468d` |
| `docs/fiscal/RPC_CREATE_NOTE.md` | B | A2.57.4.1 | 40159 | `d657f4ed08a83f3be17238a9a11d574edff505b64b42dca918f0e48a00c193d8` |
| `docs/fiscal/MIGRATION_06.md` | B | A2.57.4.1 | 78893 | `351e14cb153d56ef9e871e4864f35876c15a0b3c568abf155163f0dd9172c1df` |
| `docs/fiscal/SIDECAR_REMOTO.md` | B | A2.57.3/.4.1/.4.2 | 10108 | `297d684844979d2b34105176cf96d820eb60cdfb4f696fc791063e9de6c80c09` |
| `docs/fiscal/TESTE_MANUAL_BRIDGE.md` | B | A2.57.4.2 | 3099 | `6d8b1c52e1bc5cc7f2fbe447c058a3be19f9a23c2831a6111bbc2c8cfa7264af` |
| `docs/fiscal/CHECKLIST_DASHBOARD.md` | B | A2.57.4.2 | 3005 | `140ac891c817e968796910e05d64576115f834e3d77a8dd9621c66040faa2450` |
| `README.md` | B | A2.57.4.1 | 5687 | `490dc286a1c20edcfb98d2ff29a33bb9edb53d8c68698f1f285601272c4fffbe` |
| `fiscal/README.md` | B | A2.57.4.1 | 3896 | `9af8c0c330fd34b0325116239c92e5f4a6d70c3932c64244f114269ef236364a` |
| `fiscal/supabase/diagnostics/notes_identity_duplicates.sql` | B* | A2.50 | 692 | `2b335d348ed236f5f3242d9f97a60f763cdf146032ae2ca54d094b4c844f477c` |
| `tests/fiscal_remoto.test.js` | C | A2.57.3/.4.1/.4.2 | 28336 | `83c4ea2aeee9451ffc16b379cd89e58ba049aa4529130b01e3d92725c519dd85` |
| `tests/fiscal_backup_integrado.test.js` | C | A2.57.3/.4.1/.4.2 | 16765 | `6885f3144d46ea50dd1d88d6019deee1f71c3c4c7fba39dbaae971ac98ab40a2` |
| `tests/fiscal_backup_ciclo.test.js` | C | A2.57.4.2 | 18208 | `55a46d9bfb2e21cf92bdd39a9b386fb0849d4b65377e8dae36850af1bb1e7a19` |
| `tests/fiscal_auth_v3_bridge.test.js` | C | A2.57.4.1 | 14867 | `b6a78379302ed03f6dca29a9ce3ad3e30c6bc5bf106bc9eb9ec078f154200cfc` |
| `tests/fiscal_dry_run.test.js` | C | A2.57.3 | 6448 | `a48a1d4328275631896594741b82084c7bd33a6d190e94bd9b04748d03c51881` |
| `tests/fiscal_nota_v2.test.js` | C | A2.57.2 | 31625 | `6f74f58a2e9dd3a1deb4006815c10b08e9e95bb6b0d866bc8ccdbc0320a6cdab` |
| `tests/fiscal_nota_rpc.test.js` | C | A2.57.2 | 32960 | `222d97b9f65248c7dd33d27933a33eb81e86c656e2f49405a1433a2f444b9479` |
| `tests/fiscal_auth_rpc_bridge.test.js` | C | A2.57.2 | 32000 | `79bd30cb96e449916bef3ce3b56998d3f9c89006cccb531d15c304533d2b6351` |
| `tests/fiscal_catalogs.test.js` | C | A2.57.2 | 8794 | `43d3fd059033ae1bf7435abd75266988293184112d4271ce02078bbcaf0746b5` |
| `tests/fiscal_nota_v3.test.js` | C* | A2.57.2 | 30550 | `c40cd47b1ad810a62c31b5189d10ffa44e05d50ce9d7401d221392cb2da55e40` |
| `tests/fiscal_nota_v3_rpc.test.js` | C* | A2.57.2 | 11227 | `445bf809ce00fb574f261c413299f3b88732defe59380709a053b864366e3cb6` |
| `tests/fiscal_nota_preparacao.test.js` | C* | A2.57.2 | 13937 | `5eab17cf539c6ff7375f0d11a652a787ce237f2d000b8bd00913718b1c6a3c5f` |
| `tests/fixtures/nota-v3-sintetica.js` | C* | A2.57.2 | 6098 | `1ea899473177f440d72a088b03fbf3c3e945c22a2b0f854da05ff8583e2517c3` |
| `tests/test_a2_57_4_1.py` | C | A2.57.4.1 | 2005 | `be5fbe1f8b71838b15634a8f0c1d83a2641e649e4e874102d3e3205681c1afb6` |
| `tests/test_apply_migrations_runner.py` | C | A2.12/.19R | 72090 | `231c61af00eab65cd7565bbb4b89f4bae97a17bd7b63261b27b125d4a3cf2c72` |
| `tests/test_site_fiscal.py` | C | A2.57.3/.4.1 | 15060 | `377c57c7b02f644b7f0481e2fed90cd10fe6b318bdb432d705d844da036bd729` |
| `tests/test_fiscal_schema.py` | C | A2.50/.52 | 17147 | `f2e41de44049bd5c9122e146a15899a75a03533d55b146f54ade1a7c3f811c95` |
| `fiscal/supabase/tests/fiscal_11_server_protections_test.sql` | C | A2.57.3/.4.1 | 39321 | `d0b6167fcc45625c919f26e5f6cbebdffb989979e9dbeb24d4a19be80e8e7a78` |
| `fiscal/supabase/tests/fiscal_08_client_line_id_test.sql` | C | A2.19R | 25159 | `86be4bfb07666985b4d9d2cc5d1bfa73e0a03dec56de0b2d94458458dedb64e8` |
| `fiscal/supabase/tests/fiscal_08_a16_additional_test.sql` | C | A2.19R | 20388 | `47cd8847014e375a025c439f9f60cec122b16641dfdfc9e641b10672999d63ba` |
| `fiscal/supabase/tests/fiscal_08_a16_concurrency.py` | C | A2.19R | 13560 | `1584fa04c494016a55dfd9dc1309ae119ca3932b760deb7a23c851b010b1f3b2` |
| `fiscal/supabase/tests/fiscal_08_p23_noop_correction_test.sql` | C | A2.19R | 60070 | `e5bb6c0067df72bbc2719fa9454381d9167c4f35b5c61a804654bb473c1e40cc` |
| `fiscal/supabase/tests/fiscal_09_avista_v3_test.sql` | C* | A2.46/.50 | 32987 | `6eb718c4611bf0def82a4e13bd6ca2889fbb1cbd31555fe7ac817fd2acbe24ab` |
| `fiscal/supabase/tests/fiscal_10_integrity_hardening_test.sql` | C* | A2.50/.52 | 21438 | `c138a4a58f8c9bdb005e7c506c023bbbbec16145b83a14120d1585df5aef49ad` |
| `fiscal/supabase/tests/fiscal_10_v3_concurrency.py` | C* | A2.52 | 8855 | `2c28f9c9515a65c0af6b776ef48a2ef2f69f119ee37a099a1dade649c196be17` |
| `fiscal/supabase/tests/a2_57/00_apply_sequence.sql` | C | A2.57.3 | 954 | `183b80bce21928f0bbe5b5694c8417cf09328498a6c2371b34685b0916df8461` |
| `fiscal/supabase/tests/a2_57/20_concurrency.py` | C | A2.57.3 | 10114 | `b0c29fe73afadbd35954f6e630cf550bad7e200c2d5c18114705a3ff392a923f` |
| `fiscal/supabase/tests/a2_57/README.md` | C | A2.57.3/.4.2 | 3464 | `72cf4ecddce6ab9293b8e8cb0c0d34808c860c68bc09c1dfd5c03ee353a99dd3` |
| `fiscal/supabase/tests/a2_57/10_server_protections.log` | C | A2.57.3 | 889 | `92a0cc6cc6ddb8b78ed7a93077c73d6a85f3106fe13b11c95ef3ae3420c215b5` |
| `fiscal/supabase/tests/a2_57/11_concurrency.log` | C | A2.57.3 | 151 | `07b979b8fd21509230880856619539d9869a46d7bc1b9563c6d2854381b2e3ef` |
| `fiscal/supabase/tests/a2_57/12_legacy_09.log` | C | A2.57.3 | 7353 | `3b073415230200bf3c8c0a7a9a503e42c2b883ddc4de963fd7584e5b83be5698` |
| `fiscal/supabase/tests/a2_57/13_legacy_10.log` | C | A2.57.3 | 5866 | `3432fd669531348fadeab76b82d8136c8465b6a590f34474e34f8c772e466614` |
| `fiscal/supabase/tests/a2_57/14_a25741_server_protections.log` | C | A2.57.4.1 | 927 | `f8c154c68d6b4a5a21e2cd0f1a7d9f882f7e763efb74465a167b5282bb37f373` |
| `fiscal/supabase/tests/a2_57/15_a25741_concurrency.log` | C | A2.57.4.1 | 151 | `07b979b8fd21509230880856619539d9869a46d7bc1b9563c6d2854381b2e3ef` |
| `fiscal/supabase/tests/a2_57/16_a25742_server_protections.log` | C | A2.57.4.2 | 926 | `5f753284510458f9d8eec7be5e51f6e6d3901d8d5494b88398cc48f39ca942ee` |
| `fiscal/supabase/tests/a2_57/17_a25742_concurrency.log` | C | A2.57.4.2 | 151 | `07b979b8fd21509230880856619539d9869a46d7bc1b9563c6d2854381b2e3ef` |
| `fiscal/supabase/tests/a2_57/90_relatorio_a2_57_3.md` | C | A2.57.3 | 14208 | `61c427aceda41676fc62330a8c20218cde13c07b8ff05da551f7aaf6a01a0efe` |
| `fiscal/supabase/tests/a2_57/91_revisao_independente.md` | C | A2.57.3 | 5222 | `512b984f6e1b1b55e5a18992ab61023beae2d21f4fdc3e110b67f11c0f9a7a8c` |
| `fiscal/supabase/tests/a2_57/92_relatorio_a2_57_4_1.md` | C | A2.57.4.1 | 12769 | `c1faefa48cc8340363226a9a42449c554ed4e6b5719aaae5878fb527f979c905` |
| `fiscal/supabase/tests/a2_57/93_revisao_independente_a2_57_4_1.md` | C | A2.57.4.1 | 7947 | `68d42b2da97e851c12725fbc4a7a27eb3a8d170dfa85133da4ce8eed8b38f34d` |
| `fiscal/supabase/tests/a2_57/94_relatorio_a2_57_4_2.md` | C | A2.57.4.2 | 10735 | `f237632a69c8743047101c869fb6b9c6ce329c824fadc3f4fac14b7dd78e6bf5` |
| `fiscal/supabase/tests/a2_57/95_revisao_independente_a2_57_4_2.md` | C | A2.57.4.2 | 4161 | `352715095bdc9d2a21ed78f4dd1b836becff0c40f697e700e0117da9ff96861d` |

## Fora deste manifesto

Não integram esta publicação: interface/testes de Risco, pipeline GPG do PostgreSQL, PDF avista, projeção de Risco, evidências anteriores e fixtures/dados potencialmente sensíveis que permanecem no working tree ou no histórico. Esses arquivos não são referenciados na tabela acima e não devem ser incluídos no staging deste conjunto.

O manifesto histórico de exportação e os snapshots anteriores permanecem no histórico Git; este arquivo foi reconciliado para a publicação atual.

## Migrations

- 09: `ae97d71bfc7c5fc5a2a6b048b767986029a2cfeb39f08e516b52ee4e515dc03c`
- 10: `f1d9e280862e24924a6eb8588450c403276e5676847be1eecdd385c79f29f5b4`
- 11: `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`

`.gitattributes` fixa `text eol=lf` para os arquivos desta publicação e preserva o whitespace canônico da Migration 08 e dos logs de evidência; migrations 09/10/11 permanecem em LF.
