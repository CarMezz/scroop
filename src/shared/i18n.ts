export type Lang = 'ru' | 'en';

const DICT: Record<string, [string, string]> = {
  // Top bar & Tool strip [en, ru]
  'tb.studio': ['Mod / Game', 'Мод / Игра'],
  'tb.graph': ['Graph', 'Граф'],
  'tb.srctext': ['SrcText', 'SrcText'],
  'tb.gui': ['GUI', 'GUI'],
  'tb.lib': ['Library', 'Библиотека'],
  'tb.new': ['New', 'Новая'],
  'tb.open': ['Open', 'Открыть'],
  'tb.import': ['Import VMF', 'Импорт VMF'],
  'tb.save': ['Save', 'Сохр.'],
  'tb.saveas': ['Save As', 'Сохр. как'],
  'tb.export': ['Export VMF', 'Экспорт VMF'],
  'tb.snaps': ['History', 'История'],
  'tb.undo': ['Undo', 'Отмена'],
  'tb.redo': ['Redo', 'Повтор'],
  'tb.select': ['Select', 'Выбор'],
  'tb.draw': ['Block', 'Блок'],
  'tb.measure': ['Measure', 'Замер'],
  'tb.brush': ['+ Block', '+ Блок'],
  'tb.ent': ['+ Entity', '+ Энтити'],
  'tb.prefab': ['+ Prefab', '+ Префаб'],
  'tb.dup': ['Clone', 'Копия'],
  'tb.del': ['Delete', 'Удалить'],
  'tb.punch': ['Carve', 'Вырез'],
  'tb.move': ['Move', 'Сдвиг'],
  'tb.rotate': ['Rotate', 'Поворот'],
  'tb.scale': ['Resize', 'Размер'],
  'tb.clip': ['Clip', 'Срез'],
  'tb.face': ['Face', 'Грань'],
  'tb.sculpt': ['Terrain', 'Рельеф'],
  'tb.vertex': ['Vertex', 'Вершины'],
  'tb.realtex': ['VTF', 'VTF'],
  'tb.lit': ['Lit', 'Свет'],
  'tb.cordon': ['Cordon', 'Кордон'],
  'tb.fgd': ['Load .FGD', 'Загр. .FGD'],
  'tb.grid': ['Grid', 'Сетка'],
  'tb.view': ['View', 'Вид'],
  'tb.wire': ['Wire', 'Каркас'],
  'tb.links': ['I/O', 'Связи'],
  'tb.player': ['Hull', 'Габарит'],
  'tb.roofs': ['No Roof', 'Без крыш'],
  'tb.frame': ['Center', 'Центр'],
  'tb.check': ['Check', 'Проверка'],
  'tb.compile': ['Run Map (F5)', 'Компиляция (F5)'],
  'tb.playtest': ['Playtest (F6)', 'Тест (F6)'],
  'tb.compiling': ['Building...', 'Сборка...'],
  'tb.cancel': ['Abort', 'Отмена'],
  'tb.run': ['Launch', 'Игра'],
  'tb.rungame': ['Auto-run', 'Запуск'],
  'tb.cmd': ['Commands', 'Команды'],
  'tb.net': ['Net', 'Сеть'],
  'tb.settings': ['Paths', 'Пути'],
  'tb.help': ['Help', 'Справка'],

  // Panels
  'ol.players': ['Session', 'Сессия'],
  'ol.visgroups': ['Visgroups', 'Висгруппы'],
  'ol.showall': ['All', 'Все'],
  'ol.outliner': ['Objects', 'Объекты'],
  'ol.filter': ['Filter...', 'Фильтр...'],
  'ol.nocoop': ['Local mode', 'Локальный режим'],

  // Inspector
  'in.map': ['Worldspawn', 'Параметры карты'],
  'in.title': ['Map Title', 'Заголовок'],
  'in.skybox': ['Skyname', 'Скайбокс'],
  'in.checkmap': ['Check Map', 'Проверить карту'],
  'in.sealsky': ['Skybox Shell', 'Коробка Skybox'],
  'in.repmat': ['Replace Tex...', 'Замена текстур...'],
  'in.autonodraw': ['Auto-Nodraw', 'Авто-Nodraw'],
  'in.autonav': ['Auto info_node', 'Сетка info_node'],
  'in.skybox3d': ['3D Skybox', '3D Skybox'],
  'in.hintskip': ['Hint/Skip', 'Hint/Skip'],
  'in.blend': ['Blend Alpha', 'Слой Alpha'],
  'in.budget': ['Map Budget', 'Бюджет карты'],
  'in.notes': ['Sticky Notes', '3D-заметки'],
  'in.dropfloor': ['Drop to Floor', 'На пол (Alt+D)'],
  'in.fit': ['Fit 1x1', 'Вписать 1×1'],
  'tb.livehl2': ['HL2 Live', 'HL2 Live'],
  'tb.bsp': ['BSP/PRT', 'BSP/PRT'],
  'tb.gen': ['Generate', 'Генератор'],
  'tb.modstudio': ['Studio', 'Студия'],
  'tb.entrep': ['Entities', 'Таблица'],
  'tb.lmapview': ['Luxels', 'Лайтмап'],
  'in.problems': ['Issues', 'Ошибки и предупреждения'],
  'in.hideleak': ['Clear Pointfile', 'Убрать линию утечки'],
  'in.material': ['Texture', 'Текстура'],
  'in.custommat': ['VMT Path', 'Путь VMT'],
  'in.shape': ['Primitive', 'Примитив'],
  'in.entity': ['Class', 'Класс браша'],
  'in.world': ['To World', 'В мир'],
  'in.class': ['Classname', 'Класс'],
  'in.origin': ['Origin', 'Коорд.'],
  'in.size': ['Size', 'Размер'],
  'in.rot3d': ['Angles', 'Углы 3D'],
  'in.layer': ['Visgroup', 'Группа'],
  'in.uv': ['Surface UV / Luxel', 'Настройки UV / Света'],
  'in.uvscale': ['Scale', 'Масштаб'],
  'in.uvshift': ['Shift U/V', 'Сдвиг U/V'],
  'in.uvrot': ['Angle', 'Угол'],
  'in.lmap': ['Lightmap', 'Лайтмап'],
  'in.faces': ['Face Textures', 'Текстуры граней'],
  'in.disp': ['Displacement Terrain', 'Ландшафт (Disp)'],
  'in.cordon': ['Cordon Bounds', 'Границы кордона'],
  'in.saveprefab': ['Save Prefab', 'В префаб'],
  'in.group': ['Group', 'Группа'],
  'in.ungroup': ['Ungroup', 'Разгрупп.'],
  'in.similar': ['Same Tex', 'Та же текст.'],
  'in.snapgrid': ['Snap', 'К сетке'],
  'in.lock': ['Lock', 'Блок.'],
  'in.unlock': ['Unlock', 'Разблок.'],
  'in.csg': ['Brush Operations', 'Операции с брашами'],
  'in.punch_btn': ['Carve Opening', 'Вырезать проём'],
  'in.arch_btn': ['Arch', 'Арка'],
  'in.hollow': ['Hollow', 'Полость'],
  'in.stairs': ['Stairs', 'Ступени'],
  'in.array': ['Array', 'Массив'],
  'in.props': ['KeyValues', 'Свойства (KV)'],
  'in.flags': ['Flags', 'Флаги'],
  'in.io': ['Outputs', 'Выходы (I/O)'],
  'in.addio': ['+ Add Output', '+ Добавить выход'],
  'in.rawio': ['Raw VMF lines', 'Строки VMF'],

  // Modals
  'm.ok': ['OK', 'ОК'],
  'm.cancel': ['Cancel', 'Отмена'],
  'm.close': ['Close', 'Закрыть'],
  'm.yes': ['Yes', 'Да'],
  'm.no': ['No', 'Нет'],

  'st.title': ['Mod & Project Setup', 'Проект и мод Source'],
  'st.tab.new': ['New Mod', 'Новый мод'],
  'st.tab.maps': ['Maps', 'Карты'],
  'st.tab.mats': ['Materials', 'Материалы'],
  'st.hint.new': [
    'Creates a standalone folder in steamapps/sourcemods with gameinfo.txt, DLL/VPK search paths, chapter configs and an initial map.',
    'Создаёт папку мода в steamapps/sourcemods с gameinfo.txt, путями к DLL/VPK базовой игры, конфигами глав и стартовой картой.'
  ],
  'st.preset': ['Base layout:', 'Стартовая схема:'],
  'st.create': ['Create Mod', 'Создать мод'],
  'st.savecur': ['Save Current to Mod', 'Сохранить карту в мод'],
  'st.runmenu': ['Run Mod Menu', 'Запустить меню мода'],
  'st.workshop': ['Workshop Pack...', 'Пакет Workshop...'],
  'st.preview': ['Preview PNG', 'Превью PNG'],
  'st.cubemaps': ['Cubemaps', 'Кубмапы'],
  'st.checklinks': ['Check Links', 'Проверить переходы'],
  'st.switch': ['Switch Game...', 'Сменить игру...'],
  'st.addmap': ['Add map to mod:', 'Добавить карту в мод:'],
  'st.mkmap': ['Create Map', 'Создать'],
  'st.maplist': ['Project maps (maps_src / maps):', 'Карты мода (maps_src / maps):'],
  'st.hint.mats': [
    'Generates LightmappedGeneric / UnlitGeneric .vmt files in materials/srcoop/ using base engine textures and $color tinting.',
    'Генерирует .vmt файлы в materials/srcoop/ на основе базовых текстур движка с окраской $color и физикой $surfaceprop.'
  ],
  'st.mkmat': ['Write .VMT', 'Создать .VMT'],

  'new.title': ['New Map', 'Новая карта'],
  'pal.title': ['Commands', 'Команды'],
  'snap.title': ['Local History', 'Локальные снимки'],
  'snap.take': ['Save Snapshot', 'Сохранить снимок'],
  'rm.title': ['Replace Texture', 'Замена текстуры'],
  'rm.find': ['Find:', 'Найти:'],
  'rm.with': ['Replace with:', 'Заменить на:'],
  'rm.sel': ['Selected brushes only', 'Только в выделенных брашах'],
  'rm.apply': ['Apply', 'Заменить'],
  'set.title': ['Compiler & Game Paths', 'Пути компилятора и игры'],
  'net.title': ['Network Session', 'Сетевая сессия'],

  // Tips (concise status hints, no fluff)
  'tip.empty': ['No geometry — use Block tool (B) or File -> New.', 'Нет брашей — инструмент «Блок» (B) или «Новая».'],
  'tip.spawn': ['Missing player start (info_player_start).', 'Нет точки спавна (info_player_start).'],
  'tip.light': ['No light entities (map will compile fullbright).', 'Нет источников света (карта соберётся в fullbright).'],
  'tip.ready': ['', '']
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
