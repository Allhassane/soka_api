import { StructureTreeService } from './structure-tree.service';

/**
 * Un ADMINISTRATEUR (`is_admin`) voit toutes les structures, QUELLE QUE SOIT sa responsabilité.
 *
 * Défaut du 2026-11-01 (copie prod du 26/10) : les quatre écrans « mes membres » - liste, accueil,
 * export des membres, export par catégorie - partaient de la responsabilité de l'utilisateur, admin
 * compris. Un admin responsable de région voyait 1 543 membres sur 8 325, un admin responsable de
 * chapitre 67 ; et dans la liste, choisir une structure hors de sa région n'avait aucun effet. Les
 * autres modules (statistiques, arbre, paiements, transferts…) traitaient déjà l'admin comme non
 * contraint.
 *
 * Ce que ces tests verrouillent :
 *  - un admin part de la RACINE de l'organisation, même s'il porte une responsabilité de région ;
 *  - un filtre choisi à l'écran le mène où il veut, y compris hors de « sa » région ;
 *  - un responsable non administrateur reste borné à son périmètre (comportement inchangé).
 *
 *  NATIONAL
 *  ├── REGION_A ── CENTRE_A ── CHAPITRE_A ── SG_A   ← l'utilisateur y habite, responsable de REGION_A
 *  └── REGION_B ── CENTRE_B
 */
const ARBRE: Array<[string, string | null]> = [
  ['NATIONAL', null],
  ['REGION_A', 'NATIONAL'],
  ['CENTRE_A', 'REGION_A'],
  ['CHAPITRE_A', 'CENTRE_A'],
  ['SG_A', 'CHAPITRE_A'],
  ['REGION_B', 'NATIONAL'],
  ['CENTRE_B', 'REGION_B'],
];
const STRUCTURES = ARBRE.map(([uuid, parent_uuid]) => ({ uuid, name: uuid, parent_uuid }));
const TOUTES = ARBRE.map(([uuid]) => uuid).sort();
const SOUS_ARBRE_REGION_A = ['CENTRE_A', 'CHAPITRE_A', 'REGION_A', 'SG_A'];

const MEMBRE = 'membre-connecte';
const RACINE_JWT = 'REGION_A'; // `allowedRootUuidsFromJwt(user)[0]` / `responsibilities[0].structure.uuid`
const ADMIN = { isAdmin: true, allowedRootUuids: [RACINE_JWT] };
const RESPONSABLE = { isAdmin: false, allowedRootUuids: [RACINE_JWT] };

/** Clauses `where` / `andWhere` reçues par les requêtes de membres. */
let clauses: Array<{ cond: string; params?: any }> = [];

function fauxQueryBuilder() {
  const qb: any = {};
  for (const m of [
    'leftJoin', 'innerJoin', 'select', 'addSelect', 'orderBy', 'addOrderBy', 'offset', 'limit',
    'groupBy', 'skip', 'take',
  ]) {
    qb[m] = jest.fn(() => qb);
  }
  qb.where = jest.fn((cond: string, params?: any) => {
    clauses.push({ cond, params });
    return qb;
  });
  qb.andWhere = qb.where;
  qb.getCount = jest.fn(async () => 0);
  qb.getRawMany = jest.fn(async () => []);
  return qb;
}

/** Structures dont les membres sont lus (la clause `m.structure_uuid IN (...)`). */
function structuresLues(): string[] {
  const clause = clauses.find((c) => c.cond.includes('m.structure_uuid IN'));
  if (!clause) throw new Error('aucune requête de membres sur une liste de structures');
  return [...(clause.params?.uuids ?? [])].sort();
}

const structureRepo: any = {
  // Sans `where` : tout l'arbre (getAllSubStructureUuids) ; avec : les structures sans parent.
  find: jest.fn(async (opts: any = {}) =>
    opts?.where
      ? STRUCTURES.filter((s) => s.parent_uuid === null || s.parent_uuid === '')
      : STRUCTURES,
  ),
  findOne: jest.fn(async ({ where }: any) => STRUCTURES.find((s) => s.uuid === where?.uuid) ?? null),
};

const memberRepo: any = {
  findOne: jest.fn(async ({ where }: any) =>
    where?.uuid === MEMBRE ? { uuid: MEMBRE, structure_uuid: 'SG_A' } : null,
  ),
  createQueryBuilder: jest.fn(() => fauxQueryBuilder()),
};

const exportJobService: any = {
  createJob: jest.fn(async () => ({ uuid: 'job-1' })),
  updateJobProgress: jest.fn(async () => undefined),
  updateJobStatus: jest.fn(async () => undefined),
  completeJob: jest.fn(async () => undefined),
};
const exportProcessorService: any = { processMembersExport: jest.fn(async () => undefined) };

function service(): StructureTreeService {
  const s = new StructureTreeService(
    structureRepo,
    memberRepo,
    {} as any,
    {} as any,
    {} as any,
    exportJobService,
    exportProcessorService,
    {} as any,
  );
  // Hors sujet ici : l'arbre de chaque membre listé et les libellés de l'écran.
  jest.spyOn(s as any, 'createLightStructureTreeResolver').mockResolvedValue(() => null);
  jest.spyOn(s as any, 'buildBreadcrumb').mockResolvedValue({});
  // La barrière d'un non-admin est testée ailleurs : ici on ne regarde que la structure de départ.
  jest.spyOn(s as any, 'assertTargetWithinPerimeter').mockResolvedValue(undefined);
  return s;
}

const ARRET = new Error('ARRET - structure de départ relevée');

beforeEach(() => {
  clauses = [];
  jest.clearAllMocks();
});

describe('Liste des membres (GET /structure/my-members)', () => {
  it("un admin responsable de région voit TOUTE l'organisation", async () => {
    await service().getMembersWithTreeByConnectedUser(MEMBRE, RACINE_JWT, {}, ADMIN);
    expect(structuresLues()).toEqual(TOUTES);
  });

  it('un admin peut filtrer sur une structure hors de « sa » région', async () => {
    await service().getMembersWithTreeByConnectedUser(
      MEMBRE, RACINE_JWT, { structure_uuid: 'CENTRE_B' } as any, ADMIN,
    );
    expect(structuresLues()).toEqual(['CENTRE_B']);
  });

  it('un responsable non admin reste borné à sa région (filtre hors périmètre sans effet)', async () => {
    await service().getMembersWithTreeByConnectedUser(MEMBRE, RACINE_JWT, {}, RESPONSABLE);
    expect(structuresLues()).toEqual(SOUS_ARBRE_REGION_A);

    clauses = [];
    await service().getMembersWithTreeByConnectedUser(
      MEMBRE, RACINE_JWT, { structure_uuid: 'CENTRE_B' } as any, RESPONSABLE,
    );
    expect(structuresLues()).toEqual(SOUS_ARBRE_REGION_A);
  });
});

describe('Accueil (GET /structure/my-stats)', () => {
  it("un admin responsable de région compte TOUTE l'organisation, et tous les filtres lui sont proposés", async () => {
    const s = service();
    const filtres = jest.spyOn(s as any, 'getAvailableFilters').mockResolvedValue({});
    await s.getMemberStatsByConnectedUser(MEMBRE, RACINE_JWT, {}, ADMIN);
    expect(structuresLues()).toEqual(TOUTES);
    expect(filtres).toHaveBeenCalledWith('NATIONAL', {});
  });

  it('un responsable non admin reste sur sa région', async () => {
    const s = service();
    const filtres = jest.spyOn(s as any, 'getAvailableFilters').mockResolvedValue({});
    await s.getMemberStatsByConnectedUser(MEMBRE, RACINE_JWT, {}, RESPONSABLE);
    expect(structuresLues()).toEqual(SOUS_ARBRE_REGION_A);
    expect(filtres).toHaveBeenCalledWith(RACINE_JWT, {});
  });
});

describe('Export des membres (GET /structure/export/my-members/excel)', () => {
  async function baseExportee(perimetre: typeof ADMIN): Promise<string> {
    const s = service();
    const classeur = jest.spyOn(s, 'generateMembersWorkbook').mockResolvedValue({} as any);
    jest.spyOn(s as any, 'generateExportFileName').mockResolvedValue('export.xlsx');
    await s.queueMembersExport(MEMBRE, RACINE_JWT, {}, 'user-1', perimetre);
    await new Promise((fin) => setImmediate(fin)); // le classeur est produit en arrière-plan
    expect(classeur).toHaveBeenCalledTimes(1);
    return classeur.mock.calls[0][1];
  }

  it("un admin responsable de région exporte depuis la racine de l'organisation", async () => {
    expect(await baseExportee(ADMIN)).toBe('NATIONAL');
  });

  it('un responsable non admin exporte sa région', async () => {
    expect(await baseExportee(RESPONSABLE)).toBe(RACINE_JWT);
  });
});

describe("Export d'une catégorie de l'accueil (POST /structure/stats/export/:category)", () => {
  async function cible(perimetre: typeof ADMIN): Promise<string> {
    const s = service();
    const sousArbre = jest.spyOn(s, 'getAllSubStructureUuids').mockRejectedValue(ARRET);
    await expect(
      s.exportMembersByStatCategory('user-1', MEMBRE, RACINE_JWT, 'total', {}, perimetre),
    ).rejects.toBe(ARRET);
    return sousArbre.mock.calls[0][0];
  }

  it("un admin responsable de région exporte depuis la racine de l'organisation", async () => {
    expect(await cible(ADMIN)).toBe('NATIONAL');
  });

  it('un responsable non admin exporte sa région', async () => {
    expect(await cible(RESPONSABLE)).toBe(RACINE_JWT);
  });
});
