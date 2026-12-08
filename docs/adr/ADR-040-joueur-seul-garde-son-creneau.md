# ADR-040 – Un joueur seul à son heure garde son créneau

**Status:** accepted
**Date:** 2026-12-08
**Amende :** [ADR-039](ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md) (points 1 et 4)

## Contexte

Dans un sondage à plusieurs heures, une personne peut être la seule à voter une heure. Le
sondage est visible de tous : si elle reste sur cette heure, c'est qu'elle la veut (par exemple
pour arriver avant les autres et s'entraîner). Le système doit lui réserver un court à **son**
heure, pas la déplacer.

Deux règles s'y opposaient :

1. **La cascade du 2026-08-12** (`cascadeSoloVotersForward`, `planJob.ts`) déplaçait un joueur
   seul sur une heure qui n'est pas la dernière vers l'heure suivante, avant tout calcul. ADR-039
   l'avait gardée telle quelle (point 1 : « après la cascade joueur seul → heure suivante,
   inchangée »).
2. **La règle « 2 joueurs réels par court »** (ADR-039, point 4) : le moteur n'ouvre un court
   que si au moins 2 joueurs réels sont présents au créneau.

## Décision

« Seul » veut dire : **seul joueur réel présent au club à ce créneau** (personne n'est arrivé
avant lui ni en même temps).

1. **Il garde son heure.** `cascadeSoloVotersForward` est supprimée, avec ses tests.
2. **Un court lui est réservé** à chaque créneau où il est seul, sur le premier court libre dans
   l'ordre `courtPriority`.
3. **Second nom de la ligne**, dans cet ordre : un volontaire « prête mon nom » du sondage de la
   semaine ; un prête-nom fixe de la règle (`substituteBookers`) ; un joueur qui a voté une autre
   heure, même s'il n'est pas encore arrivé. **Jamais le joker** sur une ligne de joueur seul.
   Cet ordre est une préférence appliquée sur tout le plan : quand un créneau demande plus de noms
   distincts que les joueurs ne peuvent en fournir, le moteur peut mettre le nom d'un autre votant
   sur une ligne solo et garder le crédit du prête-nom pour une ligne suivante, pour que le groupe
   garde un court ; les crédits du prête-nom sont utilisés dans les deux cas.
   Un prête-nom non réinscrit est ignoré ; si le joueur seul ne peut pas porter de nom (non
   réinscrit), deux autres noms portent la ligne.
4. **Aucun nom disponible** (ou aucun court libre) : pas de court pour ce créneau. La remarque au
   plan est « Joueur seul à HH : aucun court réservé. » si le joueur ne joue pas ensuite avec le
   groupe ; s'il joue ensuite avec le groupe, l'heure affiche « fusionné(s) sur la session … ».
5. **Dès qu'un autre joueur est arrivé**, ADR-039 s'applique sans changement (2 joueurs par
   court, joueurs réels d'abord pour les noms, joker en dernier recours).

**Le temps seul ne compte pas dans le temps de jeu effectif (option B).** Le temps seul est
compté à part, plafonné au minimum du joueur (2 créneaux par défaut). Quand les noms suffisent
(un joker sur la règle, ou un prête-nom à qui il reste un crédit), le joueur joue ensuite son
minimum complet avec les autres : le groupe a exactement le plan qu'il aurait eu si ce joueur
avait voté leur heure, plus le créneau d'avance ; sinon, voir le coût en crédits dans les
Conséquences. L'alerte « minimum non atteint » tient compte
du temps seul quand personne d'autre n'est venu. L'option A (le temps seul compte) a été écartée :
avec des heures voisines (18H45 puis 19H30), le joueur atteint son minimum plus tôt, le groupe se
retrouve à 3 pour la suite, en rotation, et finit 45 min plus tard qu'avant.

**Réservation réelle.** Les lignes de joueur seul sont marquées (`solo: true`) dans le plan et
réservées avec les lignes à risque (ADR-039 point 6), avant les autres. Si TeamR refuse une ligne
de joueur seul, la cascade de remplacement (ADR-028) tente les prête-noms restants, jamais le
joker.

## Approches considérées

- **Étendre le moteur créneau par créneau (retenue).** Autoriser un court quand un seul joueur
  est présent, avec un ordre de noms propre à cette ligne. Un seul endroit compte les crédits :
  le manque retombe toujours sur les derniers créneaux, comme dans ADR-039.
- **Traiter les heures solo avant le moteur.** Écartée : deux comptabilités de crédits et de
  courts à garder cohérentes, et le recalcul après refus TeamR devrait être dupliqué.
- **Ajouter le prête-nom comme joueur fictif de l'heure** (comme la marge). Écartée : le
  prête-nom compterait dans l'effectif des créneaux suivants (un court de trop), et ni le rang 3
  ni l'interdiction du joker ne s'expriment ainsi.

## Résultats attendus (mardi, heures 18H45 et 19H30, courts libres)

Tin vote 18H45 ; Vinz, Mouss et Ter votent 19H30.

- **Seb volontaire** : court 4 à 18H45 au nom de Tin + Seb ; puis 2 courts à 19H30 et à 20H15
  pour les 4 joueurs. 5 lignes, 10 noms : les 2 crédits de chacun des 4 joueurs et les 2 de Seb.
- **Aucun prête-nom** : court 4 à 18H45 au nom de Tin + un des trois autres (ex. Vinz), ce qui
  lui prend 1 de ses 2 réservations du jour. Il manque alors 2 noms pour les 4 lignes suivantes :
  le joker les porte s'il y en a un sur la règle ; sinon le dernier créneau perd un court (4
  joueurs pour un court à 20H15).
- **Tin seul votant de toute la journée** : 2 créneaux (18H45 et 19H30) au nom de Tin + un
  prête-nom ; sans prête-nom, aucun court.

## Conséquences

- `planJob.ts` perd `cascadeSoloVotersForward` ; `slotPlanner.ts` ouvre un court quand exactement
  un joueur est présent et compte le temps seul à part ; `slotNames.ts` porte l'ordre des noms
  d'une ligne solo ; `slotPlanGroups.ts` marque les lignes solo et écrit leurs remarques ;
  `graph/nodes/announce.ts` et `graph/riskyFirstReservation.ts` appliquent l'interdiction du joker
  et la réservation en premier à la réservation réelle. Le simulateur (ADR-019) en hérite sans
  changement.
- **Coût en crédits** : chaque ligne solo consomme un crédit du joueur seul et un du second nom
  (prête-nom ou joueur d'une autre heure). Si ces crédits manquent ensuite au groupe et que ni un
  joker ni un prête-nom à qui il reste un crédit ne les remplace, le court d'entraînement coûte
  du jeu au groupe. Exemples : 1 joueur seul à 18H45 et 1 joueur à 19H30, sans prête-nom ni
  joker → la ligne solo prend 1 crédit à chacun, il ne reste qu'une ligne commune, 45 min de vrai
  jeu chacun au lieu de 90 ; heures à 90 min d'écart (18H45 puis 20H15), un volontaire, pas de
  joker, 3 joueurs à 20H15 → 2 lignes solo (18H45, 19H30) prennent les 2 crédits du joueur seul,
  un du volontaire et un d'un joueur de 20H15, et le groupe de 4 n'a plus qu'un court à 21H00.
  C'est le prix de la règle ; un joker sur la règle ou un prête-nom à qui il reste un crédit
  l'évite.
- **Limite connue du recalcul après refus TeamR** : le plan n'est recalculé sans le nom refusé que
  si ce nom est un prête-nom, ou si resa-squash identifie le joueur fautif. Une ligne de joueur
  seul portée par un autre votant et refusée sans fautif identifié échoue simplement et est
  signalée ; le reste du lot continue (ADR-027).
- Un plan calculé avant le déploiement (ligne sans champ `solo`) est réservé comme avant, joker
  compris.
- Aucun nouveau réglage sur la règle, aucune migration : le comportement vaut pour tous les
  groupes.
- La non-régression des scénarios d'ADR-039 (Tin à 19H30 avec le trio à 18H45) est conservée.

## Hors périmètre

- Le seul votant d'une heure **tardive**, quand d'autres joueurs sont déjà au club (cas Tin
  d'ADR-039) : inchangé, il joue avec eux et les noms suivent ADR-039.
- Le roster vivant (ADR-038) : un vote tardif sur l'heure du joueur seul suit les règles
  actuelles (place libre ou attente), sans traitement particulier.
- La marge joueurs imprévus : un joueur de marge ajouté à l'heure compte comme un joueur réel
  (règle existante), le joueur n'est alors plus « seul ».
