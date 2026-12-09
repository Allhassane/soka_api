/// <reference types="jest" />
import { buildZoneResolver, findTakenElsewhere } from './zone-assignment';

/**
 * Arbre de test (extrait réel simplifié) :
 *   NATIONAL
 *   └─ REGION JUSTICE
 *      ├─ CR1 ── OSAKA (centre) ── CH-OSAKA (chapitre) ── G1 (groupe)
 *      │      └─ GRAND-VOEU (centre)
 *      └─ CR2 ── TOUMODI-DIMBOKRO (centre) ─┬─ ICHINDAI (chapitre)
 *                                            └─ TOUR (chapitre)
 */
const structures = [
  { uuid: 'NAT', parent_uuid: null },
  { uuid: 'JUS', parent_uuid: 'NAT' },
  { uuid: 'CR1', parent_uuid: 'JUS' },
  { uuid: 'OSAKA', parent_uuid: 'CR1' },
  { uuid: 'CH-OSAKA', parent_uuid: 'OSAKA' },
  { uuid: 'G1', parent_uuid: 'CH-OSAKA' },
  { uuid: 'GRAND-VOEU', parent_uuid: 'CR1' },
  { uuid: 'CR2', parent_uuid: 'JUS' },
  { uuid: 'TD', parent_uuid: 'CR2' },
  { uuid: 'ICHINDAI', parent_uuid: 'TD' },
  { uuid: 'TOUR', parent_uuid: 'TD' },
];

describe('buildZoneResolver - rattachement abonné -> zone', () => {
  it('une zone peut regrouper plusieurs structures racines (cas du modèle avril 2026)', () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z10', number: 10 }],
      zoneStructures: [
        { zone_uuid: 'Z10', structure_uuid: 'OSAKA' },
        { zone_uuid: 'Z10', structure_uuid: 'GRAND-VOEU' },
      ],
      zoneCities: [],
      structures,
    });
    expect(r.resolve('G1', null)).toEqual({
      zone_uuid: 'Z10',
      source: 'structure',
    });
    expect(r.resolve('GRAND-VOEU', null)).toEqual({
      zone_uuid: 'Z10',
      source: 'structure',
    });
    expect(r.structureCountByZone.get('Z10')).toBe(2);
  });

  it('un centre à cheval sur deux zones se découpe par chapitre', () => {
    const r = buildZoneResolver({
      zones: [
        { uuid: 'Z16', number: 16 },
        { uuid: 'Z17', number: 17 },
      ],
      zoneStructures: [
        { zone_uuid: 'Z16', structure_uuid: 'ICHINDAI' },
        { zone_uuid: 'Z17', structure_uuid: 'TOUR' },
      ],
      zoneCities: [],
      structures,
    });
    expect(r.resolve('ICHINDAI', null)?.zone_uuid).toBe('Z16');
    expect(r.resolve('TOUR', null)?.zone_uuid).toBe('Z17');
    // Un membre rattaché directement au centre n'est couvert par aucune racine.
    expect(r.resolve('TD', null)).toBeNull();
  });

  it("l'ancêtre le PLUS PROCHE l'emporte quand des racines sont imbriquées", () => {
    const r = buildZoneResolver({
      zones: [
        { uuid: 'ZA', number: 1 },
        { uuid: 'ZB', number: 2 },
      ],
      zoneStructures: [
        { zone_uuid: 'ZA', structure_uuid: 'CR1' },
        { zone_uuid: 'ZB', structure_uuid: 'CH-OSAKA' },
      ],
      zoneCities: [],
      structures,
    });
    expect(r.resolve('G1', null)?.zone_uuid).toBe('ZB');
    expect(r.resolve('GRAND-VOEU', null)?.zone_uuid).toBe('ZA');
  });

  it('la structure est prioritaire sur la ville ; la ville sert de secours', () => {
    const r = buildZoneResolver({
      zones: [
        { uuid: 'Z1', number: 1 },
        { uuid: 'Z2', number: 2 },
      ],
      zoneStructures: [{ zone_uuid: 'Z1', structure_uuid: 'OSAKA' }],
      zoneCities: [{ zone_uuid: 'Z2', city_uuid: 'ABIDJAN' }],
      structures,
    });
    expect(r.resolve('G1', 'ABIDJAN')).toEqual({
      zone_uuid: 'Z1',
      source: 'structure',
    });
    expect(r.resolve('TOUR', 'ABIDJAN')).toEqual({
      zone_uuid: 'Z2',
      source: 'city',
    });
    expect(r.resolve('TOUR', 'BOUAKE')).toBeNull();
    expect(r.resolve(null, null)).toBeNull();
  });

  it('compatibilité : sans racine déclarée, structure_uuid de la zone sert de racine', () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z1', number: 1, structure_uuid: 'OSAKA' }],
      zoneStructures: [],
      zoneCities: [],
      structures,
    });
    expect(r.resolve('G1', null)?.zone_uuid).toBe('Z1');
  });

  it('dès que des racines sont déclarées, structure_uuid redevient un simple libellé', () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z1', number: 1, structure_uuid: 'JUS' }],
      zoneStructures: [{ zone_uuid: 'Z1', structure_uuid: 'OSAKA' }],
      zoneCities: [],
      structures,
    });
    expect(r.resolve('G1', null)?.zone_uuid).toBe('Z1');
    expect(r.resolve('TOUR', null)).toBeNull();
  });

  it("une « région » qui est une ville (et non une structure) n'est jamais une racine", () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z1', number: 1, structure_uuid: 'UNE-VILLE' }],
      zoneStructures: [],
      zoneCities: [],
      structures,
    });
    expect(r.rootToZone.size).toBe(0);
  });

  it("les liens d'une zone supprimée (absente des zones actives) sont ignorés", () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z1', number: 1 }],
      zoneStructures: [{ zone_uuid: 'ZSUPPR', structure_uuid: 'OSAKA' }],
      zoneCities: [{ zone_uuid: 'ZSUPPR', city_uuid: 'ABIDJAN' }],
      structures,
    });
    expect(r.resolve('G1', 'ABIDJAN')).toBeNull();
  });

  it('doublon (même racine ou même ville dans deux zones) : le plus petit numéro gagne, quel que soit l’ordre de lecture', () => {
    const r = buildZoneResolver({
      zones: [
        { uuid: 'Z9', number: 9 },
        { uuid: 'Z3', number: 3 },
      ],
      zoneStructures: [
        { zone_uuid: 'Z9', structure_uuid: 'OSAKA' },
        { zone_uuid: 'Z3', structure_uuid: 'OSAKA' },
      ],
      zoneCities: [
        { zone_uuid: 'Z9', city_uuid: 'DALOA' },
        { zone_uuid: 'Z3', city_uuid: 'DALOA' },
      ],
      structures,
    });
    expect(r.resolve('G1', null)?.zone_uuid).toBe('Z3');
    expect(r.resolve('TOUR', 'DALOA')?.zone_uuid).toBe('Z3');
  });

  it('une racine inconnue de la pyramide est ignorée et une boucle parent ne bloque pas', () => {
    const r = buildZoneResolver({
      zones: [{ uuid: 'Z1', number: 1 }],
      zoneStructures: [{ zone_uuid: 'Z1', structure_uuid: 'FANTOME' }],
      zoneCities: [],
      structures: [
        { uuid: 'A', parent_uuid: 'B' },
        { uuid: 'B', parent_uuid: 'A' },
      ],
    });
    expect(r.rootToZone.size).toBe(0);
    expect(r.resolve('A', null)).toBeNull();
  });
});

describe('findTakenElsewhere - contrôle « déjà dans une autre zone »', () => {
  const existing = [
    { zone_uuid: 'Z1', key: 'OSAKA' },
    { zone_uuid: 'Z2', key: 'TOUR' },
    { zone_uuid: 'ZSUPPR', key: 'ICHINDAI' },
  ];
  const active = new Set(['Z1', 'Z2']);

  it('signale un élément tenu par une autre zone active', () => {
    const t = findTakenElsewhere(
      ['OSAKA', 'GRAND-VOEU'],
      existing,
      'Z2',
      active,
    );
    expect(Array.from(t.entries())).toEqual([['OSAKA', 'Z1']]);
  });

  it("n'oppose pas à une zone ses propres liens (modification)", () => {
    expect(findTakenElsewhere(['OSAKA'], existing, 'Z1', active).size).toBe(0);
  });

  it("ignore les liens d'une zone supprimée", () => {
    expect(findTakenElsewhere(['ICHINDAI'], existing, null, active).size).toBe(
      0,
    );
  });

  it('création (zone_uuid null) : tout lien actif bloque', () => {
    expect(
      findTakenElsewhere(['TOUR'], existing, null, active).get('TOUR'),
    ).toBe('Z2');
  });
});
