import { describe, expect, it } from "vitest";
import { assignNames, type LineToName, type NamePool } from "./slotNames.js";

const SOLO: LineToName = { slotTime: "18H45", onCourt: ["tin"], present: ["tin"] };
const pool = (o: Partial<NamePool> = {}): NamePool => ({
  playerCredits: new Map([["tin", 2], ["vinz", 2], ["mouss", 2]]),
  lenders: [],
  jokerId: null,
  priorityBookers: [],
  bookableHolderIds: null,
  enforceHolderToken: false,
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
    expect(assignNames([PAIR], pool({ bookableHolderIds, enforceHolderToken: true }))).toEqual([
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
      enforceHolderToken: true,
    });
    expect(assignNames([PAIR], p)).toEqual([{ userId: "seb", partnerId: "vinz" }]);
  });

  it("paire sans porteur écartée au profit d'un autre votant présent avec token", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss", "ter"] };
    const p = pool({
      playerCredits: new Map([["vinz", 2], ["mouss", 2], ["ter", 2]]),
      bookableHolderIds: holdersOf("ter"),
      enforceHolderToken: true,
    });
    expect(assignNames([line], p)).toEqual([{ userId: "ter", partnerId: "vinz" }]);
  });

  it("ligne solo : un autre votant avec token devient joueur principal", () => {
    const p = pool({ bookableHolderIds: holdersOf("mouss"), enforceHolderToken: true });
    expect(assignNames([SOLO], p)).toEqual([{ userId: "mouss", partnerId: "tin" }]);
  });

  it("joker jamais joueur principal, même s'il a un token", () => {
    const base = {
      playerCredits: new Map([["vinz", 2], ["mouss", 0]]),
      jokerId: "joshua",
      bookableHolderIds: holdersOf("joshua"),
    };
    expect(assignNames([PAIR], pool(base))).toEqual([{ userId: "vinz", partnerId: "joshua" }]);
    expect(assignNames([PAIR], pool({ ...base, enforceHolderToken: true }))).toBeNull();
  });

  it("porteur de token sans crédit : ni porteur ni joueur principal", () => {
    const line: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss", "ter"] };
    const base = {
      playerCredits: new Map([["vinz", 2], ["mouss", 0], ["ter", 2]]),
      bookableHolderIds: holdersOf("mouss"),
    };
    expect(assignNames([line], pool({ ...base, enforceHolderToken: true }))).toBeNull();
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
    const constrained = assignNames(lines, pool({ ...base, enforceHolderToken: true }));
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
    const constrained = assignNames(lines, pool({ ...base, enforceHolderToken: true }));
    const elapsed = performance.now() - start;
    expect(constrained).toBeNull();
    // Garde anti-blocage, pas un benchmark : ≈ 0,3 s mesuré ; sans plafond de pas (5 M pas ≈ 6,6 s) il échouerait.
    expect(elapsed).toBeLessThan(5000);
    expect(assignNames(lines, pool(base))).not.toBeNull();
  });
});
