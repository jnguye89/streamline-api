import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import Stripe from 'stripe';

import { SubscriptionRepository } from 'src/repositories/subscription.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { platformFeePercent } from './subscriptions.service';
import { callStripe } from './third-party/stripe-errors';
import { StripeService } from './third-party/stripe.service';

/**
 * Balances below this wait for the next month, so the per-payout Connect fee isn't spent on a
 * few dollars (see CreatorPayoutsService).
 */
export const PAYOUT_MINIMUM_CENTS = 2500;

/** How many of the latest payments, refunds and payouts to show. */
const RECENT_LIMIT = 10;

export type EarningKind = 'subscription' | 'refund' | 'payout';

export type Earning = {
  id: string;
  kind: EarningKind;
  /** What the subscriber paid (or was refunded, or was paid out), in cents. */
  amountCents: number;
  /** skriin's share of it. */
  feeCents: number;
  /** What it added to (or took from) their balance. */
  netCents: number;
  createdAt: string;
  /** When Stripe lets it be paid out; pending until then. */
  availableOn: string;
  pending: boolean;
};

export type Earnings = {
  /** Whether they have a Stripe account to hold earnings yet. */
  connected: boolean;
  /** People paying them now. */
  subscribers: number;
  /** What next month's renewals add up to after skriin's share: cancelled ones are left out. */
  monthlyCents: number;
  feePercent: number;
  /** Paid, but Stripe hasn't released it yet (a few days after each payment). */
  pendingCents: number;
  /** Released, waiting for the next payout. */
  availableCents: number;
  payoutMinimumCents: number;
  recent: Earning[];
};

const KINDS: Partial<Record<string, EarningKind>> = {
  payment: 'subscription',
  payment_refund: 'refund',
  payout: 'payout',
};

/**
 * What a creator has earned from subscriptions. Counts come from skriin's own records; money
 * comes from their Stripe account, which holds it until skriin's monthly payout run.
 */
@Injectable()
export class CreatorEarningsService {
  private readonly logger = new Logger(CreatorEarningsService.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly users: UserRepository,
    private readonly subscriptions: SubscriptionRepository,
    private readonly config: ConfigService,
  ) {}

  async earnings(creatorId: string): Promise<Earnings> {
    const feePercent = platformFeePercent(this.config);
    const [user, paying] = await Promise.all([
      this.users.getUser(creatorId),
      this.subscriptions.subscribedTo(creatorId),
    ]);
    const renewingCents = paying
      .filter((s) => !s.cancelAtPeriodEnd)
      .reduce((sum, s) => sum + s.priceCents, 0);
    const base: Earnings = {
      connected: false,
      subscribers: new Set(paying.map((s) => s.subscriberId)).size,
      monthlyCents: Math.round((renewingCents * (100 - feePercent)) / 100),
      feePercent,
      pendingCents: 0,
      availableCents: 0,
      payoutMinimumCents: PAYOUT_MINIMUM_CENTS,
      recent: [],
    };
    const account = user?.stripeAccountId;
    if (!account) return base;

    const [balance, transactions] = await Promise.all([
      callStripe(
        () =>
          this.stripe.client.balance.retrieve({}, { stripeAccount: account }),
        this.logger,
      ),
      callStripe(
        () =>
          this.stripe.client.balanceTransactions.list(
            // Room for the other kinds Stripe records, which aren't shown.
            { limit: RECENT_LIMIT * 3 },
            { stripeAccount: account },
          ),
        this.logger,
      ),
    ]);
    return {
      ...base,
      connected: true,
      pendingCents: usd(balance.pending),
      availableCents: usd(balance.available),
      recent: transactions.data
        .map(toEarning)
        .filter((e): e is Earning => e !== null)
        .slice(0, RECENT_LIMIT),
    };
  }

  /**
   * A one-time sign-in to their Stripe Express dashboard: bank details, tax forms, every
   * payment. 404 no_stripe_account before they've signed up.
   */
  async dashboard(creatorId: string): Promise<{ url: string }> {
    const account = (await this.users.getUser(creatorId))?.stripeAccountId;
    if (!account) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'no_stripe_account',
        message: 'Set up getting paid first',
      });
    }
    const link = await callStripe(
      () => this.stripe.client.accounts.createLoginLink(account),
      this.logger,
    );
    return { url: link.url };
  }
}

function usd(amounts: Stripe.Balance.Available[] | Stripe.Balance.Pending[]) {
  return amounts
    .filter((a) => a.currency === 'usd')
    .reduce((sum, a) => sum + a.amount, 0);
}

function toEarning(t: Stripe.BalanceTransaction): Earning | null {
  const kind = KINDS[t.type];
  if (!kind) return null;
  return {
    id: t.id,
    kind,
    amountCents: t.amount,
    feeCents: t.fee,
    netCents: t.net,
    createdAt: new Date(t.created * 1000).toISOString(),
    availableOn: new Date(t.available_on * 1000).toISOString(),
    pending: t.status === 'pending',
  };
}
