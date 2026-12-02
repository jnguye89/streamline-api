import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * A user's channel: some of their videos, played back to back on the watch page. One per user;
 * the row is made the first time they save it.
 */
@Entity()
export class Channel {
  @PrimaryGeneratedColumn()
  id!: number;

  /** Auth0 id of the owner. */
  @Index({ unique: true })
  @Column({ length: 255 })
  userId!: string;

  /** On the watch page. Off keeps the list, just doesn't show it. */
  @Column({ default: false })
  enabled!: boolean;

  /**
   * Start over after the last video instead of moving on. Only takes effect while the videos
   * add up to the configured minimum (CHANNEL_LOOP_MIN_SECONDS); kept otherwise.
   */
  @Column({ default: false })
  loop!: boolean;

  /** Saved for when there are ads; nothing plays any yet. */
  @Column({ default: false })
  adBreaks!: boolean;

  /** A video that becomes free (or free with ads) is added to the end by itself. */
  @Column({ default: false })
  autoAddFree!: boolean;

  /** Allows subscriber videos on the channel. Until people can subscribe, everyone can watch. */
  @Column({ default: false })
  subscribersOnly!: boolean;

  /** Video ids in play order. */
  @Column({ type: 'simple-json' })
  videoIds!: number[];

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;
}
