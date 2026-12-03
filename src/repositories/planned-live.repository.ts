import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { PlannedLive } from 'src/entity/planned-live.entity';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { MoreThanOrEqual, Repository } from 'typeorm';

@Injectable()
export class PlannedLiveRepository {
  constructor(
    @InjectRepository(PlannedLive)
    private readonly repo: Repository<PlannedLive>,
  ) {}

  /** A user's planned lives starting at or after `since`, soonest first. */
  async findUpcoming(userId: string, since: Date): Promise<PlannedLive[]> {
    return this.repo.find({
      where: { userId, startsAt: MoreThanOrEqual(since) },
      order: { startsAt: 'ASC', id: 'ASC' },
    });
  }

  async findMine(userId: string, id: number): Promise<PlannedLive | null> {
    return this.repo.findOne({ where: { id, userId } });
  }

  async create(
    userId: string,
    startsAt: Date,
    audience: LiveAudience,
  ): Promise<PlannedLive> {
    return this.repo.save(this.repo.create({ userId, startsAt, audience }));
  }

  async remove(planned: PlannedLive): Promise<void> {
    await this.repo.remove(planned);
  }
}
