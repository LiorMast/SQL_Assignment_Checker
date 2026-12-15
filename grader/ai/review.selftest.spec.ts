import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { exercises } from '../../exercises/registry';
import { reviewSchema } from './review';

const answer = { suggestions: [], checklist: [], reviewNotes: [] };

test('an exercise adds its own fields to the review answer, and needs no other exercise\'s', () => {
  const schema = reviewSchema(exercises.ex1, { failedQueries: z.array(z.object({ key: z.string() })) });
  expect(schema.safeParse({ ...answer, failedQueries: [{ key: 'q1' }] }).success).toBe(true);
  expect(schema.safeParse(answer).success).toBe(false);
  expect(reviewSchema(exercises.ex1).safeParse(answer).success).toBe(true);
});
