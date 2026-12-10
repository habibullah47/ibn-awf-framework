import { getCollection, render, type CollectionEntry } from 'astro:content';

export type Lesson = CollectionEntry<'lessons'>['data'] & { entry: CollectionEntry<'lessons'> };

export async function getLessons(): Promise<Lesson[]> {
  const entries = await getCollection('lessons');
  const ids = new Set<string>();
  const slugs = new Set<string>();

  for (const { data } of entries) {
    if (ids.has(data.id) || slugs.has(data.slug)) {
      throw new Error(`Duplicate lesson ID or slug: ${data.id} / ${data.slug}`);
    }
    if (new Set(data.sections.map(section => section.id)).size !== data.sections.length) {
      throw new Error(`Duplicate section ID in lesson ${data.id}`);
    }
    ids.add(data.id);
    slugs.add(data.slug);
  }

  return entries
    .filter(({ data }) => data.status === 'published' || import.meta.env.DEV)
    .map(entry => ({ ...entry.data, entry }))
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export function renderLesson(lesson: Lesson) {
  return render(lesson.entry);
}

export function sitePath(path = ''): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${base}/${path.replace(/^\/+/, '')}`;
}
