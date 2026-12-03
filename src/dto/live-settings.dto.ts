import { LiveAudience } from 'src/enums/live-audience.enum';

/** A user's choices for their lives, from their profile's Live tab. */
export class LiveSettingsDto {
  audience!: LiveAudience;
}
