import { DateTimeEntity } from 'src/shared/entities/date-time.entity';
import { StructureEntity } from 'src/structure/entities/structure.entity';
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  BeforeInsert,
  Index,
} from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { JournalZoneEntity } from './journal-zone.entity';

/**
 * Structure RACINE d'une zone de distribution (centre, chapitre... de la pyramide).
 * Une zone en déclare N : un abonné est rattaché à la zone dont une racine est
 * l'ancêtre le plus proche de sa structure (cf. `zone-assignment.ts`).
 * Une structure ne peut appartenir qu'à une seule zone active (contrôle applicatif
 * dans `JournalZoneService`, qui tient compte des zones supprimées).
 */
@Entity({ name: 'journal_zone_structures' })
export class JournalZoneStructureEntity extends DateTimeEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'char', length: 36, unique: true })
  uuid: string;

  @BeforeInsert()
  ensureUuid() {
    this.uuid = this.uuid ?? uuidv4();
  }

  @Index()
  @Column({ type: 'char', length: 36 })
  zone_uuid: string;

  @ManyToOne(() => JournalZoneEntity, (z) => z.zoneStructures, {
    nullable: false,
    createForeignKeyConstraints: false,
  })
  @JoinColumn({ name: 'zone_uuid', referencedColumnName: 'uuid' })
  zone: JournalZoneEntity;

  @Index()
  @Column({ type: 'char', length: 36 })
  structure_uuid: string;

  @ManyToOne(() => StructureEntity, {
    nullable: true,
    createForeignKeyConstraints: false,
  })
  @JoinColumn({ name: 'structure_uuid', referencedColumnName: 'uuid' })
  structure: StructureEntity | null;

  @Column({ type: 'char', length: 36, nullable: true })
  admin_uuid: string;
}
