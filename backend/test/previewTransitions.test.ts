import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'socket.io';

test('round transitions discard previews but reject revealed clues and started Daily Doubles', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jeopardy-preview-transitions-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = dir;
  const storage = await import('../src/storage/boardStorage.js');
  const gm = await import('../src/socket/gameManager.js');
  const final = await import('../src/socket/finalJeopardy.js');
  const io = { to: () => ({ emit: () => {} }) } as unknown as Server;
  try {
    const board = await storage.createBoard({ name: 'Preview test', finalJeopardy: { category: 'Final', clue: 'Clue', response: 'Answer', timerSeconds: 30 } });
    for (const destination of ['round', 'final']) {
      for (const stage of ['regular-preview', 'dd-preview', 'shown', 'dd-started']) {
        const session = gm.createSession(board.id);
        const room = session.roomCode;
        try {
          gm.setMode(room, 'individual');
          const player = gm.addPlayer(room, 'Player', '#ffffff')!;
          gm.startGame(room);
          gm.openQuestion(room, 'selected', stage.startsWith('dd'));
          if (stage === 'shown') gm.revealClue(room);
          if (stage === 'dd-started') gm.startDailyDoubleWager(room, player.id, 1000, false);
          const before = structuredClone(session);
          const result = destination === 'round' ? gm.advanceRound(room, 2) : await final.startFinal(io, room);
          const allowed = stage.endsWith('preview');
          assert.equal(result.ok, allowed, `${destination}: ${stage}`);
          if (allowed) {
            assert.equal(session.activeQuestionId, null);
            assert.equal(session.clueVisible, false);
            assert.equal(session.dailyDoubleRevealed, false);
            assert.equal(session.dailyDouble, null);
            assert.equal(session.buzzerState, 'idle');
            assert.deepEqual(session.answeredQuestions, []);
            assert.equal(session.players[0].score, before.players[0].score);
            assert.equal(session.currentRoundIndex, destination === 'round' ? 1 : 0);
            assert.equal(session.finalJeopardy?.stage, destination === 'final' ? 'intro' : undefined);
          } else {
            assert.deepEqual(session, before);
          }
        } finally {
          final.cleanup(room);
          gm.deleteSession(room);
        }
      }
    }
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
