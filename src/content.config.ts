import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const stableId = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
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
    status: z.enum(['draft', 'published']).default('draft'),
    tags: z.array(z.string().trim().min(1)),
    sections: z.array(z.object({ id: stableId, title: z.string().trim().min(1) })).min(1),
  }),
});

export const collections = { lessons };
