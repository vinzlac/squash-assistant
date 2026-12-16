# ADR-041 – Joueur principal avec token TeamR : choix au plan, inversion des rôles à la réservation

**Status:** accepted
**Date:** 2026-12-16
**Amende :** [ADR-031](ADR-031-reservation-toujours-forcee.md) (raisons d'erreur non interprétées), [ADR-024](ADR-024-joker-reservation-joueur-refuse.md) (une raison substituable de plus, l'inversion), [ADR-028](ADR-028-cascade-prete-noms-joker-a-la-reservation.md) (l'inversion passe en tête de la cascade pour `NO_TEAMR_TOKEN_FOR_USER`), [ADR-039](ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md) (point 6 : pas de recalcul pour cette raison)

## Contexte

Depuis le 2026-12-10, TeamR refuse une réservation dont le Bearer n'est pas celui du joueur
principal de la ligne (`participant.userId`). resa-squash (ADR-019, commit `f95adc6`) réserve donc
avec le **token stocké** du joueur principal (`user_teamr_tokens`). Si ce joueur n'a pas de token
actif, resa-squash refuse avec `NO_TEAMR_TOKEN_FOR_USER` (409), avant tout appel TeamR ; le même
refus arrive aussi après un appel TeamR quand TeamR rejette le token stocké (le token est alors
marqué expiré). Les 5xx et 429 de TeamR deviennent `TEAMR_UNAVAILABLE` (502).

Le job `6a378898` du 2026-12-15 (règle `squashacademie-mardi` v2) a eu 4 refus de ce type pour 3
joueurs (Stefy, Seb, Amadigi, ce dernier sur deux lignes). Ils étaient affichés « erreur technique,
contactez l'organisateur », et la cascade d'ADR-028 ne les interprétait pas (ADR-031 : ces raisons
« remontent comme refus "autre" »).

## Décision

1. **Source des tokens.** Nouvel outil MCP resa-squash `list_bookable_holders` (sans paramètre,
   rôle POWER_USER/ADMIN, sinon `PLAYERS_NOT_ALLOWED`) : il renvoie `{ userIds }`, les joueurs qui
   ont un token TeamR actif. Jamais un token : seulement des identifiants.
2. **Liste inconnue = `null`.** `fetchBookableHolderIds` (`computeJobPlan.ts`) renvoie `null` sur
   toute exception (outil absent, JSON-RPC), résultat `isError`, forme invalide (un `userIds` qui
   n'est pas un tableau de chaînes) ou liste sans le titulaire de la clé API (qui a toujours un
   token : liste invraisemblable), avec un log `warn` (taille ou raison, jamais la liste). `null` :
   plan sans contrainte, comportement d'avant. Un ensemble vide voudrait dire « personne n'a de
   token » : la valeur par défaut partout (dont le simulateur) est `null`.
3. **Contrainte souple au plan.** En mode contraint, une paire n'est retenue que si au moins un des
   deux noms, **hors joker**, a un token (le joker est toujours partenaire, ADR-024, même s'il a un
   token). `slotPlanner` essaie à nombre de courts égal, dans cet ordre : contraint sans joker,
   contraint avec joker, sans contrainte sans joker, sans contrainte avec joker : jamais un court
   perdu à cause de la contrainte. Le repli est **collant** (`holderTokenEnforced`) : il est pris
   quand une solution est acceptée en mode sans contrainte, et les créneaux suivants ne retentent
   plus la recherche contrainte (les noms de toutes les lignes étant recalculés à chaque créneau,
   elle resterait infaisable). En repli (D9, ajouté après la relecture de branche), le plan ne
   jette pas les tokens : il cherche la répartition qui laisse le moins de courts sans porteur de
   token (porteurs séparés quand un autre court en manque), par dichotomie sur un budget
   `maxUncoveredLines` de lignes sans porteur, puis sans budget en dernier recours ; ce minimum
   est collant lui aussi. À pool constant, le minimum ne peut que croître quand des lignes
   s'ajoutent ; après le passage au joker ou une sonde plafonnée, le vrai minimum peut être plus
   bas : le plancher collant fait alors seulement renoncer à une meilleure couverture, sans jamais
   perdre un court ni faire moins bien qu'avant.
4. **Orientation avant les réservataires prioritaires.** Une fois la recherche faite, dans tous les
   modes, une ligne dont le joueur principal n'a pas de token et dont le partenaire en a un est
   inversée. Cette orientation l'emporte sur `priorityBookers` : un réservataire prioritaire sans
   token devient partenaire. Elle ne change ni les crédits (les deux noms comptent) ni les joueurs
   présents : elle est gratuite.
5. **Avertissement à la marque, hors lot à risque.** Sur le plan final, chaque joueur principal
   sans token (liste connue) produit un seul avertissement avec ses heures :
   `⚠️ Token TeamR : <id> n'a pas de token TeamR (lignes de <heures>) : il doit se connecter une fois sur resa-squash avant la réservation.`
   (`HOLDER_TOKEN_WARNING_MARK = "⚠️ Token TeamR : "`, exportée par `slotPlanner.ts`). `bookSlots` le
   retrouve par cette marque, l'id devient un pseudo (`humanize`, `displayWarning` dans l'UI) et
   l'avertissement est ajouté au message Telegram du plan. Ces lignes ne sont pas réservées en
   premier (ADR-039) : la cascade ci-dessous suffit.
6. **Rattrapage à la réservation : l'inversion en tête de cascade.** `NO_TEAMR_TOKEN_FOR_USER` est
   une raison substituable. Le refus ne désigne personne : le fautif est le joueur principal
   (posé dans `trySubstitution`), qui n'est **pas** compté dans `credits.exhausted` (il peut jouer
   en partenaire). Candidats, dans l'ordre : l'**inversion** de la paire (`kind: "swap"`, le
   partenaire devient joueur principal), sauf si le partenaire est le joker utilisable ou si la
   raison n'est pas `NO_TEAMR_TOKEN_FOR_USER` (un `PLAYER_NOT_REGISTERED` du joueur principal ne
   produit pas de swap) ; puis la cascade d'ADR-028 (prête-noms en joueur principal, puis partenaire
   promu avec le joker en partenaire). Un swap qui échoue pour une autre raison (quota du partenaire
   promu) est avalé comme les autres essais : la cascade continue, la ligne garde le refus d'origine
   et le partenaire n'est pas marqué à sec. Aucun filtre par la liste à la réservation (elle a pu
   vieillir depuis le plan, et resa-squash refuse vite).
7. **Pas de recalcul ADR-039 point 6** pour cette raison. `SUBSTITUTABLE_REASONS` gagne
   `NO_TEAMR_TOKEN_FOR_USER` ; un prédicat `isReplanReason` garde les deux raisons d'avant pour le
   recalcul (`refusedNames`, `riskyFirstReservation.ts`) et pour `missingSubstituteCount`
   (`announceNotes.ts`) : `refusedNames` n'exclurait que les prête-noms ou le joker de la ligne,
   jamais le joueur sans token, et ferait perdre des courts.
8. **Libellés.** `describeRefusal` (synchrone, sans annuaire) cite l'id ; le pseudo est résolu une
   seule fois dans `announce`, après `reserveRiskyFirst` (`resolveNoTokenFailures`,
   `noTokenFailures.ts`), et réécrit le `message` des échecs concernés. Le message TeamR
   (`details.teamr.message`) reste prioritaire.
   - `NO_TEAMR_TOKEN_FOR_USER` : « `<pseudo>` doit se connecter une fois sur resa-squash » ;
   - `TEAMR_UNAVAILABLE` : « TeamR indisponible au moment de la réservation » ;
   - `PLAYERS_NOT_ALLOWED` : « réservation refusée : la clé API de squash-assistant n'a pas le rôle
     POWER_USER/ADMIN sur resa-squash ».
   Telegram affiche `raison — libellé`, puis le texte brut (`rawError`) sur la ligne suivante. Pour
   `NO_TEAMR_TOKEN_FOR_USER` seulement, une ligne est ajoutée après la note de manque dans
   l'annonce : « ⚠️ `<pseudo>` doit se connecter une fois sur resa-squash. » (« doivent » et
   pseudos séparés par `, ` pour plusieurs, dédoublonnés), ainsi que dans le message d'échec total
   (`buildTotalFailureMessage(targetDate, noTokenNames)`). Annuaire partiel ou en échec : jamais un
   id brut dans ces lignes (le message d'échec garde l'id).
9. **Substitutions affichées.** Un swap est tracé comme une substitution de `kind: "swap"` (types
   `BookingSubstitutionCandidate` et `JokerSubstitution`) et affiché « `<heure>` : rôles inversés :
   `<pseudo nouveau>` joueur principal (pas de token pour `<pseudo ancien>`) » ; le motif de
   `formatSubstitution` pour cette raison est « pas de token TeamR » ; l'en-tête Telegram
   « Joker utilisé pour le … » devient « Substitutions pour le … ».
10. **Texte brut resa-squash dans Telegram.** Il cite le joueur en « Prénom Nom » (resa-squash
    ADR-019), ce qui contredit la règle des pseudos (§7 des règles fonctionnelles). Accepté (gate
    du 2026-12-16) : Telegram est le canal de l'organisateur et `rawError` y est déjà un détail
    technique brut.
11. **Ordre de livraison.** resa-squash (outil MCP) d'abord, puis squash-assistant ; ce dernier
    reste correct sans l'outil (point 2).

## Approches considérées

- **Filtrer à la réservation avec la liste des tokens.** Écartée : la liste lue plus tôt peut être
  périmée, et resa-squash refuse sans token avant tout appel TeamR (409 rapide) ; la cascade du
  point 6 rattrape le même cas sans lecture supplémentaire.
- **Recalculer le plan (ADR-039 point 6) sur ce refus.** Écartée : le recalcul exclut des noms de
  prête-nom ou de joker, jamais le joueur sans token, qui reste un partenaire possible ; il ferait
  perdre des courts pour rien.
- **Contrainte dure** (un joueur sans token n'est jamais sur une ligne, quitte à perdre le court).
  Écartée : la contrainte est souple (point 3), le repli garde le court et le rattrapage à la
  réservation fait le reste.

## Conséquences

- Un joueur sans token peut toujours jouer : en partenaire, la paire est inversée ; seul un
  joueur principal sans token est un problème, signalé avant la réservation (point 5) puis
  rattrapé (point 6).
- La liste lue au plan peut être périmée au moment de la réservation (un token expire, un joueur se
  connecte) : le rattrapage couvre l'écart. Le simulateur (ADR-019) planifie sans contrainte, faute
  d'accès MCP.
- **Plafond de pas en mode contraint** : une recherche contrainte peut atteindre
  `MAX_SEARCH_STEPS` (200 000 pas, `slotNames.ts`) alors qu'une solution contrainte existe ; elle
  renvoie `null`, le planificateur prend le mode sans contrainte et le repli devient collant pour le
  reste du plan, donc la contrainte est perdue sur des créneaux où elle était faisable. Accepté :
  cas rare, l'orientation s'applique toujours, et le rattrapage à la réservation couvre le reste.
  Coût au pire ≈ 0,2 s par recherche contrainte, ≈ 1 s par créneau tant que le repli n'est pas pris
  (un test de durée sur un cas défavorable borne la recherche à moins de 5 s, mesure ≈ 0,3 s).
- **Coût du repli économe (D9)** : un mode de repli fait, pour chaque nombre de courts essayé,
  au plus ⌈log₂(lignes)⌉ + 1 recherches au lieu d'une (dichotomie sur le budget, bornée par le minimum acquis et la capacité des
  porteurs), chacune plafonnée comme ci-dessus ; une liste `null` garde un seul appel.
- **Motif des notes de ligne** : quand les noms finaux viennent d'une recherche à budget fini de
  lignes sans porteur (`SlotPlan.holderTokenBudgeted` : plan contraint jusqu'au bout, ou repli
  économe D9), qu'un prête-nom ou un autre votant qui a un token est nommé alors qu'aucun joueur du
  court n'en a, **et** qu'au moins un joueur du court garde un crédit du jour inutilisé sur le plan
  final, la note dit « aucun joueur du court n'a de token TeamR » et non « plafond … atteint » : ce
  nom a été choisi pour son token. Sinon (joueurs du court à leur plafond, repli à `Infinity`, liste
  inconnue) le motif « plafond » reste exact. Jamais pour le joker (il ne compte pas comme porteur).
  Le crédit libre se lit comme au planificateur : un joueur exclu d'office au recalcul
  (`excludedBookerIds`) n'en a aucun. Écart mineur accepté : dans un plan contraint de bout en bout
  où tous les joueurs du court finissent à leur plafond, la note dit « plafond » même si le
  prête-nom a aussi été choisi pour son token (le critère porte sur le plan final, où le plafond
  est bien atteint).
- **Synthèse après réservation** : les avertissements du point 5 n'y figurent pas (ils diraient
  « avant la réservation », périmé) ; ils restent dans le Telegram du plan et l'UI.
- **Groupe de test** : la ligne « ⚠️ … doit se connecter une fois sur resa-squash. » y est ajoutée
  comme dans le groupe des joueurs : l'annonce redirigée reflète ce que verraient les joueurs.
- **Swap et joker à sec** : la garde du swap compare au joker utilisable ; un joker à sec ne passe
  pas par le swap aujourd'hui (la cascade tourne, mais avec la raison de quota connue, donc sans
  swap), donc le cas « A + joker à sec refusé sans token » est inatteignable. Si ce chemin change,
  passer le joker de la règle à la garde.
- À vérifier après déploiement de resa-squash : que les joueurs du 2026-12-15 (Stefy, Seb, Amadigi)
  n'ont bien pas de token actif, avec `list_bookable_holders` (hypothèse H3 de la spec).
- Aucun token ne transite vers squash-assistant, aucune migration, aucun nouveau réglage.
