import { EventsService } from 'src/services/events/events.service';
import { UserService } from 'src/services/user.service';
import { EventsGateway } from './events.gateway';

describe('EventsGateway rooms', () => {
  const gateway = new EventsGateway(new EventsService(), {} as UserService);

  function socket(userId?: string) {
    const emit = jest.fn();
    return {
      id: 'socket-1',
      data: { userId },
      join: jest.fn(),
      leave: jest.fn(),
      to: jest.fn(() => ({ emit })),
    };
  }

  const join = (client: ReturnType<typeof socket>, body: unknown) =>
    gateway.onJoinRoom(body as never, client as never);

  it.each(['my-channel', 'chess:42'])('lets anyone join %s', async (roomId) => {
    const client = socket();
    await expect(join(client, { roomId })).resolves.toEqual({
      ok: true,
      roomId,
    });
    expect(client.join).toHaveBeenCalledWith(roomId);
  });

  it.each([
    ['a personal room', { roomId: 'user:auth0|victim' }],
    ['a personal room in a list', { roomId: ['user:auth0|victim'] }],
    ['no room', {}],
    ['no body', undefined],
  ])('refuses %s', async (_name, body) => {
    const client = socket('auth0|someone-else');
    await expect(join(client, body)).resolves.toMatchObject({ ok: false });
    expect(client.join).not.toHaveBeenCalled();
    expect(client.to).not.toHaveBeenCalled();
  });

  describe.each([
    ['room:leave', 'onLeaveRoom'],
    ['recording:started', 'onRecordingStart'],
    ['recording:stopped', 'onRecordingStopped'],
    ['chat:send', 'onChatSend'],
  ] as const)('%s', (_event, handler) => {
    // Chat goes out through the server, the others through the sender's socket.
    const send = async (roomId: unknown) => {
      const client = socket();
      const serverTo = jest.fn(() => ({ emit: jest.fn() }));
      gateway.server = { to: serverTo } as never;
      const ack = await gateway[handler](
        { roomId, text: 'hi' } as never,
        client as never,
      );
      return { ack, rooms: [...client.to.mock.calls, ...serverTo.mock.calls] };
    };

    it('reaches a channel', async () => {
      const { ack, rooms } = await send('my-channel');
      expect(ack).toMatchObject({ ok: true });
      expect(rooms).toEqual([['my-channel']]);
    });

    it.each([['user:auth0|victim'], [['user:auth0|victim']], [undefined]])(
      'refuses %j',
      async (roomId) => {
        const { ack, rooms } = await send(roomId);
        expect(ack).toMatchObject({ ok: false });
        expect(rooms).toEqual([]);
      },
    );
  });

  it('still registers a signed-in user for their own room', () => {
    const client = socket('auth0|me');
    gateway.onRegisterUser(client as never);
    expect(client.join).toHaveBeenCalledWith('user:auth0|me');
  });
});
