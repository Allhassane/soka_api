import { randomUUID } from 'crypto';
import { BeforeInsert, Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { DateTimeEntity } from 'src/shared/entities/date-time.entity';

/**
 * Un **retrait de fonds** : une sortie d'argent inscrite par le comptable sur le montant total
 * disponible (net collecté - retraits déjà inscrits). Registre INTERNE à l'application, qui sert
 * de guide pour les comptes : il ne parle ni à HUB2 ni au guichet.
 *
 * 🚨 **À ne pas confondre avec le « Compte de retrait »** de la situation globale : celui-là est
 * LU CHEZ HUB2 (approvisionnements collecte → transfert) et entre dans le décompte du solde HUB2.
 * Les deux ne se mélangent pas : un retrait de fonds ne touche pas ce décompte.
 *
 * 🚨 **Une ligne écrite est définitive** : aucune route ne la modifie ni ne la supprime - c'est ce
 * qui fait du registre une trace (qui / quand / quoi). `updated_at` / `deleted_at` ne viennent que
 * de `DateTimeEntity`, la convention de toutes les tables.
 */
@Entity({ name: 'acc_fund_withdrawals' })
export class AccFundWithdrawalEntity extends DateTimeEntity {
  @PrimaryGeneratedColumn()
  id: number;

  // Pas de `default: () => '(UUID())'` : blocage binlog STATEMENT connu sur cette base, et
  // `synchronize` étant off, un défaut déclaré ici n'atteindrait jamais le schéma réel.
  @Column({ type: 'char', length: 36, unique: true })
  uuid: string;

  @BeforeInsert()
  ensureUuid() {
    this.uuid = this.uuid ?? randomUUID();
  }

  /**
   * Numéro d'ordre (1, 2, 3…) : la fiche porte « RF-0001 ». Attribué sous verrou au moment du
   * retrait ; l'index unique attrape un doublon plutôt que de numéroter deux fiches pareil.
   */
  @Column({ type: 'int', unsigned: true, unique: true })
  sequence_no: number;

  /** Montant retiré, en F.CFA entiers (le DECIMAL arrive en chaîne). */
  @Column({ type: 'decimal', precision: 14, scale: 2 })
  amount: string;

  /** « Quoi » : l'objet du retrait, saisi par le comptable. */
  @Column({ type: 'varchar', length: 500 })
  reason: string;

  /**
   * Montant total disponible AU MOMENT du retrait, avant de le déduire. Figé ici : le net
   * collecté grandit avec chaque paiement, et la fiche doit rester celle du jour du retrait.
   */
  @Column({ type: 'decimal', precision: 14, scale: 2 })
  available_before: string;

  /** « Qui » : le compte `users` connecté. */
  @Column({ type: 'char', length: 36, nullable: true })
  created_by_uuid: string | null;

  /** Son nom tel qu'il était au moment du retrait : la trace ne doit pas suivre un renommage. */
  @Column({ type: 'varchar', length: 255 })
  created_by_name: string;
}
