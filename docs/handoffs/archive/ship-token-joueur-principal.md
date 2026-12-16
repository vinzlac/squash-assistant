# ship-feature — token du joueur principal (squash-assistant)

- Branche : feat/token-joueur-principal (worktree .claude/worktrees/token-joueur-principal)
- Base : main local 1bf8250 (13 commits non poussés ADR-040 ; origin/main a 3 commits que main n'a pas : a2a2587, 176bef8, 49987be). Push / réconciliation avec origin : uniquement avec l'accord de Vinz.
- Origine : resa-squash f95adc6 (ADR-019) — réservation avec le token du joueur principal.
- Baseline : 947 tests verts (53 + 33 + 812 + 49), typecheck propre (après `npm run db:build`).
- merge : ask (pas de ligne merge: dans CLAUDE.md). Déploiement GitOps K3s : jamais sans accord.

## Phases
- [x] 0. Préflight
- [x] 1. Spec docs/superpowers/specs/2026-12-16-token-joueur-principal-design.md
- [x] 2. Revue de la spec : 2 tours + 2 vérifications ciblées (convergé). Mineur restant pour le plan : valeur lisible de HOLDER_TOKEN_WARNING_MARK.
- [x] 3. GATE : validée par Vinz le 2026-12-16, défauts retenus, D7 (a).
- [x] 4. Plan docs/superpowers/plans/2026-12-16-token-joueur-principal.md : 2 tours + 1 vérification ciblée (convergé). Défauts : I3 (b) motif « pas de token », M1 filtre synthèse, I-2 (b) SlotPlan.holderTokenEnforced, DOUTE plafond accepté.
- [x] 5. Exécution : 8 tâches, chacune relue (opus) ; squash-assistant 48a9651..aad0884, resa-squash 49014a6 ; 1019 tests verts, typecheck OK (pas de lint) ; ruling test de durée 5 s (c09619b) — ledger .superpowers/sdd/2026-12-16-token-joueur-principal/progress.md ; Task 1 dans resa-squash worktree .claude/worktrees/mcp-bookable-holders (feat/mcp-bookable-holders, base f95adc6)
- [x] 6. Relecture de branche : tour 1 0/0/4 mineurs (corrigés 4b3cccd, a1e5487, resa-squash 61a76d1) + vérification ciblée 0/0. Tests 1020 verts, typecheck OK.
- [x] 7. Merge (accord de Vinz 2026-12-16) : resa-squash 57a70aa poussé, Vercel prod success ; squash-assistant ec14211 dans main local, NON poussé (main 34↑/3↓ vs origin). D9 ajouté avant merge (9ccc66d..f58e5d8).
- [x] 8. Clôture : branches et worktrees supprimés.

## Reste à faire (manuel, avec accord)
- squash-assistant : réconcilier main local avec origin (3 commits a2a2587, 176bef8, 49987be), pousser, déploiement GitOps K3s.
- Après déploiement : appeler list_bookable_holders avec la clé de squash-assistant (H3) ; contrôles prod DA8/H5 de resa-squash ; git pull du checkout resa-squash.
