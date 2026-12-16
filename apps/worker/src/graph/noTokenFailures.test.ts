import { describe, expect, it, vi } from "vitest";
import { noTokenLabel, resolveNoTokenFailures } from "./noTokenFailures.js";
import type { ReservationFailure } from "./state.js";

const failure = (overrides: Partial<ReservationFailure> = {}): ReservationFailure => ({
  sessionId: "s1",
  court: 3,
  slotTime: "18H45",
  slotEndTime: "19H30",
  userId: "stefy",
  partnerId: "hugo",
  reason: "NO_TEAMR_TOKEN_FOR_USER",
  message: noTokenLabel("stefy"),
  rawError: 'MCP tool "reserve_slot" a échoué : NO_TEAMR_TOKEN_FOR_USER',
  ...overrides,
});

describe("noTokenLabel", () => {
  it("formule la consigne au joueur concerné", () => {
    expect(noTokenLabel("Stefy")).toBe("Stefy doit se connecter une fois sur resa-squash");
  });
});

describe("resolveNoTokenFailures", () => {
  it("réécrit le libellé avec le pseudo", async () => {
    const loadNames = vi.fn(async () => ({ stefy: "Stefy" }));

    const { failures, noTokenNames } = await resolveNoTokenFailures([failure()], loadNames);

    expect(failures[0]!.message).toBe("Stefy doit se connecter une fois sur resa-squash");
    expect(noTokenNames).toEqual(["Stefy"]);
    expect(loadNames).toHaveBeenCalledWith(["stefy"]);
  });

  it("ne mute pas les échecs reçus", async () => {
    const input = [failure()];

    await resolveNoTokenFailures(input, async () => ({ stefy: "Stefy" }));

    expect(input[0]!.message).toBe("stefy doit se connecter une fois sur resa-squash");
  });

  it("message TeamR prioritaire, joueur quand même cité", async () => {
    const teamr = "Utilisateur 60fc6be2 non autorisé.";

    const { failures, noTokenNames } = await resolveNoTokenFailures(
      [failure({ message: teamr })],
      async () => ({ stefy: "Stefy" }),
    );

    expect(failures[0]!.message).toBe(teamr);
    expect(noTokenNames).toEqual(["Stefy"]);
  });

  it("un joueur de deux lignes cité une fois", async () => {
    const loadNames = vi.fn(async () => ({ stefy: "Stefy" }));

    const { failures, noTokenNames } = await resolveNoTokenFailures(
      [failure(), failure({ sessionId: "s2", slotTime: "19H30", slotEndTime: "20H15" })],
      loadNames,
    );

    expect(noTokenNames).toEqual(["Stefy"]);
    expect(failures.map((f) => f.message)).toEqual([
      "Stefy doit se connecter une fois sur resa-squash",
      "Stefy doit se connecter une fois sur resa-squash",
    ]);
    expect(loadNames).toHaveBeenCalledWith(["stefy"]);
  });

  it("annuaire partiel : id dans le message, jamais dans la liste", async () => {
    const { failures, noTokenNames } = await resolveNoTokenFailures(
      [failure(), failure({ sessionId: "s2", userId: "seb", message: noTokenLabel("seb") })],
      async () => ({ stefy: "Stefy" }),
    );

    expect(failures[1]!.message).toBe("seb doit se connecter une fois sur resa-squash");
    expect(noTokenNames).toEqual(["Stefy"]);
  });

  it("annuaire indisponible : échecs inchangés, aucun nom", async () => {
    const input = [failure()];

    const { failures, noTokenNames } = await resolveNoTokenFailures(input, async () => {
      throw new Error("resa-squash injoignable");
    });

    expect(failures).toEqual(input);
    expect(noTokenNames).toEqual([]);
  });

  it("aucun refus sans token : pas d'annuaire", async () => {
    const loadNames = vi.fn(async () => ({}));
    const input = [failure({ reason: "SLOT_ALREADY_BOOKED", message: "créneau déjà pris" })];

    const { failures, noTokenNames } = await resolveNoTokenFailures(input, loadNames);

    expect(loadNames).not.toHaveBeenCalled();
    expect(failures).toEqual(input);
    expect(noTokenNames).toEqual([]);
  });
});
