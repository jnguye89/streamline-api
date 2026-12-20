import { ForbiddenException, Injectable, Logger } from '@nestjs/common';

import Stripe from 'stripe';

import { ageOn, MIN_GO_LIVE_AGE } from 'src/auth/age';
import { UserRepository } from 'src/repositories/user.repository';
import {
  callStripe,
  isMissingInStripe,
  toHttpError,
} from './third-party/stripe-errors';
import { StripeService } from './third-party/stripe.service';
import { UserService } from './user.service';

/** Youngest age that can be paid: Stripe's, and the same as going live. */
export const MIN_PAYOUT_AGE = MIN_GO_LIVE_AGE;

/**
 * Where a creator is with getting paid:
 * - not_started: no Stripe account yet;
 * - pending: started Stripe's signup but Stripe still needs something before it can pay out;
 * - ready: Stripe can pay them.
 */
export type PayoutStatus = 'not_started' | 'pending' | 'ready';

/**
 * Creators get paid through Stripe Connect: each has an Express account of their own, which
 * Stripe signs them up for (identity, bank, tax forms) on its own pages. Subscriptions are
 * charged by skriin and Stripe passes on the creator's share (from step 2).
 *
 * skriin pays the Stripe fees ("you handle pricing for your users"), and payouts are manual:
 * nothing is paid out until skriin's monthly payout run sends balances of $25 or more, so the
 * per-payout Connect fee isn't spent on a few dollars.
 */
@Injectable()
export class CreatorPayoutsService {
  private readonly logger = new Logger(CreatorPayoutsService.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly users: UserService,
    private readonly userRepo: UserRepository,
  ) {}

  async getStatus(auth0UserId: string): Promise<{ status: PayoutStatus }> {
    const user = await this.users.getUser(auth0UserId);
    const account = await this.liveAccount(
      auth0UserId,
      user.stripeAccountId ?? null,
    );
    if (!account) return { status: 'not_started' };
    const ready = !!account.details_submitted && !!account.payouts_enabled;
    return { status: ready ? 'ready' : 'pending' };
  }

  /**
   * A link to Stripe's signup for this creator, making their Stripe account the first time.
   * Links are single-use and expire within minutes, so one is made for each tap.
   */
  async startOnboarding(
    auth0UserId: string,
    urls: { returnUrl: string; refreshUrl: string },
  ): Promise<{ url: string }> {
    const user = await this.users.getUser(auth0UserId);
    this.assertOldEnough(user.birthDate ?? null);

    let accountId =
      (await this.liveAccount(auth0UserId, user.stripeAccountId ?? null))?.id ??
      null;
    if (!accountId) {
      const account = await callStripe(
        () =>
          this.stripe.client.accounts.create(
            {
              country: 'US',
              business_type: 'individual',
              controller: {
                // skriin pays Stripe's fees and covers losses (refunds, disputes) ...
                fees: { payer: 'application' },
                losses: { payments: 'application' },
                // ... and creators get Stripe's small Express dashboard, with Stripe asking them
                // for whatever it needs.
                stripe_dashboard: { type: 'express' },
                requirement_collection: 'stripe',
              },
              // Destination charges only need transfers on the creator's side.
              capabilities: { transfers: { requested: true } },
              settings: { payouts: { schedule: { interval: 'manual' } } },
              metadata: { auth0UserId },
            },
            // Two taps at once still make one account. Keyed by the account it replaces too, so
            // one Stripe forgot isn't handed back again, and by the minute: Stripe replays a
            // key's first answer for 24 hours, errors included, so a fixed key would keep
            // returning an old failure (say, from before Connect was approved) to every retry.
            {
              idempotencyKey: `connect-account-${auth0UserId}-${user.stripeAccountId ?? 'first'}-${minuteOf(Date.now())}`,
            },
          ),
        this.logger,
      );
      accountId = account.id;
      await this.userRepo.setStripeAccountId(auth0UserId, accountId);
    }

    const id = accountId;
    const link = await callStripe(
      () =>
        this.stripe.client.accountLinks.create({
          account: id,
          type: 'account_onboarding',
          return_url: urls.returnUrl,
          refresh_url: urls.refreshUrl,
        }),
      this.logger,
    );
    return { url: link.url };
  }

  /**
   * The Stripe account a subscriber's money goes to, or null while this creator can't be paid
   * yet (no account, or signup unfinished).
   */
  async payableAccountId(creatorId: string): Promise<string | null> {
    const user = await this.userRepo.getUser(creatorId);
    if (!user) return null;
    const account = await this.liveAccount(
      creatorId,
      user.stripeAccountId ?? null,
    );
    return account?.capabilities?.transfers === 'active' ? account.id : null;
  }

  /**
   * Their Stripe account, or null when they have none or Stripe no longer knows it (test data was
   * reset, or the keys changed between test and live): then it's forgotten, and signing up
   * starts again with a new one.
   */
  private async liveAccount(
    auth0UserId: string,
    accountId: string | null,
  ): Promise<Stripe.Account | null> {
    if (!accountId) return null;
    try {
      return await this.stripe.client.accounts.retrieve(accountId);
    } catch (e) {
      if (isMissingInStripe(e)) {
        this.logger.warn(`Stripe account ${accountId} is gone; forgetting it`);
        await this.userRepo.setStripeAccountId(auth0UserId, null);
        return null;
      }
      throw toHttpError(e, this.logger);
    }
  }

  private assertOldEnough(birthDate: string | null): void {
    if (!birthDate) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'birthdate_required',
        message: 'Add your date of birth first',
      });
    }
    if (ageOn(birthDate) < MIN_PAYOUT_AGE) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'too_young_to_get_paid',
        message: `You need to be ${MIN_PAYOUT_AGE} or older to get paid`,
      });
    }
  }
}

/** Minutes since 1970: one idempotency window, wide enough for a double tap. */
function minuteOf(ms: number): number {
  return Math.floor(ms / 60_000);
}
