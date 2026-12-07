// Canonical validation limits shared by backend and frontend (see
// backend/src/shared/types.ts for why this lives inside backend/src).
export const LIMITS = {
  // Max characters kept for a player's display name (host-panel rename,
  // player self-rename). The player-name input's maxLength should match
  // this so what the player sees accepted client-side is what's actually
  // stored server-side.
  PLAYER_NAME_MAX: 32,
  // Max characters kept for a Final Jeopardy wager answer / in-progress draft.
  ANSWER_MAX: 200,
} as const;

export const MAX_BOARD_JSON_BYTES = 10 * 1024 * 1024;
export const MAX_BACKUP_CONTENT_BYTES = 2 * 1024 ** 3;
export const MAX_BACKUP_BYTES = MAX_BACKUP_CONTENT_BYTES + 16 * 1024 * 1024;
export const BACKUP_CHUNK_BYTES = 16 * 1024 * 1024;
