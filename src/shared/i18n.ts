export type Lang = 'ru' | 'en';

const DICT: Record<string, [string, string]> = {
  // Toolbar [en, ru]
  'tb.studio': ['Game Studio', 'Студия игры'],
  'tb.new': ['New', 'Новая'],
  'tb.open': ['Open', 'Открыть'],
  'tb.import': ['Import VMF', 'Импорт VMF'],
  'tb.save': ['Save', 'Сохр.'],
  'tb.saveas': ['Save As', 'Сохр. как'],
  'tb.export': ['Export VMF', 'Экспорт VMF'],
  'tb.snaps': ['Backups', 'Бэкапы'],
  'tb.undo': ['Undo', 'Отмена'],
  'tb.redo': ['Redo', 'Повтор'],
  'tb.select': ['Select', 'Выбор'],
  'tb.draw': ['Draw', 'Рисовать'],
  'tb.measure': ['Ruler', 'Линейка'],
  'tb.brush': ['+ Brush', '+ Браш'],
  'tb.ent': ['+ Entity...', '+ Энтити...'],
  'tb.prefab': ['+ Prefab...', '+ Префаб...'],
  'tb.dup': ['Dup', 'Дубль'],
  'tb.del': ['Del', 'Удалить'],
  'tb.punch': ['Punch Hole', 'Вырез (CSG)'],
  'tb.move': ['Move', 'Двигать'],
  'tb.scale': ['Push/Pull', 'Грани (R)'],
  'tb.grid': ['Grid', 'Сетка'],
  'tb.view': ['View', 'Вид'],
  'tb.wire': ['Wire', 'Сетка 3D'],
  'tb.links': ['I/O Links', 'Связи I/O'],
  'tb.player': ['72u', 'Игрок 72u'],
  'tb.roofs': ['No Roof', 'Срез крыш'],
  'tb.frame': ['Frame', 'Фокус'],
  'tb.check': ['Check', 'Проверка'],
  'tb.compile': ['Compile & Run', 'Собрать и играть'],
  'tb.compiling': ['Compiling...', 'Сборка...'],
  'tb.cancel': ['Stop', 'Стоп'],
  'tb.run': ['Run', 'Запуск'],
  'tb.rungame': ['Run', 'Играть'],
  'tb.cmd': ['Search (Ctrl+K)', 'Поиск (Ctrl+K)'],
  'tb.net': ['Co-op', 'Кооп'],
  'tb.settings': ['Settings', 'Настройки'],
  'tb.help': ['Manual', 'Мануал'],

  // Panels
  'ol.players': ['Co-op Players', 'Игроки в комнате'],
  'ol.visgroups': ['Visgroups (Layers)', 'Слои (Visgroups)'],
  'ol.showall': ['Show All', 'Показать всё'],
  'ol.outliner': ['Outliner', 'Объекты сцены'],
  'ol.filter': ['Filter by class, name, size...', 'Поиск по классу, имени...'],
  'ol.nocoop': ['Offline (click Co-op to build together).', 'Офлайн (нажмите «Кооп» для совместной стройки).'],

  // Inspector
  'in.map': ['Map & World', 'Карта и мир'],
  'in.title': ['Chapter Title', 'Название главы'],
  'in.skybox': ['Skybox', 'Небо (Sky)'],
  'in.checkmap': ['Check Map for Errors', 'Проверить карту (Check)'],
  'in.sealsky': ['Seal Outdoor Skybox + Sun', 'Обернуть в Skybox + Солнце'],
  'in.repmat': ['Replace Material...', 'Заменить текстуру...'],
  'in.problems': ['Map Diagnostics', 'Диагностика карты'],
  'in.hideleak': ['Hide Red Leak Line', 'Скрыть линию утечки'],
  'in.material': ['Material', 'Материал'],
  'in.custommat': ['Custom VMT', 'Свой VMT'],
  'in.shape': ['Shape', 'Форма'],
  'in.entity': ['Brush Entity', 'Браш-энтити'],
  'in.world': ['To World', 'В обычный браш'],
  'in.class': ['Entity Class', 'Класс энтити'],
  'in.origin': ['Origin', 'Позиция'],
  'in.size': ['Size', 'Размер'],
  'in.layer': ['Layer', 'Слой'],
  'in.uv': ['Texture UV & Lightmap', 'Текстура (UV и свет)'],
  'in.uvscale': ['UV Scale', 'Масштаб UV'],
  'in.uvrot': ['UV Rotate', 'Поворот UV'],
  'in.lmap': ['Lightmap', 'Лайтмапа'],
  'in.transform': ['Quick Transform & Group', 'Трансформация и группы'],
  'in.group': ['Group (Ctrl+G)', 'Сгруппировать'],
  'in.ungroup': ['Ungroup', 'Разгруппировать'],
  'in.similar': ['Select Similar', 'Выбрать похожие'],
  'in.snapgrid': ['Snap to Grid', 'По сетке'],
  'in.lock': ['Lock', 'Закрепить'],
  'in.unlock': ['Unlock', 'Открепить'],
  'in.csg': ['Modeling & Generators', 'Моделирование и генераторы'],
  'in.punch_btn': ['Punch Hole / Doorway (CSG)', 'Вырезать проём в стене (CSG)'],
  'in.arch_btn': ['Make Archway', 'Сделать арку'],
  'in.hollow': ['Hollow', 'Полая комн.'],
  'in.stairs': ['Stairs', 'Лестница'],
  'in.playerclip': ['+ Smooth Clip', '+ Плавный клип'],
  'in.array': ['Array Clone', 'Массив копий'],
  'in.props': ['Properties (KeyValues)', 'Свойства (KeyValues)'],
  'in.flags': ['Spawnflags', 'Флаги (Spawnflags)'],
  'in.io': ['I/O Connections (Logic)', 'Логика и связи (I/O)'],
  'in.addio': ['+ Add Connection', '+ Добавить связь'],
  'in.rawio': ['Raw I/O text (Hammer format)', 'Текстовый вид связей'],

  // Tips
  'tip.empty': [
    'Empty map: press B and drag on the grid to draw a brush, or press New -> Intro Level.',
    'Пустая карта: нажмите B и тяните мышью по сетке, либо нажмите «Новая» -> «Готовый мини-уровень».'
  ],
  'tip.spawn': [
    'Add a player spawn: "+ Entity..." -> info_player_start (or "+ Prefab..." -> Chapter Intro).',
    'Добавьте точку спавна: «+ Энтити...» -> info_player_start (или «+ Префаб...» -> Интро главы).'
  ],
  'tip.light': [
    'No light yet: "+ Entity..." -> light (or click "Seal Outdoor Skybox + Sun" in Inspector).',
    'На карте нет света: «+ Энтити...» -> light (или «Обернуть в Skybox + Солнце» справа).'
  ],
  'tip.ready': [
    'Ready to play! Press Compile & Run (F5), or open Game Studio to create your own standalone game.',
    'Всё готово к запуску! Нажмите «Собрать и играть» (F5) или откройте «Студию игры» для создания своей игры.'
  ]
};

let currentLang: Lang = 'ru';
try {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('srcoop.lang') : null;
  if (saved === 'en' || saved === 'ru') currentLang = saved;
  else if (typeof navigator !== 'undefined' && !navigator.language.toLowerCase().startsWith('ru')) currentLang = 'en';
} catch {
  /* node test environment */
}

export function getLang(): Lang {
  return currentLang;
}

export function setLang(l: Lang): void {
  currentLang = l;
  try {
    localStorage.setItem('srcoop.lang', l);
  } catch {
    /* ignore */
  }
}

export function tr(key: string, fallback?: string): string {
  const pair = DICT[key];
  if (!pair) return fallback ?? key;
  return currentLang === 'ru' ? pair[1] : pair[0];
}
