import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { VideoVisibility } from 'src/enums/video-visibility.enum';
import { User } from './user.entity';

@Entity()
export class AgoraStream {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ length: 100 })
  channelName!: string;

  @ManyToOne(() => User, (u) => u.streams, {
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
    eager: true,
    nullable: false,
  })
  @JoinColumn({
    name: 'user_id', // FK column on AgoraStream
    referencedColumnName: 'auth0UserId', // points to User.auth0UserId
  })
  user!: User;

  @Index()
  @Column({ length: 16 })
  status!: 'created' | 'live' | 'ended' | 'error';

  /**
   * Who can watch, as chosen before going live, with prices in US cents. Given to
   * the recording when the live ends. The live itself is open to everyone for now.
   */
  @Column({
    type: 'enum',
    enum: VideoVisibility,
    default: VideoVisibility.FREE,
  })
  visibility!: VideoVisibility;

  /**
   * Who could watch it as it went out, set when it goes live. Null for a live chosen as rent or
   * buy (the kiosk's choice), which only its recording has.
   */
  @Column({ type: 'enum', enum: LiveAudience, nullable: true })
  audience?: LiveAudience | null;

  @Column({ type: 'int', nullable: true })
  rentPriceCents?: number | null;

  @Column({ type: 'int', nullable: true })
  buyPriceCents?: number | null;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;

  @Column({ type: 'timestamp', name: 'last_heartbeat_at', nullable: true })
  lastHeartbeatAt?: Date;
}
