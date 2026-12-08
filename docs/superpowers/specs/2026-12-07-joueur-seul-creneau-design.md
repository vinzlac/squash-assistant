# Design — Un joueur seul à son heure garde son créneau

**Date :** 2026-12-07
**Statut :** validé par Vinz le 2026-12-08 (option B : le temps seul ne compte pas)
**Taille :** petit changement du moteur de plan (ADR-039), pas de migration, pas de nouveau réglage.

## Intention

Dans un sondage à plusieurs heures, une personne peut être la seule à voter une heure. Le
sondage est visible de tous : si elle reste sur cette heure, c'est qu'elle la veut (par exemple
pour arriver avant les autres et s'entraîner). Le système doit donc lui réserver un court à
**son** heure, au lieu de la déplacer.

## Aujourd'hui

- Un joueur seul sur une heure qui n'est pas la dernière est déplacé vers l'heure suivante avant
  tout calcul (`cascadeSoloVotersForward`, règle du 2026-08-12).
- Le moteur n'ouvre un court que s'il y a au moins 2 joueurs réels présents au créneau
  (`slotPlanner.ts`, ADR-039 point 4).
- Ordre des noms TeamR d'une ligne : joueurs du court, autres joueurs présents, prête-noms, joker.
  Un joueur ne porte jamais un nom avant son heure votée.

## Règle demandée

« Seul » veut dire : **seul joueur réel présent au club à ce créneau** (personne n'est arrivé
avant lui ni en même temps).

1. **Il garde son heure.** Le déplacement vers l'heure suivante est supprimé.
2. **Un court lui est réservé** à chaque créneau où il est seul, sur le premier court libre dans
   l'ordre `courtPriority`.
3. **Second nom de la ligne**, dans cet ordre :
   1. un volontaire « prête mon nom » du sondage de la semaine ;
   2. un prête-nom fixe de la règle (`substituteBookers`) ;
   3. un joueur qui a voté une autre heure, même s'il n'est pas encore arrivé.
   **Jamais le joker** sur une ligne de joueur seul.
4. **Aucun nom disponible** (ni prête-nom, ni autre votant avec un crédit) : pas de court pour ce
   créneau, avec une remarque explicite au plan (« joueur seul à 18H45 : aucun nom disponible
   pour porter la réservation »).
5. **Dès qu'un autre joueur est arrivé**, les règles d'ADR-039 s'appliquent sans changement
   (2 joueurs par court, joueurs réels d'abord pour les noms, joker en dernier recours).

## Décision : le temps seul ne compte pas dans le temps de jeu

Vinz a retenu l'**option B** :

- **A. Il compte.** Le joueur seul atteint son minimum plus tôt. Avec des heures voisines
  (18H45 puis 19H30), il joue 1 créneau seul puis 1 seul créneau avec les autres ; le groupe se
  retrouve à 3 pour la suite, en rotation, et finit 45 min plus tard qu'aujourd'hui.
- **B. Il ne compte pas (retenu).** Le temps seul est un bonus d'entraînement. Le joueur joue
  ensuite son minimum complet avec les autres, et le groupe a exactement le plan qu'il aurait eu
  si ce joueur avait voté leur heure (le résultat d'aujourd'hui, plus le créneau d'avance).
  Le temps seul est plafonné au minimum du joueur (2 créneaux par défaut), utile quand les heures
  du sondage sont éloignées ou quand personne d'autre ne vient.

## Exemple (mardi, heures 18H45 et 19H30, courts libres, option B)

Tin vote 18H45 ; Vinz, Mouss et Ter votent 19H30.

- **Seb volontaire** : court 4 à 18H45 au nom de Tin + Seb ; puis 2 courts à 19H30 et à 20H15
  pour les 4 joueurs. 5 lignes, 10 noms : les 2 crédits de chacun des 4 joueurs, et les 2 de Seb.
- **Aucun prête-nom** : court 4 à 18H45 au nom de Tin + un des trois autres (ex. Vinz), ce qui
  lui prend 1 de ses 2 réservations du jour. Il manque alors 2 noms pour les 4 lignes suivantes :
  le joker les porte s'il y en a un sur la règle ; sinon le dernier créneau perd un court (4
  joueurs pour un court à 20H15).
- **Tin seul votant de toute la journée** : 2 créneaux (18H45 et 19H30) au nom de Tin + un
  prête-nom ; sans prête-nom, aucun court.

## Conséquence à connaître

Prendre le nom d'un joueur d'une autre heure (rang 3) lui coûte un de ses crédits du jour. Sans
prête-nom ni joker, le court d'entraînement du joueur seul peut donc coûter un court au groupe en
fin de soirée. C'est le prix de la règle demandée ; un volontaire ou un prête-nom fixe l'évite.

## Hors périmètre

- Le seul votant d'une heure **tardive**, quand d'autres joueurs sont déjà au club (cas Tin
  d'ADR-039) : inchangé, il joue avec eux et les noms suivent ADR-039.
- Le roster vivant (ADR-038) : un vote tardif sur l'heure du joueur seul suit les règles
  actuelles (place libre ou attente), sans traitement particulier.
- La marge joueurs imprévus : un joueur de marge ajouté à l'heure compte comme un joueur réel
  (règle existante), le joueur n'est alors plus « seul ».
- Aucun nouveau réglage sur la règle : le comportement vaut pour tous les groupes.

## Approches

- **Étendre le moteur créneau par créneau (retenue).** Autoriser un court quand un seul joueur
  est présent, avec un ordre de noms propre à cette ligne. Un seul endroit compte les crédits,
  donc le manque retombe toujours sur les derniers créneaux, comme aujourd'hui.
- **Traiter les heures solo avant le moteur.** Écartée : deux comptabilités de crédits et de
  courts à garder cohérentes, et le recalcul après refus TeamR devrait être dupliqué.
- **Ajouter le prête-nom comme joueur fictif de l'heure** (comme la marge). Écartée : le
  prête-nom compterait dans l'effectif des créneaux suivants (un court de trop), et ni le rang 3
  ni l'interdiction du joker ne s'expriment ainsi.

## Ce que le changement touche

- `apps/worker/src/planning/planJob.ts` : retrait de `cascadeSoloVotersForward` et de ses tests.
- `apps/worker/src/planning/slotPlanner.ts` : un court quand exactement un joueur est présent ;
  temps seul compté à part, plafonné au minimum du joueur ; alerte « minimum non atteint »
  calculée en tenant compte du temps seul quand personne d'autre n'est venu.
- `apps/worker/src/planning/slotNames.ts` : ordre des noms d'une ligne solo (joueur, volontaires,
  prête-noms fixes, autres votants), sans joker.
- `apps/worker/src/planning/slotPlanGroups.ts` : libellés des remarques (ligne solo portée par un
  prête-nom ou un autre joueur ; heure solo sans nom disponible) et marquage des lignes solo dans
  le plan, pour l'étape de réservation.
- Réservation réelle (`graph/nodes/announce.ts`, `planning/jokerSubstitution.ts`,
  `graph/riskyFirstReservation.ts`) : sur une ligne solo refusée par TeamR, la cascade tente les
  prête-noms restants mais jamais le joker ; les lignes solo sont réservées avec les lignes « à
  risque », pour qu'un refus déclenche le recalcul du plan sans le nom refusé (ADR-039 point 6).
- Docs dans le même commit : `docs/spec/regles-fonctionnelles.md` (règle du 2026-08-12 retirée,
  nouvelle règle, historique), nouvel ADR-040 qui amende ADR-039 (points 1 et 4).

## Laissé au réalisateur

- La forme du marquage des lignes solo dans le plan (champ sur la ligne ou liste dans `meta`).
- Le choix du joueur de rang 3 quand plusieurs sont possibles (ordre existant : réservataires
  prioritaires, puis le plus de crédits restants).
- Le texte exact des remarques Telegram et UI.

## Tests attendus

- Les trois cas de l'exemple ci-dessus, plus : joker configuré mais jamais sur la ligne solo ;
  prête-nom non réinscrit ignoré ; heures éloignées (2 créneaux seul au plus) ; refus TeamR du
  prête-nom d'une ligne solo à la réservation réelle (passage au suivant, pas de joker).
- Non-régression des scénarios d'ADR-039 (Tin à 19H30 avec le trio à 18H45).
- Les tests de la cascade du 2026-08-12 sont supprimés avec elle ; chaque scénario existant qui
  change de résultat est revu un par un.
