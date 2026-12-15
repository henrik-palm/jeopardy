import { normalizeJoinBaseUrl } from '../../shared/joinUrl.js';
import { randomBytes, randomInt, randomUUID as uuidv4 } from 'crypto';
import type { GameState, Player } from '../../types.js';
import { getStartGameError } from '../../shared/lobby.js';
import { LIMITS } from '../../shared/limits.js';
import { sessions, sessionOwners, lastActivityAt, resetBuzzerFields } from './state.js';

// Reconnect credentials are server-side and never part of a GameState broadcast.
const reconnectTokens = new Map<string, string>();

export function getPlayerReconnectToken(roomCode: string, playerId: string): string | undefined {
  if (sessions.get(roomCode)?.players.some(player => player.id === playerId)) {
    return reconnectTokens.get(playerId);
  }
  return undefined;
}

// ── Session CRUD ─────────────────────────────────────────────────────────────

function generateRoomCode(): string {
  return randomInt(36 ** 5).toString(36).padStart(5, '0').toUpperCase();
}

export function createSession(boardId: string, ownerId = 'local'): GameState {
  let roomCode = generateRoomCode();
  while (sessions.has(roomCode)) roomCode = generateRoomCode();

  const state: GameState = {
    boardId,
    roomCode,
    players: [],
    mode: 'teams',
    teams: [],
    answeredQuestions: [],
    activeQuestionId: null,
    buzzerState: 'idle',
    buzzedPlayerId: null,
    buzzedPlayerName: null,
    buzzTimestamp: null,
    answerTimer: null,
    questionTimer: null,
    phase: 'lobby',
    clueVisible: false,
    dailyDoubleRevealed: false,
    responseVisible: false,
    finalJeopardy: null,
    dailyDouble: null,
    lastCorrectPlayerId: null,
    buzzLockouts: {},
    buzzHistory: [],
    buzzWindow: null,
    settings: { lockoutMs: 250, answerTimeS: 10, dailyDoubleTimeS: 15,
      playerJoinBaseUrl: normalizeJoinBaseUrl(process.env.PUBLIC_BASE_URL ?? '') || undefined },
    currentRoundIndex: 0,
  };
  sessions.set(roomCode, state);
  sessionOwners.set(roomCode, ownerId);
  lastActivityAt.set(roomCode, Date.now());
  return state;
}

export function getSession(roomCode: string): GameState | undefined {
  const session = sessions.get(roomCode);
  if (session) {
    const now = Date.now();
    lastActivityAt.set(roomCode, now);
    if (session.buzzWindow) session.buzzWindow.serverNow = now;
    if (session.dailyDouble?.timer) session.dailyDouble.timer.serverNow = now;
    if (session.answerTimer) session.answerTimer.serverNow = now;
    if (session.questionTimer) session.questionTimer.serverNow = now;
  }
  return session;
}

export function deleteSession(roomCode: string) {
  for (const player of sessions.get(roomCode)?.players ?? []) reconnectTokens.delete(player.id);
  sessions.delete(roomCode);
  sessionOwners.delete(roomCode);
  lastActivityAt.delete(roomCode);
}

// Returns the room codes of every session whose last observed activity is
// older than `maxIdleMs`. Used by the idle-session reaper in
// socketHandler.ts to find abandoned games (e.g. a host who closed their tab
// without clicking "End Game") so they can be torn down and stop leaking
// memory for the lifetime of the server process.
export function getIdleSessions(maxIdleMs: number): string[] {
  const now = Date.now();
  const idle: string[] = [];
  for (const roomCode of sessions.keys()) {
    const last = lastActivityAt.get(roomCode) ?? 0;
    if (now - last > maxIdleMs) idle.push(roomCode);
  }
  return idle;
}

// Case-insensitive, trimmed name-uniqueness check within a session. Excludes
// `excludePlayerId` so a rename can keep a player's own current name.
export function isNameTaken(session: GameState, name: string, excludePlayerId?: string): boolean {
  const normalized = name.trim().toLowerCase();
  return session.players.some(p => p.id !== excludePlayerId && p.name.trim().toLowerCase() === normalized);
}

export function canCreateSession(ownerId: string): boolean {
  return sessions.size < 100 && listOwnedSessions(ownerId).length < 10;
}

export function addPlayer(roomCode: string, name: string, color: string): Player | null {
  const session = sessions.get(roomCode);
  if (!session || session.players.length >= 100 || (session.mode === 'teams' && session.phase !== 'lobby')) return null;
  if (isNameTaken(session, name)) return null;
  const player: Player = { id: uuidv4(), name, score: 0, color, teamId: null };
  session.players.push(player);
  reconnectTokens.set(player.id, randomBytes(32).toString('base64url'));
  return player;
}

export function removePlayer(roomCode: string, playerId: string) {
  const session = sessions.get(roomCode);
  if (!session) return;
  if (session.mode === 'teams' && session.phase !== 'lobby') return;
  for (const team of session.teams) if (team.captainPlayerId === playerId) team.captainPlayerId = null;
  if (!session.players.some(player => player.id === playerId)) return;
  session.players = session.players.filter(p => p.id !== playerId);
  reconnectTokens.delete(playerId);
}

export function renamePlayer(roomCode: string, playerId: string, newName: string): { ok: boolean; error?: string } {
  const session = sessions.get(roomCode);
  if (!session) return { ok: false, error: 'Room not found' };
  const player = session.players.find(p => p.id === playerId);
  if (!player) return { ok: false, error: 'Player not found' };
  if (isNameTaken(session, newName, playerId)) return { ok: false, error: 'That name is already taken' };
  player.name = newName.trim().slice(0, LIMITS.PLAYER_NAME_MAX);
  return { ok: true };
}

export function startGame(roomCode: string): boolean {
  const session = sessions.get(roomCode);
  if (!session || getStartGameError(session)) return false;
  resetBuzzerFields(session, { buzzerState: 'idle', clearLockouts: true });
  session.phase = 'playing';
  return true;
}

export function endGame(roomCode: string): boolean {
  const session = sessions.get(roomCode);
  if (!session || session.phase !== 'playing') return false;
  session.phase = 'finished';
  session.activeQuestionId = null;
  resetBuzzerFields(session, { buzzerState: 'idle', clearLockouts: true });
  session.dailyDouble = null;
  return true;
}

export function resumeGame(roomCode: string): boolean {
  const session = sessions.get(roomCode);
  if (!session || session.phase !== 'finished') return false;
  session.phase = 'playing';
  return true;
}

export function setPlayerJoinBaseUrl(roomCode: string, value: unknown): boolean {
  const session = sessions.get(roomCode);
  if (!session) return false;
  try {
    session.settings.playerJoinBaseUrl = normalizeJoinBaseUrl(value);
    return true;
  } catch {
    return false;
  }
}

// Ownership stays outside the game state broadcast to anonymous players.
export function ownsSession(roomCode: string, ownerId: string): boolean {
  return sessionOwners.get(roomCode) === ownerId;
}
export function listOwnedSessions(ownerId: string) {
  return [...sessions.values()].filter(session => ownsSession(session.roomCode, ownerId))
    .map(({ roomCode, boardId, phase }) => ({ roomCode, boardId, phase }));
}
