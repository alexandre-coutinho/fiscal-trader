# PDF.js vendorizado

- Pacote: `pdfjs-dist`
- Versão: `6.5.438`
- Origem: pacote oficial do npm (`pdfjs-dist@6.5.438`), build `legacy`.
- Licença: Apache-2.0 (ver `LICENSE`).

Arquivos copiados do pacote:

| Arquivo no repositório | Origem |
|---|---|
| `legacy/build/pdf.min.js` | `legacy/build/pdf.min.mjs` (renomeado para `.js`) |
| `legacy/build/pdf.worker.min.js` | `legacy/build/pdf.worker.min.mjs` (renomeado para `.js`) |
| `cmaps/` | `cmaps/` |
| `standard_fonts/` | `standard_fonts/` |

Os dois arquivos de build são módulos ES, mas usam a extensão `.js` para
garantir entrega com MIME de JavaScript pelo GitHub Pages. Eles são carregados
por `import()` e por `new Worker(..., { type: "module" })` somente a partir do
próprio site.

O worker, os CMaps e as fontes padrão são servidos pelo mesmo domínio do site;
o PDF e o texto extraído não são enviados a nenhum serviço externo nem ao
Supabase. O processamento ocorre no navegador.

SHA-256:

```text
522ad2c83bc8a0010e7f0cc60d0892b77c8d2bf2c9702dc12288311d94270f42  legacy/build/pdf.min.js
b4c8353ded0d88d2e2009574a29eb4e0c3ff7e942ecdf51ef5f71566a9667f31  legacy/build/pdf.worker.min.js
```

Os arquivos `wasm/` do pacote não são usados porque a importação apenas extrai
texto; não há renderização de imagens nem decodificação de JPX/JBIG2.
