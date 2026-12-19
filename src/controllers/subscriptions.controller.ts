import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Redirect,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { Public } from 'src/auth/public.decorator';
import { User } from 'src/auth/user.decorator';
import { UserModel } from 'src/models/user.model';
import { SubscriptionsService } from 'src/services/subscriptions.service';
import { publicBaseUrl } from './public-base-url';
import { webReturnUrl } from './web-return-url';

/** Where Stripe Checkout sends the phone back to: the app, which then checks again. */
export const APP_SUBSCRIBE_RETURN_URL = 'streamlinemobile://subscribe-return';

/** Where Stripe's billing page sends the phone back to. */
export const APP_MANAGE_RETURN_URL = 'streamlinemobile://manage-return';

/** Subscribing to creators. */
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Stripe only sends people back to web addresses, so this bounces on to the app with how
   * it went (status=success|cancel) and whose profile it was. Paying doesn't make the
   * subscription here: Stripe's webhook does, usually within seconds.
   */
  @Get('return')
  @Public()
  @Redirect(APP_SUBSCRIBE_RETURN_URL, 302)
  returnToApp(
    @Query('status') status?: string,
    @Query('creator') creator?: string,
  ) {
    const params = new URLSearchParams({
      status: status === 'success' ? 'success' : 'cancel',
    });
    if (creator) params.set('creator', creator);
    return { url: `${APP_SUBSCRIBE_RETURN_URL}?${params.toString()}` };
  }

  /** Stripe's billing page has a single web address to come back to: this one, on to the app. */
  @Get('manage-return')
  @Public()
  @Redirect(APP_MANAGE_RETURN_URL, 302)
  manageReturnToApp() {
    return { url: APP_MANAGE_RETURN_URL };
  }

  /**
   * { url }: Stripe's billing page for your subscriptions (cancel, renew, card, receipts).
   * The website passes { returnUrl }, a page of its own to come back to; without one (or with
   * one that isn't the website's) it comes back to the app. 404 no_subscriptions if you've
   * never subscribed.
   */
  @Post('manage')
  async manage(
    @User() user: UserModel,
    @Req() req: Request,
    @Body() body: { returnUrl?: unknown } | undefined,
  ) {
    return this.subscriptions.portal(
      user.userId,
      webReturnUrl(body?.returnUrl) ??
        `${publicBaseUrl(this.config, req)}/subscriptions/manage-return`,
    );
  }

  /** Price, whether they can take subscribers, and whether you're subscribed. */
  @Get(':creatorId')
  async view(@User() user: UserModel, @Param('creatorId') creatorId: string) {
    return this.subscriptions.view(user.userId, creatorId);
  }

  /**
   * { url }: a Stripe Checkout page to subscribe. 400 cannot_subscribe_to_self, 409
   * already_subscribed or creator_not_ready, 404 for no such creator.
   */
  @Post(':creatorId/checkout')
  async checkout(
    @User() user: UserModel,
    @Param('creatorId') creatorId: string,
    @Req() req: Request,
  ) {
    const back = `${publicBaseUrl(this.config, req)}/subscriptions/return?creator=${encodeURIComponent(creatorId)}`;
    return this.subscriptions.checkout(user.userId, creatorId, {
      successUrl: `${back}&status=success`,
      cancelUrl: `${back}&status=cancel`,
    });
  }
}
