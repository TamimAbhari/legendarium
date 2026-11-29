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

export const collections = { library };
