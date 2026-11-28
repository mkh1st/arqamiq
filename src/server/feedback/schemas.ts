import { z } from 'zod';
import { normalizeDigits } from '@/lib/money';
import { feedbackStatuses, feedbackTypes } from './result';

export const feedbackId = z.string().min(1).max(64);
export const submitFeedbackSchema = z.object({
  type: z.enum(feedbackTypes),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  rating: z.preprocess((rating) => {
    if (rating === '' || rating === null) return undefined;
    return typeof rating === 'string' ? Number(normalizeDigits(rating)) : rating;
  }, z.number().int().min(1).max(5).optional()),
}).refine((input) => input.type === 'review' ? input.rating !== undefined : input.rating === undefined);

export const respondToFeedbackSchema = z.object({
  id: feedbackId,
  status: z.enum(feedbackStatuses),
  reply: z.string().trim().max(2000),
});
