// Сцены сайта: у каждого места свой фон, плотность тумана и звук.
// Страницы выбирают сцену через <Base scene="...">.
export interface Scene {
  /** Арт за туманом (путь в public/) или null, пока арта нет. */
  art: string | null;
  /** Множитель плотности тумана: 1 как на главной, меньше значит прозрачнее. */
  fog: number;
  /** Музыка места (лейтмотив) или null. Если файла нет, играть просто не будет. */
  music: { src: string; volume: number } | null;
  /** Ветер: 0 нет, 1 сильный. Синтезируется в браузере, файлы не нужны. */
  wind: number;
  /** Свеча (потрескивание и тихий гул пламени): 0 нет, 1 заметно. */
  candle: number;
}

export const scenes = {
  // Главная: туманная равнина, своя музыка
  home: {
    art: '/art/backdrop.jpg',
    fog: 1,
    music: { src: '/audio/site-theme.m4a', volume: 0.2 },
    wind: 0,
    candle: 0,
  },
  // Башня (список библиотеки): без музыки, только ветер
  tower: {
    art: null, // сюда: '/art/tower.jpg'
    fog: 0.04,
    music: null,
    wind: 0.01,
    candle: 0,
  },
  // Кабинет (чтение текста): ветер глуше, пламя свечи, другая музыка
  study: {
    art: null, // сюда: '/art/study.jpg'
    fog: 0.05,
    music: { src: '/audio/study-theme.m4a', volume: 0.15 },
    wind: 0.005,
    candle: 0.2,
  },
  // Карта: без музыки, лёгкий ветер
  map: {
    art: null,
    fog: 0.35,
    music: null,
    wind: 0.01,
    candle: 0,
  },
  // Служебные страницы (404 и т. п.): только туман
  quiet: {
    art: null,
    fog: 0.6,
    music: null,
    wind: 0,
    candle: 0,
  },
} as const satisfies Record<string, Scene>;

export type SceneName = keyof typeof scenes;
