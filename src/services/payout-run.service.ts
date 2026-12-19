import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import { UserRepository } from 'src/repositories/user.repository';
import { PAYOUT_MINIMUM_CENTS } from './creator-earnings.service';
import { StripeService } from './third-party/stripe.service';

export type PayoutOutcome =
  /** Sent to their bank (or would be, in a dry run). */
  | 'paid'
  /** Less than the minimum is ready: it waits for next month. */
  | 'below_minimum'
  /** Stripe can't pay them yet (signup unfinished, or Stripe needs something). */
  | 'not_enabled'
  | 'failed';

export type PayoutResult = {
  auth0UserId: string;
  accountId: string;
  outcome: PayoutOutcome;
  /** What was (or would be) paid, or what's waiting. */
  amountCents: number;
  payoutId?: string;
  error?: string;
};

/** "2027-01": the month a run pays for, which keys its payouts. */
export function runMonth(now: Date): string {
  return now.toISOString().slice(0, 7);
}

/**
 * skriin's monthly payout run. Creators' Stripe accounts pay out by hand (see
 * CreatorPayoutsService), so earnings collect there until this sends each released balance of
 * $25 or more to the creator's bank; smaller ones wait a month. One payout per creator per
 * month: it's keyed by account and month, so running again the same day can't pay twice.
 *
 * It runs by itself only where PAYOUT_RUN_ENABLED=true (production), so a laptop with test
 * keys never does. Admins can run it by hand, or dry-run it, from POST /admin/payouts/run.
 */
@Injectable()
export class PayoutRunService {
  private readonly logger = new Logger(PayoutRunService.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly users: UserRepository,
    private readonly config: ConfigService,
  ) {}

  /** The 1st of each month, 17:00 UTC (morning in the US). */
  @Cron('0 17 1 * *', { name: 'monthly-payout-run', timeZone: 'UTC' })
  async monthly(): Promise<void> {
    if (this.config.get<string>('PAYOUT_RUN_ENABLED') !== 'true') return;
    await this.run({ dryRun: false });
  }

  async run({
    dryRun,
    now = new Date(),
  }: {
    dryRun: boolean;
    now?: Date;
  }): Promise<PayoutResult[]> {
    const month = runMonth(now);
    const creators = await this.users.withStripeAccounts();
    this.logger.log(
      `${dryRun ? 'Dry run' : 'Payout run'} ${month}: ${creators.length} creators`,
    );
    const results: PayoutResult[] = [];
    // One at a time: gentle on Stripe's rate limits, and one failure doesn't stop the rest.
    for (const { auth0UserId, stripeAccountId } of creators) {
      results.push(
        await this.payOne(auth0UserId, stripeAccountId, month, dryRun),
      );
    }
    const paid = results.filter((r) => r.outcome === 'paid');
    const failed = results.filter((r) => r.outcome === 'failed');
    this.logger.log(
      `${dryRun ? 'Dry run' : 'Payout run'} ${month}: ${paid.length} paid ` +
        `(${paid.reduce((sum, r) => sum + r.amountCents, 0)} cents), ${failed.length} failed`,
    );
    for (const f of failed) {
      this.logger.error(`Payout to ${f.accountId} failed: ${f.error}`);
    }
    return results;
  }

  private async payOne(
    auth0UserId: string,
    accountId: string,
    month: string,
    dryRun: boolean,
  ): Promise<PayoutResult> {
    const base = { auth0UserId, accountId };
    try {
      const client = this.stripe.client;
      const account = await client.accounts.retrieve(accountId);
      if (!account.payouts_enabled) {
        return { ...base, outcome: 'not_enabled', amountCents: 0 };
      }
      const balance = await client.balance.retrieve(
        {},
        { stripeAccount: accountId },
      );
      const available = balance.available
        .filter((a) => a.currency === 'usd')
        .reduce((sum, a) => sum + a.amount, 0);
      if (available < PAYOUT_MINIMUM_CENTS) {
        return {
          ...base,
          outcome: 'below_minimum',
          amountCents: Math.max(available, 0),
        };
      }
      if (dryRun) return { ...base, outcome: 'paid', amountCents: available };
      const payout = await client.payouts.create(
        {
          amount: available,
          currency: 'usd',
          description: `skriin earnings ${month}`,
          metadata: { auth0UserId, run: month },
        },
        {
          stripeAccount: accountId,
          idempotencyKey: `creator-payout-${accountId}-${month}`,
        },
      );
      return {
        ...base,
        outcome: 'paid',
        amountCents: payout.amount,
        payoutId: payout.id,
      };
    } catch (e) {
      return {
        ...base,
        outcome: 'failed',
        amountCents: 0,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
}
