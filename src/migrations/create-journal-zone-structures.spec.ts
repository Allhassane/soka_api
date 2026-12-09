import { QueryRunner } from 'typeorm';
import { CreateJournalZoneStructures1784000000000 } from './1784000000000-CreateJournalZoneStructures';

/**
 * Migration `journal_zone_structures` : création idempotente + reprise de l'ancienne
 * racine unique (`journal_zones.structure_uuid`). Faux `QueryRunner` scripté, comme
 * pour `add-members-matricule-unique-index.spec.ts` : la base locale ne permet pas
 * de rejouer tous les cas (table déjà là, zone dont la « région » est une ville...).
 */
const fakeRunner = (rep: {
  tableExiste: boolean;
  zones: Array<{
    uuid: string;
    structure_uuid: string;
    admin_uuid: string | null;
  }>;
  structuresValides: string[];
  liensExistants?: Array<{ zone_uuid: string; structure_uuid: string }>;
}) => {
  const executees: Array<{ sql: string; params?: unknown[] }> = [];
  const qr = {
    query: async (sql: string, params?: unknown[]) => {
      executees.push({ sql, params });
      if (sql.includes('information_schema.TABLES')) {
        const nom = (params ?? [])[0];
        if (nom === 'journal_zone_structures')
          return rep.tableExiste ? [{ 1: 1 }] : [];
        return [{ 1: 1 }]; // journal_zones existe
      }
      if (sql.includes('FROM journal_zones')) return rep.zones;
      if (sql.includes('FROM structures')) {
        return (params as string[])
          .filter((u) => rep.structuresValides.includes(u))
          .map((uuid) => ({ uuid }));
      }
      if (sql.includes('FROM journal_zone_structures'))
        return rep.liensExistants ?? [];
      return [];
    },
  } as unknown as QueryRunner;
  return { qr, executees };
};

const inserts = (e: Array<{ sql: string; params?: unknown[] }>) =>
  e.filter((x) => x.sql.includes('INSERT INTO journal_zone_structures'));

describe('CreateJournalZoneStructures.up', () => {
  const migration = new CreateJournalZoneStructures1784000000000();

  it('crée la table quand elle est absente, sans DEFAULT (UUID())', async () => {
    const { qr, executees } = fakeRunner({
      tableExiste: false,
      zones: [],
      structuresValides: [],
    });
    await migration.up(qr);
    const create = executees.find((x) => x.sql.includes('CREATE TABLE'));
    expect(create).toBeDefined();
    expect(create!.sql).not.toMatch(/UUID\(\)/);
  });

  it('ne recrée pas une table existante (idempotence)', async () => {
    const { qr, executees } = fakeRunner({
      tableExiste: true,
      zones: [],
      structuresValides: [],
    });
    await migration.up(qr);
    expect(executees.some((x) => x.sql.includes('CREATE TABLE'))).toBe(false);
  });

  it('reprend la structure de chaque zone, sauf une « région » qui est une ville', async () => {
    const { qr, executees } = fakeRunner({
      tableExiste: true,
      zones: [
        { uuid: 'Z1', structure_uuid: 'S-CENTRE', admin_uuid: 'A' },
        { uuid: 'Z2', structure_uuid: 'UNE-VILLE', admin_uuid: null },
      ],
      structuresValides: ['S-CENTRE'],
    });
    await migration.up(qr);
    const ins = inserts(executees);
    expect(ins).toHaveLength(1);
    const [uuid, zone, structure, admin] = ins[0].params as string[];
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect([zone, structure, admin]).toEqual(['Z1', 'S-CENTRE', 'A']);
  });

  it('ne duplique pas un lien déjà repris (rejeu)', async () => {
    const { qr, executees } = fakeRunner({
      tableExiste: true,
      zones: [{ uuid: 'Z1', structure_uuid: 'S-CENTRE', admin_uuid: 'A' }],
      structuresValides: ['S-CENTRE'],
      liensExistants: [{ zone_uuid: 'Z1', structure_uuid: 'S-CENTRE' }],
    });
    await migration.up(qr);
    expect(inserts(executees)).toHaveLength(0);
  });
});

describe('CreateJournalZoneStructures.down', () => {
  it('supprime la table', async () => {
    const { qr, executees } = fakeRunner({
      tableExiste: true,
      zones: [],
      structuresValides: [],
    });
    await new CreateJournalZoneStructures1784000000000().down(qr);
    expect(
      executees.some((x) =>
        x.sql.includes('DROP TABLE `journal_zone_structures`'),
      ),
    ).toBe(true);
  });
});
