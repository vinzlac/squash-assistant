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
