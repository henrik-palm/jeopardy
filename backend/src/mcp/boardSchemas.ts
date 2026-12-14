import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Round } from '../shared/types.js';

export const nonEmptyText = z.string().trim().min(1);
const id = z.string().min(1);
const mediaType = z.enum(['image', 'video', 'audio', 'youtube']);
const mediaUrl = z.string().describe('Uploaded /media/... URL or external media URL. Upload local files with upload_media; never embed files as base64 data: URLs in board media fields.');
const media = z.strictObject({
  clueAudioUrl: mediaUrl.optional(),
  mediaType: mediaType.optional(),
  mediaUrl: mediaUrl.optional(),
  responseMediaType: mediaType.optional(),
  responseMediaUrl: mediaUrl.optional(),
});

const clue = media.extend({ clue: z.string(), response: z.string() });
const regularClue = clue.extend({ isDailyDouble: z.boolean().optional(), openBuzzersAfterAudio: z.boolean().optional() });
export const finalJeopardy = clue.extend({ category: z.string(), timerSeconds: z.number().optional() });

export const clueChanges = regularClue.partial().extend({
  clueAudioUrl: media.shape.clueAudioUrl.nullable(),
  mediaType: media.shape.mediaType.nullable(),
  mediaUrl: media.shape.mediaUrl.nullable(),
  responseMediaType: media.shape.responseMediaType.nullable(),
  responseMediaUrl: media.shape.responseMediaUrl.nullable(),
}).refine(changes => Object.keys(changes).length > 0, 'Specify at least one clue field.');

const category = z.strictObject({
  id: id.optional(),
  name: z.string(),
  questions: z.array(regularClue.extend({ id: id.optional(), value: z.number().optional() })),
});

const round = z.strictObject({
  id: id.optional(),
  name: z.string().optional(),
  pointValues: z.array(z.number()),
  categories: z.array(category),
});

export const rounds = z.array(round).min(1);

export const legacyBoard = z.object({
  name: z.string().optional(),
  rounds: z.array(round).optional(),
  categories: z.array(category).optional(),
  pointValues: z.array(z.number()).optional(),
  finalJeopardy: finalJeopardy.nullish(),
});

export function withBoardIds(input: z.infer<typeof rounds>): Round[] {
  return input.map(round => ({
    ...round,
    id: round.id ?? randomUUID(),
    categories: round.categories.map(category => ({
      ...category,
      id: category.id ?? randomUUID(),
      questions: category.questions.map((question, index) => {
        const value = question.value ?? round.pointValues[index];
        if (value === undefined) throw new Error('Each question needs a value or a corresponding round point value.');
        return { ...question, id: question.id ?? randomUUID(), value };
      }),
    })),
  }));
}
