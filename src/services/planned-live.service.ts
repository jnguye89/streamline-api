import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PlannedLiveDto } from 'src/dto/planned-live.dto';
import { PlannedLive } from 'src/entity/planned-live.entity';
import { PlannedLiveRepository } from 'src/repositories/planned-live.repository';
import { parseLiveAudience } from './live-audience';
import {
  listedSince,
  MAX_PLANNED_LIVES,
  parseStartsAt,
} from './planned-live-rules';
import { UserService } from './user.service';

export function toPlannedLiveDto(planned: PlannedLive): PlannedLiveDto {
  return {
    id: planned.id,
    startsAt: planned.startsAt.toISOString(),
    audience: planned.audience,
  };
}

/** Lives put on someone's profile for later, from their Live tab. */
@Injectable()
export class PlannedLiveService {
  constructor(
    private readonly plannedLiveRepository: PlannedLiveRepository,
    private readonly userService: UserService,
  ) {}

  /** Theirs still to come (or just due), soonest first. */
  async listMine(userId: string, now = new Date()): Promise<PlannedLiveDto[]> {
    const planned = await this.plannedLiveRepository.findUpcoming(
      userId,
      listedSince(now),
    );
    return planned.map(toPlannedLiveDto);
  }

  /** Body: { startsAt, audience? }. Audience left out: their Live tab's choice. */
  async create(
    userId: string,
    input: unknown,
    now = new Date(),
  ): Promise<PlannedLiveDto> {
    const body = (input ?? {}) as { startsAt?: unknown; audience?: unknown };
    const startsAt = parseStartsAt(body.startsAt, now);
    const audience =
      body.audience === undefined
        ? (await this.userService.getLiveSettings(userId)).audience
        : parseLiveAudience(body.audience);
    const upcoming = await this.plannedLiveRepository.findUpcoming(
      userId,
      listedSince(now),
    );
    if (upcoming.length >= MAX_PLANNED_LIVES) {
      throw new BadRequestException(
        `You can have up to ${MAX_PLANNED_LIVES} lives planned`,
      );
    }
    return toPlannedLiveDto(
      await this.plannedLiveRepository.create(userId, startsAt, audience),
    );
  }

  async remove(userId: string, id: number): Promise<void> {
    const planned = await this.plannedLiveRepository.findMine(userId, id);
    if (!planned) throw new NotFoundException('Planned live not found');
    await this.plannedLiveRepository.remove(planned);
  }
}
