import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Server, Socket } from 'socket.io';
import { SOCKET_EVENTS as E } from '../src/shared/socketEvents.js';

test('audio gating is opt-in and does not require narration or affect other media', async () => {
  const gm = await import('../src/socket/gameManager.js');
  const session = gm.createSession('board');
  const room = session.roomCode;
  gm.setMode(room, 'individual');
  gm.addPlayer(room, 'Player', '#ff0000');
  gm.startGame(room);
  try {
    gm.openQuestion(room, 'song', false);
    gm.revealClue(room, 'audio', false, 'Next line', true);
    assert.equal(session.buzzerState, 'idle');
    assert.ok(session.clueAudioPlaybackId);
    assert.equal(gm.finishClueAudio(room, 'song', session.clueAudioPlaybackId!), true);
    assert.equal(session.buzzerState, 'open');
    for (const [media, setting] of [['audio', false], ['video', true], ['image', true]] as const) {
      gm.closeQuestion(room);
      gm.openQuestion(room, 'other', false);
      gm.revealClue(room, media, false, '', setting);
      assert.equal(session.buzzerState, 'open');
      assert.equal(session.clueAudioPlaybackId, null);
    }
  } finally { gm.endGame(room); }
});

test('gated audio opens buzzers only on current authenticated completion, after narration', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jeopardy-audio-buzzer-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  const storage = await import('../src/storage/boardStorage.js');
  const gm = await import('../src/socket/gameManager.js');
  const { registerSocketHandlers } = await import('../src/socket/socketHandler.js');
  const handlers = new Map<string, (payload: any) => unknown>();
  const rooms = new Set<string>();
  const emitted: string[] = [];
  const socket = { rooms, on: (event: string, handler: any) => handlers.set(event, handler), emit: () => {} };
  const io = { on: (_: string, fn: (s: Socket) => void) => fn(socket as unknown as Socket),
    socketsLeave: () => {},
    to: () => ({ emit: (event: string) => emitted.push(event) }) } as unknown as Server;
  registerSocketHandlers(io);
  let room: string | undefined;
  try {
    const board = await storage.createBoard({ rounds: [{ id: 'r', pointValues: [100], categories: [{ id: 'c', name: 'Audio', questions: [
      { id: 'q', value: 100, clue: 'Next line', response: 'Answer', mediaType: 'audio', mediaUrl: '/music.m4a',
        clueAudioUrl: '/reading.mp3', openBuzzersAfterAudio: true },
    ] }] }] });
    const session = gm.createSession(board.id);
    room = session.roomCode;
    rooms.add(`host:${room}`);
    gm.setMode(room, 'individual');
    const player = gm.addPlayer(room, 'Player', '#ff0000')!;
    gm.startGame(room);
    const reveal = async () => {
      gm.openQuestion(room!, 'q', false);
      await handlers.get(E.HOST_REVEAL_CLUE)!({ roomCode: room });
      return session.clueAudioPlaybackId!;
    };
    const complete = (playbackId: string, questionId = 'q') => handlers.get(E.HOST_CLUE_AUDIO_ENDED)!({ roomCode: room, questionId, playbackId });
    const token = await reveal();
    assert.ok(token);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(session.questionTimer, null);
    assert.equal(gm.recordBuzz(room, player.id, player.name, null), 'early');
    complete(token);
    assert.equal(session.buzzerState, 'idle', 'audio cannot complete before narration');
    handlers.get(E.HOST_CLUE_RECORDING_ENDED)!({ roomCode: room, questionId: 'q', recordingId: session.clueRecordingId });
    assert.equal(session.clueRecordingId, null);
    assert.equal(session.buzzerState, 'idle', 'narration must not open buzzers before music');
    rooms.clear();
    complete(token);
    rooms.add(`host:${room}`);
    complete('stale');
    complete(token, 'wrong-question');
    assert.equal(session.buzzerState, 'idle');
    emitted.length = 0;
    complete(token);
    assert.equal(session.buzzerState, 'open');
    assert.equal(session.clueAudioPlaybackId, null);
    assert.ok(session.questionTimer?.deadline);
    assert.ok(emitted.includes(E.BUZZER_OPEN));
    const timer = session.questionTimer;
    emitted.length = 0;
    complete(token);
    assert.equal(session.questionTimer, timer);
    assert.equal(emitted.includes(E.BUZZER_OPEN), false);

    for (const action of ['answer', 'close', 'lock', 'skip', 'reset', 'end'] as const) {
      gm.closeQuestion(room);
      const stale = await reveal();
      if (action === 'answer') gm.showResponse(room);
      if (action === 'close') gm.closeQuestion(room);
      if (action === 'lock') gm.lockBuzzer(room);
      if (action === 'skip') gm.enableBuzzer(room);
      if (action === 'reset') gm.resetBuzzer(room);
      if (action === 'end') gm.endGame(room);
      const state = session.buzzerState;
      complete(stale);
      assert.equal(session.buzzerState, state, action);
      assert.equal(session.clueAudioPlaybackId, null, action);
    }
    gm.resumeGame(room);
    gm.closeQuestion(room);
    const old = await reveal();
    gm.closeQuestion(room);
    const fresh = await reveal();
    assert.notEqual(fresh, old);
    complete(old);
    assert.equal(session.buzzerState, 'idle');
    gm.closeQuestion(room);

    // Daily Doubles wait for the clip before starting their timer; never open buzzers.
    gm.openQuestion(room, 'q', true);
    gm.startDailyDoubleWager(room, player.id, 1000, false);
    gm.overrideDDWager(room, 100);
    await handlers.get(E.HOST_REVEAL_DD)!({ roomCode: room });
    handlers.get(E.HOST_CLUE_RECORDING_ENDED)!({ roomCode: room, questionId: 'q', recordingId: session.clueRecordingId });
    assert.equal(session.dailyDouble?.timer, undefined);
    complete(session.clueAudioPlaybackId!);
    assert.ok(session.dailyDouble?.timer);
    assert.equal(session.buzzerState, 'idle');
  } finally {
    if (room) handlers.get(E.HOST_END)!({ roomCode: room });
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
