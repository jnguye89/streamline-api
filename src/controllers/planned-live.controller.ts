import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { User } from 'src/auth/user.decorator';
import { PlannedLiveDto } from 'src/dto/planned-live.dto';
import { UserModel } from 'src/models/user.model';
import { PlannedLiveService } from 'src/services/planned-live.service';

@Controller('live/planned')
export class PlannedLiveController {
  constructor(private readonly plannedLiveService: PlannedLiveService) {}

  /** GET /live/planned/mine — your planned lives still to come, soonest first. */
  @Get('mine')
  async listMine(@User() user: UserModel): Promise<PlannedLiveDto[]> {
    return this.plannedLiveService.listMine(user.userId);
  }

  /**
   * POST /live/planned/mine — body { startsAt: ISO 8601, audience? }. Puts a live on your
   * profile for later; audience left out is your Live tab's choice.
   */
  @Post('mine')
  async create(
    @User() user: UserModel,
    @Body() body: unknown,
  ): Promise<PlannedLiveDto> {
    return this.plannedLiveService.create(user.userId, body);
  }

  /** DELETE /live/planned/mine/:id — takes it off your profile. */
  @Delete('mine/:id')
  @HttpCode(204)
  async remove(
    @User() user: UserModel,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.plannedLiveService.remove(user.userId, id);
  }
}
