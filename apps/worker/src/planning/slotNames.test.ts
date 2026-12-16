import { describe, expect, it } from "vitest";
import { assignNames, type LineToName, type NamePool } from "./slotNames.js";

const SOLO: LineToName = { slotTime: "18H45", onCourt: ["tin"], present: ["tin"] };
const pool = (o: Partial<NamePool> = {}): NamePool => ({
  playerCredits: new Map([["tin", 2], ["vinz", 2], ["mouss", 2]]),
  lenders: [],
  jokerId: null,
  priorityBookers: [],
  bookableHolderIds: null,
  maxUncoveredLines: Number.POSITIVE_INFINITY,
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

  it("joueur seul sans crédit et sans prête-nom : deux autres votants portent la ligne", () => {
    const p = pool({ playerCredits: new Map([["tin", 0], ["vinz", 2], ["mouss", 2]]) });
    expect(assignNames([SOLO], p)).toEqual([{ userId: "vinz", partnerId: "mouss" }]);
  });

  it("ligne non solo : joueurs du court d'abord, inchangé", () => {
    const line: LineToName = { slotTime: "19H30", onCourt: ["tin", "vinz"], present: ["tin", "vinz", "mouss"] };
    const lenders = [{ id: "seb", credits: 2 }];
    expect(assignNames([line], pool({ lenders }))).toEqual([{ userId: "tin", partnerId: "vinz" }]);
  });
});

describe("assignNames — joueur principal avec token (2026-12-16)", () => {
  const PAIR: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss"] };
  const holdersOf = (...ids: string[]) => new Set(ids);

  it("orientation : seul le second a un token, il devient joueur principal", () => {
    const bookableHolderIds = holdersOf("mouss");
    expect(assignNames([PAIR], pool({ bookableHolderIds }))).toEqual([{ userId: "mouss", partnerId: "vinz" }]);
    expect(assignNames([PAIR], pool({ bookableHolderIds, maxUncoveredLines: 0 }))).toEqual([
      { userId: "mouss", partnerId: "vinz" },
    ]);
  });

  it("orientation : les deux ont un token, la ligne est inchangée", () => {
    expect(assignNames([PAIR], pool({ bookableHolderIds: holdersOf("vinz", "mouss") }))).toEqual([
      { userId: "vinz", partnerId: "mouss" },
    ]);
  });

  it("ligne solo : un prête-nom avec token devient joueur principal", () => {
    const p = pool({ lenders: [{ id: "seb", credits: 2 }], bookableHolderIds: holdersOf("seb") });
    expect(assignNames([SOLO], p)).toEqual([{ userId: "seb", partnerId: "tin" }]);
  });

  it("réservataire prioritaire sans token, partenaire avec token : inversés", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["mouss", "vinz"], present: ["mouss", "vinz"] };
    const input = { priorityBookers: ["vinz"] };
    expect(assignNames([line], pool({ ...input, bookableHolderIds: holdersOf("mouss") }))).toEqual([
      { userId: "mouss", partnerId: "vinz" },
    ]);
    expect(assignNames([line], pool({ ...input, bookableHolderIds: null }))).toEqual([
      { userId: "vinz", partnerId: "mouss" },
    ]);
  });

  it("paire sans porteur écartée au profit d'un prête-nom avec token", () => {
    const p = pool({
      lenders: [{ id: "seb", credits: 2 }],
      bookableHolderIds: holdersOf("seb"),
      maxUncoveredLines: 0,
    });
    expect(assignNames([PAIR], p)).toEqual([{ userId: "seb", partnerId: "vinz" }]);
  });

  it("paire sans porteur écartée au profit d'un autre votant présent avec token", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss", "ter"] };
    const p = pool({
      playerCredits: new Map([["vinz", 2], ["mouss", 2], ["ter", 2]]),
      bookableHolderIds: holdersOf("ter"),
      maxUncoveredLines: 0,
    });
    expect(assignNames([line], p)).toEqual([{ userId: "ter", partnerId: "vinz" }]);
  });

  it("ligne solo : un autre votant avec token devient joueur principal", () => {
    const p = pool({ bookableHolderIds: holdersOf("mouss"), maxUncoveredLines: 0 });
    expect(assignNames([SOLO], p)).toEqual([{ userId: "mouss", partnerId: "tin" }]);
  });

  it("joker jamais joueur principal, même s'il a un token", () => {
    const base = {
      playerCredits: new Map([["vinz", 2], ["mouss", 0]]),
      jokerId: "joshua",
      bookableHolderIds: holdersOf("joshua"),
    };
    expect(assignNames([PAIR], pool(base))).toEqual([{ userId: "vinz", partnerId: "joshua" }]);
    expect(assignNames([PAIR], pool({ ...base, maxUncoveredLines: 0 }))).toBeNull();
  });

  it("porteur de token sans crédit : ni porteur ni joueur principal", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss", "ter"] };
    const base = {
      playerCredits: new Map([["vinz", 2], ["mouss", 0], ["ter", 2]]),
      bookableHolderIds: holdersOf("mouss"),
    };
    expect(assignNames([line], pool({ ...base, maxUncoveredLines: 0 }))).toBeNull();
    const free = assignNames([line], pool(base));
    expect(free).not.toBeNull();
    expect(free!.map((l) => l.userId)).not.toContain("mouss");
  });

  const SLOTS = ["18H45", "19H30", "20H15", "21H00"];
  const credits2 = (ids: readonly string[]) => new Map(ids.map((id) => [id, 2] as [string, number]));

  it("élagage : capacité des porteurs insuffisante, coupé d'emblée", () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const lines: LineToName[] = SLOTS.slice(0, 3).flatMap((slotTime) => [
      { slotTime, onCourt: ["a", "b"], present: ids },
      { slotTime, onCourt: ["c", "d"], present: ids },
    ]);
    const base = { playerCredits: credits2(ids), bookableHolderIds: holdersOf("a") };
    const start = performance.now();
    const constrained = assignNames(lines, pool({ ...base, maxUncoveredLines: 0 }));
    const elapsed = performance.now() - start;
    expect(constrained).toBeNull();
    expect(elapsed).toBeLessThan(1000);
    expect(assignNames(lines, pool(base))).not.toBeNull();
  });

  it("durée bornée : cas défavorable, recherche contrainte jusqu'au plafond de pas", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    const withoutC = ids.filter((id) => id !== "c");
    const lines: LineToName[] = SLOTS.flatMap((slotTime, i) => {
      const present = i === SLOTS.length - 1 ? ids : withoutC;
      return [
        { slotTime, onCourt: ["a", "b"], present },
        { slotTime, onCourt: i === SLOTS.length - 1 ? ["c", "d"] : ["d", "e"], present },
      ];
    });
    const base = { playerCredits: credits2(ids), bookableHolderIds: holdersOf("a", "b", "c", "d") };
    const start = performance.now();
    const constrained = assignNames(lines, pool({ ...base, maxUncoveredLines: 0 }));
    const elapsed = performance.now() - start;
    expect(constrained).toBeNull();
    // Garde anti-blocage, pas un benchmark : ≈ 0,3 s mesuré ; sans plafond de pas (5 M pas ≈ 6,6 s) il échouerait.
    expect(elapsed).toBeLessThan(5000);
    expect(assignNames(lines, pool(base))).not.toBeNull();
  });
});

describe("assignNames — budget de lignes sans porteur (D9)", () => {
  const holdersOf = (...ids: string[]) => new Set(ids);
  const credits = (ids: readonly string[], n = 2) => new Map(ids.map((id) => [id, n] as [string, number]));
  const covered = (lines: readonly { userId: string; partnerId: string }[], holders: ReadonlySet<string>) =>
    lines.filter((l) => holders.has(l.userId) || holders.has(l.partnerId)).length;

  it("budget 1 : deux porteurs séparés plutôt qu'ensemble", () => {
    // Avec 2 courts, a+b / c+d ne laisse qu'une ligne sans porteur : le budget 1 l'accepte. Il faut
    // 3 courts pour que la répartition naturelle (a+b ensemble) dépasse le budget 1.
    const ids = ["a", "b", "c", "d", "e", "f"];
    const lines: LineToName[] = [
      { slotTime: "18H45", onCourt: ["a", "b"], present: ids },
      { slotTime: "18H45", onCourt: ["c", "d"], present: ids },
      { slotTime: "18H45", onCourt: ["e", "f"], present: ids },
    ];
    const holders = holdersOf("a", "b");
    const base = { playerCredits: credits(ids), bookableHolderIds: holders };

    const free = assignNames(lines, pool({ ...base, maxUncoveredLines: Number.POSITIVE_INFINITY }));
    expect(free).toEqual([
      { userId: "a", partnerId: "b" },
      { userId: "c", partnerId: "d" },
      { userId: "e", partnerId: "f" },
    ]);
    expect(assignNames(lines, pool({ ...base, maxUncoveredLines: 2 }))).toEqual(free);

    const budget1 = assignNames(lines, pool({ ...base, maxUncoveredLines: 1 }));
    expect(budget1).not.toBeNull();
    expect(covered(budget1!, holders)).toBe(2);
    expect(budget1!.filter((l) => holders.has(l.userId)).map((l) => l.userId).sort()).toEqual(["a", "b"]);

    expect(assignNames(lines, pool({ ...base, maxUncoveredLines: 0 }))).toBeNull();
  });

  it("budget 0 sur 2 courts : porteurs séparés aussi", () => {
    const ids = ["a", "b", "c", "d"];
    const lines: LineToName[] = [
      { slotTime: "18H45", onCourt: ["a", "b"], present: ids },
      { slotTime: "18H45", onCourt: ["c", "d"], present: ids },
    ];
    const holders = holdersOf("a", "b");
    const base = { playerCredits: credits(ids), bookableHolderIds: holders };

    expect(assignNames(lines, pool({ ...base, maxUncoveredLines: Number.POSITIVE_INFINITY }))).toEqual([
      { userId: "a", partnerId: "b" },
      { userId: "c", partnerId: "d" },
    ]);
    const constrained = assignNames(lines, pool({ ...base, maxUncoveredLines: 0 }));
    expect(constrained).not.toBeNull();
    expect(covered(constrained!, holders)).toBe(2);
  });

  it("budget respecté : une seule ligne couvrable", () => {
    const lines: LineToName[] = [
      { slotTime: "18H45", onCourt: ["h", "x"], present: ["h", "x"] },
      { slotTime: "19H30", onCourt: ["y", "z"], present: ["y", "z"] },
      { slotTime: "20H15", onCourt: ["y", "z"], present: ["y", "z"] },
    ];
    const holders = holdersOf("h");
    const base = { playerCredits: credits(["h", "x", "y", "z"], 3), bookableHolderIds: holders };

    expect(assignNames(lines, pool({ ...base, maxUncoveredLines: 1 }))).toBeNull();
    const budget2 = assignNames(lines, pool({ ...base, maxUncoveredLines: 2 }));
    expect(budget2).not.toBeNull();
    expect(covered(budget2!, holders)).toBe(1);
  });

  it("liste null : le budget est ignoré", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss"] };
    expect(assignNames([line], pool({ bookableHolderIds: null, maxUncoveredLines: 0 }))).toEqual([
      { userId: "vinz", partnerId: "mouss" },
    ]);
  });
});
