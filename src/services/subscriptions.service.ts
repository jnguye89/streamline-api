import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';

import { Auth0UserDto } from 'src/dto/auth0-user.dto';
import { Subscription } from 'src/entity/subscription.entity';
import {
  ENDED_STATUSES,
  SubscriptionRepository,
} from 'src/repositories/subscription.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { CreatorPayoutsService } from './creator-payouts.service';
import {
  atLeastMinimum,
  DEFAULT_SUBSCRIPTION_PRICE_CENTS,
} from './subscription-price';
import {
  callStripe,
  isMissingInStripe,
  isStripeError,
  toHttpError,
} from './third-party/stripe-errors';
import { Auth0Service } from './third-party/auth0.service';
import { StripeService } from './third-party/stripe.service';
import { SUBSCRIBED_STATUSES } from './watch-access';

/** skriin's share of each payment until PLATFORM_FEE_PERCENT says otherwise. */
export const DEFAULT_PLATFORM_FEE_PERCENT = 10;

/** skriin's share of each payment, in percent: PLATFORM_FEE_PERCENT if it's sensible. */
export function platformFeePercent(config: ConfigService): number {
  const configured = Number(config.get<string>('PLATFORM_FEE_PERCENT'));
  return Number.isFinite(configured) && configured >= 0 && configured < 100
    ? configured
    : DEFAULT_PLATFORM_FEE_PERCENT;
}

/**
 * How skriin's billing page settings are found again in Stripe. Changing what the page allows
 * means a new value here, so a fresh configuration is made.
 */
const PORTAL_CONFIGURATION = {
  app: 'skriin-subscriptions-v1',
  idempotencyKey: 'portal-configuration-skriin-subscriptions-v1',
};

/** Whether this subscription still lets them watch (see SUBSCRIBED_STATUSES). */
export function isSubscribed(
  sub: Pick<Subscription, 'status'> | null,
): boolean {
  return (
    !!sub && (SUBSCRIBED_STATUSES as readonly string[]).includes(sub.status)
  );
}

/** Whether Stripe will never charge for this subscription again. */
function hasEnded(sub: Pick<Stripe.Subscription, 'status'>): boolean {
  return (ENDED_STATUSES as readonly string[]).includes(sub.status);
}

/** What a profile shows about subscribing to its creator, for whoever's looking. */
export interface SubscriptionView {
  /** The creator's monthly price for new subscribers, in cents. */
  priceCents: number;
  /** Whether the creator can take subscribers yet (finished Stripe's signup). */
  available: boolean;
  subscribed: boolean;
  /** Set while subscribed: what they pay, and when the paid month ends. */
  status: string | null;
  subscribedPriceCents: number | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

/**
 * Subscribing to a creator, paid through Stripe. skriin charges the subscriber (a Stripe
 * Checkout page) and Stripe passes the creator's share to their connected account, keeping
 * skriin's fee (destination charges with application_fee_percent).
 *
 * The app never says who's subscribed: only Stripe's webhooks write subscriptions (syncFromStripe).
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);
  private portalConfigurationId: string | null = null;

  constructor(
    private readonly stripe: StripeService,
    private readonly payouts: CreatorPayoutsService,
    private readonly users: UserRepository,
    private readonly subscriptions: SubscriptionRepository,
    private readonly config: ConfigService,
    private readonly auth0: Auth0Service,
  ) {}

  async view(
    subscriberId: string,
    creatorId: string,
  ): Promise<SubscriptionView> {
    const creator = await this.creator(creatorId);
    const [sub, accountId] = await Promise.all([
      this.subscriptions.latest(subscriberId, creatorId),
      this.payouts.payableAccountId(creatorId),
    ]);
    const subscribed = isSubscribed(sub);
    return {
      priceCents: this.priceFor(creator),
      available: !!accountId,
      subscribed,
      status: subscribed ? sub!.status : null,
      subscribedPriceCents: subscribed ? sub!.priceCents : null,
      currentPeriodEnd: subscribed
        ? (sub!.currentPeriodEnd?.toISOString() ?? null)
        : null,
      cancelAtPeriodEnd: subscribed ? sub!.cancelAtPeriodEnd : false,
    };
  }

  /** A Stripe Checkout page where the subscriber pays for the first month and sets up the rest. */
  async checkout(
    subscriberId: string,
    creatorId: string,
    urls: { successUrl: string; cancelUrl: string },
  ): Promise<{ url: string }> {
    if (subscriberId === creatorId) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'cannot_subscribe_to_self',
        message: 'You can’t subscribe to yourself',
      });
    }
    const creator = await this.creator(creatorId);
    if (
      isSubscribed(await this.subscriptions.latest(subscriberId, creatorId))
    ) {
      throw new ConflictException({
        statusCode: 409,
        code: 'already_subscribed',
        message: 'You’re already subscribed',
      });
    }
    const accountId = await this.payouts.payableAccountId(creatorId);
    if (!accountId) {
      throw new ConflictException({
        statusCode: 409,
        code: 'creator_not_ready',
        message: `${creator.username} can’t take subscribers yet`,
      });
    }

    const subscriber = await this.users.getUser(subscriberId);
    if (!subscriber) throw new NotFoundException('User not found');
    const [customerId, priceId] = await Promise.all([
      this.customerFor(subscriber),
      this.priceIdFor(creator),
    ]);

    const metadata = { subscriberId, creatorId };
    const session = await callStripe(
      () =>
        this.stripe.client.checkout.sessions.create({
          mode: 'subscription',
          customer: customerId,
          client_reference_id: subscriberId,
          line_items: [{ price: priceId, quantity: 1 }],
          subscription_data: {
            application_fee_percent: this.platformFeePercent(),
            transfer_data: { destination: accountId },
            metadata,
          },
          metadata,
          success_url: urls.successUrl,
          cancel_url: urls.cancelUrl,
        }),
      this.logger,
    );
    if (!session.url)
      throw toHttpError(
        new Error('Checkout came back without a URL'),
        this.logger,
      );
    return { url: session.url };
  }

  /**
   * Ends every subscription involving someone whose account is being deleted, so nobody is
   * charged because of it afterwards:
   * - what they subscribe to stops now, with no refund: they chose to leave;
   * - what others subscribe to of theirs stops now, and each subscriber gets the current
   *   month back, taken from the creator's share and skriin's fee alike.
   * Throws (a 502) if Stripe can't do all of it, so the account isn't deleted with charges
   * still running. Safe to run again: done steps are skipped or repeat harmlessly.
   */
  async endForDeletedAccount(
    userId: string,
  ): Promise<{ cancelled: number; refunded: number }> {
    let cancelled = 0;
    let refunded = 0;
    try {
      const user = await this.users.getUser(userId);
      if (user?.stripeCustomerId) {
        for await (const sub of this.stripe.client.subscriptions.list({
          customer: user.stripeCustomerId,
          status: 'all',
          limit: 100,
        })) {
          if (hasEnded(sub)) continue;
          await this.cancelNow(sub.id);
          cancelled++;
        }
      }
      for (const row of await this.subscriptions.unendedTo(userId)) {
        const sub = await this.retrieveOrNull(row.stripeSubscriptionId);
        if (!sub || hasEnded(sub)) continue;
        // Refund before cancelling: a retry skips cancelled subscriptions.
        refunded += await this.refundCurrentMonth(sub);
        await this.cancelNow(sub.id);
        cancelled++;
      }
    } catch (e) {
      throw toHttpError(e, this.logger);
    }
    this.logger.log(
      `Account ${userId} deleted: cancelled ${cancelled} subscriptions, refunded ${refunded} payments`,
    );
    return { cancelled, refunded };
  }

  private async cancelNow(stripeSubscriptionId: string): Promise<void> {
    await this.stripe.client.subscriptions.cancel(
      stripeSubscriptionId,
      { prorate: false, invoice_now: false },
      { idempotencyKey: `account-deleted-cancel-${stripeSubscriptionId}` },
    );
    // The webhook says the same soon; this updates who can watch without waiting for it.
    await this.syncFromStripe(stripeSubscriptionId).catch((e: unknown) =>
      this.logger.warn(
        `Couldn't resync ${stripeSubscriptionId}: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  }

  /** Gives back what was paid for the month underway, if it was paid. How many refunds. */
  private async refundCurrentMonth(sub: Stripe.Subscription): Promise<number> {
    const latest = sub.latest_invoice;
    const invoiceId = typeof latest === 'string' ? latest : latest?.id;
    if (!invoiceId) return 0;
    const invoice = await this.stripe.client.invoices.retrieve(invoiceId);
    if (invoice.status !== 'paid' || !invoice.amount_paid) return 0;
    let refunded = 0;
    for await (const paid of this.stripe.client.invoicePayments.list({
      invoice: invoiceId,
      status: 'paid',
    })) {
      const { payment } = paid;
      const paymentIntent =
        typeof payment.payment_intent === 'string'
          ? payment.payment_intent
          : payment.payment_intent?.id;
      const charge =
        typeof payment.charge === 'string'
          ? payment.charge
          : payment.charge?.id;
      if (!paymentIntent && !charge) continue;
      try {
        await this.stripe.client.refunds.create(
          {
            ...(paymentIntent ? { payment_intent: paymentIntent } : { charge }),
            // Back out of the creator's account and skriin's fee, like the payment came in.
            reverse_transfer: true,
            refund_application_fee: true,
            metadata: { reason: 'creator_account_deleted' },
          },
          { idempotencyKey: `account-deleted-refund-${paid.id}` },
        );
        refunded++;
      } catch (e) {
        // Refunded already (a retry, or by hand in the dashboard): that's the goal anyway.
        if (isStripeError(e) && e.code === 'charge_already_refunded') continue;
        throw e;
      }
    }
    return refunded;
  }

  private async retrieveOrNull(
    stripeSubscriptionId: string,
  ): Promise<Stripe.Subscription | null> {
    try {
      return await this.stripe.client.subscriptions.retrieve(
        stripeSubscriptionId,
      );
    } catch (e) {
      // Gone from Stripe (test data, or test and live keys mixed): nothing to charge.
      if (isMissingInStripe(e)) return null;
      throw e;
    }
  }

  /** Handles one verified webhook event. Unknown types are ignored. */
  /**
   * Stripe's billing page for everything they subscribe to: cancel (at the end of the paid
   * month), renew, change card, see receipts. 404 no_subscriptions before they've ever
   * subscribed.
   */
  async portal(
    subscriberId: string,
    returnUrl: string,
  ): Promise<{ url: string }> {
    const subscriber = await this.users.getUser(subscriberId);
    const customer = subscriber?.stripeCustomerId;
    if (!customer) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'no_subscriptions',
        message: 'You haven’t subscribed to anyone yet',
      });
    }
    const configuration = await this.portalConfiguration();
    const session = await callStripe(
      () =>
        this.stripe.client.billingPortal.sessions.create({
          customer,
          configuration,
          return_url: returnUrl,
        }),
      this.logger,
    );
    return { url: session.url };
  }

  /**
   * What the billing page allows, kept here rather than in the Stripe dashboard. Made once
   * per Stripe account, found again by its metadata. Switching plans is off: each
   * subscription is to one creator at their price.
   */
  private async portalConfiguration(): Promise<string> {
    if (this.portalConfigurationId) return this.portalConfigurationId;
    const { data } = await callStripe(
      () =>
        this.stripe.client.billingPortal.configurations.list({
          active: true,
          limit: 100,
        }),
      this.logger,
    );
    const existing = data.find(
      (c) => c.metadata?.app === PORTAL_CONFIGURATION.app,
    );
    const id =
      existing?.id ??
      (
        await callStripe(
          () =>
            this.stripe.client.billingPortal.configurations.create(
              {
                business_profile: { headline: 'Your skriin subscriptions' },
                features: {
                  subscription_cancel: {
                    enabled: true,
                    // They keep what they paid for until the month ends.
                    mode: 'at_period_end',
                    proration_behavior: 'none',
                  },
                  payment_method_update: { enabled: true },
                  invoice_history: { enabled: true },
                  customer_update: {
                    enabled: true,
                    allowed_updates: ['email'],
                  },
                  subscription_update: { enabled: false },
                },
                metadata: { app: PORTAL_CONFIGURATION.app },
              },
              { idempotencyKey: PORTAL_CONFIGURATION.idempotencyKey },
            ),
          this.logger,
        )
      ).id;
    this.portalConfigurationId = id;
    return id;
  }

  /**
   * After a creator changes their price: anyone paying more than the new price moves down to
   * it from their next renewal (what they've paid for this month stands). A raise moves no
   * one: current subscribers keep the price they signed up at. Returns how many moved; one that
   * fails is logged and left, so a later change can pick it up again.
   */
  async passOnPriceCut(creatorId: string): Promise<number> {
    const creator = await this.creator(creatorId);
    const cents = this.priceFor(creator);
    const paying = (await this.subscriptions.subscribedTo(creatorId)).filter(
      (s) => s.source === 'stripe' && s.priceCents > cents,
    );
    if (!paying.length) return 0;
    const priceId = await this.priceIdFor(creator);
    let moved = 0;
    // One at a time, gentle on Stripe's rate limits.
    for (const row of paying) {
      try {
        const sub = await this.stripe.client.subscriptions.retrieve(
          row.stripeSubscriptionId,
        );
        const item = sub.items.data[0];
        if (!item || item.price.id === priceId) continue;
        await this.stripe.client.subscriptions.update(
          sub.id,
          {
            items: [{ id: item.id, price: priceId }],
            // No refund or credit now: the lower price starts with the next bill.
            proration_behavior: 'none',
          },
          { idempotencyKey: `price-cut-${sub.id}-${priceId}` },
        );
        moved++;
      } catch (e) {
        this.logger.error(
          `Couldn't move ${row.stripeSubscriptionId} to ${cents} cents: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }
    this.logger.log(
      `Price cut for ${creatorId}: moved ${moved} of ${paying.length} to ${cents} cents`,
    );
    return moved;
  }

  async handleEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'checkout.session.completed': {
        const subscription = event.data.object.subscription;
        const id =
          typeof subscription === 'string' ? subscription : subscription?.id;
        if (id) await this.syncFromStripe(id);
        return;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        await this.syncFromStripe(event.data.object.id);
        return;
      default:
        return;
    }
  }

  /**
   * Saves what Stripe says about one subscription now. It's read fresh from Stripe rather
   * than from the event, so events arriving late, twice or out of order still leave the
   * latest state.
   */
  async syncFromStripe(stripeSubscriptionId: string): Promise<void> {
    const sub =
      await this.stripe.client.subscriptions.retrieve(stripeSubscriptionId);
    const { subscriberId, creatorId } = sub.metadata ?? {};
    if (!subscriberId || !creatorId) {
      // Not one of ours (made in the dashboard, or by another app on the same account).
      this.logger.warn(
        `Subscription ${sub.id} has no subscriber/creator metadata; skipped`,
      );
      return;
    }
    const item = sub.items.data[0];
    await this.subscriptions.upsert({
      subscriberId,
      creatorId,
      source: 'stripe',
      stripeSubscriptionId: sub.id,
      status: sub.status,
      priceCents: item?.price.unit_amount ?? 0,
      currentPeriodEnd: item?.current_period_end
        ? new Date(item.current_period_end * 1000)
        : null,
      // Stripe's billing page cancels by setting cancel_at to the period's end and leaves
      // cancel_at_period_end false; either means it won't renew.
      cancelAtPeriodEnd: sub.cancel_at_period_end || sub.cancel_at !== null,
    });
  }

  private async creator(creatorId: string): Promise<Auth0UserDto> {
    const creator = await this.users.getUser(creatorId);
    if (!creator || creator.deletedAt)
      throw new NotFoundException('Creator not found');
    return creator;
  }

  private priceFor(creator: Auth0UserDto): number {
    return atLeastMinimum(
      creator.subscriptionPriceCents ?? DEFAULT_SUBSCRIPTION_PRICE_CENTS,
    );
  }

  private platformFeePercent(): number {
    return platformFeePercent(this.config);
  }

  /**
   * Their Stripe customer, made the first time they subscribe to anyone (or again if Stripe
   * no longer has it). It carries their
   * email when Auth0 has a checked one, so Checkout fills it in and Stripe sends receipts.
   */
  private async customerFor(subscriber: Auth0UserDto): Promise<string> {
    const existing = subscriber.stripeCustomerId;
    if (existing) {
      try {
        const customer = await this.stripe.client.customers.retrieve(existing);
        if (!customer.deleted) {
          // One made before emails were added: fill it in, but never replace one they typed.
          if (!customer.email) {
            const email = await this.emailOf(subscriber);
            if (email) {
              await callStripe(
                () => this.stripe.client.customers.update(existing, { email }),
                this.logger,
              );
            }
          }
          return existing;
        }
      } catch (e) {
        if (!isMissingInStripe(e)) throw toHttpError(e, this.logger);
      }
    }
    const email = await this.emailOf(subscriber);
    const customer = await callStripe(
      () =>
        this.stripe.client.customers.create(
          {
            ...(email ? { email } : {}),
            metadata: { auth0UserId: subscriber.auth0UserId },
          },
          {
            idempotencyKey: `customer-${subscriber.auth0UserId}-${existing ?? 'first'}`,
          },
        ),
      this.logger,
    );
    await this.users.setStripeCustomerId(subscriber.auth0UserId, customer.id);
    return customer.id;
  }

  /** Their checked email, or null: without one Checkout simply asks for it. */
  private async emailOf(subscriber: Auth0UserDto): Promise<string | null> {
    try {
      return await this.auth0.getVerifiedEmail(subscriber.auth0UserId);
    } catch (e) {
      this.logger.warn(
        `Couldn’t get ${subscriber.auth0UserId}’s email from Auth0: ${(e as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The Stripe price for the creator's current monthly price. Stripe prices can't change, so
   * a new one is made whenever the creator's price has; existing subscribers keep theirs.
   */
  private async priceIdFor(creator: Auth0UserDto): Promise<string> {
    const cents = this.priceFor(creator);
    if (creator.stripePriceId && creator.stripePriceCents === cents) {
      return creator.stripePriceId;
    }
    const price = await callStripe(
      () =>
        this.stripe.client.prices.create(
          {
            currency: 'usd',
            unit_amount: cents,
            recurring: { interval: 'month' },
            ...(creator.stripeProductId
              ? { product: creator.stripeProductId }
              : {
                  product_data: {
                    // Checkout already puts 'Subscribe to' in front of this.
                    name: `${creator.username} on skriin`,
                  },
                }),
            metadata: { creatorId: creator.auth0UserId },
          },
          // Two checkouts at once make one price.
          {
            idempotencyKey: `price-${creator.auth0UserId}-${cents}-${creator.stripePriceId ?? 'first'}`,
          },
        ),
      this.logger,
    );
    const productId =
      typeof price.product === 'string' ? price.product : price.product.id;
    await this.users.setStripePrice(creator.auth0UserId, {
      productId,
      priceId: price.id,
      priceCents: cents,
    });
    return price.id;
  }
}
