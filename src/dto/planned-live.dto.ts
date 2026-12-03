import { LiveAudience } from 'src/enums/live-audience.enum';

export class PlannedLiveDto {
  id!: number;
  /** ISO 8601. */
  startsAt!: string;
  audience!: LiveAudience;
}

export class CreatePlannedLiveDto {
  /** ISO 8601, in the future and at most MAX_DAYS_AHEAD away. */
  startsAt!: string;
  /** Left out: who can watch their lives, from their Live tab. */
  audience?: LiveAudience;
}
