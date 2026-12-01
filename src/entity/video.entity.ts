import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
} from 'typeorm';
import { VideoVisibility } from 'src/enums/video-visibility.enum';

export enum VideoStatus {
  PENDING = 'pending',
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

  /** Set automatically on INSERT */
  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  /** Bumped automatically on UPDATE */
  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamp', name: 'deleted_at', nullable: true })
  deletedAt?: Date;
}
