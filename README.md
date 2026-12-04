# Fiscal Trader

Módulo Fiscal independente para registro, organização e apuração de operações de renda variável.

Este repositório é público e o projeto destina-se ao uso operacional exclusivo do proprietário. O código-fonte e os arquivos estáticos hospedados no GitHub Pages são públicos; dados fiscais e documentos pessoais não devem ser versionados.

## Estado da importação

A exportação original de 04/12/2026 foi auditada e recebeu uma rodada de correções de empacotamento e testes. O pacote de integração resultante está sendo preparado para inclusão neste repositório. Até a conclusão dessa importação, este README não representa a presença de todo o módulo.

## Arquitetura pretendida

- **Interface web:** HTML, CSS e JavaScript estáticos em `site-fiscal/`.
- **Núcleo:** Python em `src/fiscal/`.
- **Banco e autenticação:** Supabase Auth, PostgreSQL, RLS, RPC e Storage.
- **Hospedagem:** GitHub Pages para a interface estática, após implementação de barreira de acesso compatível com uso exclusivo.

## Segurança e estado da aplicação

A interface originalmente exportada usa Supabase apenas para autenticação. Notas, operações e cálculos permanecem em `localStorage`; não há sincronização com as tabelas nem chamada à RPC `fiscal.create_note`. O login atual apenas identifica a conta e não bloqueia a interface para visitantes não autenticados.

**Não publicar o GitHub Pages nem inserir dados reais até que a autenticação seja uma barreira efetiva de acesso à interface e que a integração com o Supabase seja validada.**

Nunca versionar senhas, tokens, `service_role`, chaves secretas, documentos fiscais, backups ou dados financeiros reais. A chave `publishable` pode estar no frontend somente com RLS, grants e políticas adequadas.

## Desenvolvimento

Requisitos esperados: Python 3.12 ou superior. Após a importação do pacote, consulte `pyproject.toml`, `DEPENDENCIAS.md` e os testes em `tests/` para instruções completas.
