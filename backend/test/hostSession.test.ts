import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Server, Socket } from 'socket.io';
import { registerSocketHandlers } from '../src/socket/socketHandler.js';
import * as gm from '../src/socket/gameManager.js';
import * as storage from '../src/storage/boardStorage.js';
import { SOCKET_EVENTS as E } from '../src/shared/socketEvents.js';

test('host refresh resumes the full session; stale and different-board rooms create a fresh session', async () => {
  let connect!: (socket: Socket) => void;
  const io = { on: (_event: string, handler: typeof connect) => { connect = handler; } } as unknown as Server;
  registerSocketHandlers(io);
  const created: string[] = [];
  const boardIds: string[] = [];
  async function open(boardId: string, roomCode?: string) {
    const handlers = new Map<string, (payload: unknown) => void>();
    const rooms = new Set<string>();
    let result: { roomCode: string; state: ReturnType<typeof gm.createSession>; resumed: boolean };
    connect({
      rooms,
      on: (event: string, handler: (payload: unknown) => void) => handlers.set(event, handler),
      join: (room: string) => rooms.add(room),
      emit: (event: string, payload: typeof result) => {
        assert.equal(event, E.HOST_CREATED);
        result = payload;
      },
    } as unknown as Socket);
    await handlers.get(E.HOST_CREATE)!({ boardId, roomCode });
    assert.ok(rooms.has(result!.roomCode));
    assert.ok(rooms.has(`host:${result!.roomCode}`));
    assert.ok(rooms.has(`hostpanel:${result!.roomCode}`));
    created.push(result!.roomCode);
    return result!;
  }
  try {
    const board = await storage.createBoard({ name: 'Session test' });
    const otherBoard = await storage.createBoard({ name: 'Other session test' });
    boardIds.push(board.id, otherBoard.id);
    const first = await open(board.id);
    assert.equal(first.resumed, false);
    assert.equal(first.state.mode, 'teams');
    gm.setMode(first.roomCode, 'individual');
    const player = gm.addPlayer(first.roomCode, 'Alice', '#fff')!;
    gm.updateScore(first.roomCode, player.id, 600);
    gm.startGame(first.roomCode);
    gm.openQuestion(first.roomCode, 'question', false);
    first.state.answeredQuestions.push('previous-question');
    const before = structuredClone(first.state);
    const refreshed = await open(board.id, first.roomCode);
    assert.equal(refreshed.roomCode, first.roomCode);
    assert.equal(refreshed.resumed, true);
    assert.deepEqual(refreshed.state, before);

    const differentBoard = await open(otherBoard.id, first.roomCode);
    assert.equal(differentBoard.resumed, false);
    assert.notEqual(differentBoard.roomCode, first.roomCode);
    assert.equal(differentBoard.state.boardId, otherBoard.id);

    gm.deleteSession(first.roomCode);
    const expired = await open(board.id, first.roomCode);
    assert.equal(expired.resumed, false);
    assert.deepEqual(expired.state.players, []);
  } finally {
    created.forEach(room => gm.deleteSession(room));
    await Promise.all(boardIds.map(id => storage.deleteBoard(id)));
  }
});
