import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * One person's monthly subscription to a creator. Written only from what Stripe reports
 * (webhooks), never from the app, so it can't say someone paid when they didn't. A row per
 * Stripe subscription: someone who cancels and later subscribes again gets a second row.
 *
 * `source` leaves room for subscriptions bought elsewhere later (the App Store).
 */
@Entity()
@Index(['subscriberId', 'creatorId'])
export class Subscription {
  @PrimaryGeneratedColumn()
  id!: number;

  /** Auth0 id of who pays. */
  @Column({ name: 'subscriber_id', length: 128 })
  subscriberId!: string;

  /** Auth0 id of who they subscribe to. */
  @Index()
  @Column({ name: 'creator_id', length: 128 })
  creatorId!: string;

  @Column({ length: 16, default: 'stripe' })
  source!: 'stripe';

  @Index({ unique: true })
  @Column({ name: 'stripe_subscription_id', length: 255 })
  stripeSubscriptionId!: string;

  /** Stripe's status: active, past_due, canceled, incomplete, unpaid, ... */
  @Column({ length: 32 })
  status!: string;

  /** What they pay each month, in US cents: the price when they subscribed. */
  @Column({ name: 'price_cents', type: 'int' })
  priceCents!: number;

  /** When the month they've paid for ends. */
  @Column({ name: 'current_period_end', type: 'timestamp', nullable: true })
  currentPeriodEnd!: Date | null;

  /** They've cancelled: it stays on until currentPeriodEnd, then ends. */
  @Column({ name: 'cancel_at_period_end', default: false })
  cancelAtPeriodEnd!: boolean;

  @CreateDateColumn({ type: 'timestamp', name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp', name: 'updated_at' })
  updatedAt!: Date;
}
