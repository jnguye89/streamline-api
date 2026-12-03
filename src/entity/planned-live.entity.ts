import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { LiveAudience } from 'src/enums/live-audience.enum';

/**
 * A live someone has put on their profile for later, from the Live tab's "Later", so people
 * know when it starts (and, once tickets can be bought, can buy one before it does).
 */
@Entity()
export class PlannedLive {
  @PrimaryGeneratedColumn()
  id!: number;

  @Index()
  @Column({ name: 'user_id', type: 'varchar', length: 128 })
  userId!: string;

  @Column({ name: 'starts_at', type: 'timestamp' })
  startsAt!: Date;

  /** Who can watch it, as chosen when it was planned. */
  @Column({ type: 'enum', enum: LiveAudience, default: LiveAudience.FREE })
  audience!: LiveAudience;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;
}
