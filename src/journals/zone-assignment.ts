/**
 * Rattachement d'un abonné à une zone de distribution du journal - logique PURE
 * (aucun accès base), partagée par le calcul du besoin, la liste nominative des
 * abonnés d'une zone et le rapport d'impression, pour qu'ils ne divergent jamais.
 *
 * Règle :
 *  1. Par STRUCTURE (prioritaire) : une zone déclare N structures racines
 *     (`journal_zone_structures`, centres ou chapitres). L'abonné va dans la zone
 *     dont une racine est l'ancêtre le PLUS PROCHE de sa structure (remontée par
 *     `parent_uuid`). Une zone sans racine déclarée garde l'ancien comportement :
 *     son `structure_uuid` sert de racine s'il désigne une vraie structure.
 *  2. Par VILLE (secours) : `members.city_uuid` appartient aux villes de la zone.
 *  3. Sinon : non rattaché.
 *
 * Seuls les rattachements des zones ACTIVES comptent (une zone supprimée en soft
 * delete garde ses lignes de liaison mais ne capte plus personne). En cas de
 * doublon (même racine ou même ville dans deux zones - interdit à la saisie mais
 * possible sur des données anciennes), la zone de plus petit numéro l'emporte :
 * le résultat est déterministe au lieu de dépendre de l'ordre de lecture.
 */

export interface ZoneLite {
  uuid: string;
  number?: number | null;
  structure_uuid?: string | null;
}

export interface ZoneStructureLink {
  zone_uuid: string;
  structure_uuid: string;
}

export interface ZoneCityLink {
  zone_uuid: string;
  city_uuid: string;
}

export interface StructureLite {
  uuid: string;
  parent_uuid?: string | null;
}

export type ZoneAssignment = {
  zone_uuid: string;
  source: 'structure' | 'city';
} | null;

export interface ZoneResolver {
  resolve(
    structure_uuid: string | null | undefined,
    city_uuid: string | null | undefined,
  ): ZoneAssignment;
  /** racine (structure) -> zone */
  rootToZone: Map<string, string>;
  /** ville -> zone */
  cityToZone: Map<string, string>;
  structureCountByZone: Map<string, number>;
  cityCountByZone: Map<string, number>;
}

export function buildZoneResolver(input: {
  zones: ZoneLite[];
  zoneStructures: ZoneStructureLink[];
  zoneCities: ZoneCityLink[];
  structures: StructureLite[];
}): ZoneResolver {
  const order = new Map<string, number>();
  [...input.zones]
    .sort(
      (a, b) =>
        (a.number ?? Number.MAX_SAFE_INTEGER) -
          (b.number ?? Number.MAX_SAFE_INTEGER) || a.uuid.localeCompare(b.uuid),
    )
    .forEach((z, i) => order.set(z.uuid, i));
  const byZoneOrder = <T extends { zone_uuid: string }>(links: T[]) =>
    links
      .filter((l) => order.has(l.zone_uuid))
      .sort((a, b) => order.get(a.zone_uuid)! - order.get(b.zone_uuid)!);

  const parentOf = new Map<string, string | null>();
  for (const s of input.structures) {
    const p = s.parent_uuid && s.parent_uuid.trim() ? s.parent_uuid : null;
    parentOf.set(s.uuid, p);
  }

  const rootToZone = new Map<string, string>();
  const structureCountByZone = new Map<string, number>();
  const zonesWithLinks = new Set<string>();
  for (const l of byZoneOrder(input.zoneStructures)) {
    zonesWithLinks.add(l.zone_uuid);
    if (!parentOf.has(l.structure_uuid) || rootToZone.has(l.structure_uuid)) {
      continue;
    }
    rootToZone.set(l.structure_uuid, l.zone_uuid);
    structureCountByZone.set(
      l.zone_uuid,
      (structureCountByZone.get(l.zone_uuid) ?? 0) + 1,
    );
  }
  // Compatibilité : zone sans racine déclarée -> son structure_uuid (si structure).
  for (const z of [...input.zones].sort(
    (a, b) => order.get(a.uuid)! - order.get(b.uuid)!,
  )) {
    const su = z.structure_uuid;
    if (zonesWithLinks.has(z.uuid) || !su || !parentOf.has(su)) continue;
    if (rootToZone.has(su)) continue;
    rootToZone.set(su, z.uuid);
    structureCountByZone.set(
      z.uuid,
      (structureCountByZone.get(z.uuid) ?? 0) + 1,
    );
  }

  const cityToZone = new Map<string, string>();
  const cityCountByZone = new Map<string, number>();
  for (const l of byZoneOrder(input.zoneCities)) {
    if (cityToZone.has(l.city_uuid)) continue;
    cityToZone.set(l.city_uuid, l.zone_uuid);
    cityCountByZone.set(
      l.zone_uuid,
      (cityCountByZone.get(l.zone_uuid) ?? 0) + 1,
    );
  }

  const memo = new Map<string, string | null>();
  const zoneForStructure = (su: string | null | undefined): string | null => {
    if (!su) return null;
    const cached = memo.get(su);
    if (cached !== undefined) return cached;
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: string | null = su;
    let found: string | null = null;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      path.push(cur);
      const z = rootToZone.get(cur);
      if (z) {
        found = z;
        break;
      }
      cur = parentOf.get(cur) ?? null;
    }
    for (const p of path) if (!memo.has(p)) memo.set(p, found);
    return found;
  };

  return {
    resolve(structure_uuid, city_uuid) {
      const byStructure = zoneForStructure(structure_uuid);
      if (byStructure) return { zone_uuid: byStructure, source: 'structure' };
      const byCity = city_uuid ? cityToZone.get(city_uuid) : undefined;
      if (byCity) return { zone_uuid: byCity, source: 'city' };
      return null;
    },
    rootToZone,
    cityToZone,
    structureCountByZone,
    cityCountByZone,
  };
}

/**
 * Éléments demandés pour une zone qui sont déjà rattachés à une AUTRE zone active.
 * Renvoie une map élément -> zone qui le détient déjà.
 */
export function findTakenElsewhere(
  requested: string[],
  existing: { zone_uuid: string; key: string }[],
  currentZoneUuid: string | null,
  activeZoneUuids: Set<string>,
): Map<string, string> {
  const wanted = new Set(requested.filter(Boolean));
  const taken = new Map<string, string>();
  for (const e of existing) {
    if (!wanted.has(e.key)) continue;
    if (e.zone_uuid === currentZoneUuid) continue;
    if (!activeZoneUuids.has(e.zone_uuid)) continue;
    if (!taken.has(e.key)) taken.set(e.key, e.zone_uuid);
  }
  return taken;
}
