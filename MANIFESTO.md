# Manifesto de exportação — Módulo Fiscal
- Data da exportação: 04/12/2026
- Atualizado em: 05/12/2026 (correções pré-publicação; ver seção final)
- Origem: `robo-swing-trade-sinais-piloto` (Git `main`, HEAD `74c2fe7`) + `site-fiscal/` no workspace do agente
- Pacote: `fiscal-trader-export/`
- Arquivos de origem exportados: 126
- Arquivos de apoio do pacote: 8 (manifesto, inventários, README, árvore, dependências, exclusões e somas)
- Arquivos de integração criados no repositório: 3 (`.gitignore`, workflow do Pages e `src/fiscal/paths.py`)
- Arquivos totais no repositório: 137
- Tamanho do conteúdo antes do ZIP: 1313633 bytes (histórico)
- SHA-256 do ZIP original: `274899c945a20d4a03fc31a8ff38672c167996a62972a277d58b25dbd42f1bf6` (referência histórica; o conteúdo corrigido **não** é idêntico ao ZIP)
- ZIP e SHA-256 do ZIP: ver `RELATORIO_ENCERRAMENTO.md` (externo; o hash do ZIP não pode estar dentro dele sem alterar o próprio hash).

Contagens: 126 arquivos de origem + 3 de integração = 129 inventariados; mais 8 arquivos de apoio na raiz = 137 no repositório. `SHA256SUMS` cobre 136 arquivos (todos menos ele próprio).

## Migrations

- `20261120120000_fiscal_01_schema.sql`
- `20261120120100_fiscal_02_rls.sql`
- `20261120120200_fiscal_03_storage.sql`
- `20261120120300_fiscal_04_credit_evidence.sql`
- `20261120120400_fiscal_05_credit_invariants.sql`
- `20261204150000_fiscal_06_notes.sql`
- `20261204170000_fiscal_07_create_note.sql`

## RPC

`fiscal.create_note` está na migration 07 e em `fiscal/scripts/`/evidências; assinatura `(p_client_id uuid, p_content jsonb, p_supersedes_id uuid)`, `SECURITY INVOKER`.

## Página e login

`site-fiscal/index.html`, `auth.js`, `config.js`, `config.example.js`, `vendor/`; login Supabase Auth **obrigatório**; `#appContent`, `#regraInfo` e o rodapé nascem ocultos e só são liberados após `auth.getUser()` validar a sessão. Não há modo local alternativo.

## Substituições

A nota de amostra (identificador suprimido) e valores associados foram substituídos por exemplos fictícios nas cópias do pacote (não nos originais). Arquivos substituídos:

- `docs/evidencias/login-fiscal-04dez2026/testes/harness.html` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/MIGRATION_06.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/RPC_CREATE_NOTE.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-04dez2026/relatorio-seguranca.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-04dez2026/testes-locais.txt` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_01.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_cases.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_v2.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/MIGRATION_06.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/relatorio-seguranca.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/testes-locais.txt` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/relatorio-seguranca.md` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_01.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_cases.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_v2.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes/test_rpc.sql` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)
- `site-fiscal/index.html` — Valores da nota de amostra 000.000 substituídos por exemplo fictício (000.000/10,00/5,00 etc.)

## Arquivos

| Original | Pacote | Bytes | SHA-256 | Classe | Substituição |
|---|---|---:|---|---|---|
| `agent-workspace/evidencias/auth-audit-04dez2026/auditoria.py` | `docs/evidencias/auth-audit-04dez2026/auditoria.py` | 2942 | `b9e33b201e5941d13a4bddc06b61070501beec778c645adea981bde24b390076` | evidence | — |
| `agent-workspace/evidencias/auth-audit-04dez2026/auditoria.txt` | `docs/evidencias/auth-audit-04dez2026/auditoria.txt` | 822 | `49ffb9bf4736e0e43ff81a625066f882a51493dbbb7fd8c311032c9b5d446bcd` | evidence | — |
| `agent-workspace/evidencias/auth-audit-04dez2026/relatorio.md` | `docs/evidencias/auth-audit-04dez2026/relatorio.md` | 3103 | `feb2820af069809576ac2f0b66ccf02fdcc549e357a91710f6b59333d783f671` | evidence | — |
| `agent-workspace/evidencias/etapa3-fiscal-03dez2026/git-log.txt` | `docs/evidencias/etapa3-fiscal-03dez2026/git-log.txt` | 962 | `ca668b2c40b2bf14f41a3ce38fa1c4c0b5b284a1e73a12339786c38208b110a7` | evidence | — |
| `agent-workspace/evidencias/etapa3-fiscal-03dez2026/relatorio.md` | `docs/evidencias/etapa3-fiscal-03dez2026/relatorio.md` | 6973 | `ee618149e146a38081f8c20dacbab3a8b306be05de29f14ce9152eb18a5fb452` | evidence | — |
| `agent-workspace/evidencias/etapa3-fiscal-03dez2026/suite-completa.txt` | `docs/evidencias/etapa3-fiscal-03dez2026/suite-completa.txt` | 1378 | `d6c1baabe0a7f34df8918610e90feee9a7e93b9d7dd41bbb13e048c34859ce2a` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/00-auditoria-inicial.txt` | `docs/evidencias/login-fiscal-04dez2026/00-auditoria-inicial.txt` | 1180 | `57784305052e856e887d749dcacedfef6ad5e867515be86e14a553a47143b465` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/01-hashes.txt` | `docs/evidencias/login-fiscal-04dez2026/01-hashes.txt` | 371 | `a0e0aae3b7db51641ceca2a1a57f7748705fe860e569b2f3b9870c3b0a1f5059` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/01-pagina-auditoria.txt` | `docs/evidencias/login-fiscal-04dez2026/01-pagina-auditoria.txt` | 1592 | `5fdda79900f9618440a9fdf919eb8031c3f5fcef7bdab1c8a0abb91e40e48d36` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/03-testes.md` | `docs/evidencias/login-fiscal-04dez2026/03-testes.md` | 3121 | `ea29933ad757d1540062ac6b6649d2cdec6bb418be74db85d96ee433c8e54e6a` | evidence | sim |
| `agent-workspace/evidencias/login-fiscal-04dez2026/04-estatico.md` | `docs/evidencias/login-fiscal-04dez2026/04-estatico.md` | 1099 | `33176ff7c1585b3296404b502b68a0947453678afa8f66a999845cd95049723c` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/05-seguranca.txt` | `docs/evidencias/login-fiscal-04dez2026/05-seguranca.txt` | 571 | `5092d4f1cf907115902c106f0b00ca8aac2ed02e609610ae70dd7d4e04f174a0` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/06-git-final.txt` | `docs/evidencias/login-fiscal-04dez2026/06-git-final.txt` | 454 | `80a87efd4ac9527e31bf1516fc13bc73ec57088f3c6b1b1a70689510fc30bbc1` | evidence | — |
| `agent-workspace/evidencias/login-fiscal-04dez2026/relatorio.md` | `docs/evidencias/login-fiscal-04dez2026/relatorio.md` | 6761 | `67840d1d76eba748e610c070cf285b14174cccb4f6979f90663d2c297775aca3` | evidence | sim |
| `agent-workspace/evidencias/login-fiscal-04dez2026/testes/README.md` | `docs/evidencias/login-fiscal-04dez2026/testes/README.md` | 2656 | `450dcaf6039b6acfb5942cb0e103176ad5d9abfa1c75f6259c80e4e133aca7c0` | evidence | sim |
| `agent-workspace/evidencias/login-fiscal-04dez2026/testes/auth.js` | `docs/evidencias/login-fiscal-04dez2026/testes/auth.js` | 11395 | `ee05eab01226475b7600731c0f614d161af74fca6663087391e544515b703ba3` | evidence | sim |
| `agent-workspace/evidencias/login-fiscal-04dez2026/testes/harness.html` | `docs/evidencias/login-fiscal-04dez2026/testes/harness.html` | 14567 | `784cf64422b2246fd7f5949b05febef32b1994729649a74b6685ba6d76e75b6a` | evidence | sim |
| `agent-workspace/evidencias/supabase-04dez2026/diagnostico.md` | `docs/evidencias/supabase-04dez2026/diagnostico.md` | 2885 | `2acfbddec2c58619f847501b06e7a29d033def5e285080ef9236fb1d6c04af3e` | evidence | — |
| `agent-workspace/evidencias/supabase-04dez2026/verificacao.md` | `docs/evidencias/supabase-04dez2026/verificacao.md` | 2886 | `1ae399fa7947c316d3174677b10eb1b9afee392727418d0f59b4c8fbdca55d30` | evidence | — |
| `docs/fiscal/APLICACAO_HOMOLOGACAO.md` | `docs/fiscal/APLICACAO_HOMOLOGACAO.md` | 8016 | `e6cb7e82b1002948aed1afa004acb7b289ae19e074c957e2888c377e78e75a80` | documentation | sim |
| `docs/fiscal/ARQUITETURA.md` | `docs/fiscal/ARQUITETURA.md` | 15094 | `2ecdabfc4c5debf954899a6770d127ea3f22282e2dc9c189960680076ca6967c` | documentation | sim |
| `docs/fiscal/AUDITORIA.md` | `docs/fiscal/AUDITORIA.md` | 10867 | `38bda13b3dfd89ac40b0be0465efaa82883e12c449c010b26420da203fa9bd33` | documentation | sim |
| `docs/fiscal/AUTENTICACAO_4A.md` | `docs/fiscal/AUTENTICACAO_4A.md` | 11201 | `56948904999c69e4b2a309e99ef1da1a42bddcded8552ab8879bc3a93de8027e` | documentation | — |
| `docs/fiscal/BACKUP_RESTAURACAO.md` | `docs/fiscal/BACKUP_RESTAURACAO.md` | 12066 | `56fa90ef2c8101ca30d0bceaf35002bd70bdff8fc6608c4ee8155ea9af838f7c` | documentation | sim |
| `docs/fiscal/BANCO.md` | `docs/fiscal/BANCO.md` | 15617 | `e70a2dad518159a93e90aaa786003f8110e9cfe84a43c293bcb790b2ee041b89` | documentation | sim |
| `docs/fiscal/CREDITOS_HISTORICOS.md` | `docs/fiscal/CREDITOS_HISTORICOS.md` | 8111 | `9e2f3cfdcfcad78c83be002fa321b9b34f6ba829252306a4514d680b64c92df0` | documentation | sim |
| `docs/fiscal/MIGRATION_06.md` | `docs/fiscal/MIGRATION_06.md` | 77968 | `93e4d4cb79b90890000b4c2853f2d734f78fc2f47313e05a05e46b89d3a732ec` | documentation | sim |
| `docs/fiscal/REVISAO_CONCLUSAO_27NOV2026.md` | `docs/fiscal/REVISAO_CONCLUSAO_27NOV2026.md` | 3259 | `a968f814c45011a3601b4c0d3ea0081bc13e12f0e445bcee265742a314af1681` | documentation | sim |
| `docs/fiscal/RPC_CREATE_NOTE.md` | `docs/fiscal/RPC_CREATE_NOTE.md` | 15272 | `9fd4ac42a95b6769d23e5aa14a6ff121e204cd689efbd6e54d28459f846f180e` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-04dez2026/diff-documental.md` | `docs/fiscal/evidencias/migration-06-04dez2026/diff-documental.md` | 1972 | `b3217f40d704e018698f3cb07c021b4675cd6f8f27b791c927ed75e67a950601` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/fiscal_06_notes.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/fiscal_06_notes.sql` | 25989 | `c1486e76883a63737fc5d11e9a11f86b5bdf4ce0b682832aae1c5459d3fddce4` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/inventario.txt` | `docs/fiscal/evidencias/migration-06-04dez2026/inventario.txt` | 8027 | `2faa504b10eca8f592a1b77f662796af020bbc3df3552ad67f5502a54ff894ed` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/relatorio-seguranca.md` | `docs/fiscal/evidencias/migration-06-04dez2026/relatorio-seguranca.md` | 5744 | `43c8e643aafaba3d91478579149702e7dd0be54bdb17f5c5a76dcf58222d0f14` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes-locais.txt` | `docs/fiscal/evidencias/migration-06-04dez2026/testes-locais.txt` | 11922 | `c1d6f580c7ce1fab514c68fdab7de1c73017cf2d7cdf4f36a568cbb5d2922eb4` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/README.md` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/README.md` | 768 | `d49775b5841e81e28a2df1154f05ba95ea6e5eede70baa3af5424f0efac0b101` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/bootstrap06.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/bootstrap06.sql` | 1426 | `87d8096ebb1a7da6983a589b0d48801f5b32792e579ef66765daea4ade30b41c` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_01.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_01.sql` | 2505 | `ae063e605d76aae0c02f399e8522e25028ac15eac6dfcba85cebb76f1094546e` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_cases.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_cases.sql` | 11898 | `ca13097b87854843915da6b1e12759d8c1e0e1098c3f9d8f7d62589e1cd3dc88` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_inventory.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_inventory.sql` | 2801 | `0cfa25a0900d546c3b4d71436d80250eaa653f3a566138a8bc44e99f3b827bdc` | documentation | — |
| `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_v2.sql` | `docs/fiscal/evidencias/migration-06-04dez2026/testes/test06_v2.sql` | 11489 | `4309ffd558589bcbfba2f60c9db867bd3db9c67bd5f2221267149d3087912cb3` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/00-git-inicial.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/00-git-inicial.txt` | 2994 | `ac009914eac1bb252ea55e7c318d5b343480f7ff356421024a84c51484fbebd6` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/01-preflight.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/01-preflight.txt` | 1660 | `136c2f58ef857ade3074de2fb6ce91e04255b3753d178324a0adc5701b905e85` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/02-hash-e-migrations.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/02-hash-e-migrations.txt` | 637 | `0330c2d459900bd3d98c035bf6c43bbe1491b8ab06e44f2e48eceeecd37781c8` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/03-backup.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/03-backup.txt` | 730 | `c6a6917d2904c1679429a1819f6f78e4e180b082de3bef119d223076a22b80e5` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/04-copia-e-hash.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/04-copia-e-hash.txt` | 266 | `6b620c83fd055808a1c94df189968cb360a6f429ecd032a4e71014fae369e88f` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/05-runner.log` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/05-runner.log` | 1501 | `e36a94363b649d2844e0884820ec43e62bbec0f824117d17cfafb864ca6794ce` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/06-verificacao.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/06-verificacao.txt` | 3375 | `4b35dba7707ecf324f3a674e53be61d28ade2547223e867ad503fe66a613e06c` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/07-relatorio-aplicacao.md` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/07-relatorio-aplicacao.md` | 6884 | `eac06374b7d97397208fa4f51535f5efd62ffd0acbbba9ddbd253d5fee9d64a4` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/08-git-final.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/08-git-final.txt` | 619 | `470b013f1484721d9952a2c248e1256b6c85ec6d88c5503c66cf4f505f28bec5` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/09-verificacao-final.txt` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/09-verificacao-final.txt` | 427 | `5264b45792f6c3dd114d975136050af9632bc31b9f33949ab85c26202ef11ecd` | documentation | — |
| `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/SHA256SUMS` | `docs/fiscal/evidencias/migration-06-aplicacao-04dez2026/SHA256SUMS` | 428 | `00c2a3529a2deba5f67caab6deb057007ecf73976a888dd5be176d904a85f721` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/00-git-inicial.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/00-git-inicial.txt` | 2161 | `e8406f31dcf344edb7ce481ecce5a7e5a9905bde46fae5a044c9d615e44b133a` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/SHA256SUMS` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/SHA256SUMS` | 589 | `38b7fb697db5b5193da5455f0b3a6fcb0149a268925f5f82f0b1fd870ea081c9` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/correcoes.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/correcoes.md` | 1457 | `ac769d2f5cbf9a369e9290e778d08ea4c7b92223f1fb75bf6e3482f96813ec39` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/diff-documental.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/diff-documental.md` | 2175 | `9c449724826d3f1c8bfa5c5be560ca957c3720aa70568d4646904c8d9f80e95f` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/fiscal_06_notes.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/fiscal_06_notes.sql` | 32682 | `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/hashes-rev2.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/hashes-rev2.txt` | 677 | `90b46a344adc58bcc2fbfb2de971e6b977712b266bc87ebf1ce28838d10ab75f` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/SHA256SUMS` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/SHA256SUMS` | 797 | `7b840c5c0161ce031d300300e34230a8f3823d79db418df6b970c7259e43a05d` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/MIGRATION_06.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/MIGRATION_06.md` | 59245 | `cc8d06c8340f2fd87c8d2663d4a27f64f04100f521976161c02bd336d806d72a` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/fiscal_06_notes.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/fiscal_06_notes.sql` | 25989 | `c1486e76883a63737fc5d11e9a11f86b5bdf4ce0b682832aae1c5459d3fddce4` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/inventario.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/inventario.txt` | 8027 | `2faa504b10eca8f592a1b77f662796af020bbc3df3552ad67f5502a54ff894ed` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/relatorio-seguranca.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/relatorio-seguranca.md` | 5744 | `43c8e643aafaba3d91478579149702e7dd0be54bdb17f5c5a76dcf58222d0f14` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/testes-locais.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/historico/proposta-rev1/testes-locais.txt` | 11922 | `c1d6f580c7ce1fab514c68fdab7de1c73017cf2d7cdf4f36a568cbb5d2922eb4` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/inventario.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/inventario.txt` | 8074 | `5fc2542e6e241eb20179ff0cc147af1901d25d0df0796a6c0acaf4aafaffa4c4` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/relatorio-seguranca.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/relatorio-seguranca.md` | 8149 | `409c4a3a3030fc7a91d8c30b092556457b4d470886471a5e855c8279f3dcfd08` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt` | 14313 | `2f5c481a038e457b598c20ceb47eb91407346646af0eb15c33d5d0c402a17704` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/README.md` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/README.md` | 713 | `f76f10f67c6b64e0733ff0f6b642e4b7e72a8fb710d08d121dde1a3008d5d7c2` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/bootstrap_rev2.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/bootstrap_rev2.sql` | 1613 | `3434bba3b6e21d063cd1159f422c050fe5f057505d0a5efd23aa7ac6e7b61bdb` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_01.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_01.sql` | 2551 | `7832bee042cfc7c1b9b2b4c32d36a06b193e3ecdb12f7d5fe81586815ca943de` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_cases.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_cases.sql` | 25986 | `0b20f001fbe2e9f23ae631cf2a17f02113f12300a6704d18e5608df07e7f196d` | documentation | sim |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_inventory.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_inventory.sql` | 2800 | `dc5acf4f1280114d431f9a2652a7f4468a9143450437a7f5049c4cc906355f2f` | documentation | — |
| `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_v2.sql` | `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes/test_rev2_v2.sql` | 11705 | `7d058ceb9a2f5dc915d516411a2db89747eaa865cfca4c4c5082d615dfefccca` | documentation | sim |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/00-git-inicial.txt` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/00-git-inicial.txt` | 591 | `488762ada1ea55964465ea5a1efaa0d199e0deda081750ed66a0a8326aad5a67` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/01-schema-real.txt` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/01-schema-real.txt` | 6917 | `4052162dcb70308b4b619ebb5bb1f9fe24f3a0df72a8f813ea60203f1700d355` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/03-permissoes.txt` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/03-permissoes.txt` | 1109 | `cb0692b6a8b50315983852d7b6abe164470a551f96ff18046ccb15ef826fd9e8` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/04-diff.md` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/04-diff.md` | 1948 | `ab676090a7444c5fe809aece5212ceda12a95609b44d46766f4c1cf9e83e1fb8` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/SHA256SUMS` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/SHA256SUMS` | 413 | `86728fa23ea4d51ab73ce257a0b234614794fb402d10f998b2224f1bd722bcf0` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/create_note.sql` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/create_note.sql` | 11482 | `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes-locais.txt` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes-locais.txt` | 5841 | `f69112fe96726b761d8d9932514cb196f2bb4002d9d8116cfc155d7c5e41befb` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes/README.md` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes/README.md` | 404 | `b6e3d1aca09768573c35bfcbdb662d1842cb190eed1c1040c40c46513a2270cc` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes/test_rpc.sql` | `docs/fiscal/evidencias/rpc-create-note-04dez2026/testes/test_rpc.sql` | 20762 | `d971eab5cb7338810e3290247d1ab69d942706ef97eb531578feb621349a5e0a` | documentation | sim |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/00-git-e-hash.txt` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/00-git-e-hash.txt` | 1132 | `f3d1788a5a74de7e606e412e21ddd36a97c9adeff5bbe68a3e7c5a0ba8230394` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/01-preflight.txt` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/01-preflight.txt` | 808 | `4393c8d6344e238f2050eb265044a6129d9012703ce4ca0eb650369b510009d5` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/02-copia-e-hash.txt` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/02-copia-e-hash.txt` | 262 | `5052efb316a754c61677585afc08bf8f3d11cd81917419ffc3457ec75c2a768e` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/03-runner.log` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/03-runner.log` | 1538 | `d3e497f498335f74b95f772a886910c0263eb60ae267008d07b33f4b7b277743` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/04-verificacao.txt` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/04-verificacao.txt` | 858 | `1063a050e13b6c495e523ce8713ecb976e08e02d6fef75bcf5883a8b579a0119` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/05-git-final.txt` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/05-git-final.txt` | 819 | `0c8f6328c6848cce117088034724eb6eb0bc1535ddd9445b518583f8ce0f0c05` | documentation | — |
| `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/06-relatorio-aplicacao.md` | `docs/fiscal/evidencias/rpc-create-note-aplicacao-04dez2026/06-relatorio-aplicacao.md` | 4083 | `5ada9b0535f20de682a65b9a655ef44397434c4cbdf9eae35966afd20aaeed7a` | documentation | — |
| `fiscal/.env.example` | `fiscal/.env.example` | 683 | `a0f17bf8e491bd69ad466e1df2802f414208a106349525af580d60a7457e04e5` | config-example | — |
| `fiscal/README.md` | `fiscal/README.md` | 2499 | `f15f067137abe21ea3e9cfb567e1eeebd29a8094ee7feaac1be88528203c1b92` | documentation | — |
| `fiscal/scripts/apply_migrations.py` | `fiscal/scripts/apply_migrations.py` | 14676 | `182e0d8f5686d8684a5198425cf3fccc7ce804ffb75d3a3c84be3922499457cd` | script | — |
| `fiscal/scripts/backup_fiscal.py` | `fiscal/scripts/backup_fiscal.py` | 8619 | `3b8b19284eb7fea8c98892cc2eb61a93ef1d764ed05c7de365af3efe82e981f2` | script | sim |
| `fiscal/scripts/fiscal_verificacao.py` | `fiscal/scripts/fiscal_verificacao.py` | 4803 | `2370db6b3609ce6788e6ed077058eac73ed302213c794781ca1b9729fd4b5440` | script | — |
| `fiscal/scripts/restore_fiscal.py` | `fiscal/scripts/restore_fiscal.py` | 10915 | `33e723676222541d2e92da2b0b5df0c27a807cef51d377dd9a34a9a7663dd5b1` | script | sim |
| `fiscal/scripts/supabase_env.py` | `fiscal/scripts/supabase_env.py` | 7016 | `1e1c5b65dfa54dc202d8c838cfce844f9df61433149f9c77c12d5885204a5471` | script | sim |
| `fiscal/supabase/config.toml` | `fiscal/supabase/config.toml` | 1067 | `3c5ad5220d54d00ce30d323ca8e191da5bc0f80d6cda0db90c72dccceb340eef` | config | — |
| `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` | `fiscal/supabase/migrations/20261120120000_fiscal_01_schema.sql` | 27775 | `2a1d07576a22b8f1b57dbac31459f7fc44ea3485b7b44f031d068ea3e0b094e8` | database-migration | — |
| `fiscal/supabase/migrations/20261120120100_fiscal_02_rls.sql` | `fiscal/supabase/migrations/20261120120100_fiscal_02_rls.sql` | 11975 | `0565b1a2d5fc0a47a0eff603fcb9aef68352feae50a0de1f774906d3d8958287` | database-migration | — |
| `fiscal/supabase/migrations/20261120120200_fiscal_03_storage.sql` | `fiscal/supabase/migrations/20261120120200_fiscal_03_storage.sql` | 1712 | `fd610dd4a9f4056d93bad6b5ebb335b81974f45c11f83e14a65b1bf0f7736d54` | database-migration | — |
| `fiscal/supabase/migrations/20261120120300_fiscal_04_credit_evidence.sql` | `fiscal/supabase/migrations/20261120120300_fiscal_04_credit_evidence.sql` | 1149 | `523d62a3f9d4dcbc5413ae4fd69959b0c6c14aed5edc59ac98f5d23953efd763` | database-migration | — |
| `fiscal/supabase/migrations/20261120120400_fiscal_05_credit_invariants.sql` | `fiscal/supabase/migrations/20261120120400_fiscal_05_credit_invariants.sql` | 10469 | `cc2209f9120feca6857a138466c2aee4f00491732244338fb3aee260eafa0759` | database-migration | — |
| `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | `fiscal/supabase/migrations/20261204150000_fiscal_06_notes.sql` | 32682 | `f4dcae69531042ffb203c7888433506d73d629071c6089d49359f70f21f0f538` | database-migration | — |
| `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` | `fiscal/supabase/migrations/20261204170000_fiscal_07_create_note.sql` | 11482 | `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49` | database-migration | — |
| `fiscal/supabase/tests/fiscal_rls_test.sql` | `fiscal/supabase/tests/fiscal_rls_test.sql` | 1518 | `ac1c63b9141115f5f70ae6e126033873f033ce8b44d0d3a9518193afb1a2fb32` | database-test | — |
| `pyproject.toml` | `pyproject.toml` | 536 | `e78118d9c49a78a3e8dce98e9c73f3689890dd179b82e662a07e00f6e2395411` | project-config | sim |
| `agent-workspace/site-fiscal/auth.js` | `site-fiscal/auth.js` | 11395 | `ee05eab01226475b7600731c0f614d161af74fca6663087391e544515b703ba3` | site | sim |
| `agent-workspace/site-fiscal/config.example.js` | `site-fiscal/config.example.js` | 351 | `01728efaf31dd7ee6fc9a3fc3b0b6ac5e81c0126da4329401b908822cf21cc4b` | site | — |
| `agent-workspace/site-fiscal/config.js` | `site-fiscal/config.js` | 318 | `3176f1da95a43ba83cbe5bcfebaedc629390eaeb4f6960f82030af3cd916122b` | site-public-config | — |
| `agent-workspace/site-fiscal/index.html` | `site-fiscal/index.html` | 52305 | `8616ea529d190b5969cbed2f4d66a6490ef6e1c9c0fe1c49e1a5dda99575a757` | site | sim |
| `agent-workspace/site-fiscal/vendor/LICENSE-supabase-js.txt` | `site-fiscal/vendor/LICENSE-supabase-js.txt` | 1065 | `334dd6820e2eaeab2064e7c59001b810566728a28a41a7c1dbf69bbee17d0936` | vendor | — |
| `agent-workspace/site-fiscal/vendor/README.txt` | `site-fiscal/vendor/README.txt` | 438 | `54856210ad10953e6e1670a2d3779e6b9b9a4533f2191cd93d44fbb09752f3fc` | vendor | — |
| `agent-workspace/site-fiscal/vendor/supabase-js-2.120.0.js` | `site-fiscal/vendor/supabase-js-2.120.0.js` | 222811 | `41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474` | vendor | — |
| `src/daytrade_swingtrade/__init__.py` | `src/daytrade_swingtrade/__init__.py` | 366 | `6c0bfdb4b0ecd6f7ff40f1bfb129c9beee7f6f17563ce212e8df2cc683ea1592` | compatibility-shim | — |
| `src/daytrade_swingtrade/credits.py` | `src/daytrade_swingtrade/credits.py` | 460 | `2e2567aa92378599a10ad1b38a59155ecf7e7ef848bfd211b66633463c842c0b` | compatibility-shim | — |
| `src/fiscal/__init__.py` | `src/fiscal/__init__.py` | 719 | `078ba0de87b2c21ed195345fe58d86456b087388a5bf912ddeba188f18c0149e` | core-source | — |
| `src/fiscal/credits.py` | `src/fiscal/credits.py` | 43666 | `46f00a8c15ca80b7579d6c89707ceee59dfce458bde9d9589917e1acdbf63d42` | core-source | sim |
| `src/fiscal/fiscal.py` | `src/fiscal/fiscal.py` | 13782 | `59784a8224be53288d6281068d93b379a58bef0c6609d3a6c24d33ab7218f704` | core-source | sim |
| `src/robo_swing_trade_b3/fiscal.py` | `src/robo_swing_trade_b3/fiscal.py` | 459 | `e266cfae389801762b7903027d317181d802135118b531e4e4bc5a8388c120dc` | compatibility-shim | — |
| `src/robo_swing_trade_b3/paths.py` | `src/robo_swing_trade_b3/paths.py` | 455 | `9fcc093395e91133bbb67e35654ad5361be64c4122cd7c1d3a3118a55e3eeb1c` | compatibility-dependency | sim |
| `tests/fixtures/creditos-2019.json` | `tests/fixtures/creditos-2019.json` | 3182 | `0982d74850aa6f7f158f177a6fb002d7b7feecd312cad9e2db0991659650a237` | test-fixture | sim |
| `tests/test_apply_migrations.py` | `tests/test_apply_migrations.py` | 2531 | `fe0f2d6180477c6bc0df2d4115dbf4ba74efc5c239b88d2ad2f34890d831479f` | test | sim |
| `tests/test_fiscal.py` | `tests/test_fiscal.py` | 6563 | `100894d5e3b1e7c1137c82cd6fc40807b5de4c16e61ff3c488ca9d8f317e4114` | test | sim |
| `tests/test_fiscal_backup.py` | `tests/test_fiscal_backup.py` | 7348 | `dd5e8fec4b3770bc02b8d99b97fc58e87bb7209fe20073c39177dc445b3cd090` | test | sim |
| `tests/test_fiscal_credits.py` | `tests/test_fiscal_credits.py` | 17201 | `b048ae41aa4ffa1cd0f9f08d4c72ffbb39bf26b8dbda9165f2ae6c9a8ae94fa6` | test | sim |
| `tests/test_fiscal_migration.py` | `tests/test_fiscal_migration.py` | 2887 | `cb9a28f8d800cb9620097874d953872b8dac7b402bbeb8155d0e35f4c83c824d` | test | sim |
| `tests/test_fiscal_schema.py` | `tests/test_fiscal_schema.py` | 13501 | `9840f3064cbf2064659543814895f0524298ef21f5ab488ca97162086c675609` | test | sim |

## Exclusões

- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/fiscal/.env.local` (segredo, 456 bytes): credencial local; contém URL/chaves; nunca exportar
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/fiscal/.env.local.save` (segredo, 342 bytes): cópia de credencial local; nunca exportar
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/fiscal/scripts/__pycache__` (gerado, 66359 bytes): cache Python gerado; não é fonte
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/src/fiscal/__pycache__` (gerado, 79209 bytes): cache Python gerado; não é fonte
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/src/daytrade_swingtrade/__pycache__` (gerado, 1346 bytes): cache Python gerado; não é fonte
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/src/robo_swing_trade_b3/__pycache__` (gerado, 379982 bytes): cache Python gerado; não é fonte
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/tests/__pycache__` (gerado, 3301019 bytes): cache Python gerado; não é fonte
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/data/fiscal/creditos.jsonl` (dados-financeiros, 10465 bytes): dados financeiros reais do operador (créditos); não exportar
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/backups` (backup, 178 bytes): backups operacionais; podem conter dados; não exportar
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/backups/fiscal-pre06-04dez2026/nvdijjpgbuzacnnjqxbo-pre-migration-06.dump` (backup, 498916 bytes): dump do banco com dados de Auth; não exportar
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/etapa3-fiscal` (duplicado, 6589233 bytes): worktree antigo da mesma branch; duplicado do main já integrado; não exportar
- `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto/docs/PROPOSTA_SITE_FISCAL_RISCO.md` (escopo, 21467 bytes): documento misto Fiscal/Risco e alteração preexistente; fora do escopo do módulo
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/migration-06-04dez2026` (duplicado, 143797 bytes): duplicado das evidências já incluídas em docs/fiscal/evidencias
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/migration-06-aplicacao-04dez2026` (duplicado, 19521 bytes): duplicado das evidências já incluídas em docs/fiscal/evidencias
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/migration-06-rev2-04dez2026` (duplicado, 147650 bytes): duplicado das evidências já incluídas em docs/fiscal/evidencias
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/rpc-create-note-04dez2026` (duplicado, 32595 bytes): duplicado das evidências já incluídas em docs/fiscal/evidencias
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/rpc-create-note-aplicacao-04dez2026` (duplicado, 25187 bytes): duplicado das evidências já incluídas em docs/fiscal/evidencias
- `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/evidencias/login-fiscal-04dez2026/02-estatico.txt` (duplicado, 41908 bytes): dump estático bruto redundante; resumo em 04-estatico.md/05-seguranca.txt

## Dependências

Ver `DEPENDENCIAS.md`.


## Integração no repositório fiscal-trader — 04/12/2026

- Repositório de destino: `alexandre-coutinho/fiscal-trader` (público, branch `main`).
- Proveniência: ZIP original `fiscal-trader-export-04dez2026.zip`, SHA-256 `274899c945a20d4a03fc31a8ff38672c167996a62972a277d58b25dbd42f1bf6`.
- O conteúdo do pacote foi integrado na raiz do novo repositório, sem incluir o diretório externo `fiscal-trader-export/`.
- Correção de empacotamento: caminhos locais passaram para `fiscal.paths`; as referências fiscais a `shared.paths` foram removidas, sem importar o motor de sinais.
- Identidade Python atualizada no `pyproject.toml` para `fiscal-trader`.
- Testes e documentação do schema atualizados para incluir `fiscal.notes` (21 tabelas de negócio). O teste de tipos monetários passou a ignorar comentários SQL, evitando falso positivo com a expressão “Supabase real”.
- A migration 07 foi mantida byte a byte (SHA-256 `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`) porque seu checksum está registrado no ledger; o README explica que a frase “candidato” é histórica e que o relatório de aplicação comprova a execução.
- Incluídos `.gitignore` de raiz e workflow manual do GitHub Pages que publica somente `site-fiscal/`. O workflow não é automático e ainda não foi executado.
- Revalidação local em Windows (05/12/2026): `111 passed, 3 skipped`. Os três ignorados são condicionais: dois testes de permissão POSIX `0644` e um de criação de link simbólico sem privilégio no Windows (WinError 1314). A suíte Linux não foi executada neste ambiente.
- Nenhuma migration, consulta autenticada, gravação, alteração de Auth ou operação de escrita foi executada no Supabase nesta etapa.
- O GitHub Pages permanece sem publicação. O login agora bloqueia a interface para visitantes não autenticados, mas o site continua público como arquivo estático; o gate é de UI e não substitui RLS/controle de acesso no Supabase. Concluir o controle de acesso antes de executar o workflow.

## Correções pré-publicação — 05/12/2026

- O fixture `tests/fixtures/creditos-2019.json` foi substituído por dados **sintéticos**, criados exclusivamente para os testes; valores, datas e operações não derivam de declaração ou relato real.
- A suíte ganhou compatibilidade com Windows: `os.getuid`/`os.fchmod` e bits POSIX `0600` só são exigidos onde o sistema os suporta; no Windows valem as ACLs NTFS. A criação de link simbólico só é ignorada em `WinError 1314`.
- O backup/restauração deixou de usar `pass_fds` (indisponível no Windows): a senha GPG vai pela entrada padrão com `--passphrase-fd 0`, sem argumento de senha.
- O teste de checksums de migrations passou a enumerar dinamicamente os arquivos existentes, sem fixar cinco ou sete.
- `src/robo_swing_trade_b3/paths.py` passou a reexportar `fiscal.paths`, removendo a duplicação de constantes.
- Documentação, `SHA256SUMS`, `INVENTARIO.csv`, `INVENTARIO.json` e este manifesto foram atualizados. O hash do ZIP original acima é histórico e não valida o conteúdo corrigido.
- A migration 07 permanece byte a byte, com SHA-256 `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`.
- O login passou a ser obrigatório na interface: `#appContent`, `#regraInfo` e o rodapé nascem ocultos e só são liberados após `auth.getUser()`; não há modo local. O harness cobre 14 cenários no Chrome, incluindo sessão expirada, falha de rede, SDK/configuração ausentes, logout e recarga. O watchdog de carregamento mantém o login bloqueado e oferece recarga se `auth.js` não inicializar.
