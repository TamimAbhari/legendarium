import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

export const SHELVES = ['prose', 'poetry', 'chronicles', 'bestiary', 'authors'] as const;

// Библиотека: тексты, которые читают. Каждая книга имеет свою страницу.
const library = defineCollection({
  loader: glob({ base: './src/content/library', pattern: '**/*.{md,mdx}' }),
  schema: z.object({
    title: z.string(),
    author: z.string(),
    shelf: z.enum(SHELVES),
    summary: z.string(),
    draft: z.boolean().default(false),
  }),
});

// Карта: места, на которые можно нажать. Координаты x, y в пикселях контурной карты (1938 × 1366),
// отсчёт от левого верхнего угла. Проще всего менять их на странице /map/?edit
const places = defineCollection({
  loader: glob({ base: './src/content/places', pattern: '**/*.md' }),
  schema: z.object({
    title: z.string(),
    kind: z.enum(['region', 'mountains', 'city', 'sea']),
    x: z.number(),
    y: z.number(),
    /** Размер надписи: 1 крупная, 2 средняя, 3 мелкая (мелкие видны при приближении). */
    rank: z.number().min(1).max(3).default(2),
    /** Что это. */
    what: z.string(),
    /** Какую роль сыграло. */
    role: z.string(),
  }),
});

export const collections = { library, places };
