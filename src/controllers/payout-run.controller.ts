import { Body, Controller, Post, UseGuards } from '@nestjs/common';

import { AdminGuard } from 'src/auth/admin';
import { PayoutRunService } from 'src/services/payout-run.service';

/** The monthly payout run, by hand. Admins only. */
@Controller('admin/payouts')
@UseGuards(AdminGuard)
export class PayoutRunController {
  constructor(private readonly payoutRun: PayoutRunService) {}

  /**
   * Runs this month's payouts now and lists what happened to each creator. { "dryRun": true }
   * lists what it would pay without paying anyone; anything else pays for real.
   */
  @Post('run')
  async run(@Body() body: { dryRun?: unknown } | undefined) {
    const dryRun = body?.dryRun === true;
    return { dryRun, results: await this.payoutRun.run({ dryRun }) };
  }
}
