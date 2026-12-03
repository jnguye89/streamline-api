import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * One of a user's channels: some of their videos, played back to back on the watch page. A user
 * can have several. Each is found by its name and number together ("Hashem 15"), which no two
 * channels share.
 */
@Entity()
@Index(['name', 'number'], { unique: true })
export class Channel {
  @PrimaryGeneratedColumn()
  id!: number;

  /** Auth0 id of the owner. */
  @Index()
  @Column({ length: 255 })
  userId!: string;

  /** The owner's name as it was when the channel was made, e.g. "Hashem". */
  @Column({ length: 40, default: '' })
  name!: string;

  /**
   * 1 to 999; with the name, what people know the channel by ("Hashem 15"). Null only on a
   * channel made before channels had numbers, until its owner next opens their channels.
   */
  @Column({ type: 'int', nullable: true })
  number!: number | null;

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
