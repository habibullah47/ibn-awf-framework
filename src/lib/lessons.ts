import { getCollection, render, type CollectionEntry } from 'astro:content';
import { z } from 'astro/zod';
import catalog from '../content/catalog.json';

const volumeSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  slug: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  order: z.number().int().positive(),
});
const bookSchema = volumeSchema.extend({ volumes: z.array(volumeSchema).min(1) });

type CatalogEntry = z.infer<typeof volumeSchema>;
export type Lesson = CollectionEntry<'lessons'>['data'] & {
  entry: CollectionEntry<'lessons'>;
  book: CatalogEntry;
  volume: CatalogEntry;
};
export type Volume = CatalogEntry & { lessons: Lesson[] };
export type Book = CatalogEntry & { volumes: Volume[] };

function assertUnique<T>(entries: readonly T[], valueOf: (entry: T) => string | number, label: string) {
  const seen = new Set<string | number>();
  for (const entry of entries) {
    const value = valueOf(entry);
    if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;

export async function getCatalog(): Promise<Book[]> {
  const books = z.array(bookSchema).min(1).parse(catalog);
  const entries = await getCollection('lessons');
  const volumeIds = new Set(books.flatMap(book => book.volumes.map(volume => volume.id)));

  assertUnique(books, book => book.id, 'book ID');
  assertUnique(books, book => book.slug, 'book slug');
  assertUnique(books, book => book.order, 'book order');
  assertUnique(books.flatMap(book => book.volumes), volume => volume.id, 'volume ID');
  assertUnique(entries, ({ data }) => data.id, 'chapter ID');
  assertUnique(entries, ({ data }) => data.slug, 'chapter slug');

  const byVolume = new Map<string, CollectionEntry<'lessons'>[]>();
  for (const entry of entries) {
    const { data } = entry;
    if (!volumeIds.has(data.volumeId)) throw new Error(`Unknown volume ${data.volumeId} in chapter ${data.id}`);
    assertUnique(data.sections, section => section.id, `section ID in chapter ${data.id}`);
    const chapters = byVolume.get(data.volumeId) ?? [];
    chapters.push(entry);
    byVolume.set(data.volumeId, chapters);
  }

  return books.sort(byOrder).flatMap(({ volumes, ...book }) => {
    assertUnique(volumes, volume => volume.slug, `volume slug in book ${book.id}`);
    assertUnique(volumes, volume => volume.order, `volume order in book ${book.id}`);
    const publishedVolumes = volumes.sort(byOrder).flatMap(volume => {
      const chapters = byVolume.get(volume.id) ?? [];
      assertUnique(chapters, ({ data }) => data.order, `chapter order in volume ${volume.id}`);
      const lessons = chapters
        .filter(({ data }) => data.status === 'published' || import.meta.env.DEV)
        .map(entry => ({ ...entry.data, entry, book, volume }))
        .sort(byOrder);
      return lessons.length ? [{ ...volume, lessons }] : [];
    });
    return publishedVolumes.length ? [{ ...book, volumes: publishedVolumes }] : [];
  });
}

export async function getLessons(): Promise<Lesson[]> {
  return (await getCatalog()).flatMap(book => book.volumes.flatMap(volume => volume.lessons));
}

export function renderLesson(lesson: Lesson) {
  return render(lesson.entry);
}

export function sitePath(path = ''): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${base}/${path.replace(/^\/+/, '')}`;
}

export function bookPath(book: CatalogEntry): string {
  return sitePath(`library/${book.slug}/`);
}

export function volumePath(book: CatalogEntry, volume: CatalogEntry): string {
  return sitePath(`library/${book.slug}/${volume.slug}/`);
}
