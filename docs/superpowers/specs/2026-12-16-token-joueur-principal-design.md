# Joueur principal avec token TeamR — design

Statut : validée par Vinz le 2026-12-16 (défauts retenus ; nom complet accepté dans Telegram, D7 (a)). Repos touchés : squash-assistant (principal) et resa-squash (un outil MCP).

## But

Depuis le 2026-12-10, TeamR refuse une réservation dont le Bearer n'est pas celui du joueur principal (`participant.userId`). resa-squash (f95adc6, ADR-019) réserve désormais avec le **token stocké** du joueur principal (`user_teamr_tokens`). Si ce joueur n'a pas de token actif, resa-squash refuse avec `NO_TEAMR_TOKEN_FOR_USER` (409), avant tout appel à TeamR ; le même refus arrive aussi **après** un appel TeamR quand TeamR rejette le token stocké (401, resa-squash DA4 : le token est alors marqué expiré). Les 5xx et 429 de TeamR deviennent `TEAMR_UNAVAILABLE` (502).

Le 2026-12-15 (règle `squashacademie-mardi` v2, job `6a378898`), les 4 refus portaient un `userId` différent du titulaire de la clé API : Stefy `60fc6be2`, Seb `60c1ca49` et Amadigi `60e23b69` (deux fois). squash-assistant doit :

1. **choisir comme joueur principal** (`userId` du `reserve_slot`) un joueur qui a un token actif ;
2. **rattraper** à la réservation un refus `NO_TEAMR_TOKEN_FOR_USER` (inversion de la paire, sinon prête-nom) ;
3. **afficher un libellé clair** pour `NO_TEAMR_TOKEN_FOR_USER`, `TEAMR_UNAVAILABLE` et `PLAYERS_NOT_ALLOWED`, au lieu de « erreur technique, contactez l'organisateur » : dans Telegram (ligne d'échec `<raison> — <libellé>`, puis le texte brut resa-squash), le groupe de test (bloc « Non réservé ») et l'UI pour les trois ; dans le groupe des joueurs pour `NO_TEAMR_TOKEN_FOR_USER` seulement, la seule raison qu'un joueur peut corriger lui-même (D6).

## Hors périmètre

- La façon dont resa-squash choisit le token (ADR-019) : inchangée.
- Le simulateur de scénarios (ADR-019 de squash-assistant) : il continue à planifier sans contrainte de token (pas d'accès MCP en simulation).
- La relance automatique d'un `TEAMR_UNAVAILABLE` par squash-assistant : il n'y en a pas, l'organisateur relance comme aujourd'hui.
- Le push et la réconciliation de `main` avec `origin/main` (13 commits locaux d'avance, 3 de retard), et tout déploiement : seulement avec l'accord de Vinz.

## Décisions

- **D1 – Source des tokens (choix de Vinz)** : un nouvel outil MCP resa-squash `list_bookable_holders`, sans paramètre, réservé à un appelant à rôle étendu (POWER_USER/ADMIN), renvoie `{ userIds: string[] }` : les joueurs qui ont un token TeamR actif (même règle que `GET /api/licensees/bookable-holders`, `listUserIdsWithActiveTeamrToken`). Il ne renvoie jamais de token. Appelant sans rôle étendu → `mcpBookingError(new BookingError(PLAYERS_NOT_ALLOWED, …), <message de repli>)`.
- **D2 – Au plan, joueur principal avec token (choix de Vinz)** : quand la liste est connue, une paire n'est retenue que si **au moins un des deux** a un token et n'est pas le joker. Aucun des deux → la paire est écartée et la recherche essaie les suivantes (prête-nom ou autre votant qui a un token). Puis, **après la recherche**, chaque paire est **orientée** : le joueur principal est celui qui a un token ; si le premier n'en a pas et que le second en a un (et n'est pas le joker), la paire est inversée. L'orientation ne change ni les crédits (TeamR et le plafond maison comptent les deux noms, `regles-fonctionnelles.md:219`) ni les joueurs déjà placés à l'heure : elle est gratuite et s'applique aussi au repli D4. Le joker reste toujours partenaire (ADR-024). L'orientation passe **avant** l'ordre des réservataires prioritaires (`priorityBookers`) : un réservataire prioritaire sans token devient partenaire si l'autre a un token.
- **D3 – Liste indisponible ou invraisemblable** : si `list_bookable_holders` échoue, n'existe pas (resa-squash plus ancien : exception JSON-RPC ou résultat `isError`, les deux attrapés), renvoie une forme invalide, ou une liste qui ne contient pas le titulaire de la clé (`apiUserId`, qui a toujours un token actif : `verifyToken`, resa-squash `route.ts:1265-1269`), la liste est **inconnue** (`null`) : le plan se fait sans contrainte, comme aujourd'hui, avec un log d'avertissement. Le rattrapage à la réservation (D5) reste le filet. Même principe que `fetchUnregisteredPlayerIds` (best-effort).
- **D4 – Contrainte souple, ordre des essais (défaut proposé)** : à nombre de courts égal, `slotPlanner` essaie dans l'ordre : contrainte sans joker, contrainte avec joker, sans contrainte sans joker, sans contrainte avec joker. On ne perd donc jamais un court à cause de D2. Le passage au mode sans contrainte est **collant** (drapeau `holderTokenEnforced`, comme `usesJoker`, défaut proposé) : le drapeau passe à `false` quand une solution est **acceptée** en mode sans contrainte (pas quand tous les modes d'un k échouent) ; une fois en repli, les créneaux suivants ne retentent plus la recherche contrainte, qui resterait infaisable puisque les noms de toutes les lignes sont recalculés à chaque créneau. Après la boucle de `planSlots`, sur le **plan final**, chaque joueur principal sans token (liste connue) produit **un seul** avertissement, avec ses heures : `${HOLDER_TOKEN_WARNING_MARK}${userId} n'a pas de token TeamR (lignes de <heures>) : il doit se connecter une fois sur resa-squash avant la réservation.` Le planificateur n'a que des ids : la phrase commence par une constante exportée `HOLDER_TOKEN_WARNING_MARK` (défaut proposé), qui permet à `bookSlots` de la retrouver parmi `plan.warnings` ; l'id est résolu en pseudo par `humanize` dans `bookSlots` (`bookSlots.ts:66`) et par `displayWarning` dans l'UI (`Pipeline.tsx:256`). Il est affiché dans le message Telegram du plan (ajouté au bloc d'avertissements de `bookSlots.ts`, qui aujourd'hui n'affiche `plan.warnings` que pour une heure sans créneau) et dans l'UI. Ces lignes ne sont **pas** mises dans le lot à risque (ADR-039) : la cascade D5 suffit.
- **D5 – Rattrapage à la réservation (choix de Vinz)** : `NO_TEAMR_TOKEN_FOR_USER` devient une raison de substitution. Le refus n'a pas de `details.players` : le **fautif est le joueur principal**, posé explicitement dans `trySubstitution` (`announce.ts`) quand la raison est `NO_TEAMR_TOKEN_FOR_USER`. Ce joueur ne va **pas** dans `credits.exhausted` : il peut encore jouer en partenaire. La cascade essaie, dans l'ordre :
  1. **l'inversion** de la paire (partenaire en joueur principal, ancien joueur principal en partenaire), sauf si le partenaire est le joker. `bookingSubstitutionCandidates` reçoit un champ `reason` (défaut proposé) et n'ajoute le swap que si `reason === "NO_TEAMR_TOKEN_FOR_USER"` : un `PLAYER_NOT_REGISTERED` du joueur principal ne produit pas de swap (il resterait non inscrit en partenaire). Un swap qui échoue pour une autre raison (quota, par exemple) est avalé comme les autres essais de la cascade : la ligne garde le refus d'origine « doit se connecter », même si la connexion ne suffirait pas (cas rare, accepté, défaut proposé ; Telegram montre le texte brut) ;
  2. puis la cascade existante pour un titulaire refusé : prête-noms en joueur principal, puis partenaire promu avec le joker en partenaire.
  À la réservation, **aucun filtre** par la liste des tokens (défaut proposé) : resa-squash refuse sans token le plus souvent avant tout appel TeamR (409 rapide ; après un appel seulement si TeamR rejette le token stocké), et une liste lue plus tôt peut être périmée ; `reserveLines` ne lit pas la liste. Si tout échoue, la ligne est en échec avec le libellé D6.
  Une inversion réussie n'est pas un remplacement : les deux joueurs jouent, seuls les rôles TeamR changent. Elle est tracée comme une substitution de `kind: "swap"`, ajouté aux **deux** types : `BookingSubstitutionCandidate` (`replaced` = ancien joueur principal, `by` = nouveau) et `JokerSubstitution` (`replacedUserId` = ancien joueur principal, `jokerBookerId` = nouveau), affichée « rôles inversés : <pseudo> joueur principal (pas de token pour <pseudo>) » ; l'en-tête Telegram « Joker utilisé pour le … » devient « Substitutions pour le … », et le motif de `formatSubstitution` couvre `NO_TEAMR_TOKEN_FOR_USER` (« pas de token TeamR »).
  **Pas de recalcul** ADR-039 point 6 pour cette raison (défaut proposé) : `refusedNames` (`riskyFirstReservation.ts:48-57`) n'exclurait que les prête-noms ou le joker de la ligne, jamais le joueur sans token, et ferait perdre des courts. Un prédicat dédié `isReplanReason` garde les deux raisons actuelles. De même, `missingSubstituteCount` (`announceNotes.ts:49`) ne compte que `PLAYER_NOT_REGISTERED` et `PLAYER_BOOKING_LIMIT_REACHED`.
- **D6 – Libellés (choix de Vinz, formulation ajustée)** : les joueurs sont nommés par leur **pseudo** (`playerMessageName`, règle §7, `regles-fonctionnelles.md:350`) dans WhatsApp et Telegram, jamais « Prénom Nom » ; UI admin : le message de l'échec, qui porte déjà le pseudo (voir plus bas). Le message TeamR (`details.teamr.message`) reste prioritaire quand il existe. Sinon :
  - `NO_TEAMR_TOKEN_FOR_USER` → « <pseudo> doit se connecter une fois sur resa-squash » (pseudo du joueur principal refusé). `describeRefusal` étant synchrone et sans annuaire, il met l'id ; le pseudo est résolu **une seule fois** dans `announce`, juste après `reserveRiskyFirst` : annuaire chargé (`fetchMemberNames` + `completeNamesOutsideGroup` pour un prête-nom d'un autre groupe, best-effort, repli sur l'id), puis `message` des échecs `NO_TEAMR_TOKEN_FOR_USER` réécrit. Tous les affichages en aval (groupe de test, roster, UI, état persisté) reçoivent donc le pseudo ;
  - `TEAMR_UNAVAILABLE` → « TeamR indisponible au moment de la réservation » ;
  - `PLAYERS_NOT_ALLOWED` → « réservation refusée : la clé API de squash-assistant n'a pas le rôle POWER_USER/ADMIN sur resa-squash ».
  **Groupe des joueurs (défaut proposé)** : pour `NO_TEAMR_TOKEN_FOR_USER` seulement, une ligne à part est ajoutée après la note de manque (`buildAnnounceNotes` reçoit la liste dédoublonnée des pseudos sans token) : « ⚠️ <pseudo>, <pseudo> doivent se connecter une fois sur resa-squash. » (singulier « doit » pour un seul joueur) ; la forme actuelle de la note est inchangée sinon. Message d'échec total (le cas du 15/12 : 4 refus, 3 joueurs) : avant le `throw` (`announce.ts:826`), les pseudos sans token sont calculés à partir de `result.failures` (dédoublonnés, résolus comme ci-dessus) et passés à `buildTotalFailureMessage(targetDate, noTokenNames = [])`, qui ajoute la même ligne ; sans `result` (exception de `reserveRiskyFirst` lui-même) ou annuaire indisponible, le message générique actuel reste. Les autres raisons restent réservées au groupe de test et à Telegram.
- **D7 – Message resa-squash dans Telegram** : rien à changer côté client MCP. `rawError` contient déjà tout le contenu JSON, message compris (`client.ts:86`), et Telegram l'affiche déjà (`announce.ts:993`). Le message resa-squash cite le joueur en « Prénom Nom » (resa-squash ADR-019, D7) : cela contredit la règle §7 pour Telegram. **Tranché au gate (2026-12-16)** : accepté dans Telegram, canal de l'organisateur seulement (`rawError` est un détail technique déjà affiché brut aujourd'hui).
- **D8 – Ordre de livraison** : resa-squash (outil MCP) d'abord, puis squash-assistant. squash-assistant fonctionne aussi sans l'outil (D3).

## Conception

### resa-squash

- `app/api/mcp/route.ts` : enregistrer `list_bookable_holders` comme les autres outils de lecture (aucun test de scope, `route.ts:560-575`), `inputSchema` vide. Garde : `hasExtendedRights(await getUserRights(auth.userId))` (déjà importés, `route.ts:24,27`), sinon `mcpBookingError(new BookingError(PLAYERS_NOT_ALLOWED, …), <message de repli>)`. Erreur de lecture : `try/catch` → `mcpToolError('Liste des joueurs avec token indisponible.')` sans détail technique, avec `console.error`. Corps : `listUserIdsWithActiveTeamrToken()` (`app/lib/user-teamr-tokens.ts:132`), réponse `mcpToolPayload(<résumé>, { userIds })` (2 arguments, `app/lib/mcp-booking.ts:16`). Description de l'outil : à quoi il sert, qu'il ne renvoie que des identifiants.
- Tests (modèle `bookable-holders/route.test.ts`, 4 cas) : erreur de lecture → `mcpToolError` sans détail ; appelant étendu → ids ; appelant non étendu → refus `PLAYERS_NOT_ALLOWED` **sans appel** à `listUserIdsWithActiveTeamrToken` ; aucune valeur de token dans la réponse.
- Doc : ADR-019 (section « squash-assistant ») et CLAUDE.md (liste des outils MCP si elle existe).

### squash-assistant

- `apps/worker/src/mcp/resaSquash.ts` : `listBookableHolders(client): Promise<{ userIds: string[] }>`.
- `apps/worker/src/graph/computeJobPlan.ts` : `fetchBookableHolderIds(client, apiUserId): Promise<ReadonlySet<string> | null>` (D3 : `null` sur toute erreur, forme invalide ou liste sans `apiUserId`, log `warn`), passé à `planJobBookings` dans son objet d'options (pas un 9ᵉ paramètre positionnel), **valeur par défaut `null`** : un ensemble vide voudrait dire « personne n'a de token », et le simulateur doit garder son comportement. Le recalcul après refus (ADR-039 point 6) relit la liste via `computeJobPlan` ; un instantané différent de celui du plan initial est accepté.
- `planning/planJob.ts` → `slotPlanner.ts` → `NamePool.bookableHolderIds: ReadonlySet<string> | null` et un mode `enforceHolderToken: boolean`.
- `planning/slotPlanner.ts` : ordre des essais de D4 (4 modes à k égal), puis avertissements D4 calculés sur le plan final.
- `planning/slotNames.ts` (`assignNames`) : en mode contraint, une paire sans aucun porteur de token (hors joker) est écartée ; après la recherche, orientation D2 de chaque paire, dans tous les modes. Lignes solo (ADR-040) : même règle ; l'ordre ADR-040 (joueur, prête-noms, autres votants) permet aussi à un **autre votant** qui a un token d'être joueur principal. Coût : une recherche contrainte qui échoue est exhaustive (jusqu'à `MAX_SEARCH_STEPS` = 200 000 pas, `slotNames.ts:45`) avant la recherche sans contrainte ; un test de durée sur un cas défavorable le borne.
- `planning/jokerSubstitution.ts` : `SUBSTITUTABLE_REASONS` + `NO_TEAMR_TOKEN_FOR_USER` ; nouveau prédicat `isReplanReason` (les deux raisons actuelles) ; candidat `swap` en tête quand le fautif est le joueur principal et que la raison est `NO_TEAMR_TOKEN_FOR_USER` ; `formatSubstitution` gère `kind: "swap"` et le motif « pas de token TeamR ».
- `graph/riskyFirstReservation.ts` : `refusedNames` utilise `isReplanReason` (D5).
- `graph/announceNotes.ts` : `missingSubstituteCount` sur les deux raisons actuelles ; phrase « <pseudo> doit se connecter… » pour `NO_TEAMR_TOKEN_FOR_USER` (D6).
- `graph/nodes/announce.ts` : `REFUSAL_LABELS` + les 3 raisons (D6) ; fautif posé dans `trySubstitution` et `reason` passé à `bookingSubstitutionCandidates` (D5) ; résolution unique des pseudos après `reserveRiskyFirst` (D6) ; en-tête « Substitutions pour le … » ; message d'échec total (D6) ; ligne Telegram des échecs `${reason} — ${message}` suivie de `rawError` (`announce.ts:993`, le test `announce.test.ts:1311` doit rester vert).
- Appelants de `isSubstitutableReason` (3) : `announce.ts:486` (cascade, garde la nouvelle raison), `riskyFirstReservation.ts:51` (passe à `isReplanReason`), `announceNotes.ts:49` (passe à `isReplanReason`, commenté : « raisons de manque de prête-noms »).
- `graph/nodes/bookSlots.ts` : avertissements D4 ajoutés au bloc d'avertissements du message Telegram du plan.
- Types : `ReservationFailure.reason` est déjà un `string | null` (`state.ts:22`, `apps/ui/src/lib/worker.ts:68`), rien à changer ; `kind: "swap"` ajouté au type des substitutions (worker). L'UI ne liste pas les substitutions et affiche `f.message` des échecs (`Pipeline.tsx:602`), qui porte déjà le pseudo grâce à la résolution unique : rien à changer côté UI.
- Docs : ADR-041 « joueur principal avec token TeamR », qui **amende** ADR-031 (l.47-50 : `NO_TEAMR_TOKEN_FOR_USER` n'était pas interprété par la cascade), ADR-024 (raison substituable de plus, swap) et ADR-039 point 6 (pas de recalcul pour cette raison) ; `docs/spec/regles-fonctionnelles.md` : règle du joueur principal, « Déclencheurs » (l.215) et l.219, journal des décisions.

### Sécurité

Aucun token ne transite vers squash-assistant : seulement des identifiants. L'outil exige un rôle étendu, comme l'usage du token stocké d'un autre joueur côté resa-squash.

## Hypothèses

- H1 : la clé API de squash-assistant appartient à un POWER_USER/ADMIN (ADR-031:44) ; sinon resa-squash refuse déjà toute réservation pour un autre joueur (`PLAYERS_NOT_ALLOWED`).
- H2 : l'état « token actif » lu au plan peut changer avant la réservation ; D5 couvre l'écart.
- H3 : les joueurs concernés le 15/12 (Stefy, Seb, Amadigi) n'ont pas de token actif, ou leur token était bien là mais le Bearer n'était pas le leur (cas corrigé par resa-squash f95adc6). À vérifier après déploiement avec `list_bookable_holders`.

## Tests

- resa-squash : outil MCP (4 cas ci-dessus).
- squash-assistant :
  - `resaSquash.test.ts` : `listBookableHolders` lit `userIds`.
  - `computeJobPlan.test.ts` (**nouveau fichier**, mock de `GraphDependencies`) : liste passée au plan ; erreur JSON-RPC, résultat `isError`, forme invalide, liste sans `apiUserId` → `null` et plan sans contrainte.
  - `slotNames.test.ts` : orientation quand seul le second a un token ; réservataire prioritaire sans token et partenaire avec token → inversés ; paire sans porteur écartée au profit d'un prête-nom ou d'un autre votant avec token ; joker jamais joueur principal ; liste `null` → comportement actuel inchangé ; orientation appliquée aussi en mode sans contrainte ; ligne solo ; test de durée (cas défavorable).
  - `slotPlanner` / `planJob.test.ts` : ordre des 4 modes (contrainte avec joker préférée à sans contrainte sans joker) ; repli collant (aucune recherche contrainte après un repli) ; un avertissement par joueur ; aucun court perdu à cause de D2 ; avertissement D4 sur le plan final ; lignes D4 hors lot à risque.
  - `jokerSubstitution.test.ts` : `NO_TEAMR_TOKEN_FOR_USER` substituable mais pas `isReplanReason` ; `swap` en tête ; partenaire joker → pas de swap ; `formatSubstitution` pour `swap`.
  - `riskyFirstReservation.test.ts` : un refus `NO_TEAMR_TOKEN_FOR_USER` ne déclenche pas de recalcul.
  - `announceNotes.test.ts` : `missingSubstituteCount` ignore `NO_TEAMR_TOKEN_FOR_USER` ; phrase « doit se connecter » dans la note.
  - `announce.test.ts` : cascade `swap` réussie (fautif = joueur principal, pas mis dans `credits.exhausted`) ; `PLAYER_NOT_REGISTERED` du joueur principal → pas de swap ; libellés D6 (message TeamR prioritaire, pseudo résolu, pas d'id brut dans la note, un joueur de 2 lignes cité une fois) ; en-tête « Substitutions » ; ligne Telegram `raison — libellé` ; échec total avec 3 joueurs sans token → 3 pseudos ; exception hors réservation → message inchangé ; test existant `announce.test.ts:1989` vert.
  - `bookSlots.test.ts` : `listBookableHolders` ajouté au mock de `mcp/resaSquash.js` (sinon D3 rattrape l'erreur et le test passe pour une mauvaise raison) ; avertissement D4 dans le message Telegram du plan (liste connue) ; aucun avertissement avec `null`.
  - Non-régression : `scenarios.regression.test.ts` inchangé (simulateur sans liste).

## Traçabilité

| Besoin | Couvert par | Testé par |
|---|---|---|
| Joueur principal avec token au plan | D1, D2, D4 | slotNames, planJob, computeJobPlan, outil MCP |
| Rattrapage à la réservation | D5 | jokerSubstitution, announce, riskyFirstReservation |
| Libellés WhatsApp/Telegram | D6, D7 | announce, announceNotes, bookSlots |
| Tolérance à un resa-squash ancien | D3 | computeJobPlan |
