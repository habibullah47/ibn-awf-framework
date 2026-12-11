import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const stableId = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
const axisId = z.enum(['foundation', 'market', 'finance', 'operations', 'leadership', 'shariah']);
const lessons = defineCollection({
  loader: glob({ base: './src/content/lessons', pattern: '**/*.md' }),
  schema: z.object({
    id: stableId,
    slug: stableId,
    volumeId: stableId,
    title: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    category: z.string().trim().min(1),
    estimatedMinutes: z.number().int().positive(),
    order: z.number().int().positive(),
    contentRevision: z.number().int().positive(),
    curriculumSubjectId: z.string().regex(/^V\d{2}\.S\d{2}$/).optional(),
    part: stableId.optional(),
    primaryAxisId: axisId.optional(),
    secondaryAxisIds: z.array(axisId).default([]),
    required: z.boolean().default(true),
    status: z.enum(['draft', 'published']).default('draft'),
    tags: z.array(z.string().trim().min(1)),
    sections: z.array(z.object({ id: stableId, title: z.string().trim().min(1) })).min(1),
  }).superRefine((lesson, context) => {
    if (lesson.status === 'published') {
      for (const key of ['curriculumSubjectId', 'part', 'primaryAxisId'] as const) {
        if (!lesson[key]) context.addIssue({ code: 'custom', message: 'Published chapters need a curriculum mapping', path: [key] });
      }
    }
    if (new Set(lesson.secondaryAxisIds).size !== lesson.secondaryAxisIds.length
      || (lesson.primaryAxisId && lesson.secondaryAxisIds.includes(lesson.primaryAxisId))) {
      context.addIssue({ code: 'custom', message: 'Secondary axes must be unique and different from the primary axis', path: ['secondaryAxisIds'] });
    }
  }),
});

export const collections = { lessons };
