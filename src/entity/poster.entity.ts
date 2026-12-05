import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type PosterItemKind = 'image' | 'video';

/** One picture (or short video) on a poster. Stored in S3, public, like profile pictures. */
export type PosterItem = {
  /** A uuid, so a picture keeps its id when the order changes. */
  id: string;
  kind: PosterItemKind;
  url: string;
};

/**
 * One of a user's posters: their own pictures, shown one at a time on their TV (or full screen
 * on their phone) like a presentation they control from the app. A user can have several
 * ("Menu", "Happy hour"); at most one is on the TV at a time.
 */
@Entity()
export class Poster {
  @PrimaryGeneratedColumn()
  id!: number;

  /** Auth0 id of the owner. */
  @Index()
  @Column({ length: 255 })
  userId!: string;

  @Column({ length: 40 })
  name!: string;

  /** In the order they're shown. */
  @Column({ type: 'simple-json' })
  items!: PosterItem[];

  /** The picture showing now (the one picked in the app); null when there are none. */
  @Column({ type: 'varchar', length: 36, nullable: true })
  currentItemId!: string | null;

  /** How long each picture stays up before the next. One of POSTER_SECONDS. */
  @Column({ type: 'int', default: 10 })
  secondsPerPicture!: number;

  /** On the TV, take turns with your other posters; off, only this one is up. */
  @Column({ default: false })
  alternate!: boolean;

  /** After the last picture, start over; off, stay on the last one. */
  @Column({ default: true })
  loop!: boolean;

  /** Showing on the owner's TV. At most one of their posters is. */
  @Column({ default: false })
  onTv!: boolean;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;
}
