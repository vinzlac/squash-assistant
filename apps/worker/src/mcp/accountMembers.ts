import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { listGroupMembers, listMyGroups, type GroupMember } from "./resaSquash.js";

/**
 * Membres de **tous** les groupes resa-squash du compte, dédoublonnés par userId (le premier
 * groupe listé gagne). Vivier des prête-noms d'une règle : un prête-nom peut venir d'un autre
 * groupe que celui de la règle (ex. Hugo, du groupe du samedi, prête son nom le mardi).
 * Un groupe dont la lecture échoue est ignoré ; seul l'échec de `list_my_groups` est levé.
 */
export async function listAccountGroupMembers(client: Client): Promise<GroupMember[]> {
  const { groups } = await listMyGroups(client);
  const results = await Promise.allSettled(groups.map((g) => listGroupMembers(client, g.groupId)));
  const byId = new Map<string, GroupMember>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const member of result.value.members) {
      if (!byId.has(member.user_id)) byId.set(member.user_id, member);
    }
  }
  return [...byId.values()];
}
