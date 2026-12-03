import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PlannedLive } from 'src/entity/planned-live.entity';
import { LiveAudience } from 'src/enums/live-audience.enum';
import { MAX_PLANNED_LIVES } from './planned-live-rules';
import { PlannedLiveService } from './planned-live.service';

describe('PlannedLiveService', () => {
  const me = 'auth0|me';
  const now = new Date('2026-12-02T18:00:00Z');
  const later = '2026-12-05T20:00:00.000Z';
  let upcoming: PlannedLive[];
  let repo: Record<string, jest.Mock>;
  let saved: LiveAudience;
  let service: PlannedLiveService;

  const planned = (id: number, startsAt = later): PlannedLive =>
    ({
      id,
      userId: me,
      startsAt: new Date(startsAt),
      audience: LiveAudience.FREE,
    }) as PlannedLive;

  beforeEach(() => {
    upcoming = [];
    saved = LiveAudience.SUBSCRIBERS;
    repo = {
      findUpcoming: jest.fn(() => Promise.resolve(upcoming)),
      findMine: jest.fn((_user: string, id: number) =>
        Promise.resolve(upcoming.find((p) => p.id === id) ?? null),
      ),
      create: jest.fn(
        (userId: string, startsAt: Date, audience: LiveAudience) =>
          Promise.resolve({ id: 7, userId, startsAt, audience }),
      ),
      remove: jest.fn(() => Promise.resolve()),
    };
    service = new PlannedLiveService(
      repo as never,
      {
        getLiveSettings: () => Promise.resolve({ audience: saved }),
      } as never,
    );
  });

  it('lists yours, from a little before now', async () => {
    upcoming = [planned(1)];
    await expect(service.listMine(me, now)).resolves.toEqual([
      { id: 1, startsAt: later, audience: LiveAudience.FREE },
    ]);
    const [, since] = repo.findUpcoming.mock.calls[0] as [string, Date];
    expect(since.getTime()).toBeLessThan(now.getTime());
  });

  it('plans one with the audience sent', async () => {
    await expect(
      service.create(me, { startsAt: later, audience: 'ticket' }, now),
    ).resolves.toEqual({ id: 7, startsAt: later, audience: 'ticket' });
  });

  it('uses your Live tab choice when none is sent', async () => {
    await service.create(me, { startsAt: later }, now);
    expect(repo.create).toHaveBeenCalledWith(
      me,
      new Date(later),
      LiveAudience.SUBSCRIBERS,
    );
  });

  it.each([
    { startsAt: '2026-12-01T20:00:00Z' },
    { startsAt: later, audience: 'rent_buy' },
    {},
    null,
  ])('refuses %j', async (body) => {
    await expect(service.create(me, body, now)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(repo.create).not.toHaveBeenCalled();
  });

  it(`stops at ${MAX_PLANNED_LIVES}`, async () => {
    upcoming = Array.from({ length: MAX_PLANNED_LIVES }, (_, i) =>
      planned(i + 1),
    );
    await expect(
      service.create(me, { startsAt: later }, now),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('removes one of yours', async () => {
    upcoming = [planned(3)];
    await service.remove(me, 3);
    expect(repo.remove).toHaveBeenCalledWith(upcoming[0]);
  });

  it("can't remove one that isn't yours", async () => {
    await expect(service.remove(me, 9)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
