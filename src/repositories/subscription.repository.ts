import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';

import { Subscription } from 'src/entity/subscription.entity';
import { SUBSCRIBED_STATUSES } from 'src/services/watch-access';

/** Stripe statuses a subscription never leaves: nothing more is charged. */
export const ENDED_STATUSES = ['canceled', 'incomplete_expired'] as const;

export type SubscriptionFields = Omit<
  Subscription,
  'id' | 'createdAt' | 'updatedAt'
>;

@Injectable()
export class SubscriptionRepository {
  constructor(
    @InjectRepository(Subscription)
    private readonly repo: Repository<Subscription>,
  ) {}

  /** Their newest subscription to this creator, whatever its status. */
  async latest(
    subscriberId: string,
    creatorId: string,
  ): Promise<Subscription | null> {
    return this.repo.findOne({
      where: { subscriberId, creatorId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }

  /** Everyone paying this creator now (see SUBSCRIBED_STATUSES). */
  async subscribedTo(creatorId: string): Promise<Subscription[]> {
    return this.repo.find({
      where: { creatorId, status: In([...SUBSCRIBED_STATUSES]) },
    });
  }

  /** Their subscribers' subscriptions that haven't ended, paying or not (past due, unpaid…). */
  async unendedTo(creatorId: string): Promise<Subscription[]> {
    return this.repo.find({
      where: { creatorId, status: Not(In([...ENDED_STATUSES])) },
    });
  }

  /** Which of these creators the subscriber pays now. */
  async subscribedCreatorIds(
    subscriberId: string,
    creatorIds: string[],
  ): Promise<Set<string>> {
    if (!creatorIds.length) return new Set();
    const rows = await this.repo.find({
      select: { creatorId: true },
      where: {
        subscriberId,
        creatorId: In(creatorIds),
        status: In([...SUBSCRIBED_STATUSES]),
      },
    });
    return new Set(rows.map((row) => row.creatorId));
  }

  /**
   * Writes what Stripe says about one of its subscriptions, new or not. Several events tell
   * of the same change (checkout completed, subscription created), so this often rewrites a
   * row with the values it already has. MySQL then hands back no row id, and repo.upsert,
   * which reloads the row by that id, fails with "entity id is not set": so nothing is
   * reloaded here.
   */
  async upsert(fields: SubscriptionFields): Promise<void> {
    const updated: (keyof SubscriptionFields)[] = [
      'subscriberId',
      'creatorId',
      'source',
      'status',
      'priceCents',
      'currentPeriodEnd',
      'cancelAtPeriodEnd',
    ];
    const columns = updated.map(
      (property) =>
        this.repo.metadata.findColumnWithPropertyName(property)!.databaseName,
    );
    await this.repo
      .createQueryBuilder()
      .insert()
      .values(fields)
      .orUpdate(columns, ['stripe_subscription_id'])
      .updateEntity(false)
      .execute();
  }
}
