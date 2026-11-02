import { HttpException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { AccountingFundWithdrawalsService } from './accounting-fund-withdrawals.service';
import { AccountingFundWithdrawalsController } from './accounting-fund-withdrawals.controller';

/**
 * **Retraits de fonds** : le registre INTERNE où le comptable inscrit chaque retrait sur le
 * montant total disponible. Il ne parle ni à HUB2 ni au guichet (demande du 2026-10-26) : c'est
 * un guide pour les comptes, distinct du « Compte de retrait » lu chez HUB2.
 *
 * Ces tests verrouillent ce qui ne se devine pas à la lecture : le disponible part du NET (les
 * 2 % de HUB2 ne sont jamais arrivés sur le compte), une opération porte toujours qui / quand /
 * quoi, on ne retire jamais plus que le disponible - même à deux en même temps -, et une
 * opération validée ne se modifie ni ne se supprime.
 */

/** Ligne de `acc_fund_withdrawals` telle que TypeORM la rend (les DECIMAL arrivent en chaînes). */
const ligne = (over: Record<string, unknown> = {}) => ({
  id: 1,
  uuid: 'w-1',
  sequence_no: 1,
  amount: '100000.00',
  reason: 'Virement vers le compte bancaire',
  available_before: '67681054.98',
  created_by_uuid: 'u-1',
  created_by_name: 'KOUASSI Awa',
  created_at: new Date('2026-10-20T09:15:00.000Z'),
  updated_at: new Date('2026-10-20T09:15:00.000Z'),
  deleted_at: null,
  ...over,
});

const auteurParDefaut = {
  uuid: 'u-1',
  firstname: 'Awa',
  lastname: 'Kouassi',
  phone_number: '0707000000',
};

function makeService(
  options: {
    /** Σ `payments.total_amount` des paiements réussis (le « Solde application »). */
    brut?: number;
    /** Retraits déjà enregistrés. */
    retraits?: any[];
    /** Le compte `users` de l'auteur ; `null` = introuvable. */
    auteur?: any;
    /** Ce que rend `GET_LOCK` : 1 = obtenu, 0 = délai dépassé, null = erreur. */
    verrou?: 1 | 0 | null;
    /** L'insertion échoue (base indisponible, contrainte…). */
    echecEcriture?: Error;
    /** `RELEASE_LOCK` échoue (connexion perdue après l'écriture). */
    echecLiberation?: boolean;
  } = {},
) {
  /** L'ordre des gestes : c'est lui qui garantit qu'on ne retire pas deux fois le même argent. */
  const journal: string[] = [];
  const ecrits: any[] = [];
  const existants = options.retraits ?? [];

  const manager = {
    find: jest.fn(async () => {
      journal.push('LECTURE');
      return existants;
    }),
    create: jest.fn((_entite: unknown, o: Record<string, unknown>) => ({ ...o })),
    save: jest.fn(async (o: Record<string, unknown>) => {
      journal.push('INSERT');
      if (options.echecEcriture) throw options.echecEcriture;
      const enregistre = {
        ...o,
        id: 99,
        uuid: 'w-nouveau',
        created_at: new Date('2026-10-26T14:32:00.000Z'),
        updated_at: new Date('2026-10-26T14:32:00.000Z'),
        deleted_at: null,
      };
      ecrits.push(enregistre);
      return enregistre;
    }),
  };
  const queryRunner = {
    connect: jest.fn(async () => {
      journal.push('connect');
    }),
    query: jest.fn(async (sql: string) => {
      if (/GET_LOCK/i.test(sql)) {
        journal.push('GET_LOCK');
        return [{ ok: options.verrou === undefined ? 1 : options.verrou }];
      }
      if (/RELEASE_LOCK/i.test(sql)) {
        journal.push('RELEASE_LOCK');
        if (options.echecLiberation) throw new Error('connexion perdue');
        return [{ ok: 1 }];
      }
      throw new Error(`requête inattendue : ${sql}`);
    }),
    manager,
    release: jest.fn(async () => {
      journal.push('release');
    }),
  };
  const dataSource = { createQueryRunner: jest.fn(() => queryRunner) };

  const withdrawalRepo = { find: jest.fn(async () => existants) };
  const userRepo = {
    findOne: jest.fn(async () => (options.auteur === undefined ? auteurParDefaut : options.auteur)),
  };
  const accounting = {
    computeAppSide: jest.fn(async () => ({ count: 4385, gross: options.brut ?? 0 })),
  };

  const service = new AccountingFundWithdrawalsService(
    withdrawalRepo as never,
    userRepo as never,
    accounting as never,
    dataSource as never,
  );

  return { service, journal, ecrits, manager, queryRunner, withdrawalRepo, userRepo, accounting };
}

/** L'exception levée par une promesse, pour lire son code HTTP et son `data.code`. */
async function refus(promesse: Promise<unknown>): Promise<HttpException> {
  try {
    await promesse;
  } catch (e) {
    return e as HttpException;
  }
  throw new Error('la promesse a été tenue alors qu’un refus était attendu');
}
const codeDe = (e: HttpException) => (e.getResponse() as any)?.data?.code;

describe('Retraits de fonds - le montant total disponible', () => {
  it('🚨 disponible = solde application - commission HUB2 de 2 % - retraits enregistrés', async () => {
    const { service } = makeService({
      brut: 69062301,
      retraits: [
        ligne(),
        ligne({ id: 2, uuid: 'w-2', sequence_no: 2, amount: '250000.00' }),
      ],
    });

    const s = await service.situation();

    expect(s).toMatchObject({
      solde_application: 69062301,
      taux_commission: 0.02,
      commission: -1381246.02,
      net_collecte: 67681054.98,
      retraits: -350000,
      disponible: 67331054.98,
      count: 2,
    });
  });

  it('sans aucun retrait, tout le net est disponible et la ligne des retraits vaut 0, pas « -0 »', async () => {
    // `-0` s'afficherait « -0 F.CFA » à l'écran.
    const { service } = makeService({ brut: 15000 });

    const s = await service.situation();

    expect(s.retraits).toBe(0);
    expect(s.disponible).toBe(14700);
    expect(s.items).toEqual([]);
  });

  it('liste les retraits du plus récent au plus ancien, avec N°, auteur et disponible après chaque retrait', async () => {
    const { service } = makeService({
      brut: 69062301,
      retraits: [
        ligne(),
        ligne({
          id: 2,
          uuid: 'w-2',
          sequence_no: 2,
          amount: '250000.00',
          reason: 'Impression du journal',
          available_before: '67581054.98',
          created_by_name: 'Koffi YAO',
          created_at: new Date('2026-10-22T16:05:00.000Z'),
        }),
      ],
    });

    const s = await service.situation();

    expect(s.items.map((r) => r.reference)).toEqual(['RF-0002', 'RF-0001']);
    expect(s.items[0]).toEqual({
      uuid: 'w-2',
      reference: 'RF-0002',
      sequence_no: 2,
      amount: 250000,
      reason: 'Impression du journal',
      available_before: 67581054.98,
      available_after: 67331054.98,
      created_by_name: 'Koffi YAO',
      created_at: '2026-10-22T16:05:00.000Z',
    });
  });
});

describe('Retraits de fonds - enregistrer un retrait', () => {
  it('🚨 inscrit qui / quand / quoi : numéro suivant, auteur connecté, disponible avant le retrait', async () => {
    const { service, ecrits } = makeService({
      brut: 69062301,
      retraits: [ligne(), ligne({ id: 2, uuid: 'w-2', sequence_no: 2, amount: '250000.00' })],
    });

    const r = await service.create(
      { amount: 50000, reason: '  Achat de papier pour le journal  ' },
      'u-1',
    );

    expect(ecrits).toHaveLength(1);
    expect(ecrits[0]).toMatchObject({
      sequence_no: 3,
      amount: '50000',
      reason: 'Achat de papier pour le journal',
      available_before: '67331054.98',
      created_by_uuid: 'u-1',
      created_by_name: 'KOUASSI Awa',
    });
    expect(r).toEqual({
      uuid: 'w-nouveau',
      reference: 'RF-0003',
      sequence_no: 3,
      amount: 50000,
      reason: 'Achat de papier pour le journal',
      available_before: 67331054.98,
      available_after: 67281054.98,
      created_by_name: 'KOUASSI Awa',
      created_at: '2026-10-26T14:32:00.000Z',
    });
  });

  it('« qui » s’écrit comme dans l’en-tête de l’application : le NOM en majuscules, puis le prénom', async () => {
    // Même règle que `formatDisplayName` côté web : le comptable doit s'y reconnaître.
    const { service, ecrits } = makeService({
      brut: 15000,
      auteur: { uuid: 'u-3', firstname: ' Bioh Dji Fabrice ', lastname: 'Sonzahi', phone_number: '0101010101' },
    });

    await service.create({ amount: 1000, reason: 'Frais' }, 'u-3');

    expect(ecrits[0].created_by_name).toBe('SONZAHI Bioh Dji Fabrice');
  });

  it('le tout premier retrait porte le N° 1', async () => {
    const { service, ecrits } = makeService({ brut: 15000 });

    const r = await service.create({ amount: 5000, reason: 'Premier retrait' }, 'u-1');

    expect(ecrits[0].sequence_no).toBe(1);
    expect(r.reference).toBe('RF-0001');
    expect(r.available_after).toBe(9700);
  });

  it('« qui » : le nom du compte de l’auteur ; à défaut de nom, son numéro de téléphone', async () => {
    const { service, ecrits } = makeService({
      brut: 15000,
      auteur: { uuid: 'u-2', firstname: null, lastname: '  ', phone_number: '0505050505' },
    });

    await service.create({ amount: 1000, reason: 'Frais de transport' }, 'u-2');

    expect(ecrits[0].created_by_name).toBe('0505050505');
  });

  it('refuse un auteur introuvable : pas de retrait sans « qui », et rien n’est verrouillé', async () => {
    const { service, journal } = makeService({ brut: 15000, auteur: null });

    const e = await refus(service.create({ amount: 1000, reason: 'Frais' }, 'u-fantome'));

    expect(e.getStatus()).toBe(403);
    expect(codeDe(e)).toBe('AUTEUR_INCONNU');
    expect(journal).toEqual([]);
  });

  it.each([
    ['zéro', 0, 'MONTANT_INVALIDE'],
    ['négatif', -5000, 'MONTANT_INVALIDE'],
    ['avec des centimes', 1250.5, 'MONTANT_INVALIDE'],
    ['du texte', 'abc', 'MONTANT_INVALIDE'],
    ['absent', undefined, 'MONTANT_INVALIDE'],
    ['nul', null, 'MONTANT_INVALIDE'],
    ['infini', Infinity, 'MONTANT_INVALIDE'],
    ['au-delà des entiers sûrs', 2 ** 53, 'MONTANT_INVALIDE'],
  ])('refuse un montant %s, sans rien verrouiller ni écrire', async (_cas, amount, code) => {
    const { service, journal } = makeService({ brut: 15000 });

    const e = await refus(service.create({ amount, reason: 'Frais' }, 'u-1'));

    expect(e.getStatus()).toBe(400);
    expect(codeDe(e)).toBe(code);
    expect(journal).toEqual([]);
  });

  it.each([
    ['absent', undefined, 'MOTIF_REQUIS'],
    ['vide', '', 'MOTIF_REQUIS'],
    ['fait d’espaces', '   ', 'MOTIF_REQUIS'],
    ['qui n’est pas du texte', 12, 'MOTIF_REQUIS'],
    ['de plus de 500 caractères', 'x'.repeat(501), 'MOTIF_TROP_LONG'],
  ])('refuse un motif %s, sans rien verrouiller ni écrire', async (_cas, reason, code) => {
    const { service, journal } = makeService({ brut: 15000 });

    const e = await refus(service.create({ amount: 1000, reason }, 'u-1'));

    expect(e.getStatus()).toBe(400);
    expect(codeDe(e)).toBe(code);
    expect(journal).toEqual([]);
  });

  it('un motif de 500 caractères exactement est accepté', async () => {
    const { service, ecrits } = makeService({ brut: 15000 });

    await service.create({ amount: 1000, reason: 'x'.repeat(500) }, 'u-1');

    expect(ecrits[0].reason).toHaveLength(500);
  });

  it('🚨 refuse un montant supérieur au disponible, dit combien est disponible, et n’écrit rien', async () => {
    // Net = 69 062 301 - 2 % = 67 681 054,98 : le franc d'au-dessus dépasse déjà.
    const { service, journal } = makeService({ brut: 69062301 });

    const e = await refus(service.create({ amount: 67681055, reason: 'Tout retirer' }, 'u-1'));

    expect(e.getStatus()).toBe(409);
    expect(codeDe(e)).toBe('DISPONIBLE_INSUFFISANT');
    expect((e.getResponse() as any).data.disponible).toBe(67681054.98);
    expect(journal).not.toContain('INSERT');
    // Le refus rend le verrou et la connexion : sinon plus personne ne pourrait retirer.
    expect(journal).toContain('RELEASE_LOCK');
    expect(journal[journal.length - 1]).toBe('release');
  });

  it('les retraits déjà enregistrés réduisent ce qui peut encore être retiré', async () => {
    // Net 14 700 - 10 000 déjà retirés = 4 700 disponibles.
    const { service } = makeService({
      brut: 15000,
      retraits: [ligne({ amount: '10000.00', available_before: '14700.00' })],
    });

    const e = await refus(service.create({ amount: 4701, reason: 'Trop' }, 'u-1'));
    const r = await service.create({ amount: 4700, reason: 'Le reste' }, 'u-1');

    expect(codeDe(e)).toBe('DISPONIBLE_INSUFFISANT');
    expect((e.getResponse() as any).data.disponible).toBe(4700);
    expect(r.available_after).toBe(0);
  });

  it('🚨 le verrou est pris AVANT de lire les retraits et rendu APRÈS l’écriture', async () => {
    // Rendu avant l'écriture, un second comptable lirait le même disponible et les deux retraits
    // passeraient, à eux deux au-delà de ce qui existe.
    const { service, journal } = makeService({ brut: 15000 });

    await service.create({ amount: 1000, reason: 'Frais' }, 'u-1');

    const rang = (geste: string) => journal.indexOf(geste);
    expect(rang('GET_LOCK')).toBeGreaterThanOrEqual(0);
    expect(rang('GET_LOCK')).toBeLessThan(rang('LECTURE'));
    expect(rang('LECTURE')).toBeLessThan(rang('INSERT'));
    expect(rang('INSERT')).toBeLessThan(rang('RELEASE_LOCK'));
    expect(journal[journal.length - 1]).toBe('release');
  });

  it('le verrou et la connexion sont rendus même quand l’écriture échoue', async () => {
    const panne = new Error('base indisponible');
    const { service, journal } = makeService({ brut: 15000, echecEcriture: panne });

    await expect(service.create({ amount: 1000, reason: 'Frais' }, 'u-1')).rejects.toBe(panne);

    expect(journal).toContain('RELEASE_LOCK');
    expect(journal[journal.length - 1]).toBe('release');
  });

  it('🚨 un incident en rendant le verrou ne fait pas passer un retrait ENREGISTRÉ pour un échec', async () => {
    // Le retrait est écrit : annoncer une erreur pousserait le comptable à le refaire, et le
    // registre compterait deux fois le même argent. MySQL rend de lui-même le verrou d'une
    // connexion perdue.
    const { service, ecrits, journal } = makeService({ brut: 15000, echecLiberation: true });

    const r = await service.create({ amount: 1000, reason: 'Frais' }, 'u-1');

    expect(ecrits).toHaveLength(1);
    expect(r.reference).toBe('RF-0001');
    expect(journal[journal.length - 1]).toBe('release');
  });

  it.each([
    ['délai dépassé', 0],
    ['erreur du verrou', null],
  ])('verrou non obtenu (%s) : refus lisible, rien n’est lu ni écrit, la connexion est rendue', async (_cas, verrou) => {
    const { service, journal } = makeService({ brut: 15000, verrou: verrou as 0 | null });

    const e = await refus(service.create({ amount: 1000, reason: 'Frais' }, 'u-1'));

    expect(e.getStatus()).toBe(503);
    expect(codeDe(e)).toBe('RETRAIT_EN_COURS');
    expect(journal).not.toContain('LECTURE');
    expect(journal).not.toContain('INSERT');
    expect(journal[journal.length - 1]).toBe('release');
  });
});

describe('Retraits de fonds - garde-fou', () => {
  it('🚨 une opération validée est définitive : le contrôleur ne sert que la lecture et l’enregistrement', () => {
    const proto = AccountingFundWithdrawalsController.prototype as unknown as Record<string, unknown>;
    const verbes = Object.getOwnPropertyNames(proto)
      .filter((nom) => nom !== 'constructor')
      .map((nom) => Reflect.getMetadata(METHOD_METADATA, proto[nom] as object))
      .filter((verbe) => verbe !== undefined)
      .sort();

    expect(verbes).toEqual([RequestMethod.GET, RequestMethod.POST].sort());
  });
});
