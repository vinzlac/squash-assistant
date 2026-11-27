# ADR-029 – Source des prête-noms : les volontaires du sondage, `substituteBookers` laissé dormant

**Status:** accepted (amendé 2026-11-27)
**Date:** 2026-09-09

## Contexte

En sortant de l'incident du 2026-09-08 ([ADR-027](./ADR-027-reservation-partielle-sans-rollback.md),
[ADR-028](./ADR-028-cascade-prete-noms-joker-a-la-reservation.md)), la cascade de remplacement à
la réservation réelle consomme deux sources de prête-noms, dans cet ordre :

1. `volunteerSubstituteIds` — les joueurs ayant répondu « Non, mais je peux prêter mon nom » au
   sondage de la semaine ([ADR-017](./ADR-017-option-sondage-prete-nom-volontaire.md)) ;
2. `BookingRule.substituteBookers` — une liste fixe, configurée par règle
   ([ADR-016](./ADR-016-prete-noms-substitution-quota-titulaire.md)).

La recommandation faite à l'issue d'ADR-028 — « configurer un ou deux prête-noms sur la règle du
mardi pour que la cascade serve à quelque chose » — a été explicitement écartée : **prêter son
nom est un engagement ponctuel, que le joueur renouvelle chaque semaine en répondant au sondage,
pas un statut acquis une fois pour toutes.** Réserver au nom de quelqu'un qui ne s'est pas
manifesté cette semaine-là n'est pas acceptable, même s'il a accepté les semaines précédentes.

Constat en base au moment de la décision : les **cinq** `booking_rules` ont
`substitute_bookers = []`. Le champ est donc déjà inutilisé en production — mais toujours exposé
dans le formulaire de règle, donc remplissable par erreur (ce que la recommandation ci-dessus
allait provoquer).

## Décision

1. **Source unique des prête-noms : les volontaires explicites du sondage.** Un prête-nom doit
   s'être manifesté pour la semaine en cours.
2. **Le joker (`jokerBookerId`) est le seul cas particulier** : prête-nom global et permanent,
   toujours d'accord, mobilisé en **dernier recours** après les volontaires (ADR-024, ADR-028).
   C'est une exception assumée, justifiée par son rôle (gérant du club) et par le fait qu'elle
   ne repose pas sur la disponibilité d'un joueur.
3. **`substituteBookers` est conservé mais dormant** : il doit rester vide sur toutes les règles.
   Le champ reste dans la base, le formulaire, le moteur de plan et la cascade de réservation,
   sans être alimenté. La règle est écrite dans `docs/spec/regles-fonctionnelles.md` §6, seule
   référence opposable.

### Options envisagées pour `substituteBookers`

| Option | Portée | Retenue |
|---|---|---|
| Le retirer partout | Formulaire UI, `planJob`, `buildGroupBookingPlanParams`, `sessionExtension`, cascade de réservation, extraction LLM, simulateur, + migration Drizzle de la colonne | non |
| Le masquer dans le formulaire | UI seule, code de repli inerte | non |
| **Le documenter et le laisser dormant** | Spec uniquement, zéro code | **oui** |

Motif du choix : le champ est déjà vide partout, donc le supprimer ne change **aucun**
comportement observable, tout en touchant le moteur de plan, le simulateur et une colonne en
base — beaucoup de risque pour zéro gain fonctionnel. La règle écrite suffit à empêcher qu'on le
remplisse, et le champ garde sa valeur d'échappatoire manuelle si un cas exceptionnel se présente.

## Conséquences

- **ADR-016 devient dormante en pratique** : son mécanisme reste implémenté, sa source
  d'alimentation est tarie par convention.
- **ADR-017 devient la source unique** des prête-noms, et non plus seulement la source
  prioritaire.
- **Sans volontaire une semaine donnée, la cascade se réduit au joker.** S'il est lui-même refusé
  par TeamR (crédits épuisés), la ligne est perdue et les autres réservations du lot sont
  conservées (ADR-027). C'était exactement le cas du job `fcd8c206` : zéro volontaire, joker à
  sec — ADR-028 n'y aurait donc rien changé.
- **La marge joueurs imprévus** (`unexpectedPlayersMargin`, à 1 sur la règle du samedi) puise
  dans le même pool : elle dépend elle aussi des volontaires du sondage.
- **Risque accepté** : le champ reste visible dans le formulaire de règle. Si quelqu'un le
  remplit un jour, le comportement redeviendra celui d'ADR-016 sans avertissement. C'est le prix
  de l'option retenue ; la spec est le garde-fou.

## Amendement 2026-11-27 — prête-noms fixes réactivés, choisis dans tous les groupes du compte

**Contexte.** Hugo, membre du groupe resa-squash du samedi mais pas de celui de
squashacademie (mardi), accepte de prêter son nom au groupe du mardi. N'étant pas dans le groupe
WhatsApp du mardi, il ne peut pas répondre au sondage : la source « volontaires du sondage »
ne peut pas le capter. Le formulaire de règle ne proposait, comme prête-noms, que les membres du
groupe de la règle.

**Décision (Vinz, 2026-11-27).** Le point 3 ci-dessus est levé :

1. `substituteBookers` **peut** être rempli. C'est un choix explicite de l'organisateur, pour des
   personnes qui ont donné un accord permanent (comme le joker), et plus seulement une échappatoire.
2. Le vivier proposé dans le formulaire est l'ensemble des **membres de tous les groupes
   resa-squash du compte** (`list_my_groups` puis `list_group_members`), route worker
   `GET /lender-candidates`, et plus seulement le groupe de la règle.
3. L'ordre ne change pas : volontaires du sondage, puis `substituteBookers`, puis le joker en
   dernier recours (ADR-039).
4. Les messages Telegram et WhatsApp résolvent aussi le nom d'un prête-nom venu d'un autre groupe :
   membres du groupe, puis favoris, puis membres des autres groupes (`completeNamesOutsideGroup`).

5. **Seuls les prête-noms réinscrits sont utilisés.** Le statut `isRegistered` est lu sur les
   membres du groupe de la règle et de tous les autres groupes du compte (`fetchUnregisteredPlayerIds`) :
   au plan, un non réinscrit ne porte aucun nom TeamR ; à la réservation, il est retiré de la file
   de prête-noms. Le formulaire le propose quand même, suffixé « — non réinscrit ».

**Limite connue.** Si resa-squash ne renvoie pas le statut (indisponible, ancien serveur), le
prête-nom est réputé réservable ; un refus TeamR fait alors passer la ligne au suivant puis au
joker, comme pour tout refus (ADR-027, ADR-039).
