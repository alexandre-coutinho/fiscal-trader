# Dependências externas

## Python

- Python >= 3.12 (`pyproject.toml`).
- `pytest >= 8` (dev).
- `pglast >= 8` (dev/ops; parser SQL).
- `psycopg[binary] >= 3.2` (ops/testes PostgreSQL).

Instalação recomendada: `pip install -e '.[dev,ops]'`.

## Página

- Supabase JavaScript SDK 2.120.0 (UMD oficial, MIT), vendorizado em `site-fiscal/vendor/supabase-js-2.120.0.js`.
- Navegador com `crypto.randomUUID` e `fetch`; página estática, sem bundler/npm.
- O GitHub Actions publica apenas `site-fiscal/` no GitHub Pages.

## Serviços

- Supabase PostgreSQL 17.12, Auth Email e Storage privado `fiscal-documents`.
- A URL do projeto e a chave `publishable` ficam em `site-fiscal/config.js`; a chave é pública por definição.

## Independência

O pacote `fiscal` resolve seus caminhos locais por `fiscal.paths`. Os shims antigos `robo_swing_trade_b3` e `daytrade_swingtrade` existem apenas para compatibilidade; não importam o motor de sinais. Não há dependência de `shared.paths` nem de código do robô.
