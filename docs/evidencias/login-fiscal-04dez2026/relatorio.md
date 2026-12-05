# Login Fiscal - primeira versão Supabase Auth

> **Atualização de 05/12/2026:** este relatório registra a primeira versão, quando o login era opcional e havia modo local. A versão atual exige autenticação obrigatória e mantém a aplicação oculta até `auth.getUser()` confirmar a sessão. Ver `testes/README.md`.

- **Data:** 04/12/2026
- **Projeto:** `nvdijjpgbuzacnnjqxbo`
- **Natureza:** implementação local da tela/fluxo de login; **não publicada** e sem commit
- **Página:** `site-fiscal/` no workspace do Módulo Fiscal (fora do repositório Git do piloto)
- **Revisão independente:** Reviewer — Robô Trader Sinais, **APROVADA** em 04/12/2026 (§8)

## 1. Estado inicial e final do Git

**Piloto (`robo-swing-trade-sinais-piloto`):** branch `main`, HEAD `74c2fe7`. O `git status` inicial já tinha a alteração preexistente em `docs/PROPOSTA_SITE_FISCAL_RISCO.md` e os arquivos das etapas anteriores (Migration 06, RPC, evidências) não rastreados. Nada disso foi alterado; o status final é o mesmo. Nenhum `git add`, commit, push ou deploy.

**Página:** `site-fiscal/` está no workspace do agente, que não é um repositório Git. Hash inicial da página publicada/local: `019ecd256d1cfbd715e104a2cb6edd4f001fc3a488c6fa05124cfcafab6b4a67`. Hash final local: `3cf5aae49a3063cfdca09c4f08add633a9eea1b014867de0790febf6e68532c8`. A versão publicada continua a antiga; não houve `replace_site`.

## 2. Arquivos

| Arquivo | Estado | Conteúdo |
|---|---|---|
| `site-fiscal/index.html` | modificado | seção "0. Conta e conexão", badge de estado, aviso de privacidade e inclusão dos scripts |
| `site-fiscal/auth.js` | novo | fluxo de login/sessão/logout, modo local e mensagens |
| `site-fiscal/config.js` | novo | URL do projeto + chave **publishable** (arquivo público) |
| `site-fiscal/config.example.js` | novo | modelo sem chave real |
| `site-fiscal/vendor/supabase-js-2.120.0.js` | novo | SDK oficial UMD, versão fixada |
| `site-fiscal/vendor/LICENSE-supabase-js.txt` | novo | licença MIT |
| `site-fiscal/vendor/README.txt` | novo | origem, versão e hash |

Total: 7 arquivos, 283.511 bytes. O host aceita até 20 arquivos/2 MB.

## 3. Implementação

- **Login:** e-mail + senha via `supabase.auth.signInWithPassword`; sem cadastro e sem criação de conta.
- **Sessão:** `getSession` na carga e `onAuthStateChange` para refletir login/logout/refresh; a sessão é persistida pelo SDK oficial, não por armazenamento próprio.
- **Logout:** `signOut`; se a rede falhar, fallback `signOut({scope:"local"})` encerra a sessão do dispositivo sem tocar nos dados fiscais.
- **Modo local:** a página inteira continua disponível sem sessão; o login só identifica a conta. Badge e textos distinguem "Modo local" de "Conectado".
- **Sem configuração/SDK:** campos desabilitados, aviso claro e modo local preservado.
- **Estados:** carregamento desabilita o botão e impede envio duplo; erros de credencial, e-mail não confirmado, excesso de tentativas e rede têm mensagens próprias.
- **Segurança:** nenhuma senha/token gravado pelo código da página; nenhuma chave secreta; nenhum `service_role`; nenhuma nota/operação enviada.
- **Escopo:** sem sincronização, sem `create_note`, sem escrita em `trades`, sem catálogo, sem `tax_rules`, sem alteração de RLS.

## 4. Configuração para publicação

1. Publicar o **diretório** `site-fiscal/` (não apenas `index.html`), com `auth.js`, `config.js` e `vendor/`.
2. `config.js` já aponta para `https://nvdijjpgbuzacnnjqxbo.supabase.co` e usa a chave `sb_publishable_...`; a chave é pública por definição. Não colocar `service_role`, `sb_secret`, senha do banco ou token administrativo.
3. O login por senha não exige redirect adicional. Se forem usados links de confirmação/recuperação no futuro, configurar Site URL/Redirect URLs no Auth.
4. Manter `disable_signup=true` e o provedor Email habilitado (já verificados).
5. A versão publicada atual não contém login; a substituição do site fica pendente de autorização.

## 5. Testes

Detalhe em `03-testes.md`; verificação estática em `04-estatico.md`.

- Sem `config.js`: modo local, login desabilitado, formulário fiscal intacto.
- Config real: SDK oficial e `sb_publishable` carregados, sem sessão inicial e sem token.
- Com SDK simulado: login chama `signInWithPassword`, mostra "Conectado", limpa a senha e mantém o rascunho local.
- Credenciais inválidas, duplo submit, restauração de sessão, logout, falha ao verificar sessão e falha no logout: comportamentos esperados.
- Nenhum segredo real no bundle; nenhuma escrita financeira remota.
- **Não executei login real** com a senha do operador; o teste manual fica pendente.

## 6. Limitações

- O login real e a restauração de sessão real não foram exercitados; os fluxos usaram SDK simulado para não capturar credenciais.
- A página publicada ainda é a versão anterior; a publicação/replace não foi feita.
- A sessão do SDK fica no localStorage do navegador (comportamento oficial); o código da página não grava senha nem token.
- A sincronização continua fora de escopo.

## 7. Evidências

`00-auditoria-inicial.txt`, `01-pagina-auditoria.txt`, `01-hashes.txt`, `02-estatico.txt`, `03-testes.md`, `04-estatico.md`.

---

## 8. Parecer do Reviewer (04/12/2026)

**Resultado: APROVADA.** A página pode ser publicada/substituída pelo operador após a autorização. O Reviewer confirmou:

- apenas a chave `sb_publishable` no `config.js`, sem `service_role`, `sb_secret`, URL de banco, JWT ou senha;
- `auth.js` valida URL `https://` e prefixo `sb_publishable_`;
- sem cadastro no código; `disable_signup=true` no Auth;
- sem `fetch`, `.from(`, `.rpc(` ou `create_note`: nenhuma nota/operação transmitida;
- modo local preservado sem sessão; formulário fiscal intacto;
- sessão pelo SDK oficial (`getSession`, `onAuthStateChange`, `signOut`, `persistSession`), sem gravação própria de senha/token;
- fallback de logout `signOut({scope:"local"})` seguro, preservando os dados locais;
- duplo submit bloqueado; SDK 2.120.0 vendorizado, MIT, hash conferido.

Duas observações **não bloqueantes**:

1. A mensagem “Confirme o e-mail antes de entrar” revela que o e-mail existe mas não está confirmado (enumeração mínima). Com cadastro fechado e conta dedicada, o risco é baixo; pode ser unificada com a mensagem genérica numa próxima revisão.
2. A sessão do SDK fica no `localStorage` (refresh token), comportamento oficial; aceitável porque a página não tem XSS, usa SDK vendorizado e não carrega script externo.

O login real com a senha do operador **não foi executado**; o teste manual continua pendente. Nada foi publicado, alterado ou commitado nesta revisão.
