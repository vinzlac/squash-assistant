# Joueur seul à son heure — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un joueur seul présent au club à un créneau garde son heure et obtient un court à son nom, complété par un prête-nom ou un votant d'une autre heure, jamais par le joker.

**Architecture:** Le moteur créneau par créneau (ADR-039, `apps/worker/src/planning/`) reste l'unique endroit qui compte courts et crédits. On y ajoute un cas « un seul présent » : un court, un ordre de noms propre à cette ligne, un compteur de temps seul séparé du temps de jeu. La ligne est marquée `solo` dans le plan pour que la réservation réelle n'y tente jamais le joker.

**Tech Stack:** TypeScript, vitest, npm workspaces (`@squash-assistant/worker`).

**Spec:** `docs/superpowers/specs/2026-12-07-joueur-seul-creneau-design.md` (à lire en entier avant de commencer une tâche).

## Global Constraints

- « Seul » = un seul joueur réel présent au créneau (`present.length === 1` dans le moteur). Dès que 2 joueurs réels sont présents, le comportement d'ADR-039 ne change pas.
- Ordre du second nom d'une ligne solo : volontaires du sondage, puis `substituteBookers`, puis un autre votant du jour (même pas encore arrivé). **Jamais le joker.**
- Le temps seul ne compte pas dans le temps de jeu effectif ; il est plafonné au `minSlots` du joueur (2 par défaut).
- Aucun nouveau champ sur `BookingRule`, aucune migration.
- Fonctions du moteur pures, sans mutation des entrées (règle du repo).
- Messages et commentaires en français, comme le reste du module.
- Un test existant qui change de résultat est revu un par un : on ne modifie pas une attente sans pouvoir dire quelle phrase de la spec le justifie. En cas de doute, arrêter et le signaler.
- Commandes : `npm run test -w @squash-assistant/worker -- <fichier>` pour un fichier, `npm run worker:typecheck` pour les types.
- Commits : format conventionnel, un par tâche, terminés par `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. Joueur seul non réinscrit (aucun crédit de nom) : la ligne doit porter 2 autres noms (deux prête-noms, ou prête-nom + autre votant), sinon pas de court. Test dans la tâche 1.
2. Aucun court libre à l'heure du joueur seul : le créneau est sauté sans erreur et le reste du plan est celui du groupe. Test dans la tâche 2.
3. Joueur de marge (`unexpectedPlayersMargin`) ajouté à l'heure d'un votant unique : ce n'est plus une ligne solo, le joker reste permis. Test dans la tâche 3.
4. Plan déjà enregistré avant le déploiement (lignes sans champ `solo`) : réservé comme avant, joker compris. Test dans la tâche 4.
5. Trois heures avec un votant chacune : seul le premier créneau est solo, le deuxième joueur arrivé forme une paire normale. Test dans la tâche 2.

---

### Task 1: Ordre des noms d'une ligne solo

**Files:**
- Modify: `apps/worker/src/planning/slotNames.ts`
- Create: `apps/worker/src/planning/slotNames.test.ts`

**Interfaces:**
- Consumes: rien.
- Produces: `assignNames(lines, pool)` garde sa signature. Une ligne dont `present.length === 1` est une **ligne solo** : candidats = le joueur du court, puis `pool.lenders` dans l'ordre, puis les autres clés de `pool.playerCredits` (triées comme aujourd'hui : `priorityBookers`, puis crédits restants) ; `pool.jokerId` n'est jamais candidat sur cette ligne. Les lignes non solo ne changent pas.

- [ ] **Step 1: Écrire les tests qui échouent** dans `slotNames.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { assignNames, type LineToName, type NamePool } from "./slotNames.js";

const SOLO: LineToName = { slotTime: "18H45", onCourt: ["tin"], present: ["tin"] };
const pool = (o: Partial<NamePool> = {}): NamePool => ({
  playerCredits: new Map([["tin", 2], ["vinz", 2], ["mouss", 2]]),
  lenders: [],
  jokerId: null,
  priorityBookers: [],
  ...o,
});

describe("assignNames — ligne d'un joueur seul", () => {
  it("prend d'abord le premier prête-nom de la liste", () => {
    const lenders = [{ id: "seb", credits: 2 }, { id: "hugo", credits: 2 }];
    expect(assignNames([SOLO], pool({ lenders }))).toEqual([{ userId: "tin", partnerId: "seb" }]);
  });

  it("passe au prête-nom suivant quand le premier n'a plus de crédit", () => {
    const lenders = [{ id: "seb", credits: 0 }, { id: "hugo", credits: 2 }];
    expect(assignNames([SOLO], pool({ lenders }))).toEqual([{ userId: "tin", partnerId: "hugo" }]);
  });

  it("sans prête-nom : un votant d'une autre heure, réservataire prioritaire d'abord", () => {
    expect(assignNames([SOLO], pool({ priorityBookers: ["mouss"] }))).toEqual([{ userId: "tin", partnerId: "mouss" }]);
  });

  it("un prête-nom passe avant un autre votant, même réservataire prioritaire", () => {
    const lenders = [{ id: "seb", credits: 2 }];
    expect(assignNames([SOLO], pool({ lenders, priorityBookers: ["vinz"] }))).toEqual([{ userId: "tin", partnerId: "seb" }]);
  });

  it("jamais le joker : sans autre nom, pas de solution", () => {
    const alone = pool({ playerCredits: new Map([["tin", 2]]), jokerId: "joshua" });
    expect(assignNames([SOLO], alone)).toBeNull();
  });

  it("le joker reste utilisable sur une ligne non solo du même plan", () => {
    const next: LineToName = { slotTime: "19H30", onCourt: ["tin", "vinz"], present: ["tin", "vinz"] };
    const p = pool({ playerCredits: new Map([["tin", 2], ["vinz", 1]]), jokerId: "joshua" });
    expect(assignNames([SOLO, next], p)).toEqual([
      { userId: "tin", partnerId: "vinz" },
      { userId: "tin", partnerId: "joshua" },
    ]);
  });

  it("joueur seul sans crédit (non réinscrit) : deux autres noms portent la ligne", () => {
    const lenders = [{ id: "seb", credits: 2 }, { id: "hugo", credits: 2 }];
    const p = pool({ playerCredits: new Map([["tin", 0], ["vinz", 2]]), lenders });
    expect(assignNames([SOLO], p)).toEqual([{ userId: "seb", partnerId: "hugo" }]);
  });

  it("ligne non solo : joueurs du court d'abord, inchangé", () => {
    const line: LineToName = { slotTime: "19H30", onCourt: ["tin", "vinz"], present: ["tin", "vinz", "mouss"] };
    const lenders = [{ id: "seb", credits: 2 }];
    expect(assignNames([line], pool({ lenders }))).toEqual([{ userId: "tin", partnerId: "vinz" }]);
  });
});
```

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/slotNames.test.ts`
Expected: FAIL (la ligne solo renvoie `null` ou un mauvais partenaire ; le dernier test passe déjà).

- [ ] **Step 3: Implémenter dans `candidatesFor`** (`slotNames.ts`)

Quand `line.present.length === 1` : trois rangs propres à la ligne solo (joueur du court, prête-nom, autre votant) avec des constantes nommées à côté de `TIER_*` ; les autres votants sont les clés de `pool.playerCredits` absentes de `line.onCourt`, passées par `byPreference` ; pas de `push` du joker. Le tri des paires existant (rang max, puis somme, puis ordre) s'applique tel quel. Mettre à jour le commentaire d'en-tête du fichier et celui de `LineToName.present`.

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker -- src/planning/slotNames.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/planning/slotNames.ts apps/worker/src/planning/slotNames.test.ts
git commit -m "feat(worker): ordre des noms d'une ligne de joueur seul, sans joker"
```

---

### Task 2: Un court pour le joueur seul, fin de la cascade

**Files:**
- Modify: `apps/worker/src/planning/slotPlanner.ts`
- Modify: `apps/worker/src/planning/planJob.ts` (retrait de `cascadeSoloVotersForward` et de son appel)
- Modify: `apps/worker/src/planning/planJob.test.ts` (retrait des deux `describe` de la cascade, lignes 50-110, et de l'import)
- Test: `apps/worker/src/planning/planJob.slotModel.test.ts`

**Interfaces:**
- Consumes: Task 1 (`assignNames` traite une ligne `present.length === 1` comme solo).
- Produces: `planSlots` renvoie, quand un seul joueur est présent, un `PlannedSlot` à un court dont `PlannedCourt.players` contient ce seul joueur. `SlotPlan.effectiveMinutes` ne compte pas ces créneaux. `planJobBookings` garde sa signature. `cascadeSoloVotersForward` n'existe plus.

- [ ] **Step 1: Écrire les tests qui échouent** — nouveau `describe` à la fin de `planJob.slotModel.test.ts` (réutilise `rule`, `allCourtsFree`, `PREFS`, `lines`, `courtSlots`, `namedLines`, `namesCount`, `expectValidNames` du fichier)

```ts
describe("planJobBookings — joueur seul à son heure (2026-12-08)", () => {
  const SOLO_VOTES = { "18H45": [TIN], "19H30": [VINZ, MOUSS, TER] };
  const at = (groups: BookingPlanGroup[], time: string) => lines(groups).filter((b) => b.slotTime === time);
  const names = (b: { userId: string; partnerId?: string }) => [b.userId, b.partnerId];

  it("avec un volontaire : court 4 à 18H45 au nom de Tin + Seb, puis 2 courts à 19H30 et 20H15", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toContain("18H45 C4 tin+seb");
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expect(Object.fromEntries(namesCount(groups))).toEqual({ tin: 2, vinz: 2, mouss: 2, ter: 2, seb: 2 });
    expectValidNames(groups, 2);
  });

  it("sans prête-nom ni joker : Tin + un votant de 19H30 à 18H45, un seul court à 20H15", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    const [solo] = at(groups, "18H45");
    expect(solo!.userId).toBe(TIN);
    expect([VINZ, MOUSS, TER]).toContain(solo!.partnerId);
    expect(at(groups, "19H30")).toHaveLength(2);
    expect(at(groups, "20H15")).toHaveLength(1);
    expectValidNames(groups, 2);
  });

  it("joker configuré, pas de prête-nom : le joker porte des lignes du groupe, jamais celle de 18H45", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45").flatMap(names)).not.toContain(JOKER);
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]);
    expect(at(groups, "20H15").flatMap(names)).toContain(JOKER);
    // Le joker peut porter 2 courts au même horaire : on ne vérifie ici que le plafond des autres noms.
    for (const [id, n] of namesCount(groups)) if (id !== JOKER) expect(n).toBeLessThanOrEqual(2);
  });

  it("seul votant de la journée avec un volontaire : 2 créneaux, pas plus", () => {
    const groups = planJobBookings(rule(), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [SEB], allCourtsFree(), null, PREFS);
    expect(namedLines(groups)).toEqual(["18H45 C4 tin+seb", "19H30 C4 tin+seb"]);
    expect(groups.flatMap((g) => g.plan.warnings).join("\n")).not.toMatch(/min effectif non atteint/);
  });

  it("seul votant de la journée sans prête-nom : aucun court, même avec un joker", () => {
    const groups = planJobBookings(rule({ jokerBookerId: JOKER }), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [], allCourtsFree(), null, PREFS);
    expect(lines(groups)).toEqual([]);
    expect(groups.flatMap((g) => g.plan.warnings).join("\n")).toMatch(/joueur seul/i);
  });

  it("heures éloignées : au plus 2 créneaux seul (son minimum), rien entre-temps", () => {
    const far = rule({ candidateStartTimes: ["18H45", "21H00"] });
    const groups = planJobBookings(far, "2026-12-15", { "18H45": [TIN], "21H00": [VINZ, MOUSS] }, [SEB], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45")).toHaveLength(1);
    expect(at(groups, "19H30")).toHaveLength(1);
    expect(at(groups, "20H15")).toHaveLength(0);
    expect(at(groups, "21H00").length).toBeGreaterThanOrEqual(1);
  });

  it("aucun court libre à 18H45 : créneau sauté, le groupe joue normalement ensuite", () => {
    const slots = allCourtsFree().filter((s) => s.beginTime !== "18H45");
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], slots, null, PREFS);
    expect(courtSlots(groups)).toEqual(["C3 19H30", "C3 20H15", "C4 19H30", "C4 20H15"]);
  });

  it("trois heures, un votant chacune : seul le premier créneau est solo", () => {
    const three = rule({ candidateStartTimes: ["18H45", "19H30", "20H15"] });
    const groups = planJobBookings(three, "2026-12-15", { "18H45": [TIN], "19H30": [VINZ], "20H15": [MOUSS] }, [SEB], allCourtsFree(), null, PREFS);
    expect(at(groups, "18H45").flatMap(names).sort()).toEqual([SEB, TIN].sort());
    expect(at(groups, "19H30")).toHaveLength(1);
    expect(at(groups, "19H30").flatMap(names).sort()).toEqual([TIN, VINZ].sort());
  });
});
```

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/planJob.slotModel.test.ts`
Expected: FAIL sur le nouveau `describe` (Tin déplacé à 19H30, aucune ligne à 18H45) ; les tests ADR-039 existants passent.

- [ ] **Step 3: Retirer la cascade** (`planJob.ts`)

Supprimer `cascadeSoloVotersForward` et son commentaire ; `applyUnexpectedPlayersMargin` reçoit directement `confirmedPlayerIdsByTime`. Dans `planJob.test.ts`, supprimer les `describe("cascadeSoloVotersForward")` et `describe("planJobBookings — cascade joueur seul")` et l'import.

- [ ] **Step 4: Implémenter le cas « un seul présent »** dans `planSlots` (`slotPlanner.ts`)

- Un compteur local `soloSlots: Map<string, number>` (créneaux joués seul).
- Quand `present.length === 1` : le joueur est `needy` tant que `soloSlots < minSlots` (le `minSlots` de `playerPlaySlots`, 2 par défaut) et que le créneau est dans sa fenêtre ; sinon `needy` est vide. Le nombre de courts possibles vaut 1 (au lieu de `floor(present / 2)` = 0).
- À l'acceptation d'un court à un seul joueur : incrémenter `soloSlots`, **ne pas** ajouter à `effective`.
- Sans nom disponible pour une ligne solo, la remarque (une seule fois, via `namesWarned`) est exactement : `` `${time} : joueur seul ${id}, aucun nom disponible pour porter la réservation (ni prête-nom, ni autre joueur avec un crédit ; le joker ne porte jamais la ligne d'un joueur seul).` `` — le texte actuel reste pour les autres cas.
- Alerte finale « min effectif non atteint » : quand `players.length === 1`, comparer `soloSlots × SQUASH_SLOT_MINUTES` au minimum au lieu de `effective`.
- Mettre à jour le commentaire d'en-tête du fichier (un joueur seul obtient un court ; son temps seul n'entre pas dans le temps effectif).

`planSlots` dépasse déjà 100 lignes : extraire le cas solo dans une fonction du même fichier si cela garde la boucle lisible.

- [ ] **Step 5: Vérifier le succès et la non-régression**

Run: `npm run test -w @squash-assistant/worker -- src/planning`
Expected: PASS, y compris tous les tests ADR-039 existants et `scenarios.regression.test.ts` sans modification de leurs attentes.

Run: `npm run worker:typecheck`
Expected: aucune erreur.

- [ ] **Step 6: Commit**

```bash
git add apps/worker/src/planning
git commit -m "feat(worker): un joueur seul à son heure garde son créneau"
```

---

### Task 3: Marquage `solo` et remarques du plan

**Files:**
- Modify: `apps/worker/src/mcp/resaSquash.ts:98-107` (type de ligne)
- Modify: `apps/worker/src/planning/slotPlanGroups.ts`
- Test: `apps/worker/src/planning/planJob.slotModel.test.ts`

**Interfaces:**
- Consumes: Task 2 (`PlannedCourt.players.length === 1` pour un court solo).
- Produces: `GroupBookingPlan["proposedBookings"][number]` gagne `solo?: boolean`, à `true` uniquement sur une ligne dont le court n'a qu'un joueur réel ; absent sinon (les plans déjà enregistrés restent valides).

- [ ] **Step 1: Écrire les tests qui échouent** — dans le `describe` de la tâche 2

```ts
  it("la ligne du joueur seul est marquée solo, les autres non", () => {
    const groups = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(lines(groups).filter((b) => b.solo).map((b) => b.slotTime)).toEqual(["18H45"]);
    expect(lines(groups).filter((b) => !b.solo).every((b) => !("solo" in b))).toBe(true);
  });

  it("remarque d'une ligne solo : prête-nom, ou joueur d'une autre heure", () => {
    const withSeb = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [SEB], allCourtsFree(), null, PREFS);
    expect(withSeb.flatMap((g) => g.plan.warnings)).toContain("Court 4 (18H45) : joueur seul — réservation au nom du prête-nom seb.");
    const without = planJobBookings(rule(), "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(without.flatMap((g) => g.plan.warnings).join("\n")).toMatch(/Court 4 \(18H45\) : joueur seul — réservation au nom de (vinz|mouss|ter), qui a voté une autre heure\./);
  });

  it("joueur seul sans court : remarque dédiée, plus de « 1/2 requis »", () => {
    const groups = planJobBookings(rule(), "2026-12-15", { "18H45": [TIN], "19H30": [] }, [], allCourtsFree(), null, PREFS);
    const warnings = groups.find((g) => g.startTime === "18H45")!.plan.warnings;
    expect(warnings).toContain("Joueur seul à 18H45 : aucun court réservé.");
    expect(warnings.join("\n")).not.toMatch(/requis\)/);
  });

  it("joueur de marge à l'heure du votant unique : ligne normale, pas solo", () => {
    const margin = rule({ unexpectedPlayersMargin: 1, substituteBookers: [SEB] });
    const groups = planJobBookings(margin, "2026-12-15", SOLO_VOTES, [], allCourtsFree(), null, PREFS);
    expect(lines(groups).some((b) => b.solo)).toBe(false);
    expect(lines(groups).filter((b) => b.slotTime === "18H45")).toHaveLength(1);
  });
```

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/planJob.slotModel.test.ts`
Expected: FAIL sur les 3 premiers nouveaux tests (`solo` absent, anciens libellés).

- [ ] **Step 3: Implémenter**

- `resaSquash.ts` : ajouter `solo?: boolean` au type de ligne, avec un commentaire d'une ligne (« ligne d'un joueur seul au club : jamais de joker à la réservation »).
- `slotPlanGroups.ts`, `buildSessions` : poser `solo: true` sur la ligne quand `c.players.length === 1` (ne pas écrire `solo: false`).
- `lineWarnings` : pour une ligne solo, la cause est `joueur seul` ; libellés exacts `Court ${court} (${time}) : joueur seul — réservation au nom du prête-nom ${id}.` pour un prête-nom, et `Court ${court} (${time}) : joueur seul — réservation au nom de ${id}, qui a voté une autre heure.` pour un nom qui n'est ni le joueur du court ni un prête-nom. Lignes non solo : inchangé.
- `hourWarnings` : quand l'heure n'a ni session ni hôte et exactement un joueur, renvoyer `Joueur seul à ${hour} : aucun court réservé.` ; le texte « Pas assez de joueurs confirmés… requis » reste pour 0 joueur (et les cas à 2 joueurs ou plus sans court).

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker -- src/planning && npm run worker:typecheck`
Expected: PASS, aucune erreur de type.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/mcp/resaSquash.ts apps/worker/src/planning
git commit -m "feat(worker): lignes de joueur seul marquées et expliquées dans le plan"
```

---

### Task 4: Réservation réelle sans joker sur une ligne solo

**Files:**
- Modify: `apps/worker/src/graph/nodes/announce.ts` (`reserveLines`, vers la ligne 249)
- Modify: `apps/worker/src/graph/riskyFirstReservation.ts` (`isRisky`, vers la ligne 110)
- Test: `apps/worker/src/graph/nodes/announce.test.ts`, `apps/worker/src/graph/riskyFirstReservation.test.ts`

**Interfaces:**
- Consumes: Task 3 (`solo?: boolean` sur une ligne du plan).
- Produces: `reserveLines` / `reserveAllForReal` gardent leurs signatures ; pour une ligne `solo`, la cascade de remplacement n'utilise que `options.substituteIds`. `reserveRiskyFirst` traite une ligne `solo` comme une ligne à risque (réservée dans le premier lot).

- [ ] **Step 1: Écrire les tests qui échouent** — dans `announce.test.ts`, à l'intérieur de `describe("reserveAllForReal — cascade prête-noms puis joker à la réservation (2026-09-09)")` (réutilise `booking`, `refusal`, `JOKER`, `deps`)

```ts
  it("ligne solo refusée : passe au prête-nom suivant", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1", solo: true })], JOKER, {
      substituteIds: ["sub-1", "sub-2"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(outcome.failures).toEqual([]);
    expect(vi.mocked(reserveSlot).mock.calls[1]![1]).toMatchObject({ userId: "tin", partnerId: "sub-2" });
  });

  it("ligne solo refusée, plus de prête-nom : jamais le joker, la ligne échoue", async () => {
    vi.mocked(reserveSlot).mockRejectedValue(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }));

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1", solo: true })], JOKER, {
      substituteIds: ["sub-1"],
      maxDailyReservationsPerPlayer: 2,
    }).catch((e) => e);

    expect(outcome).toBeInstanceOf(McpToolError);
    for (const call of vi.mocked(reserveSlot).mock.calls) {
      expect([call[1].userId, call[1].partnerId]).not.toContain(JOKER);
    }
  });

  it("même ligne sans marquage solo (plan enregistré avant le déploiement) : le joker est tenté", async () => {
    vi.mocked(reserveSlot)
      .mockRejectedValueOnce(refusal("PLAYER_BOOKING_LIMIT_REACHED", { players: [{ userId: "sub-1" }] }))
      .mockResolvedValueOnce({} as never);

    const outcome = await reserveAllForReal(deps(), [booking({ userId: "tin", partnerId: "sub-1" })], JOKER, {
      substituteIds: ["sub-1"],
      maxDailyReservationsPerPlayer: 2,
    });

    expect(outcome.substitutions[0]).toMatchObject({ replacedUserId: "sub-1", jokerBookerId: JOKER, kind: "joker" });
  });
```

Dans `riskyFirstReservation.test.ts`, à la fin du `describe` existant :

```ts
  it("une ligne solo est réservée dans le premier lot, même sans nom à risque", async () => {
    const solo: Booking = { ...line("c4-1845-solo", "tin", "vinz", "18H45"), solo: true };
    const groups = [group("18H45", [C4_1930, solo])];
    const order: string[][] = [];
    const deps: RiskyFirstDeps = {
      reserveLines: vi.fn(async (lines: Booking[]) => {
        order.push(lines.map((b) => b.sessionId));
        return outcome(lines);
      }),
      cancel: vi.fn(),
      replan: vi.fn(),
    };

    await reserveRiskyFirst(deps, { groups, riskyNameIds: new Set() });

    expect(order).toEqual([["c4-1845-solo"], ["c4-1930"]]);
  });
```

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/graph/nodes/announce.test.ts src/graph/riskyFirstReservation.test.ts`
Expected: FAIL sur « plus de prête-nom : jamais le joker » (le joker est appelé) et sur le test `reserveRiskyFirst` (un seul lot) ; les deux autres nouveaux tests peuvent déjà passer.

- [ ] **Step 3: Implémenter**

- `announce.ts`, boucle de `reserveLines` : passer `b.solo ? null : jokerBookerId` à `reserveOneForReal`, avec un commentaire d'une ligne renvoyant à la règle du 2026-12-08. Mettre à jour le commentaire de `reserveLines` (« cascade prête-noms puis joker, sauf ligne solo »).
- `riskyFirstReservation.ts` : `isRisky` vaut aussi `true` quand `b.solo === true` ; compléter le commentaire d'en-tête (une ligne solo part avec les lignes à risque).

- [ ] **Step 4: Vérifier le succès**

Run: `npm run worker:test && npm run worker:typecheck`
Expected: PASS sur toute la suite du worker, aucune erreur de type.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/graph
git commit -m "feat(worker): pas de joker à la réservation d'une ligne de joueur seul"
```

---

### Task 5: Règles fonctionnelles et ADR-040

**Files:**
- Modify: `docs/spec/regles-fonctionnelles.md`
- Create: `docs/adr/ADR-040-joueur-seul-garde-son-creneau.md`
- Modify: `docs/adr/README.md` (index), `docs/adr/ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md` (renvoi)

**Interfaces:**
- Consumes: le comportement livré par les tâches 1 à 4.
- Produces: rien pour le code.

- [ ] **Step 1: `docs/spec/regles-fonctionnelles.md`** (§4, repères par texte, les numéros de ligne bougent)

- Puce « Cascade joueur seul → heure suivante (règle 2026-08-12 …) » : préfixer le texte par `*(retirée le 2026-12-08, ADR-040 : un joueur seul garde son heure)*`, comme les autres règles remplacées du fichier.
- Puce « Heure votée respectée » : retirer « (après la cascade joueur seul → heure suivante, inchangée) ».
- Puce « Noms TeamR » : ajouter l'exception de la ligne solo.
- Puce « Noms » (« … jamais avant son heure votée ») : ajouter « sauf pour porter la ligne d'un joueur seul (ADR-040) ».
- Après l'exemple du mardi 2026-11-10, nouvelle puce **« Joueur seul à son heure (2026-12-08, ADR-040) »** reprenant, de la spec de design : la définition de « seul », les points 1 à 5 de « Règle demandée », la décision « le temps seul ne compte pas, plafonné au minimum du joueur », la réservation réelle (cascade de prête-noms sans joker, ligne réservée avec les lignes à risque), la « conséquence à connaître », et l'exemple à trois cas.
- Tableau d'historique en fin de fichier : une ligne `| 2026-12-08 | Un joueur seul à son heure garde son créneau ; cascade du 2026-08-12 retirée | Le sondage est visible de tous : qui reste seul sur une heure la veut (arriver avant pour s'entraîner) |`, placée selon l'ordre du tableau.

- [ ] **Step 2: ADR-040** — même gabarit qu'ADR-039 (`Status: accepted`, `Date: 2026-12-08`, Contexte, Décision, Conséquences, Hors périmètre). Contenu tiré de la spec de design : contexte (cascade du 2026-08-12 et règle « 2 joueurs réels par court »), décision (points 1 à 5, option B), les trois approches et pourquoi les deux autres sont écartées, conséquence sur les crédits. Dire explicitement qu'il **amende ADR-039, points 1 et 4**.

- [ ] **Step 3: Renvois** — ligne ADR-040 dans l'index de `docs/adr/README.md` (même format que la ligne ADR-039) ; sous l'en-tête d'ADR-039, une ligne `**Amendé par :** [ADR-040](ADR-040-joueur-seul-garde-son-creneau.md) (points 1 et 4)`.

- [ ] **Step 4: Vérifier**

Run: `grep -n "ADR-040" docs/adr/README.md docs/adr/ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md docs/spec/regles-fonctionnelles.md`
Expected: au moins une occurrence par fichier.

Run: `graphify update .`
Expected: graphe mis à jour sans erreur.

- [ ] **Step 5: Commit**

```bash
git add docs graphify-out
git commit -m "docs: règle du joueur seul à son heure (ADR-040)"
```
