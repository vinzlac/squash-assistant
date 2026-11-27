import { describe, expect, it, vi } from "vitest";

vi.mock("./resaSquash.js", () => ({ listGroupMembers: vi.fn(), listMyGroups: vi.fn() }));

const { fetchUnregisteredPlayerIds } = await import("./accountMembers.js");
const { listGroupMembers, listMyGroups } = await import("./resaSquash.js");

describe("fetchUnregisteredPlayerIds", () => {
  it("réunit les non réinscrits du groupe de la règle et des autres groupes ; statut absent = réservable", async () => {
    vi.mocked(listMyGroups).mockResolvedValueOnce({ groups: [{ groupId: "samedi" }] } as never);
    vi.mocked(listGroupMembers).mockImplementation(async (_client, groupId) =>
      groupId === "mardi"
        ? ({ members: [{ user_id: "tin", isRegistered: false }, { user_id: "vinz", isRegistered: true }] } as never)
        : ({ members: [{ user_id: "robin", isRegistered: false }, { user_id: "hugo" }] } as never),
    );

    const ids = await fetchUnregisteredPlayerIds({} as never, "mardi");

    expect([...ids].sort()).toEqual(["robin", "tin"]);
  });

  it("une source en échec est ignorée", async () => {
    vi.mocked(listMyGroups).mockRejectedValueOnce(new Error("resa-squash KO"));
    vi.mocked(listGroupMembers).mockResolvedValueOnce({ members: [{ user_id: "tin", isRegistered: false }] } as never);

    const ids = await fetchUnregisteredPlayerIds({} as never, "mardi");

    expect([...ids]).toEqual(["tin"]);
  });
});
