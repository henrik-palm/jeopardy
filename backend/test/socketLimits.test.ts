import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SOCKET_EVENTS as E } from '../src/shared/socketEvents.js';
import { isValidSocketEvent } from '../src/socket/socketLimits.js';

test('socket schemas accept current frontend payloads and reject invalid field types', () => {
  const roomCode = 'ROOM1';
  assert.equal(isValidSocketEvent(E.BUZZ, []), true);
  assert.equal(isValidSocketEvent(E.HOST_CREATE, [{ boardId: 'board' }]), true);
  assert.equal(isValidSocketEvent(E.HOST_CLUE_RECORDING_ENDED, [{ roomCode, questionId: 'q', recordingId: 'recording' }]), true);
  assert.equal(isValidSocketEvent(E.PLAYER_JOIN, [{ roomCode, name: 'Alice', color: '#ffffff' }]), true);
  assert.equal(isValidSocketEvent(E.FJ_ANSWER, [{ text: 'An answer' }]), true);
  assert.equal(isValidSocketEvent(E.PLAYER_RENAME, [{ newName: 2 }]), false);
  assert.equal(isValidSocketEvent(E.HOST_SCORE, [{ roomCode, playerId: 'player', delta: null }]), false);
  assert.equal(isValidSocketEvent(E.HOST_CREATED, [{ roomCode }]), false);
});
