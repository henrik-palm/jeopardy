import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as gm from '../src/socket/gameManager.js';

for (const mediaType of ['image', 'audio', 'video', 'youtube'] as const) {
  test(`${mediaType} clues without text accept a buzz immediately on reveal`, () => {
    const session = gm.createSession('test-board');
    gm.setMode(session.roomCode, 'individual');
    const room = session.roomCode;
    const player = gm.addPlayer(room, 'First', '#ff0000')!;
    try {
      gm.startGame(room);
      gm.openQuestion(room, 'media-clue', false);
      assert.equal(session.buzzerState, 'idle');
      assert.equal(gm.revealClue(room, mediaType), true);
      assert.equal(session.buzzerState, 'open');
      assert.equal(gm.recordBuzz(room, player.id, player.name, Date.now()), 'won');
      assert.equal(session.buzzerState, 'locked');
      assert.equal(gm.revealClue(room, mediaType), false);
      assert.equal(session.buzzedPlayerId, player.id);
      gm.markWrongAndReopen(room, player.id, -200);
      assert.equal(gm.resetBuzzer(room), true);
      assert.equal(session.buzzerState, 'open');
      assert.equal(session.buzzedPlayerId, null);
    } finally {
      gm.deleteSession(room);
    }
  });
}

test('image clues with text wait for the host to finish reading before accepting buzzes', () => {
  const session = gm.createSession('test-board');
  const room = session.roomCode;
  try {
    gm.setMode(room, 'individual');
    const player = gm.addPlayer(room, 'Player', '#ffffff')!;
    gm.startGame(room);
    gm.setLockoutMs(room, 0);
    gm.openQuestion(room, 'image-with-text', false);
    assert.equal(gm.revealClue(room, 'image', false, 'Read this clue aloud.'), true);
    assert.equal(session.clueVisible, true);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(gm.recordBuzz(room, player.id, player.name, null), 'early');
    assert.equal(gm.enableBuzzer(room), true);
    assert.equal(gm.recordBuzz(room, player.id, player.name, Date.now()), 'won');
  } finally {
    gm.deleteSession(room);
  }
});

test('image clues with text and a recording open buzzers when the reading finishes', () => {
  const session = gm.createSession('test-board');
  const room = session.roomCode;
  try {
    gm.setMode(room, 'individual');
    gm.addPlayer(room, 'Player', '#ffffff');
    gm.startGame(room);
    gm.openQuestion(room, 'recorded-image', false);
    assert.equal(gm.revealClue(room, 'image', true, 'Read this clue aloud.'), true);
    assert.equal(session.buzzerState, 'idle');
    assert.ok(session.clueRecordingId);
    assert.equal(gm.finishClueRecording(room, 'recorded-image', session.clueRecordingId), true);
    assert.equal(session.buzzerState, 'open');
  } finally {
    gm.deleteSession(room);
  }
});

test('regular clues must be revealed before buzzers open, and selecting another hides them again', () => {
  const session = gm.createSession('test-board');
  gm.setMode(session.roomCode, 'individual');
  const room = session.roomCode;
  try {
    gm.addPlayer(room, 'Player', '#ffffff');
    gm.startGame(room);
    gm.openQuestion(room, 'first', false);
    assert.equal(session.clueVisible, false);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(gm.enableBuzzer(room), false);
    assert.equal(gm.resetBuzzer(room), false);
    assert.equal(gm.revealClue(room), true);
    assert.equal(session.clueVisible, true);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(gm.enableBuzzer(room), true);
    assert.equal(session.buzzerState, 'open');
    gm.showResponse(room);
    gm.closeQuestion(room);
    assert.equal(session.clueVisible, false);
    assert.equal(gm.enableBuzzer(room), false);
    gm.openQuestion(room, 'second', false);
    assert.equal(session.clueVisible, false);
    assert.equal(session.responseVisible, false);
    assert.equal(session.buzzerState, 'idle');
  } finally {
    gm.deleteSession(room);
  }
});

test('revealing the answer stops open buzzers', () => {
  const session = gm.createSession('test-board');
  gm.setMode(session.roomCode, 'individual');
  const room = session.roomCode;
  const player = gm.addPlayer(room, 'First', '#ff0000')!;
  try {
    gm.startGame(room);
    gm.openQuestion(room, 'clue', false);
    gm.revealClue(room);
    gm.enableBuzzer(room);
    assert.equal(session.buzzerState, 'open');
    assert.equal(gm.showResponse(room), true);
    assert.equal(session.responseVisible, true);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(gm.recordBuzz(room, player.id, player.name, Date.now()), 'early');
    assert.equal(session.buzzedPlayerId, null);
  } finally {
    gm.deleteSession(room);
  }
});

test('canceling a revealed clue clears the active question and lets it be selected again', () => {
  const session = gm.createSession('test-board');
  const room = session.roomCode;
  try {
    gm.setMode(room, 'individual');
    gm.addPlayer(room, 'Player', '#ffffff');
    assert.equal(gm.startGame(room), true);
    assert.equal(gm.openQuestion(room, 'clue', false), true);
    assert.equal(gm.revealClue(room, 'audio', false, '', true), true);
    const playbackId = session.clueAudioPlaybackId!;
    assert.ok(playbackId);
    assert.equal(gm.cancelQuestion(room), true);
    assert.equal(session.activeQuestionId, null);
    assert.equal(session.clueVisible, false);
    assert.equal(session.buzzerState, 'idle');
    assert.equal(session.clueAudioPlaybackId, null);
    assert.deepEqual(session.answeredQuestions, []);
    assert.equal(gm.openQuestion(room, 'clue', false), true);
    assert.equal(gm.finishClueAudio(room, 'clue', playbackId), false);
  } finally {
    gm.deleteSession(room);
  }
});

test('an unresolved buzz blocks closing, canceling, or replacing the question until judged', () => {
  const session = gm.createSession('test-board');
  gm.setMode(session.roomCode, 'individual');
  const room = session.roomCode;
  const first = gm.addPlayer(room, 'First', '#ff0000')!;
  const second = gm.addPlayer(room, 'Second', '#00ff00')!;
  try {
    gm.startGame(room);
    gm.openQuestion(room, 'clue', false);
    gm.revealClue(room);
    gm.enableBuzzer(room);
    assert.equal(gm.recordBuzz(room, first.id, first.name, Date.now()), 'won');
    assert.equal(gm.recordBuzz(room, second.id, second.name, Date.now()), 'recorded');
    gm.showResponse(room);
    assert.equal(session.buzzerState, 'locked');
    assert.equal(session.buzzedPlayerId, first.id);
    assert.equal(gm.closeQuestion(room), false);
    assert.equal(gm.cancelQuestion(room), false);
    assert.equal(gm.openQuestion(room, 'other', false), false);
    assert.equal(gm.enableBuzzer(room), false);
    assert.equal(session.activeQuestionId, 'clue');
    assert.deepEqual(session.answeredQuestions, []);
    gm.markWrongAndReopen(room, first.id, -200);
    assert.equal(session.buzzedPlayerId, null);
    assert.equal(session.buzzerState, 'open');
    assert.equal(gm.recordBuzz(room, second.id, second.name, Date.now()), 'won');
    assert.equal(gm.closeQuestion(room), false);
    gm.recordOutcome(room, second.id, 'correct');
    assert.equal(gm.closeQuestion(room), true);
    assert.deepEqual(session.answeredQuestions, ['clue']);
  } finally {
    gm.deleteSession(room);
  }
});


test('reset cancels a pending answer and buzz results without scoring, then accepts a fresh buzz', () => {
  const session = gm.createSession('test-board');
  gm.setMode(session.roomCode, 'individual');
  const room = session.roomCode;
  const first = gm.addPlayer(room, 'First', '#ff0000')!;
  const second = gm.addPlayer(room, 'Second', '#00ff00')!;
  try {
    gm.startGame(room);
    gm.openQuestion(room, 'clue', false);
    gm.revealClue(room);
    gm.enableBuzzer(room);
    gm.recordBuzz(room, first.id, first.name, Date.now());
    gm.recordBuzz(room, second.id, second.name, Date.now());
    assert.equal(gm.resetBuzzer(room), true);
    assert.equal(session.buzzerState, 'open');
    assert.equal(session.buzzedPlayerId, null);
    assert.equal(session.buzzedPlayerName, null);
    assert.equal(session.buzzTimestamp, null);
    assert.equal(session.answerTimer, null);
    assert.deepEqual(session.buzzHistory, []);
    assert.equal(session.activeQuestionId, 'clue');
    assert.deepEqual(session.answeredQuestions, []);
    assert.equal(first.score, 0);
    assert.equal(second.score, 0);
    assert.equal(first.stats?.correct ?? 0, 0);
    assert.equal(first.stats?.wrong ?? 0, 0);
    assert.equal(gm.recordBuzz(room, first.id, first.name, Date.now()), 'won');
    gm.markWrongAndReopen(room, first.id, -200);
    gm.resetBuzzer(room);
    assert.equal(gm.recordBuzz(room, first.id, first.name, Date.now()), 'locked-out');
    assert.equal(gm.recordBuzz(room, second.id, second.name, Date.now()), 'won');
  } finally {
    gm.deleteSession(room);
  }
});
