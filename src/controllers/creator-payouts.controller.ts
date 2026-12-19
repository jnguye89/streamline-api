import { Controller, Get, Post, Redirect, Req } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import { UserModel } from 'src/models/user.model';
import { CreatorEarningsService } from 'src/services/creator-earnings.service';
import { CreatorPayoutsService } from 'src/services/creator-payouts.service';
import { publicBaseUrl } from './public-base-url';

/** Where Stripe's signup sends the phone back to: the app, which then checks the status. */
export const APP_STRIPE_RETURN_URL = 'streamlinemobile://stripe-return';

/** Getting paid as a creator (Stripe Connect). */
@Controller('creator/stripe')
export class CreatorPayoutsController {
  constructor(
    private readonly payouts: CreatorPayoutsService,
    private readonly earningsService: CreatorEarningsService,
    private readonly config: ConfigService,
  ) {}

  /** { status: "not_started" | "pending" | "ready" } */
  @Get('status')
  async status(@User() user: UserModel) {
    return this.payouts.getStatus(user.userId);
  }

  /**
   * Subscribers, next month's renewals after skriin's share, the balance Stripe holds for
   * you, and your latest payments and payouts.
   */
  @Get('earnings')
  async earnings(@User() user: UserModel) {
    return this.earningsService.earnings(user.userId);
  }

  /** { url }: a one-time sign-in to your Stripe dashboard. 404 no_stripe_account before signup. */
  @Post('dashboard')
  async dashboard(@User() user: UserModel) {
    return this.earningsService.dashboard(user.userId);
  }

  /**
   * { url }: Stripe's signup page for the signed-in creator. 403 with code
   * "birthdate_required" or "too_young_to_get_paid" for anyone who can't be paid.
   */
  @Post('onboard')
  async onboard(@User() user: UserModel, @Req() req: Request) {
    const base = publicBaseUrl(this.config, req);
    return this.payouts.startOnboarding(user.userId, {
      returnUrl: `${base}/creator/stripe/return`,
      refreshUrl: `${base}/creator/stripe/refresh`,
    });
  }

  /**
   * Stripe only sends people back to web addresses, so these bounce on to the app: after
   * signup (return), or when the signup link has expired (refresh; the app makes a new one
   * on the next tap).
   */
  @Get('return')
  @Public()
  @Redirect(APP_STRIPE_RETURN_URL, 302)
  returnToApp() {}

  @Get('refresh')
  @Public()
  @Redirect(`${APP_STRIPE_RETURN_URL}?expired=1`, 302)
  refreshToApp() {}
}
