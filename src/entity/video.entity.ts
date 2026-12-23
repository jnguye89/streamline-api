import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
} from 'typeorm';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

export enum VideoStatus {
  /** Never put through the enhancing worker. */
  PENDING = 'pending',
  QUEUED = 'queued',
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  FAILED = 'failed',
}

@Entity()
export class Video {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ length: 255 })
  user!: string;

  @Column({ length: 2083 })
  videoPath!: string;

  @Column({ length: 2083, nullable: true })
  processedPath?: string;

  @Column({ length: 255, nullable: true })
  title?: string;

  @Column({ length: 2083, nullable: true })
  thumbnailUrl?: string;

  @Column({ type: 'enum', enum: VideoStatus, default: VideoStatus.PENDING })
  status!: VideoStatus;

  @Column({ type: 'int', default: 0 })
  viewCount!: number;

  @Column({ type: 'int', default: 0 })
  likeCount!: number;

  /** Who can watch. Free by default, which is how every video behaves today. */
  @Column({
    type: 'enum',
    enum: VideoVisibility,
    default: VideoVisibility.FREE,
  })
  visibility!: VideoVisibility;

  /** US cents. Null: not for rent. Only used while visibility is rent_buy; kept otherwise. */
  @Column({ type: 'int', nullable: true })
  rentPriceCents?: number | null;

  /** US cents. Null: not for sale. Only used while visibility is rent_buy; kept otherwise. */
  @Column({ type: 'int', nullable: true })
  buyPriceCents?: number | null;

  /**
   * Length in seconds. Read by the processing worker, or reported by the owner's app for videos
   * that were never processed. Null until either has happened.
   */
  @Column({ type: 'float', nullable: true })
  durationSeconds?: number | null;

  /** Agora's id for the recording this came from; its files' names start with it. */
  @Index()
  @Column({ type: 'varchar', length: 64, nullable: true })
  recordingSid?: string | null;

  /**
   * When the recording was ended, while its file is still on its way to S3. Until this is null
   * videoPath is a placeholder, and only the owner sees the video.
   */
  @Index()
  @Column({ type: 'timestamp', nullable: true })
  savingSince?: Date | null;

  /** "Enhance video" was pressed before the file arrived. */
  @Column({ type: 'boolean', default: false })
  processWhenSaved!: boolean;

  /** When enhancing was last asked for; one that has taken far too long can be tried again. */
  @Column({ type: 'timestamp', nullable: true })
  enhanceRequestedAt?: Date | null;

  /** Set automatically on INSERT */
  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  /** Bumped automatically on UPDATE */
  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamp', name: 'deleted_at', nullable: true })
  deletedAt?: Date;
}
