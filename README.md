# Chutão BAR FC — Simulador Multi-Competição e Bolão

Simulador interativo e bolão em HTML único com arquitetura desacoplada para suportar múltiplas competições (pontos corridos, mata-mata e formatos mistos) compartilhando um catálogo global de equipes e um ranking unificado.

## Estrutura
- `data/`: fonte única de verdade dos dados estáticos.
  - `data/teams.json`: catálogo global de clubes/seleções (`id`, `name`, `kind`, `country`, `logo`, `color`).
  - `data/competitions/index.json`: manifesto das competições registradas.
  - `data/competitions/brasileirao-serie-a-2027.json`: definição completa da competição (regras, critérios de desempate, zonas de classificação, fases e jogos).
- `assets/escudos/`: escudos locais dos clubes (`64×64` PNG transparentes).
- `src/`: código-fonte modularizado.
  - `src/domain/`: motores puros (`utils.js`, `league.js`, `knockout.js`, `simulation.js`, `scoring.js`, `storage.js`).
  - `src/components/`: renderizadores reutilizáveis de UI (`team-logo.js`, `standings-view.js`, `matches-view.js`, `draft-panel.js`, `ranking-view.js`).
  - `src/app.js`: orquestrador de interface, seletor de competição e carregamento de dados.
  - `src/template.html` e `src/styles.css`: estrutura HTML e tema claro/escuro.
- `index.html`: arquivo único gerado por `npm run build` (pronto para GitHub Pages e abertura offline via `file://`).
- `scripts/build.mjs`: empacota `src/` + `data/` em `index.html` (zero dependências, remove `import`/`export` ESM e valida sintaxe via `node:vm`).
- `scripts/sync-brasileirao.mjs`: busca jogos oficiais na API **Football-Data.org** ou **API-FOOTBALL** (com fallback automático, chaves canônicas `<rodada>-<mandante>-<visitante>`, preservação de `dateLabel`, validação de integridade e rebuild automático de `index.html`).
- `.github/workflows/update-brasileirao.yml`: rotina agendada que sincroniza `data/`, valida com `npm run check` e faz commit apenas quando há mudança.
- `check.mjs`: suíte de verificação dos módulos de domínio, componentes, dados, migração `v1 → v2` e sincronizador.
- `package.json`: scripts `npm run build`, `npm run check`, `npm run sync` e `npm run sync-fallback`.

## Compatibilidade e migração
- `localStorage`: dados antigos em `barfc_bolao_v1` (`picksBySeason`) migram automaticamente para `barfc_bolao_v2` (`picksByCompetition`).
- Links compartilhados `#bolao=` (v1 e v2), `#bolaoz=` (comprimido) e backups `.json` antigos continuam compatíveis.
- Ranking unificado permite alternar entre **Campeonato**, **Rodada atual** e **Geral (Todos)**.

## Como ativar a atualização automática (GitHub Actions)
1. Suba esta pasta para um repositório no GitHub e ative o **GitHub Pages** na branch principal (`index.html` abre direto pela raiz).
2. No repositório, acesse **Settings → Secrets and variables → Actions → New repository secret** e cadastre uma ou ambas as chaves:
   - `FOOTBALL_DATA_TOKEN` (chave gratuita de `football-data.org`), **ou**
   - `API_FOOTBALL_KEY` (chave de `api-football.com`).
3. Opcionalmente, crie a variável `BRASILEIRAO_SEASON` (ex.: `2027`) ou rode manualmente em **Actions → Atualizar dados do Brasileirão → Run workflow**.

## Teste local
Para testar a leitura de `data/` via HTTP local:
```bash
npx serve .
```
Para regenerar `index.html` e rodar as verificações:
```bash
npm run check
```
