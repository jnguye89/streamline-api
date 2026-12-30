import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

/** One user following another. Free, and separate from paying to subscribe. */
@Entity()
@Unique(['followerId', 'followedId'])
export class Follow {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ length: 128 })
  followerId!: string;

  @Index()
  @Column({ length: 128 })
  followedId!: string;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;
}
