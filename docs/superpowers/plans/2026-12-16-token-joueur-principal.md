# Joueur principal avec token TeamR — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** squash-assistant choisit comme joueur principal d'une ligne TeamR un joueur qui a un token actif, rattrape à la réservation un refus `NO_TEAMR_TOKEN_FOR_USER` (inversion de la paire, puis cascade existante) et affiche des libellés clairs pour `NO_TEAMR_TOKEN_FOR_USER`, `TEAMR_UNAVAILABLE` et `PLAYERS_NOT_ALLOWED`.

**Architecture:** resa-squash expose un outil MCP `list_bookable_holders` (ids seulement, rôle étendu). squash-assistant lit cette liste au plan (best-effort, `null` = inconnue), la passe au moteur créneau par créneau (ADR-039) qui ajoute une contrainte souple « au moins un porteur de token par ligne » (4 modes essayés à nombre de courts égal, repli collant) puis oriente chaque paire ; à la réservation, `NO_TEAMR_TOKEN_FOR_USER` devient une raison de substitution dont le premier candidat est l'inversion des rôles, et les pseudos des joueurs sans token sont résolus une seule fois dans `announce`.

**Tech Stack:** TypeScript, vitest, npm workspaces (`@squash-assistant/worker`) ; Next.js + `mcp-handler` + vitest côté resa-squash.

**Spec:** `docs/superpowers/specs/2026-12-16-token-joueur-principal-design.md` (validée, contraignante ; à lire en entier avant chaque tâche).

## Contraintes globales

- Worktrees : Task 1 dans `/Users/vinz/workspace/resa-squash/.claude/worktrees/mcp-bookable-holders` (branche `feat/mcp-bookable-holders`) ; Tasks 2 à 8 dans `/Users/vinz/workspace/squash-assistant/.claude/worktrees/token-joueur-principal` (branche `feat/token-joueur-principal`).
- Libellé `NO_TEAMR_TOKEN_FOR_USER` (sans message TeamR) : « `<pseudo>` doit se connecter une fois sur resa-squash » (au niveau de `describeRefusal` : l'id à la place du pseudo, réécrit ensuite).
- Libellé `TEAMR_UNAVAILABLE` : « TeamR indisponible au moment de la réservation ».
- Libellé `PLAYERS_NOT_ALLOWED` : « réservation refusée : la clé API de squash-assistant n'a pas le rôle POWER_USER/ADMIN sur resa-squash ».
- Le message TeamR (`details.teamr.message`) reste prioritaire sur tout libellé.
- Ligne joueurs : « ⚠️ `<pseudo>` doit se connecter une fois sur resa-squash. » (un joueur) / « ⚠️ `<pseudo>`, `<pseudo>` doivent se connecter une fois sur resa-squash. » (plusieurs, séparés par `, `).
- Avertissement D4 : `${HOLDER_TOKEN_WARNING_MARK}${userId} n'a pas de token TeamR (lignes de <heures>) : il doit se connecter une fois sur resa-squash avant la réservation.` avec `HOLDER_TOKEN_WARNING_MARK = "⚠️ Token TeamR : "` (lisible tel quel : `humanize` / `displayWarning` ne le retirent pas), heures jointes par `, `.
- Swap affiché « `<heure>` : rôles inversés : `<pseudo nouveau>` joueur principal (pas de token pour `<pseudo ancien>`) » ; motif `formatSubstitution` pour `NO_TEAMR_TOKEN_FOR_USER` : « pas de token TeamR » ; en-tête Telegram « Substitutions pour le `<date>` : ».
- Joueurs nommés par leur pseudo (`playerMessageName`, règle §7 de `docs/spec/regles-fonctionnelles.md`) dans WhatsApp et Telegram, jamais « Prénom Nom » ; seule exception acceptée : le `rawError` brut resa-squash dans Telegram (D7).
- Aucun token TeamR n'est jamais renvoyé, journalisé ni stocké : seulement des identifiants (et pas la liste elle-même dans les logs, seulement sa taille ou la raison du rejet).
- Le joker est toujours partenaire, jamais joueur principal (ADR-024), même s'il figure dans la liste des tokens.
- `bookableHolderIds === null` = liste inconnue (plan sans contrainte, comportement actuel) ; un ensemble vide signifierait « personne n'a de token » : la valeur par défaut partout est `null`.
- Fonctions du moteur pures, sans mutation des entrées (règle du repo, `coding-style`).
- Numéros de ligne : ceux du commit `0b89525` (squash-assistant) et `f95adc6` (resa-squash). Ils se décalent dès qu'une tâche précédente modifie le fichier, notamment `announce.ts` (modifié en Tasks 4, 5 et 6 avant les repères des Tasks 6 et 7 : l.815-837, 838-851, 868, 887-893, 993) : se repérer au code cité, pas au numéro.
- Un test existant qui change de résultat est revu un par un : on ne modifie une attente que si une phrase de la spec le justifie ; sinon arrêter et le signaler.
- Commandes squash-assistant : `npm run db:build` une fois, puis `npm run test -w @squash-assistant/worker -- <fichier>` ; `npm run worker:typecheck` ; en fin de tâche `npm test` (base : 947 verts) et `npm run typecheck`.
- Commandes resa-squash : `npx vitest run <fichier>`, `npx vitest run` (base : 774 verts), `npx tsc --noEmit`, `npm run lint`.
- Commits : un par tâche, format conventionnel, message en français, terminé par la ligne `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Jamais de `git push`, de merge vers `main` ni de déploiement : seulement avec l'accord de Vinz.
- Ordre de déploiement (D8), jamais sans Vinz : resa-squash (Task 1) d'abord, puis squash-assistant ; squash-assistant reste correct sans l'outil (D3, liste `null`). Après le déploiement de resa-squash, vérifier H3 avec `list_bookable_holders`.

## Points de vigilance

1. **Liste mal formée** (`{ userIds: ["api-user", 42] }`, `{ userIds: "api-user" }`, `undefined`) : doit donner `null`, pas un ensemble partiel. Test « forme invalide » (3 variantes) dans la Task 2.
2. **Porteur de token sans crédit** (joueur non réinscrit ou exclu au recalcul, présent dans la liste) : il ne doit ni compter dans l'élagage ni devenir joueur principal. Test « porteur sans crédit » dans la Task 3.
3. **Swap refusé pour une autre raison** (quota du partenaire promu) : la cascade continue (prête-noms puis joker), la ligne garde le refus d'origine `NO_TEAMR_TOKEN_FOR_USER`, et le partenaire n'est **pas** marqué à sec. Test « swap refusé pour quota » dans la Task 5.
4. **Ligne solo refusée faute de token** : le swap vers le second nom est permis, le joker n'est jamais proposé (`lineJoker = null`). Test « ligne solo » dans la Task 5.
5. **Annuaire partiel** (un pseudo trouvé, un autre non) : le message de l'échec retombe sur l'id, mais la ligne du groupe des joueurs et le message d'échec total ne citent que les pseudos résolus, jamais un id brut. Test « annuaire partiel » dans la Task 6 (module) et la Task 7 (message).

---

### Task 1: Outil MCP `list_bookable_holders` (resa-squash)

Worktree : `/Users/vinz/workspace/resa-squash/.claude/worktrees/mcp-bookable-holders`.

**Files:**
- Create: `app/lib/mcp-bookable-holders.ts` (logique de l'outil, testable sans `createMcpHandler` : aucun test de `route.ts` n'existe)
- Create: `app/lib/mcp-bookable-holders.test.ts`
- Modify: `app/api/mcp/route.ts` (enregistrement après `lookup_player_by_phone`, l.533-558)
- Modify: `docs/adr/019-token-joueur-principal.md` (l.38 « Hors périmètre » + nouvelle section « squash-assistant »)
- Modify: `CLAUDE.md` (l.96 liste des outils MCP, l.145 paragraphe « Token du joueur principal »)

**Interfaces:**
- Consumes: `getUserRights(userId): Promise<UserRight[]>` (`app/services/rightsService.ts:58`), `hasExtendedRights(rights)` (`app/lib/booking-horizon.ts:27`), `listUserIdsWithActiveTeamrToken(): Promise<string[]>` (`app/lib/user-teamr-tokens.ts:132`), `mcpToolPayload`, `mcpToolError`, `mcpBookingError`, `AuthExtra` (`app/lib/mcp-booking.ts`), `BookingError`, `BookingErrorReason.PLAYERS_NOT_ALLOWED` (`app/types/booking-errors.ts`).
- Produces: `export async function listBookableHoldersViaMcp(auth: AuthExtra | undefined)` → résultat MCP ; outil `list_bookable_holders`, `inputSchema: {}`, `structuredContent: { userIds: string[] }`. Consommé par la Task 2.

- [ ] **Step 1: Écrire les tests qui échouent** dans `app/lib/mcp-bookable-holders.test.ts` (modèle des mocks : `app/api/licensees/bookable-holders/route.test.ts` ; modèle des assertions : `app/lib/mcp-booking.test.ts:64`). Le résultat est une union (`mcpToolPayload` avec `structuredContent`, `mcpToolError` / `mcpBookingError` avec `isError` et sans `structuredContent`) : ne jamais lire `result.isError` ni `result.structuredContent` directement (`TS2339` au `npx tsc --noEmit`, le tsconfig inclut les tests). Utiliser `'isError' in result`, `toMatchObject`, ou restreindre le type d'abord. Fichier vérifié tel quel (`tsc` sans erreur, 6 tests verts, sur une copie avec l'implémentation de la Step 3) :

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getUserRights } from '@/app/services/rightsService';
import { listUserIdsWithActiveTeamrToken } from '@/app/lib/user-teamr-tokens';
import { UserRight } from '@/app/types/rights';
import { listBookableHoldersViaMcp } from './mcp-bookable-holders';
import type { AuthExtra } from './mcp-booking';

vi.mock('@/app/services/rightsService', () => ({ getUserRights: vi.fn() }));
vi.mock('@/app/lib/user-teamr-tokens', () => ({ listUserIdsWithActiveTeamrToken: vi.fn() }));

const AUTH: AuthExtra = { userId: 'api-user', scope: 'READ_ONLY', teamrToken: 'SECRET-JWT' };
const textOf = (result: { content: { text: string }[] }) => result.content[0].text;

describe('listBookableHoldersViaMcp', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('appelant sans authentification : refus, aucune lecture', async () => {
    const result = await listBookableHoldersViaMcp(undefined);
    expect('isError' in result).toBe(true);
    expect(textOf(result)).toBe('Authentication required.');
    expect(getUserRights).not.toHaveBeenCalled();
    expect(listUserIdsWithActiveTeamrToken).not.toHaveBeenCalled();
  });

  it('appelant non étendu : PLAYERS_NOT_ALLOWED sans lire les tokens', async () => {
    vi.mocked(getUserRights).mockResolvedValue([]);
    const result = await listBookableHoldersViaMcp(AUTH);
    expect('isError' in result).toBe(true);
    expect(JSON.parse(result.content[1].text)).toMatchObject({ reason: 'PLAYERS_NOT_ALLOWED' });
    expect(listUserIdsWithActiveTeamrToken).not.toHaveBeenCalled();
  });

  it.each([UserRight.POWER_USER, UserRight.ADMIN])('rôle étendu %s : renvoie les ids', async (right) => {
    vi.mocked(getUserRights).mockResolvedValue([right]);
    vi.mocked(listUserIdsWithActiveTeamrToken).mockResolvedValue(['a', 'b']);
    const result = await listBookableHoldersViaMcp(AUTH);
    expect('isError' in result).toBe(false);
    expect(result).toMatchObject({ structuredContent: { userIds: ['a', 'b'] } });
  });

  it('aucune valeur de token dans la réponse', async () => {
    vi.mocked(getUserRights).mockResolvedValue([UserRight.ADMIN]);
    vi.mocked(listUserIdsWithActiveTeamrToken).mockResolvedValue(['a']);
    const result = await listBookableHoldersViaMcp(AUTH);
    if (!('structuredContent' in result)) throw new Error('payload attendu');
    expect(Object.keys(result.structuredContent)).toEqual(['userIds']);
    const json = JSON.stringify(result);
    expect(json).not.toContain('access_token');
    expect(json).not.toContain('teamrToken');
    expect(json).not.toContain('SECRET-JWT');
  });

  it('erreur de lecture : message générique sans détail technique', async () => {
    vi.mocked(getUserRights).mockResolvedValue([UserRight.ADMIN]);
    vi.mocked(listUserIdsWithActiveTeamrToken).mockRejectedValue(new Error('db down'));
    const result = await listBookableHoldersViaMcp(AUTH);
    expect('isError' in result).toBe(true);
    expect(textOf(result)).toBe('Liste des joueurs avec token indisponible.');
    expect(JSON.stringify(result)).not.toContain('db down');
    expect(console.error).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Vérifier l'échec**

Run: `npx vitest run app/lib/mcp-bookable-holders.test.ts`
Expected: FAIL (module `./mcp-bookable-holders` introuvable).

- [ ] **Step 3: Implémenter**
  - `listBookableHoldersViaMcp(auth)` : sans `auth?.userId` → `mcpToolError('Authentication required.')`. Puis `try` : `if (!hasExtendedRights(await getUserRights(auth.userId))) return mcpBookingError(new BookingError(BookingErrorReason.PLAYERS_NOT_ALLOWED, 'list_bookable_holders est réservé aux rôles POWER_USER / ADMIN.'), 'Liste des joueurs avec token refusée.')` ; `const userIds = await listUserIdsWithActiveTeamrToken()` ; `return mcpToolPayload(\`${userIds.length} joueur(s) avec un token TeamR actif.\`, { userIds })`. `catch (error)` → `console.error('[mcp] list_bookable_holders :', error)` puis `mcpToolError('Liste des joueurs avec token indisponible.')`.
  - `route.ts` : `server.registerTool('list_bookable_holders', { title: 'Joueurs principaux possibles (token TeamR actif)', description: 'Identifiants des joueurs dont le token TeamR est actif : seuls eux peuvent être joueur principal d’une réservation faite pour autrui (ADR-019). Réservé aux clés POWER_USER / ADMIN. Ne renvoie que des identifiants, jamais de token.', inputSchema: {} }, async (_args, extra) => listBookableHoldersViaMcp(extra.authInfo?.extra as AuthExtra | undefined))` — pas de test de scope (outil de lecture).

- [ ] **Step 4: Vérifier le succès**

Run: `npx vitest run app/lib/mcp-bookable-holders.test.ts && npx tsc --noEmit && npm run lint && npx vitest run`
Expected: PASS ; suite complète 774 + 6 = 780 verts, 0 erreur de types ni de lint.

- [ ] **Step 5: Docs**
  - ADR-019 : l.38, retirer « squash-assistant » du hors périmètre (remplacer par un renvoi à la nouvelle section) ; ajouter `## squash-assistant (2026-12-16)` avant « Limite connue » : l'outil MCP `list_bookable_holders` (même règle que `GET /api/licensees/bookable-holders`, rôle étendu exigé, `PLAYERS_NOT_ALLOWED` sinon, ids seulement) sert à squash-assistant pour choisir un joueur principal avec token ; squash-assistant interprète désormais `NO_TEAMR_TOKEN_FOR_USER` (inversion de la paire, son ADR-041).
  - `CLAUDE.md` l.96 : ajouter `` `list_bookable_holders` (POWER_USER/ADMIN : ids des joueurs à token actif, jamais de token) `` ; l.145 : après la phrase sur `GET /api/licensees/bookable-holders`, « même liste par l'outil MCP `list_bookable_holders` (squash-assistant) ».

- [ ] **Step 6: Commit**

```bash
git add app/lib/mcp-bookable-holders.ts app/lib/mcp-bookable-holders.test.ts app/api/mcp/route.ts docs/adr/019-token-joueur-principal.md CLAUDE.md
git commit -m "feat(mcp): outil list_bookable_holders, joueurs avec un token TeamR actif

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Lecture de la liste des tokens jusqu'au plan

**Files:**
- Modify: `apps/worker/src/mcp/resaSquash.ts` (nouvelle fonction après `listAllReservationsOnDate`, l.196-202)
- Modify: `apps/worker/src/mcp/resaSquash.test.ts`
- Modify: `apps/worker/src/graph/computeJobPlan.ts` (l.35, l.46-55)
- Create: `apps/worker/src/graph/computeJobPlan.test.ts`
- Modify: `apps/worker/src/planning/planJob.ts` (options l.13-18, appel `planSlots` l.102-117)
- Modify: `apps/worker/src/planning/slotPlanner.ts` (`SlotPlannerInput` l.20-39 : champ seul, sans effet dans cette tâche)
- Modify: `apps/worker/src/graph/nodes/bookSlots.test.ts` l.9-15 (mock de `mcp/resaSquash.js` : ajouter `listBookableHolders`, sinon D3 rattrape l'export manquant et les tests passeraient pour une mauvaise raison)

**Interfaces:**
- Consumes: Task 1 (outil `list_bookable_holders`).
- Produces:
  - `listBookableHolders(client: Client): Promise<{ userIds: string[] }>` (`resaSquash.ts`).
  - `export async function fetchBookableHolderIds(client: Client, apiUserId: string): Promise<ReadonlySet<string> | null>` (`computeJobPlan.ts`).
  - `PlanJobPlaySlotsOptions.bookableHolderIds?: ReadonlySet<string> | null` (défaut `null`).
  - `SlotPlannerInput.bookableHolderIds: ReadonlySet<string> | null` (obligatoire ; seul appelant : `planJob.ts`).
  - `computeJobPlan` garde sa signature (le recalcul ADR-039 point 6 relit donc la liste).

- [ ] **Step 1: Écrire les tests qui échouent**
  - `resaSquash.test.ts`, `describe("listBookableHolders")` : `callToolMock.mockResolvedValueOnce({ userIds: ["a"] })` → `callToolMock` appelé avec `({}, "list_bookable_holders")` (pas d'arguments) et résultat `{ userIds: ["a"] }`.
  - `computeJobPlan.test.ts` (nouveau). Mocks : `../mcp/resaSquash.js` (`listAvailability` → `{ availability: [] }`, `listMyReservationsOnDate` → `{ userId: "api-user", reservations: [] }`, `listBookableHolders` → `listBookableHoldersMock`), `../planning/loadPlayerPlaySlots.js` (`loadPlaySlotsConfig` → `{ defaults: { defaultMinPlaySlots: 2, defaultMaxPlaySlots: 2 }, overrides: new Map() }`), `./nodes/announce.js` (`resolveLiveJokerBookerId` → `null`), `../mcp/accountMembers.js` (`fetchUnregisteredPlayerIds` → `new Set()`), `../planning/planJob.js` (`planJobBookings: vi.fn<(...args: unknown[]) => unknown[]>(() => [])`). `deps = { resaSquash: { client: {} }, db: {} } as unknown as GraphDependencies`. Lire le 7ᵉ argument de `planJobBookings` (`options`) par l'import réel : `vi.mocked(planJobBookings).mock.calls[0]![6]` (typé par la vraie signature, 7ᵉ paramètre `playSlotsOptions`). Ne pas écrire `vi.fn(() => [])` puis `mock.calls[0]![6]` sur le `vi.fn` lui-même : `TS2493: Tuple type '[]' of length '0' has no element at index '6'` au `worker:typecheck` (vérifié avec `tsc`). De même, `listBookableHoldersMock` est déclaré `vi.fn<(...args: unknown[]) => Promise<{ userIds: string[] }>>()` (voir `bookSlots.test.ts` plus bas) :
    - `liste valide contenant le titulaire de la clé : passée au plan` → mock résout `{ userIds: ["api-user", "stefy"] }` → `options.bookableHolderIds` égal à `new Set(["api-user", "stefy"])`, `excludedBookerIds` toujours transmis.
    - `outil absent (exception JSON-RPC) : liste inconnue` → mock rejette `new Error("MCP error -32602: Tool list_bookable_holders not found")` → `options.bookableHolderIds` `null`, `console.warn` appelé une fois.
    - `résultat isError : liste inconnue` → mock rejette `new McpToolError("list_bookable_holders", "PLAYERS_NOT_ALLOWED", {}, "refus")` → `null`.
    - `forme invalide : liste inconnue` (3 cas, `it.each`) : `{ userIds: "api-user" }`, `{ userIds: ["api-user", 42] }`, `undefined` → `null` (point de vigilance 1).
    - `liste sans le titulaire de la clé : invraisemblable, liste inconnue` → `{ userIds: ["stefy"] }` → `null`, `console.warn` appelé.
    - `aucun log ne contient la liste` → dans les cas d'avertissement, `JSON.stringify(warnSpy.mock.calls)` ne contient pas `stefy`.
  - `planJob.slotModel.test.ts`, nouveau `describe("planJobBookings — liste des tokens (2026-12-16)")` : `liste null : plan identique à sans option` → `namedLines(planJobBookings(rule({ jokerBookerId: JOKER }), "2026-11-10", VOTES, [SEB], allCourtsFree(), null, { ...PREFS, bookableHolderIds: null }))` égal au même appel sans `bookableHolderIds` (passe déjà ; garde-fou de non-régression).

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/mcp/resaSquash.test.ts src/graph/computeJobPlan.test.ts`
Expected: FAIL (`listBookableHolders` et `fetchBookableHolderIds` n'existent pas).

- [ ] **Step 3: Implémenter**
  - `listBookableHolders(client)` : `callTool(client, "list_bookable_holders")`, commentaire : ids seulement, D3 côté appelant.
  - `fetchBookableHolderIds` : `try` → `const ids = (await listBookableHolders(client))?.userIds` ; forme valide = `Array.isArray(ids) && ids.every((id) => typeof id === "string")` ; invalide → `console.warn("[computeJobPlan] liste des joueurs avec token invalide : plan sans contrainte de token")` et `null` ; `!ids.includes(apiUserId)` → `` console.warn(`[computeJobPlan] liste des joueurs avec token sans le titulaire de la clé (${ids.length} ids) : plan sans contrainte de token`) `` (template literal, accents graves : entre guillemets doubles, le log contiendrait littéralement `${ids.length}`) et `null` ; sinon `new Set(ids)`. `catch (err)` → `console.warn("[computeJobPlan] liste des joueurs avec token indisponible : plan sans contrainte de token", err instanceof Error ? err.message : String(err))` et `null`. Commentaire : même principe best-effort que `fetchUnregisteredPlayerIds` ; le rattrapage à la réservation (D5) reste le filet.
  - `computeJobPlan` : après l.35, `const bookableHolderIds = await fetchBookableHolderIds(deps.resaSquash.client, apiUserId);` puis options `{ ...playSlots, excludedBookerIds, bookableHolderIds }`.
  - `planJob.ts` : champ documenté dans `PlanJobPlaySlotsOptions` (« `null` ou absent = liste inconnue, simulateur compris ; un ensemble vide voudrait dire que personne n'a de token ») ; `bookableHolderIds: playSlotsOptions?.bookableHolderIds ?? null` dans l'appel `planSlots`.
  - `slotPlanner.ts` : champ `bookableHolderIds: ReadonlySet<string> | null` dans `SlotPlannerInput` avec la même doc.
  - `bookSlots.test.ts` l.9-15 : `const listBookableHoldersMock = vi.fn<(...args: unknown[]) => Promise<{ userIds: string[] }>>();` déclaré avec les autres mocks, `listBookableHolders: (...args: unknown[]) => listBookableHoldersMock(...args)` dans la fabrique, et un `beforeEach` de premier niveau (hors de tout `describe`) : `listBookableHoldersMock.mockReset().mockRejectedValue(new Error("liste non fournie par ce test"));`. Le typage `(...args: unknown[]) => …` est obligatoire : un `vi.fn(async (): Promise<…> => { throw … })` appelé avec `...args` donne `TS2556: A spread argument must either have a tuple type or be passed to a rest parameter` au `worker:typecheck` (vérifié avec `tsc`, vitest 4.1.10). Défaut explicite = liste inconnue (`null`) : les tests existants gardent exactement le plan actuel ; les tests de la Task 4 fixent leur propre valeur.

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker -- src/mcp/resaSquash.test.ts src/graph/computeJobPlan.test.ts src/planning/planJob.slotModel.test.ts src/graph/nodes/bookSlots.test.ts && npm run worker:typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/mcp/resaSquash.ts apps/worker/src/mcp/resaSquash.test.ts apps/worker/src/graph/computeJobPlan.ts apps/worker/src/graph/computeJobPlan.test.ts apps/worker/src/planning/planJob.ts apps/worker/src/planning/slotPlanner.ts apps/worker/src/planning/planJob.slotModel.test.ts apps/worker/src/graph/nodes/bookSlots.test.ts
git commit -m "feat(worker): lecture best-effort des joueurs avec token TeamR au plan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Contrainte du porteur de token et orientation des paires

**Files:**
- Modify: `apps/worker/src/planning/slotNames.ts` (`NamePool` l.28-37, `enoughCapacity` l.73-80, `search` l.139-157, retour l.159, commentaire d'en-tête l.1-15)
- Modify: `apps/worker/src/planning/slotNames.test.ts` (helper `pool()` l.5-11 : défauts `bookableHolderIds: null, maxUncoveredLines: Number.POSITIVE_INFINITY`, exigés par le typecheck qui couvre les tests)
- Modify: `apps/worker/src/planning/slotPlanner.ts` (`pool()` l.152-157 : transmet `bookableHolderIds: input.bookableHolderIds, maxUncoveredLines: Number.POSITIVE_INFINITY` ; les modes viennent en Task 4)

**Interfaces:**
- Consumes: Task 2 (`SlotPlannerInput.bookableHolderIds`).
- Produces: `NamePool.bookableHolderIds: ReadonlySet<string> | null` et `NamePool.maxUncoveredLines: number` (0 = contraint, `Infinity` = libre ; booléen `enforceHolderToken` avant D9, Task 9). `assignNames(lines, pool)` garde sa signature. Règles : (a) si `maxUncoveredLines === 0 && bookableHolderIds !== null`, une paire n'est retenue que si l'un des deux est dans la liste et n'est pas `pool.jokerId` ; (b) dans tous les modes, après la recherche, une ligne dont le `userId` n'est pas dans la liste et dont le `partnerId` y est (et n'est pas le joker) est inversée ; (c) liste `null` → comportement actuel.

- [ ] **Step 1: Écrire les tests qui échouent** — nouveau `describe("assignNames — joueur principal avec token (2026-12-16)")` dans `slotNames.test.ts`, avec `const PAIR: LineToName = { slotTime: "18H45", onCourt: ["vinz", "mouss"], present: ["vinz", "mouss"] }` :
  - `orientation : seul le second a un token, il devient joueur principal` → `assignNames([PAIR], pool({ bookableHolderIds: new Set(["mouss"]) }))` égal à `[{ userId: "mouss", partnerId: "vinz" }]` (sans contrainte : orientation appliquée aussi en mode sans contrainte) ; idem avec `maxUncoveredLines: 0`.
  - `réservataire prioritaire sans token, partenaire avec token : inversés` → `onCourt: ["mouss", "vinz"]`, `priorityBookers: ["vinz"]`, liste `{"mouss"}` → `[{ userId: "mouss", partnerId: "vinz" }]` ; même entrée avec liste `null` → `[{ userId: "vinz", partnerId: "mouss" }]` (liste `null` : comportement actuel inchangé).
  - `paire sans porteur écartée au profit d'un prête-nom avec token` → `lenders: [{ id: "seb", credits: 2 }]`, liste `{"seb"}`, `maxUncoveredLines: 0` → `[{ userId: "seb", partnerId: "vinz" }]`.
  - `paire sans porteur écartée au profit d'un autre votant présent avec token` → `present: ["vinz", "mouss", "ter"]`, `playerCredits` avec `ter: 2`, liste `{"ter"}`, contrainte → `[{ userId: "ter", partnerId: "vinz" }]`.
  - `ligne solo : un autre votant avec token devient joueur principal` → `[SOLO]`, liste `{"mouss"}`, contrainte → `[{ userId: "mouss", partnerId: "tin" }]`.
  - `joker jamais joueur principal, même s'il a un token` → `playerCredits: new Map([["vinz", 2], ["mouss", 0]])`, `jokerId: "joshua"`, liste `{"joshua"}` : sans contrainte → `[{ userId: "vinz", partnerId: "joshua" }]` ; avec contrainte → `null`.
  - `porteur de token sans crédit : ni porteur ni joueur principal` (vigilance 2) → `playerCredits: new Map([["vinz", 2], ["mouss", 0], ["ter", 2]])`, `present: ["vinz", "mouss", "ter"]`, liste `{"mouss"}` : contrainte → `null` ; sans contrainte → aucun `userId` égal à `"mouss"`.
  - `élagage : capacité des porteurs insuffisante, coupé d'emblée` → 6 lignes (3 créneaux `18H45`, `19H30`, `20H15` × 2 courts), `present`/`onCourt` parmi `a,b,c,d,e,f` (crédits 2 chacun), liste `{"a"}`, contrainte : `assignNames(...)` vaut `null` et `performance.now()` écoulé `< 1000` ms ; même entrée sans contrainte : non `null` (le cas est bien faisable sans D2). Ce cas ne mesure pas la recherche : `enoughHolderCapacity` le coupe à la racine (capacité 2 < 6 lignes, 0 ms).
  - `durée bornée : cas défavorable, recherche contrainte jusqu'au plafond de pas` → 8 lignes (4 créneaux `18H45`, `19H30`, `20H15`, `21H00` × 2 courts), 10 joueurs `a`…`j` à 2 crédits chacun, liste `{"a", "b", "c", "d"}`, `c` présent (`present`/`onCourt`) seulement au dernier créneau : l'élagage ne coupe rien (capacité 8 ≥ 8) et la recherche va jusqu'à `MAX_SEARCH_STEPS`. Contrainte : `null` et durée `< 1000` ms (mesuré ≈ 230 ms sur le code de ce plan ; borne large pour la CI) ; même entrée sans contrainte : non `null`.
  - Coût à retenir (à reprendre dans l'ADR-041, Task 8) : un créneau peut coûter jusqu'à 2 recherches contraintes (sans puis avec joker) par nombre de courts essayé, ≈ 0,2 s chacune au pire, donc ≈ 1 s au pire par créneau tant que le repli collant n'est pas pris.

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/slotNames.test.ts`
Expected: FAIL (champs inconnus au typecheck de l'éditeur ; à l'exécution, orientation et contrainte absentes).

- [ ] **Step 3: Implémenter dans `assignNames`**

```ts
const holders = pool.bookableHolderIds;
const enforced = pool.maxUncoveredLines === 0 && holders !== null;
const carriesToken = (id: string) => holders !== null && id !== pool.jokerId && holders.has(id);
// Élagage : chaque ligne restante a besoin d'un porteur ; un porteur sert au plus min(crédits, lignes).
// Borne nécessaire : ne coupe jamais une branche faisable, donc ne change pas le résultat (hors plafond
// de pas, qu'elle fait atteindre moins souvent). On parcourt le pool (`credits`, une dizaine de noms),
// pas la liste des porteurs du club, à chacun des pas de la recherche.
const enoughHolderCapacity = (from: number): boolean => {
  if (!enforced) return true;
  const remaining = lines.length - from;
  let capacity = 0;
  for (const [id, c] of credits) if (carriesToken(id)) capacity += Math.min(c, remaining);
  return capacity >= remaining;
};
```

Dans `search` : `if (steps > MAX_SEARCH_STEPS || !enoughCapacity(index) || !enoughHolderCapacity(index)) return false;` et, dans la boucle des paires, `if (enforced && !carriesToken(a.id) && !carriesToken(b.id)) continue;` avant `take`. Orientation au retour, sans muter `result` :

```ts
const orient = (line: NamedLine): NamedLine =>
  holders !== null && !holders.has(line.userId) && line.partnerId !== pool.jokerId && holders.has(line.partnerId)
    ? { userId: line.partnerId, partnerId: line.userId }
    : line;
return search(0) ? result.map(orient) : null;
```

Mettre à jour le commentaire d'en-tête (orientation après la recherche, avant l'ordre des `priorityBookers` ; le joker reste partenaire) et la doc des deux champs de `NamePool`. `slotPlanner.ts` : `pool()` transmet `bookableHolderIds: input.bookableHolderIds, maxUncoveredLines: Number.POSITIVE_INFINITY`.

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker -- src/planning/ && npm run worker:typecheck`
Expected: PASS (tests existants de `slotNames`, `planJob*` et `scenarios.regression` inchangés : liste `null` partout).

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/planning/slotNames.ts apps/worker/src/planning/slotNames.test.ts apps/worker/src/planning/slotPlanner.ts
git commit -m "feat(worker): joueur principal avec token, contrainte et orientation des paires

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Quatre modes du planificateur, repli collant et avertissements D4

**Files:**
- Modify: `apps/worker/src/planning/slotPlanner.ts` (`pool()` l.152-157, drapeaux l.169, boucle des modes l.199-208, avertissements l.242-249, `SlotPlan` l.55-59 et retours l.159 et l.249 pour `holderTokenEnforced`, commentaire d'en-tête l.8-18)
- Create: `apps/worker/src/planning/slotPlanner.holderToken.test.ts` (fichier à part : il espionne `assignNames` par `vi.mock("./slotNames.js")`, ce qui toucherait tous les tests d'un fichier partagé)
- Modify: `apps/worker/src/planning/planJob.slotModel.test.ts` (ajouts dans le `describe` créé en Task 2)
- Modify: `apps/worker/src/planning/slotPlanGroups.ts` (`PlanGroupsInput` l.27-35, `lineWarnings` l.84-97 : motif « pas de token » au lieu de « plafond … atteint », I3, seulement si `input.plan.holderTokenEnforced`, I-2)
- Modify: `apps/worker/src/planning/planJob.ts` (appel `toBookingPlanGroups` l.119-127 : transmet `bookableHolderIds`)
- Modify: `apps/worker/src/graph/nodes/bookSlots.ts` (l.43-49 et l.82)
- Modify: `apps/worker/src/graph/nodes/bookSlots.test.ts`
- Modify: `apps/worker/src/graph/nodes/announce.ts` (`buildVoteBookingSynthesis` l.638 et l.649 seulement : avertissements D4 retirés de la synthèse, M1)
- Modify: `apps/worker/src/graph/nodes/announce.test.ts` (`describe("buildVoteBookingSynthesis")`, l.416)

**Interfaces:**
- Consumes: Task 3 (`NamePool.maxUncoveredLines`, orientation).
- Produces: `export const HOLDER_TOKEN_WARNING_MARK = "⚠️ Token TeamR : "` (`slotPlanner.ts`) ; `planSlots` garde sa signature ; `SlotPlan.holderTokenEnforced: boolean` (obligatoire ; `true` seulement si la liste est connue et qu'aucun repli n'a été pris, donc si les noms finaux viennent tous d'une recherche contrainte ; `false` pour une liste `null`, après un repli et pour un plan sans joueur (retour anticipé) ; sans ligne du tout il est sans effet ; seul producteur : `planSlots`, seul lecteur : `lineWarnings` via `PlanGroupsInput.plan`) ; `PlanGroupsInput.bookableHolderIds: ReadonlySet<string> | null` (obligatoire ; seul appelant : `planJob.ts`) ; `SlotPlan.warnings` contient au plus un avertissement D4 par joueur principal sans token, calculé sur le plan final, après les avertissements existants. Ces avertissements commencent par la marque, donc `toBookingPlanGroups` (`slotPlanGroups.ts:158-167`) les classe en notes générales de l'heure d'ancrage. Aucun champ ajouté aux lignes : elles restent hors du lot à risque (ADR-039).

- [ ] **Step 1: Écrire les tests qui échouent**
  - `slotPlanner.holderToken.test.ts` : `vi.mock("./slotNames.js", async (importOriginal) => { const actual = await importOriginal<typeof import("./slotNames.js")>(); return { ...actual, assignNames: vi.fn(actual.assignNames) }; })` ; journal `calls = vi.mocked(assignNames).mock.calls.map(([lines, pool]) => ({ slot: lines.at(-1)!.slotTime, enforce: pool.maxUncoveredLines === 0, joker: pool.jokerId }))`. Helper `input(o)` : `availableSlots` courts 4 et 3 à `18H45`, `19H30`, `20H15` ; `playerPlaySlots: new Map()` ; `maxCourtsPerSlot: 2`, `maxPlayersPerCourt: 2`, `preferMinPlayersPerCourt: false`, `courtPriority: [4, 3, 2, 1]`, `availabilityWindowHours: 3`, `maxDailyReservationsPerPlayer: 2`, `priorityBookers: []`, `lenderIds: []`, `jokerBookerId: null`, ensembles vides, `bookableHolderIds: null`.
    - `ordre des modes : contrainte sans joker, contrainte avec joker, puis sans contrainte` → arrivées `vinz`, `mouss` à `18H45`, `jokerBookerId: "joshua"`, liste `{"api"}` : `calls` égal à `[{ slot: "18H45", enforce: true, joker: null }, { slot: "18H45", enforce: true, joker: "joshua" }, { slot: "18H45", enforce: false, joker: null }, { slot: "19H30", enforce: false, joker: null }]` (le dernier élément prouve le repli collant : aucune recherche contrainte après un repli).
    - `contrainte avec joker préférée à sans contrainte` → `vinz` (liste `{"vinz"}`) et `mouss` (`nameBlockedIds: {"mouss"}`) à `18H45`, joker `joshua`, `availableSlots` réduit au court 4 à `18H45` : `calls` du créneau `18H45` = `[{enforce: true, joker: null}, {enforce: true, joker: "joshua"}]` ; ligne `{ userId: "vinz", partnerId: "joshua" }` ; aucun avertissement commençant par la marque.
    - `pas de repli quand tous les modes d'un nombre de courts échouent` → `a`, `b`, `c`, `d` à `18H45`, liste `{"a"}`, `nameBlockedIds: {"c", "d"}`, pas de joker : le premier appel journalisé pour `slot: "19H30"` a `enforce: true`.
    - `un seul avertissement par joueur, avec ses heures` → premier scénario : avertissements commençant par `HOLDER_TOKEN_WARNING_MARK` égaux à `["⚠️ Token TeamR : vinz n'a pas de token TeamR (lignes de 18H45, 19H30) : il doit se connecter une fois sur resa-squash avant la réservation."]`.
    - `liste null : aucun appel contraint, aucun avertissement` → premier scénario avec `bookableHolderIds: null` : tous les `enforce` à `false`, aucune marque.
    - `aucun court perdu à cause de la contrainte` → premier scénario : nombre de lignes avec liste `{"api"}` = avec liste `null` (2).
    - `mode final exposé : holderTokenEnforced` (I-2) → premier scénario (repli) : `false` ; scénario « contrainte avec joker préférée » (aucun repli) : `true` ; liste `null` : `false`.
  - `planJob.slotModel.test.ts` (scénario validé du 2026-11-10, `rule({ jokerBookerId: JOKER })`, `VOTES`, `[SEB]`, liste `new Set(["api-user", MOUSS])`) :
    - `liste connue : mêmes courts que sans liste` → `courtSlots(groups)` égal à `["C3 19H30", "C3 20H15", "C4 18H45", "C4 19H30", "C4 20H15"]`.
    - `orientation sur le plan validé` → `namedLines(groups)` égal à `["18H45 C4 mouss+vinz", "19H30 C3 tin+seb", "19H30 C4 vinz+ter", "20H15 C3 tin+seb", "20H15 C4 mouss+ter"]` (la contrainte est infaisable à 19H30, deux courts pour un seul porteur : repli, puis noms d'ADR-039 orientés).
    - `avertissements D4 calculés sur le plan final` → avertissements à marque (toutes heures) triés égaux à `["⚠️ Token TeamR : tin n'a pas de token TeamR (lignes de 19H30, 20H15) : …", "⚠️ Token TeamR : vinz n'a pas de token TeamR (lignes de 19H30) : …"]` (phrase complète des contraintes globales) ; pour chaque avertissement, les heures citées = les `slotTime` des lignes finales dont il est `userId`.
    - `lignes D4 hors lot à risque` → chaque ligne a pour clés un sous-ensemble de `["sessionId", "userId", "partnerId", "startDate", "court", "slotTime", "slotEndTime", "groupId"]` (aucun marqueur que `reserveRiskyFirst` pourrait lire).
    - `prête-nom choisi pour son token : motif « pas de token », pas « plafond »` (I3) → `rule()`, votes `{ "18H45": [VINZ, MOUSS] }`, `[SEB]`, `allCourtsFree()`, `{ ...PREFS, bookableHolderIds: new Set(["api-user", SEB]) }` : une ligne au nom de `seb` à `18H45` ; les avertissements de l'heure contiennent `Court <n> (18H45) : aucun joueur du court n'a de token TeamR — réservation au nom du prête-nom seb.` et aucun ne contient `plafond` (plan contraint de bout en bout, `holderTokenEnforced` vrai : simulé au round 2). Même entrée avec `bookableHolderIds: null` : aucune ligne au nom de `seb`, aucun avertissement `token`. Et le scénario du 2026-11-10 (liste `{"api-user", MOUSS}`) garde ses notes de prête-nom actuelles (`seb` n'a pas de token, et le plan s'y termine en repli : motif inchangé).
    - Cas I-2 : prefs `P3 = { defaults: { defaultMinPlaySlots: 3, defaultMaxPlaySlots: 3 }, overrides: new Map() }`, `rule({ jokerBookerId: JOKER })` (plafond 2), votes `{ "18H45": [VINZ, MOUSS] }`, `allCourtsFree()`. Note de ligne du motif token = `aucun joueur du court n'a de token TeamR` ; les avertissements D4 (`n'a pas de token TeamR`) ne comptent pas.
      - `joker dans la liste, plafond atteint : motif « plafond », pas « token »` → lenders `[]`, `{ ...P3, bookableHolderIds: new Set(["api-user", JOKER]) }` : au moins une note `réservation au nom du joker joshua` contenant `plafond 2 résas/jour` ; aucune note ne contient `aucun joueur du court n'a de token TeamR` ; les notes de ligne (hors marque D4) sont égales à celles de la même entrée avec `bookableHolderIds: null`. (Le joker ne satisfait jamais D2 : la recherche contrainte échoue, le plan passe en repli.)
      - `prête-nom avec token nommé après le repli : motif « plafond »` → lenders `[SEB]`, `{ ...P3, bookableHolderIds: new Set(["api-user", SEB]) }` : lignes nommées (simulées au round 2 sur le code du plan) `18H45 vinz+mouss`, `19H30 seb+vinz`, `20H15 seb+mouss` ; les notes `réservation au nom du prête-nom seb` contiennent `plafond 2 résas/jour` ; aucune ne contient `aucun joueur du court n'a de token TeamR`. Si les lignes obtenues diffèrent, garder l'assertion sur les notes et signaler l'écart (ne pas changer l'attente sans justification de la spec).
  - `bookSlots.test.ts`, `describe("createBookSlotsNode — résumé Telegram")` :
    - `avertissement D4 dans le message du plan (liste connue)` → `listMyReservationsOnDateMock.mockResolvedValue({ userId: "api", reservations: [] })`, `listBookableHoldersMock.mockResolvedValue({ userIds: ["api"] })` : le message contient `⚠️ Token TeamR : Vincent Lacoste n'a pas de token TeamR (lignes de 18H45, 19H30) : il doit se connecter une fois sur resa-squash avant la réservation.` (nom résolu par `humanize`, id `vincent` absent de cette ligne).
    - `aucun avertissement D4 avec une liste inconnue` → défaut du mock (rejet, Task 2) : le message ne contient pas `Token TeamR`.
    - Le défaut (rejet) est remis avant chaque test par le `beforeEach` de premier niveau de la Task 2 : rien à ajouter dans ce `describe`.
  - `announce.test.ts`, `describe("buildVoteBookingSynthesis")` (M1) : `synthèse après réservation : pas d'avertissement D4 périmé` → un groupe dont `plan.warnings` contient un avertissement commençant par `HOLDER_TOKEN_WARNING_MARK` et un avertissement ordinaire : le texte ne contient pas `Token TeamR` et contient toujours l'avertissement ordinaire (pour un groupe avec lignes comme pour un groupe sans ligne).

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/slotPlanner.holderToken.test.ts src/planning/planJob.slotModel.test.ts src/graph/nodes/bookSlots.test.ts`
Expected: FAIL (`HOLDER_TOKEN_WARNING_MARK` inexistant, aucun appel contraint, aucun avertissement).

- [ ] **Step 3: Implémenter**

Modes et repli collant (remplace l.199-208 et la fabrique `pool`) :

```ts
interface NamingMode { enforceHolderToken: boolean; withJoker: boolean }
/** D4 : à nombre de courts égal, la contrainte du token passe avant le joker, le joker avant le repli. */
const NAMING_MODES: readonly NamingMode[] = [
  { enforceHolderToken: true, withJoker: false },
  { enforceHolderToken: true, withJoker: true },
  { enforceHolderToken: false, withJoker: false },
  { enforceHolderToken: false, withJoker: true },
];
// …
let holderTokenEnforced = input.bookableHolderIds !== null;
// dans la boucle des k :
const modes = NAMING_MODES.filter(
  (m) => (!m.enforceHolderToken || holderTokenEnforced) && (m.withJoker ? jokerId !== null : !usesJoker),
);
for (const mode of modes) {
  const names = assignNames(candidate, pool(mode));
  if (names) {
    accepted = { courts, seats, names };
    usesJoker = mode.withJoker;
    // Collant : seule une solution acceptée sans contrainte fait passer en repli.
    holderTokenEnforced = mode.enforceHolderToken;
    break;
  }
}
```

`pool(mode)` : `jokerId: mode.withJoker ? jokerId : null`, `bookableHolderIds: input.bookableHolderIds`, `maxUncoveredLines: mode.enforceHolderToken ? 0 : Infinity` (D9 : en repli, plus petit budget fini par dichotomie, puis `Infinity`). Après la boucle des joueurs sous leur minimum (l.242-248), `warnings.push(...holderTokenWarnings(planned, input.bookableHolderIds))` : fonction pure qui regroupe, dans l'ordre des créneaux, les heures des lignes dont le `userId` n'est pas dans la liste et produit la phrase des contraintes globales (`[]` si liste `null`). Mode final (I-2) : `SlotPlan.holderTokenEnforced` = la valeur du drapeau collant à la fin de la boucle (les noms finaux sont tous recopiés de la dernière solution acceptée, `slotPlanner.ts:240-242`, donc ils viennent tous d'une recherche contrainte si et seulement si le drapeau est resté vrai) ; retour final `{ slots: planned, effectiveMinutes: effective, warnings, holderTokenEnforced }` et retour anticipé « aucun joueur » (l.159) avec `holderTokenEnforced: false`. Commentaire d'en-tête : D2/D4.

`slotPlanGroups.ts` (I3, I-2) : champ `bookableHolderIds: ReadonlySet<string> | null` dans `PlanGroupsInput` (même doc qu'en Task 2) ; `planJob.ts` le transmet (`playSlotsOptions?.bookableHolderIds ?? null`). Le mode final se lit dans `input.plan.holderTokenEnforced` (`plan` est déjà dans `PlanGroupsInput` : pas de champ en plus). Dans `lineWarnings`, avant le motif « plafond » : si `input.plan.holderTokenEnforced`, qu'aucun joueur du court (`players`) n'est dans la liste et que le nom de substitution de la note (prête-nom ou autre votant ; jamais le joker, qui ne porte pas de token au sens de D2) y figure, le motif devient `aucun joueur du court n'a de token TeamR` (le nom a été choisi par la contrainte D2, pas par le plafond) ; sinon (liste `null`, plan en repli, joker) → motif actuel. Les motifs « joueur seul » et « pas réinscrit pour la saison » gardent la priorité. En repli, les noms viennent tous d'une recherche sans contrainte : le token n'a choisi personne, le motif « plafond » reste exact.

`bookSlots.ts` : après `humanize` (l.66), `const holderTokenWarnings = bookingPlanGroups.flatMap((g) => g.plan.warnings.filter((w) => w.startsWith(HOLDER_TOKEN_WARNING_MARK))).map(humanize);` et l.82 `const alerts = [...capacityWarnings, ...holderTokenWarnings]` pour construire `warningsBlock` (même forme `${alerts.join("\n")}\n\n`).

`announce.ts` `buildVoteBookingSynthesis` (M1) : l.638 et l.649, lire `g.plan.warnings.filter((w) => !w.startsWith(HOLDER_TOKEN_WARNING_MARK))` au lieu de `g.plan.warnings` (la synthèse part après la réservation : « avant la réservation » y serait périmé ; la spec ne prévoit l'avertissement D4 que dans le Telegram du plan et l'UI).

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker && npm run worker:typecheck`
Expected: PASS (dont `scenarios.regression.test.ts` inchangé).

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/planning/slotPlanner.ts apps/worker/src/planning/slotPlanner.holderToken.test.ts apps/worker/src/planning/planJob.slotModel.test.ts apps/worker/src/planning/slotPlanGroups.ts apps/worker/src/planning/planJob.ts apps/worker/src/graph/nodes/bookSlots.ts apps/worker/src/graph/nodes/bookSlots.test.ts apps/worker/src/graph/nodes/announce.ts apps/worker/src/graph/nodes/announce.test.ts
git commit -m "feat(worker): contrainte souple du token au plan, repli collant et avertissements

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Rattrapage `NO_TEAMR_TOKEN_FOR_USER` par inversion de la paire

**Files:**
- Modify: `apps/worker/src/planning/jokerSubstitution.ts` (l.21-26, l.83-89, l.102-138, l.140-149, l.152-162)
- Modify: `apps/worker/src/planning/jokerSubstitution.test.ts`
- Modify: `apps/worker/src/graph/riskyFirstReservation.ts` (import l.1, `refusedNames` l.51)
- Modify: `apps/worker/src/graph/riskyFirstReservation.test.ts`
- Modify: `apps/worker/src/graph/announceNotes.ts` (import l.1, l.49)
- Modify: `apps/worker/src/graph/announceNotes.test.ts`
- Modify: `apps/worker/src/graph/nodes/announce.ts` (`trySubstitution` l.486-494 uniquement)
- Modify: `apps/worker/src/graph/nodes/announce.test.ts` (dans `describe("reserveAllForReal — joker (ADR-024)")`, l.910, helpers `booking`, `refusal`, `deps`)

**Interfaces:**
- Consumes: rien (indépendant du plan).
- Produces:
  - `export const NO_TEAMR_TOKEN_FOR_USER = "NO_TEAMR_TOKEN_FOR_USER"` ; `SUBSTITUTABLE_REASONS` le contient ; `export function isReplanReason(reason: string | null | undefined): boolean` (`PLAYER_NOT_REGISTERED`, `PLAYER_BOOKING_LIMIT_REACHED` seulement).
  - `BookingSubstitutionCandidate.kind` et `JokerSubstitution.kind` : `"substitute" | "joker" | "swap"` (swap : `replaced`/`replacedUserId` = ancien joueur principal, `by`/`jokerBookerId` = nouveau).
  - `bookingSubstitutionCandidates(input: SubstitutionCandidateInput & { substituteIds: readonly string[]; reason?: string | null })`.
  - `formatSubstitution` gère `swap` et le motif `NO_TEAMR_TOKEN_FOR_USER`.
  - Appelants de `isSubstitutableReason` : `announce.ts:486` garde `isSubstitutableReason` ; `riskyFirstReservation.ts:51` et `announceNotes.ts:49` passent à `isReplanReason`.

- [ ] **Step 1: Écrire les tests qui échouent**
  - `jokerSubstitution.test.ts` :
    - `NO_TEAMR_TOKEN_FOR_USER est substituable mais ne déclenche pas de recalcul` → `isSubstitutableReason("NO_TEAMR_TOKEN_FOR_USER")` `true` ; `isReplanReason("NO_TEAMR_TOKEN_FOR_USER")` `false` ; `isReplanReason("PLAYER_NOT_REGISTERED")` et `("PLAYER_BOOKING_LIMIT_REACHED")` `true` ; `isReplanReason(null)` `false`.
    - `pas de token pour le joueur principal : l'inversion en tête, puis la cascade d'un titulaire refusé` → `{ userId: A, partnerId: B, jokerBookerId: JOKER, blamedIds: [A], substituteIds: ["seb"], reason: "NO_TEAMR_TOKEN_FOR_USER" }` égal à `[{ replaced: A, by: B, kind: "swap", userId: B, partnerId: A }, { replaced: A, by: "seb", kind: "substitute", userId: "seb", partnerId: B }, { replaced: A, by: JOKER, kind: "joker", userId: B, partnerId: JOKER }]`.
    - `partenaire joker : pas d'inversion` → `partnerId: JOKER`, même raison → aucun candidat `kind: "swap"`, aucun candidat avec `userId: JOKER`.
    - `PLAYER_NOT_REGISTERED du joueur principal : pas d'inversion` → `reason: "PLAYER_NOT_REGISTERED"`, `blamedIds: [A]` → aucun `swap`.
    - `formatSubstitution : rôles inversés` → `{ sessionId: "s", slotTime: "18H45", replacedUserId: A, jokerBookerId: B, kind: "swap", reason: "NO_TEAMR_TOKEN_FOR_USER" }` avec `(id) => id.toUpperCase()` → `"18H45 : rôles inversés : PLAYER-B joueur principal (pas de token pour PLAYER-A)"`.
    - `formatSubstitution : motif pas de token TeamR` → même entrée avec `kind: "substitute"` → contient `(pas de token TeamR) → réservé au nom du prête-nom`.
  - `riskyFirstReservation.test.ts` : `refus NO_TEAMR_TOKEN_FOR_USER : pas de recalcul` → `WITH_JOKER`, `reserveLines` rend pour le premier lot un échec de `C3_1930_JOKER` avec `reason: "NO_TEAMR_TOKEN_FOR_USER"` (adapter le résultat de `outcome()` par `.map` sur `failures`), `riskyNameIds: new Set(["joshua"])` → `deps.replan` non appelé ; la ligne figure dans `failures` du résultat.
  - `announceNotes.test.ts` : `refus sans token : pas compté comme prête-nom manquant` → `failures: [failure({ reason: "NO_TEAMR_TOKEN_FOR_USER" })]`, `unresolvedVoters: []`, `toPlayersGroup: true` → `capacityNote` égal à `"\n\n⚠️ Tous les créneaux n'ont pas pu être réservés."`.
  - `announce.test.ts`, `describe("reserveAllForReal — joker (ADR-024)")` :
    - `pas de token pour le joueur principal : rôles inversés, sans le mettre à sec` → `reserveSlot` : rejet `refusal("NO_TEAMR_TOKEN_FOR_USER")`, puis succès, puis succès ; lignes `booking()` et `booking({ sessionId: "s2", court: 3, partnerId: "player-c" })`, joker `JOKER` → `substitutions` égal à `[{ sessionId: "s1", slotTime: "18H45", replacedUserId: "player-a", jokerBookerId: "player-b", kind: "swap", reason: "NO_TEAMR_TOKEN_FOR_USER" }]` ; 2ᵉ appel `reserveSlot` avec `userId: "player-b", partnerId: "player-a"` ; 3ᵉ appel avec `userId: "player-a", partnerId: "player-c"` (joueur retenté : pas dans `credits.exhausted`).
    - `PLAYER_NOT_REGISTERED du joueur principal : pas d'inversion` → rejet `refusal("PLAYER_NOT_REGISTERED", { players: [{ userId: "player-a" }] })` puis succès → aucun appel `reserveSlot` avec `{ userId: "player-b", partnerId: "player-a" }` ; substitution `kind: "joker"`.
    - `swap refusé pour quota : la cascade continue, refus d'origine gardé` (vigilance 3) → `reserveSlot` rejette tout : `refusal("NO_TEAMR_TOKEN_FOR_USER")`, puis `refusal("PLAYER_BOOKING_LIMIT_REACHED")` (swap), puis rejets pour les candidats suivants ; options `{ substituteIds: ["seb"] }` → ordre des appels : `player-a+player-b`, `player-b+player-a`, `seb+player-b`, `player-b+joshua` ; échec unique avec `reason: "NO_TEAMR_TOKEN_FOR_USER"` (`reserveAllForReal` lève : utiliser `reserveLines` exporté pour lire `failures`) ; `exhaustedIds` égal à `[]`.
    - `ligne solo sans token : inversion permise, jamais le joker` (vigilance 4) → `booking({ solo: true, partnerId: "seb" })`, joker `JOKER`, options `{ substituteIds: [JOKER] }`, rejet `NO_TEAMR_TOKEN_FOR_USER` puis rejets → aucun appel avec `JOKER` en `userId` ni en `partnerId` ; 2ᵉ appel = swap `seb+player-a`.

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/planning/jokerSubstitution.test.ts src/graph/riskyFirstReservation.test.ts src/graph/announceNotes.test.ts src/graph/nodes/announce.test.ts`
Expected: FAIL (`isReplanReason` inexistant, aucun swap, recalcul déclenché).

- [ ] **Step 3: Implémenter**
  - `jokerSubstitution.ts` : constante, ensemble et `isReplanReason` (commentaire : « raisons de manque de prête-noms : un recalcul sans le nom refusé peut aider ; un joueur sans token reste partenaire possible, l'exclure ferait perdre des courts, ADR-041 ») ; dans `bookingSubstitutionCandidates`, après le calcul des `candidates` existants :

```ts
const swap: BookingSubstitutionCandidate[] =
  input.reason === NO_TEAMR_TOKEN_FOR_USER && blamed.has(userId) && !blamed.has(partnerId) && partnerId !== jokerBookerId
    ? [{ replaced: userId, by: partnerId, kind: "swap", userId: partnerId, partnerId: userId }]
    : [];
return [...swap, ...candidates];
```

    (le cas « les deux fautifs » garde son `return` actuel). Commentaire obligatoire sur la garde `partnerId !== jokerBookerId` (M5) : `jokerBookerId` reçu ici est le joker **utilisable** (`usableJoker`, `announce.ts:363`), `null` si le joker est connu à sec ; une ligne A + joker à sec refusée `NO_TEAMR_TOKEN_FOR_USER` proposerait alors joker + A (interdit, ADR-024). Ce cas est inatteignable aujourd'hui (un joker à sec envoie la ligne dans le chemin `knownRefusal`, refus de quota, sans cascade) ; si ce chemin change, passer le joker de la règle à la garde du swap (`substituteIds` ne suffit pas). `formatSubstitution` : `kind === "swap"` → `` `${slotTime} : rôles inversés : ${displayName(jokerBookerId)} joueur principal (pas de token pour ${displayName(replacedUserId)})` `` ; motifs par table `{ PLAYER_NOT_REGISTERED: "pas réinscrit pour la saison", NO_TEAMR_TOKEN_FOR_USER: "pas de token TeamR" }`, repli « quota de réservations atteint ». Doc du module : la raison `NO_TEAMR_TOKEN_FOR_USER` et le swap.
  - `riskyFirstReservation.ts:51` et `announceNotes.ts:49` : `isReplanReason` (commentaire à `announceNotes.ts:49` : « raisons de manque de prête-noms »).
  - `announce.ts` `trySubstitution` : `const reason = error.reason;` ; `blamedIds: reason === NO_TEAMR_TOKEN_FOR_USER ? [ctx.userId] : ctx.blamedIds ? [...ctx.blamedIds] : blamedPlayerIds(error.details)` (le refus n'a pas de `details.players` : le fautif est le joueur principal) et `reason` passé à `bookingSubstitutionCandidates`. Aucun autre changement : `identifyHolder` ne traite que le quota, donc le joueur sans token n'entre pas dans `credits.exhausted` ; un swap réussi n'incrémente pas `dailyCounts` (`kind !== "substitute"`, l.256).

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker && npm run worker:typecheck`
Expected: PASS ; `jokerSubstitution.test.ts:14-26` et les tests de cascade existants inchangés.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/planning/jokerSubstitution.ts apps/worker/src/planning/jokerSubstitution.test.ts apps/worker/src/graph/riskyFirstReservation.ts apps/worker/src/graph/riskyFirstReservation.test.ts apps/worker/src/graph/announceNotes.ts apps/worker/src/graph/announceNotes.test.ts apps/worker/src/graph/nodes/announce.ts apps/worker/src/graph/nodes/announce.test.ts
git commit -m "feat(worker): refus sans token rattrapé par inversion des rôles, sans recalcul

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Libellés des refus et pseudo résolu une seule fois

**Files:**
- Create: `apps/worker/src/graph/noTokenFailures.ts` (`announce.ts` dépasse déjà 1000 lignes ; module pur, l'annuaire est injecté, pas d'import d'`announce.ts` donc pas de cycle)
- Create: `apps/worker/src/graph/noTokenFailures.test.ts`
- Modify: `apps/worker/src/graph/nodes/announce.ts` (`REFUSAL_LABELS` l.47-51, `describeRefusal` l.54-67 et son appel l.269, après `reserveRiskyFirst` l.815-837, en-tête l.868, ligne Telegram l.993)
- Modify: `apps/worker/src/graph/nodes/announce.test.ts`

**Interfaces:**
- Consumes: Task 5 (`NO_TEAMR_TOKEN_FOR_USER`, `kind: "swap"`).
- Produces:
  - `export function noTokenLabel(name: string): string` → `` `${name} doit se connecter une fois sur resa-squash` ``.
  - `export async function resolveNoTokenFailures(failures: readonly ReservationFailure[], loadNames: (ids: readonly string[]) => Promise<Record<string, string>>): Promise<{ failures: ReservationFailure[]; noTokenNames: string[] }>` : réécrit `message` des échecs `NO_TEAMR_TOKEN_FOR_USER` dont le message est `noTokenLabel(f.userId)` (le message TeamR reste) ; `noTokenNames` = pseudos résolus, dédoublonnés par `userId`, dans l'ordre des échecs, sans id brut. Aucun appel à `loadNames` s'il n'y a aucun échec de cette raison ; `loadNames` qui rejette → échecs inchangés, `noTokenNames: []`. Consommé par la Task 7.
  - `describeRefusal(err: unknown, holderId: string)` (privée).

- [ ] **Step 1: Écrire les tests qui échouent**
  - `noTokenFailures.test.ts` (fabrique `failure(overrides)` comme `announceNotes.test.ts:6-17`) :
    - `réécrit le libellé avec le pseudo` → échec `{ userId: "stefy", reason: "NO_TEAMR_TOKEN_FOR_USER", message: "stefy doit se connecter une fois sur resa-squash" }`, `loadNames` → `{ stefy: "Stefy" }` → `message` `"Stefy doit se connecter une fois sur resa-squash"`, `noTokenNames` `["Stefy"]`, `loadNames` appelé avec `["stefy"]`.
    - `message TeamR prioritaire, joueur quand même cité` → message `"Utilisateur 60fc6be2 non autorisé."` inchangé, `noTokenNames` `["Stefy"]`.
    - `un joueur de deux lignes cité une fois` → deux échecs `stefy` → `noTokenNames` `["Stefy"]`.
    - `annuaire partiel : id dans le message, jamais dans la liste` (vigilance 5) → `stefy` et `seb`, `loadNames` → `{ stefy: "Stefy" }` → message de `seb` reste `"seb doit se connecter une fois sur resa-squash"`, `noTokenNames` `["Stefy"]`.
    - `annuaire indisponible` → `loadNames` rejette → échecs inchangés, `noTokenNames` `[]`.
    - `aucun refus sans token : pas d'annuaire` → échec `SLOT_ALREADY_BOOKED` → `loadNames` non appelé, échecs identiques.
  - `announce.test.ts` :
    - `describe("reserveAllForReal — joker (ADR-024)")`, `libellés des nouveaux refus` → trois lignes `s1`, `s2`, `s3`, joker `null`, via `reserveLines`. Seul `NO_TEAMR_TOKEN_FOR_USER` déclenche un essai de swap (les deux autres raisons ne sont pas substituables) : `reserveSlot` reçoit exactement 4 `mockRejectedValueOnce`, dans cet ordre : `refusal("NO_TEAMR_TOKEN_FOR_USER")` (`s1`), refus du swap de `s1` (`refusal("PLAYER_BOOKING_LIMIT_REACHED")`), `refusal("TEAMR_UNAVAILABLE")` (`s2`), `refusal("PLAYERS_NOT_ALLOWED")` (`s3`) (avec 3 rejets seulement, le 2ᵉ irait au swap de `s1` et `s3` réussirait). Variante équivalente : un `mockImplementation` qui rejette selon `sessionId` → messages `["player-a doit se connecter une fois sur resa-squash", "TeamR indisponible au moment de la réservation", "réservation refusée : la clé API de squash-assistant n'a pas le rôle POWER_USER/ADMIN sur resa-squash"]` ; et avec `refusal("NO_TEAMR_TOKEN_FOR_USER", { teamr: { message: "Utilisateur X non autorisé." } })` → `"Utilisateur X non autorisé."`.
    - `describe("createAnnounceNode — joueur principal sans token (2026-12-16)")`, placé **en fin de fichier** (M-4 : la config vitest du worker n'a ni `restoreMocks` ni `mockReset`, rien ne remet les mocks à zéro entre `describe`) ; `beforeEach` qui commence par `vi.mocked(reserveSlot).mockReset()` (comme l.1519) ; `afterEach` qui remet les implémentations par défaut, comme l.1750-1753 : `vi.mocked(listGroupMembers).mockImplementation(async () => ({ members: [] }))`, `vi.mocked(listMyGroups).mockImplementation(async () => ({ groups: [] }) as never)`, `vi.mocked(listMyFavorites).mockImplementation(async () => ({ favorites: [] }) as never)` (la Task 7 y fait rejeter ces trois mocks) ; état réel comme `partialState`, l.1188 ; `vi.mocked(listGroupMembers).mockResolvedValue({ members: [{ user_id: "stefy", first_name: "Stéphanie", last_name: "Durand", nickname: "Stefy" }] })` dans le `beforeEach`, **permanent, pas `Once`** : `listGroupMembers` est appelé plusieurs fois dans le nœud, par `fetchUnregisteredPlayerIds` (`announce.ts:806`), la résolution des pseudos, l'en-tête des substitutions et la synthèse) : lignes `s1` (`vincent`+`stephane`, prise), `s2` (`stefy`+`hugo`) et `s3` (`stefy`+`stephane`, autre créneau) ; séquence `reserveSlot` complète, dans l'ordre : `s1` succès ; `s2` refus `NO_TEAMR_TOKEN_FOR_USER` puis refus du swap `hugo+stefy` ; `s3` refus `NO_TEAMR_TOKEN_FOR_USER` puis refus du swap `stephane+stefy` (sauf dans le test « en-tête Substitutions », qui fixe sa propre séquence) :
      - `pseudo résolu dans l'état, l'UI et le groupe de test` → `result.reservationFailures[0].message` `"Stefy doit se connecter une fois sur resa-squash"` ; message au groupe de test (`testGroupJid`) contient `— Stefy doit se connecter une fois sur resa-squash` ; l'événement `announced` porte le même message.
      - `ligne Telegram raison — libellé puis texte brut` → refus construit avec le message `'MCP tool "reserve_slot" a échoué : NO_TEAMR_TOKEN_FOR_USER'` ; `sendTelegramMessage` final correspond à `/NO_TEAMR_TOKEN_FOR_USER — Stefy doit se connecter une fois sur resa-squash\n\s+MCP tool "reserve_slot" a échoué/`.
      - `en-tête Substitutions` → `s2` : rejet puis swap réussi → un appel Telegram contient `Substitutions pour le 2026-07-21 :` et `rôles inversés : hugo joueur principal (pas de token pour Stefy)` (`hugo` sans pseudo : id en repli, comportement existant) ; aucun appel ne contient `Joker utilisé`.
    - Tests existants à garder verts sans modification : `announce.test.ts:1311` (regex `…(court 3)…PLAYER_BOOKING_LIMIT_REACHED`, toujours satisfaite), `announce.test.ts:1144-1162` (« erreur technique » pour une erreur non MCP et `SLOT_ALREADY_BOOKED`).

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/graph/noTokenFailures.test.ts src/graph/nodes/announce.test.ts`
Expected: FAIL (module absent, libellé générique, en-tête « Joker utilisé »).

- [ ] **Step 3: Implémenter**
  - `noTokenFailures.ts` : les deux fonctions de l'interface (ids = `userId` uniques des échecs `NO_TEAMR_TOKEN_FOR_USER` ; `loadNames(ids).catch(() => null)` ; résultat neuf, sans muter l'entrée).
  - `announce.ts` : `REFUSAL_LABELS` + `TEAMR_UNAVAILABLE` et `PLAYERS_NOT_ALLOWED` (libellés des contraintes globales) ; `describeRefusal(err, holderId)` : `const label = err.reason === NO_TEAMR_TOKEN_FOR_USER ? noTokenLabel(holderId) : err.reason ? REFUSAL_LABELS[err.reason] : undefined` ; appel l.269 `describeRefusal(err, b.userId)`. Doc de `describeRefusal` : synchrone, sans annuaire, met l'id, réécrit dans `announce`.
  - Juste après `reserveRiskyFirst` (avant le test d'échec total l.827) : `const named = await resolveNoTokenFailures(result.failures, loadNames)` avec `const loadNames = async (ids) => completeNamesOutsideGroup(deps.resaSquash, await fetchMemberNames(deps.resaSquash, bookingRule.resaSquashGroupId).catch(() => ({})), [...ids])` ; remplacer l.837 `reservationFailures = result.failures;` par `reservationFailures = named.failures;` (remplacer, pas ajouter : l'affectation de l.837 écraserait sinon les messages réécrits) ; déclarer `let noTokenNames: string[] = [];` avant le `try` (l.800), à côté de `reservationFailures`, et l'affecter ici (`noTokenNames = named.noTokenNames`), donc avant le `throw result.firstError` (l.827). La Task 7 ne fait que la consommer. Tous les usages en aval (`reservationFailures`, détail `announced`, roster, groupe de test, état) lisent donc le pseudo.
  - l.868 : en-tête `Substitutions pour le ${targetDate} :`.
  - l.993 : `formatFailuresBlock(outcome.reservationFailures, (f) => \`${f.reason ?? "?"} — ${f.message}\n    ${f.rawError}\`)` et commentaire (D7 : le `rawError` cite le joueur en « Prénom Nom », accepté sur ce canal organisateur).

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker && npm run worker:typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/graph/noTokenFailures.ts apps/worker/src/graph/noTokenFailures.test.ts apps/worker/src/graph/nodes/announce.ts apps/worker/src/graph/nodes/announce.test.ts
git commit -m "feat(worker): libellés clairs des refus sans token, TeamR indisponible et rôle manquant

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Joueurs sans token signalés dans le groupe des joueurs

**Files:**
- Modify: `apps/worker/src/graph/announceNotes.ts` (`buildAnnounceNotes` l.38-55, nouvelle `noTokenLine`)
- Modify: `apps/worker/src/graph/announceNotes.test.ts`
- Modify: `apps/worker/src/graph/nodes/announce.ts` (`buildTotalFailureMessage` l.676-679, `catch` l.838-851, appel `buildAnnounceNotes` l.887-893)
- Modify: `apps/worker/src/graph/nodes/announce.test.ts`

**Interfaces:**
- Consumes: Task 6 (`noTokenNames`).
- Produces:
  - `export function noTokenLine(names: readonly string[]): string` → `""` si vide, sinon `` `⚠️ ${names.join(", ")} ${names.length > 1 ? "doivent" : "doit"} se connecter une fois sur resa-squash.` ``.
  - `buildAnnounceNotes(input: { …; noTokenNames?: readonly string[] })` (défaut `[]` : appelants et tests existants inchangés) : `\n\n${noTokenLine}` ajouté après la note de manque, pour le groupe des joueurs **et** le groupe de test (avant le compteur de joueurs non placés).
  - `buildTotalFailureMessage(targetDate: string, noTokenNames: readonly string[] = []): string` : message actuel, suivi de `\n\n${noTokenLine(noTokenNames)}` si la liste n'est pas vide.

- [ ] **Step 1: Écrire les tests qui échouent**
  - `announceNotes.test.ts` :
    - `noTokenLine : singulier, pluriel, vide` → `["Stefy"]` → `"⚠️ Stefy doit se connecter une fois sur resa-squash."` ; `["Stefy", "Seb"]` → `"⚠️ Stefy, Seb doivent se connecter une fois sur resa-squash."` ; `[]` → `""`.
    - `phrase « doit se connecter » après la note de manque` → `toPlayersGroup: true`, `failures: [failure({ reason: "NO_TEAMR_TOKEN_FOR_USER" })]`, `unresolvedVoters: []`, `noTokenNames: ["Stefy"]` → `capacityNote` égal à `"\n\n⚠️ Tous les créneaux n'ont pas pu être réservés.\n\n⚠️ Stefy doit se connecter une fois sur resa-squash."` ; groupe de test : `capacityNote` contient la même ligne.
  - `announce.test.ts` :
    - `annonce partielle : une ligne pour les joueurs sans token, sans id brut` (describe de la Task 6) → annonce au groupe des joueurs contient `⚠️ Stefy doit se connecter une fois sur resa-squash.` une seule fois (deux lignes de Stefy refusées, `s2` et `s3` de la fixture de la Task 6) et ne contient pas `stefy`.
    - `échec total du 15/12 : 4 refus, 3 joueurs` → lignes `stefy+vincent`, `seb+vincent`, `amadigi+vincent`, `amadigi+stephane` toutes refusées `NO_TEAMR_TOKEN_FOR_USER` (swaps compris), `listGroupMembers` donne les pseudos `Stefy`, `Seb`, `Amadigi` → message WhatsApp exactement `"⚠️ Échec de la réservation du 2026-07-21 : aucun court n'a été réservé. Contactez l'organisateur.\n\n⚠️ Stefy, Seb, Amadigi doivent se connecter une fois sur resa-squash."` ; le nœud rejette toujours.
    - `échec total, annuaire indisponible : message générique` (vigilance 5) → `listGroupMembers`, `listMyFavorites`, `listMyGroups` rejettent → message exactement le message générique actuel.
    - `buildTotalFailureMessage sans joueur : inchangé` → `buildTotalFailureMessage("2026-07-21", [])` égal au message générique.
    - Existants à garder verts sans modification : `announce.test.ts:1989` (appel à un argument) et `announce.test.ts:380-415` (échec total `noCredits` : un refus, donc `result` existe ; aucune raison sans token, message générique).
    - Cas « exception hors réservation » de la spec (sans `result`) : couvert par construction, pas par un test (M6). Aucune exception n'est atteignable avant `result` (`reserveLines` ne lève jamais ; `resolveLiveJokerBookerId` et `fetchUnregisteredPlayerIds` sont best-effort), et `noTokenNames` est initialisée à `[]` avant le `try` : le `catch` produit alors le message générique. Le test 380-415 reste la preuve du message générique sans joueur sans token.

- [ ] **Step 2: Vérifier l'échec**

Run: `npm run test -w @squash-assistant/worker -- src/graph/announceNotes.test.ts src/graph/nodes/announce.test.ts`
Expected: FAIL (`noTokenLine` inexistant, aucune ligne ajoutée).

- [ ] **Step 3: Implémenter**
  - `announceNotes.ts` : `noTokenLine` ; dans `buildAnnounceNotes`, `const tokenNote = noTokenNames.length > 0 ? \`\n\n${noTokenLine(noTokenNames)}\` : ""` ; joueurs : `capacityNote: \`${shortage}${tokenNote}\`` ; test : `\`${shortage}${tokenNote}${unplaced}\``. Doc : seule raison qu'un joueur peut corriger lui-même (D6).
  - `announce.ts` : `noTokenNames` est déjà déclarée (avant le `try`, l.800) et affectée par la Task 6 juste après `resolveNoTokenFailures`, donc avant le `throw result.firstError` ; ici on la consomme seulement : `catch` → `buildTotalFailureMessage(targetDate, noTokenNames)` (reste `[]` si `reserveRiskyFirst` lève lui-même) ; `buildAnnounceNotes({ …, noTokenNames })`.

- [ ] **Step 4: Vérifier le succès**

Run: `npm run test -w @squash-assistant/worker && npm run worker:typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/worker/src/graph/announceNotes.ts apps/worker/src/graph/announceNotes.test.ts apps/worker/src/graph/nodes/announce.ts apps/worker/src/graph/nodes/announce.test.ts
git commit -m "feat(worker): joueurs sans token invités à se connecter dans l'annonce

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: ADR-041 et règles fonctionnelles

**Files:**
- Create: `docs/adr/ADR-041-joueur-principal-avec-token-teamr.md`
- Modify: `docs/adr/README.md` (ligne après la 040, l.52)
- Modify: `docs/adr/ADR-031-reservation-toujours-forcee.md` (en-tête « Amendé par » ; puce l.47-50)
- Modify: `docs/adr/ADR-024-joker-reservation-joueur-refuse.md` (statut l.3 : « et par ADR-041 »)
- Modify: `docs/adr/ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md` (l.5 : `, [ADR-041](…) (point 6)`)
- Modify: `docs/adr/ADR-028-cascade-prete-noms-joker-a-la-reservation.md` (en-tête : « Amendé par ADR-041 » ; l'inversion passe en tête de la cascade pour `NO_TEAMR_TOKEN_FOR_USER`, M10)
- Modify: `docs/spec/regles-fonctionnelles.md`

**Interfaces:**
- Consumes: Tasks 1-7 (comportement livré).
- Produces: documentation seulement.

- [ ] **Step 1: ADR-041** (format d'ADR-040 : Status accepted, Date 2026-12-16, « Amende : ADR-031, ADR-024, ADR-028, ADR-039 (point 6) ») : Contexte (TeamR depuis le 2026-12-10, resa-squash ADR-019, job `6a378898` du 2026-12-15, 4 refus pour 3 joueurs) ; Décision D1-D7 condensées (liste `list_bookable_holders`, `null` = inconnue, contrainte souple et 4 modes, repli collant, orientation avant `priorityBookers`, avertissement à marque hors lot à risque, swap en tête de cascade, pas de recalcul, libellés et ligne joueurs, `rawError` en « Prénom Nom » accepté dans Telegram) ; Alternatives écartées (filtrer à la réservation par la liste, recalcul ADR-039 pour cette raison, contrainte dure) ; Conséquences (un joueur sans token peut toujours jouer en partenaire ; liste lue au plan peut être périmée, D5 couvre ; simulateur sans contrainte ; H3 à vérifier après déploiement avec `list_bookable_holders`). Ajouter aussi aux Conséquences :
  - **Plafond de pas en mode contraint** (DOUTE D-1, accepté) : une recherche contrainte peut atteindre `MAX_SEARCH_STEPS` alors qu'une solution contrainte existe ; elle renvoie `null`, le planificateur prend le mode sans contrainte et le repli devient collant pour le reste du plan, donc D2 est perdu sur des créneaux où il était faisable. Accepté : cas rare, l'orientation s'applique toujours, et D5 rattrape à la réservation. Coût au pire ≈ 0,2 s par recherche contrainte, ≈ 1 s par créneau tant que le repli n'est pas pris (Task 3).
  - **Motif des notes de ligne** : quand le plan est resté contraint jusqu'au bout (`SlotPlan.holderTokenEnforced`) et que la contrainte D2 fait nommer un prête-nom ou un autre votant qui a un token alors qu'aucun joueur du court n'en a, la note dit « aucun joueur du court n'a de token TeamR » et non « plafond … atteint » (Task 4, I3). Jamais pour le joker (il ne compte pas comme porteur, D2), ni après un repli (les noms finaux viennent alors d'une recherche sans contrainte : le motif « plafond » reste exact) (Task 4, I-2). Révisé par D9 (Task 9, branch check 2) : condition `SlotPlan.holderTokenBudgeted` (budget fini, repli économe compris) et au moins un joueur du court avec un crédit du jour inutilisé sur le plan final.
  - **Synthèse après réservation** : les avertissements D4 n'y figurent pas (ils diraient « avant la réservation », périmé) ; ils restent dans le Telegram du plan et l'UI (Task 4, M1).
  - **Groupe de test** : la ligne « ⚠️ … doit se connecter une fois sur resa-squash. » y est ajoutée comme dans le groupe des joueurs : l'annonce redirigée reflète ce que verraient les joueurs (M11).
  - **Swap et joker à sec** : la garde du swap compare au joker utilisable ; un joker à sec ne passe pas par la cascade aujourd'hui (Task 5, M5).

- [ ] **Step 2: Amendements des ADR** : ADR-031 l.47-50 → « `NO_TEAMR_TOKEN_FOR_USER` est interprété depuis ADR-041 (inversion de la paire, puis cascade) ; `SCHEDULING_NOT_ALLOWED` reste un refus "autre" » ; ADR-024 et ADR-039 : renvois d'en-tête ; ADR-028 : renvoi d'en-tête « Amendé par ADR-041 (inversion de la paire en tête de cascade pour `NO_TEAMR_TOKEN_FOR_USER`) », documentation seule.

- [ ] **Step 3: `regles-fonctionnelles.md`**
  - §4, nouvelle puce après « Joueur seul à son heure » (l.145-153) : **Joueur principal avec token TeamR (2026-12-16, ADR-041)** — liste lue au plan (best-effort) ; au moins un des deux noms a un token (hors joker), sinon autre paire ; jamais un court perdu (repli sans contrainte, collant) ; paire orientée, joueur principal = celui qui a un token, avant l'ordre des réservataires prioritaires ; avertissement « ⚠️ Token TeamR : … » dans le message Telegram du plan et l'UI.
  - §6 l.175 : libellés de `NO_TEAMR_TOKEN_FOR_USER`, `TEAMR_UNAVAILABLE`, `PLAYERS_NOT_ALLOWED` dans la liste des motifs lisibles ; Telegram « raison — libellé », puis texte brut.
  - §6 l.176 (échec total) : ligne « ⚠️ … doivent se connecter une fois sur resa-squash. » quand des joueurs sans token sont en cause et que leur pseudo est connu.
  - l.215 (« Déclencheurs ») : `NO_TEAMR_TOKEN_FOR_USER` ajouté, fautif = joueur principal, pas de recalcul.
  - l.219 : inversion des rôles en tête de cascade pour cette raison (sauf partenaire joker), tracée « rôles inversés » ; l'en-tête Telegram devient « Substitutions pour le … » ; rappel que l'inversion ne change pas les crédits (les deux noms comptent).
  - l.227 (« Joueurs non réservés ») : ligne « doit se connecter » ajoutée après la raison du manque, la seule raison donnée aux joueurs en plus du manque.
  - Historique (fin de fichier) : `| 2026-12-16 | Joueur principal avec un token TeamR au plan, inversion des rôles sur refus sans token, libellés des refus sans token / TeamR indisponible / rôle manquant (ADR-041) | Job 6a378898 du 15/12 : 4 refus « pas de token » après le changement TeamR du 10/12, affichés « erreur technique » |`.

- [ ] **Step 4: Vérification finale**

Run: `npm test && npm run typecheck`
Expected: PASS (947 + tests ajoutés), 0 erreur de types. Vérifier aussi que chaque libellé des contraintes globales apparaît mot pour mot dans le code (`grep -rn "doit se connecter une fois sur resa-squash" apps/worker/src`).

- [ ] **Step 5: Commit**

```bash
git add docs/adr/ADR-041-joueur-principal-avec-token-teamr.md docs/adr/README.md docs/adr/ADR-028-cascade-prete-noms-joker-a-la-reservation.md docs/adr/ADR-031-reservation-toujours-forcee.md docs/adr/ADR-024-joker-reservation-joueur-refuse.md docs/adr/ADR-039-plan-par-creneau-tous-les-inscrits-jouent.md docs/spec/regles-fonctionnelles.md
git commit -m "docs: joueur principal avec token TeamR (ADR-041), règles fonctionnelles

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-review

**Couverture de la spec**

| Élément de la spec | Tâche |
|---|---|
| D1 outil MCP, rôle étendu, `PLAYERS_NOT_ALLOWED`, ids seulement ; tests resa-squash (4 cas) ; ADR-019 + CLAUDE.md | 1 |
| D2 contrainte (au moins un porteur hors joker), orientation dans tous les modes, avant `priorityBookers`, joker partenaire, lignes solo / autre votant | 3 |
| D3 `null` sur exception JSON-RPC, `isError`, forme invalide, liste sans `apiUserId`, log `warn` ; défaut `null` ; options et non 9ᵉ paramètre | 2 |
| D4 4 modes, repli collant, avertissement unique sur plan final, marque exportée, `bookSlots` + `humanize`, hors lot à risque | 4 (UI : `displayWarning` existant, rien à changer) |
| D5 raison substituable, fautif = joueur principal, pas dans `exhausted`, swap en tête (`reason`), pas de swap si joker ou `PLAYER_NOT_REGISTERED`, swap raté avalé, `kind: "swap"` sur les deux types, `isReplanReason`, `missingSubstituteCount` | 5 ; affichage du swap et en-tête : 6 |
| D6 libellés, message TeamR prioritaire, pseudo résolu une fois après `reserveRiskyFirst`, ligne joueurs, échec total | 6, 7 |
| D7 `rawError` brut dans Telegram, ligne `raison — libellé` puis brut | 6 |
| D8 resa-squash d'abord | ordre des tâches (1 puis 2-8) et consigne de déploiement des contraintes globales |
| Docs ADR-041, amendements ADR-031/024/039, règles fonctionnelles | 8 |
| Tests : `resaSquash.test.ts` 2 ; `computeJobPlan.test.ts` 2 ; `slotNames.test.ts` 3 ; `slotPlanner`/`planJob` 4 ; `jokerSubstitution` 5 ; `riskyFirstReservation` 5 ; `announceNotes` 5 et 7 ; `announce.test.ts` 4 (synthèse), 5, 6, 7 ; `bookSlots.test.ts` 2 (mock) et 4 ; `planJob.slotModel.test.ts` 2 et 4 (dont motif « pas de token », I3, et ses deux contre-cas joker / repli collant, I-2) ; `slotPlanner.holderToken.test.ts` 4 (dont `holderTokenEnforced`) ; `scenarios.regression` vérifié en 3 et 4 | — |

**Cohérence des types** : `ReadonlySet<string> | null` partout pour la liste (`fetchBookableHolderIds` → `PlanJobPlaySlotsOptions` → `SlotPlannerInput` → `NamePool`, et `PlanJobPlaySlotsOptions` → `PlanGroupsInput.bookableHolderIds`) ; `SlotPlan.holderTokenEnforced: boolean` produit par `planSlots` (Task 4), lu par `lineWarnings` via `PlanGroupsInput.plan` ; `kind` `"substitute" | "joker" | "swap"` sur `BookingSubstitutionCandidate` et `JokerSubstitution` ; `noTokenNames: string[]` produit en 6, consommé en `readonly string[]` en 7 ; `NO_TEAMR_TOKEN_FOR_USER` défini une fois (`jokerSubstitution.ts`) et importé par `announce.ts` et `noTokenFailures.ts`.

**Proportion** : code donné seulement pour l'élagage et l'orientation (Task 3), les modes (Task 4) et le swap (Task 5), où l'algorithme n'est pas déterminé par la spec ; le reste est décrit par signature et approche.
