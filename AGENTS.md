# Regras do Projeto — Chutão BAR FC

- **Sincronizar antes de editar:** Sempre rode `git pull --ff-only` antes de iniciar alterações de código, rodar `npm run build`/`npm run check` ou fazer commit/push, pois o workflow `.github/workflows/update-brasileirao.yml` faz commits automáticos em `data/` e `index.html`.
- **Segredos e arquivos locais:** Nunca exiba, versione ou commite `.env`, `firebase-admin-service-account.json`, `firestore.rules.local` ou `.backups/`.
- **Validação obrigatória:** Rode `npm run check` antes de concluir alterações de código ou dados.
