# SrcCoop Blockout (v1.0.0 — Инди-студия Source)

Кооперативный редактор уровней и модов на **Source Engine** с поддержкой совместного маппинга в реальном времени, встроенным FPS-тестером без Steam (`F6`), инструментом среза плоскостью (`Clip Tool`), свободным 3D-вращением брашей, покраской отдельных граней, скульптингом ландшафта Source (`dispinfo`), загрузкой `.fgd` и созданием собственных модов в `steamapps/sourcemods`.

Стек: Electron + Vite + TypeScript + Three.js + Yjs + ws.

## Сборка и тесты

```bash
npm install
npm run typecheck
npm test             # геометрия, срез плоскостью, 3D-поворот, dispinfo, FGD, VMF round-trip, Co-op реконнект
npm run start        # сборка + запуск Electron
npm run dist         # portable .exe в release/ (с валидной Win32-иконкой assets/icon.ico)
npm run dist:zip     # чистый .zip архив в release/
```

> **Примечания для релиза:** готовые `.exe` из GitHub Releases не подписаны сертификатом (`CSC_IDENTITY_AUTO_DISCOVERY=false`), поэтому Windows SmartScreen может показать предупреждение при первом запуске. Co-op сервер по-прежнему работает **локально через встроенный WebSocket (`ws://ip:port`)** — для совместного маппинга и кооперативного `F6` Playtest через интернет используйте LAN, Hamachi, ZeroTier или Tailscale (без внешнего хоста и облачных релеев).

## Что нового в v1.0.0 (Инди-студия Source)

1. **Co-op v3 (локальный `ws://` сервер под Hamachi / ZeroTier / LAN):**
   - **Co-op Playtest прямо в `F6`:** живые 3D-аватары напарников с цветным визором, ником и лучом фонарика + синхронизация дверей, кнопок, ломаемых объектов и трассеров выстрелов (`Frame 6`).
   - **Локальный `Y.UndoManager`:** `Ctrl+Z` отменяет только *ваши* правки, не задевая работу напарников.
   - **Роли, кик и защита от флуда:** хост может назначать роль `editor` / `spectator` (read-only) и кикать игроков; добавлен rate-limit на чат и пинги (`Protocol v3`).
   - **Стриминг кастомных ассетов хоста (`Frame 7`)** поверх того же `ws://` соединения (безопасная проверка пути, лимит 8 МБ).
   - **Режим «Следить за напарником» (Spectate)** в панели сессии, **3D-стикеры / заметки** на карте (`meta.notes`) и **визуальный Diff 3D** снимков истории (зелёным — добавлено, жёлтым — изменено, красным — удалено).
2. **Live-мост с запущенным HL2 (`-netconport`, кнопка `HL2 Live`, `src/main/netcon.ts`):**
   - Подключение к работающему HL2 по TCP `127.0.0.1:21215` (флаг `-netconport` подставляется автоматически).
   - Двусторонняя синхронизация камеры (*Камера ← HL2* / *Телепорт HL2 → Сюда*), **hot-reload карты при `F5`** без перезапуска окна игры, панель 1-клик отладки (`noclip`, `god`, `mat_wireframe`, `r_drawportals`, `mat_fullbright`, `ai_nodes`), произвольный `ent_fire`.
   - Честный **HDR + LDR `buildcubemaps`** через ожидание эхо-маркеров движка вместо слепых таймеров.
3. **Встроенный локальный MCP-сервер (`127.0.0.1`, `src/main/mcp.ts`):**
   - Выключен по умолчанию; при запуске (через `Ctrl+K` → *Включить локальный MCP сервер*) поднимает HTTP JSON-RPC 2.0 endpoint `http://127.0.0.1:3456/mcp` для прямого подключения AI-агентов (10 инструментов: `get_map_summary`, `get_srctext`, `apply_srctext`, `check_map`, `optimize_map`, `compile_map`, `capture_viewport`, `get_entities`, `update_entity`, `add_sticky_note`). Сам редактор остаётся 100% оффлайн и без встроенных нейросетей.
4. **Инди-студия ассетов и скриптов (кнопка `Studio`, `src/shared/vtf.ts`, `src/shared/modelConvert.ts`, `src/shared/modstudio.ts`):**
   - **PNG/JPG → VTF v7.2** с чистым TS-сжатием **DXT1 / DXT5**, полной пирамидой мипмапов, билинейным ресемплингом, автогенерацией **Normal Map** (Sobel), режимами **Decal** и **`WorldVertexTransition`**.
   - **OBJ / GLB → Source `.mdl`** через чистый TS-парсер + генерацию `.smd`/`.qc` + автоматический запуск `studiomdl.exe`.
   - **Аудио:** импорт WAV/MP3/OGG с автоматической инъекцией **Source-совместимых меток зацикливания (`cue ` + `LIST/adtl/ltxt`)**.
   - **Цветокоррекция (3D LUT `.raw`):** 6 пресетов (`neutral`, `horror`, `noir`, `wasteland`, `combine`, `cyber`), живое превью во вьюпорте и `F6`, экспорт валидного `32×32×32` RGB8 `.raw` файла (`98304` байт).
   - **Скрипты мода и кампания:** редакторы `soundscapes_*.txt` + manifest, `weapon_*.txt`, `cfg/skill.cfg` (`classic`/`hardcore`/`horror`), `closecaption_*.txt` (+ `captioncompiler.exe`), **граф кампании** и **Batch Compile** всех карт проекта.
5. **Инспектор `.bsp`, `.prt` порталы и EntSpy (`src/shared/bsp.ts`, кнопка `BSP/PRT`):**
   - Просмотр синих visleaf-порталов **`.prt`** прямо в 3D вьюпорте.
   - Инспектор `.bsp` (версия, ревизия, счётчики `brushes`/`sides`/`faces`/`leafs`/`planes`, размер `entdata` и список файлов во встроенном ZIP **Lump 40 PAK**).
   - Встроенный **EntSpy**: редактирование Lump 0 (`entities`) и сохранение пропатченного `_patched.bsp` без перекомпиляции.
6. **Прокачанное ядро, Hammer++ инструменты и совместимость (`src/shared/vmf*.ts`, `src/shared/check.ts`, `src/shared/mdl.ts`, `src/shared/generators.ts`):**
   - **Per-face UV & Lightmap (`faceUvs`)**, выравнивание `World` / `Face`, *Fit 1×1* и **Lightmap Density View** (кнопка `Luxels`).
   - **Lossless VMF `visgroups` round-trip** (`visgroup` + `editor { visgroupid }`).
   - **Исправлена проверка утечек (`checkScene`):** `disp`-браши больше не считаются герметичными, добавлена точная вокселизация повёрнутых/выпуклых брашей, проверки `microbrush` и `env_cubemap`, **профили игр** (HL2 SP vs CS:S / HL2:DM / TF2 / L4D2 / GMod для `func_ladder` vs `func_useableladder`) и живой **бюджет карты (`estimateMapBudget`)**.
   - **Displacements `power 4`** (17×17), `faceIdx` (скалы/стены/потолки), 3D `offsets`, `subdivideDisplacement`.
   - **`.mdl` `skin` и `bodygroup`** во вьюпорте и `F6` Playtest; парсинг `$basetexture2`, `$bumpmap`, `$translucent`, `$selfillum`, `WorldVertexTransition` в `AssetStore`.
   - **Face Extrude** (`Shift` + перетаскивание грани в режиме `R`), **Physics Drop (`Alt+D`)**, **Radial Array**, **Curved Arch**, **Spiral Stairs**, **Spline Road**, **Heightmap PNG → сетка Displacement**, **Prop Scatter**, **Entity Report / Bulk Editor** (`Таблица`), **гизмо радиусов света/звука**, линии `path_track` и провисание кабелей `move_rope`/`keyframe_rope`.
   - **Детерминированный генератор карт** (кнопка `Generate`: `bunker`, `facility`, `catacombs`, `courtyard` по seed — полностью герметичные уровни с дверями, светом, пропами и `info_node`).
   - **Новые энтити (8 шт.):** `path_track`, `func_tracktrain`, `move_rope`, `keyframe_rope`, `env_soundscape`, `color_correction`, `func_instance`, `game_ui`.
   - **Ветвящиеся диалоги в ванильном HL2 (без C++):** `buildDialogEntities` теперь автоматически генерирует `game_text` + `game_ui` + `logic_relay` с выбором ответов клавишами `W/D/S/A`.
   - **SrcText v2:** поддержка `layer=`, `uvScale=`, `uvRot=`, `uvShift=`, `lm=`, `face=`, `power=4`, `heights=`, `alphas=`, а также новых команд `note`, `pipe` и `repeat`.
7. **Прокачанный `F6` Playtest (`src/renderer/playtest.ts`):**
   - Оружие: `1` Монтировка, `2` Пистолет/SMG, **`3` Gravity Gun** (ПКМ — захват `prop_physics`/`func_physbox`, ЛКМ — запуск с физикой!).
   - Вода и плавание (`func_water_analog` + подводный тинт), навигация NPC **A*** поверх `info_node`, быстрое сохранение/загрузка (**`F9` / `F10`**), живое превью цветокоррекции.

## Что нового в v0.9.0 (Обновление GUI)

1. **Студия GUI для Source (`src/shared/gui.ts`, `src/renderer/guistudio.ts`, кнопка `GUI` и `Ctrl+K`).**
   - **Главное меню (`resource/GameMenu.res`):** конструктор кнопок с порядком, флагами (`OnlyInGame` / `notInGame`), шаблонами команд HL2 и UTF-16LE токенами локализации поверх живого превью фона и логотипа.
   - **Темы и палитра (`SourceScheme.res` / `ClientScheme.res`):** 6 пресетов (`HL2`, `Combine`, `Black Mesa`, `Horror`, `Cyber`, `Retro`), ручные цвета, шрифт, размер HUD и стиль/цвет прицела. Цвета патчатся прямо в оригинальных `.res` базовой игры через `readDonorResource()` (шрифты и рамки HL2 остаются целыми; при отсутствии донора пишется безопасный сниппет `resource/srcoop_scheme_colors.res`).
   - **Раскладка HUD (`scripts/HudLayout.res`):** drag-and-drop на виртуальной сетке `640×480` с настоящими якорями Source (`r`/`c`) и аккуратным патчем оригинального `hudlayout.res` без потери системных панелей HL2.
   - **Лого, фон и экран загрузки:** загрузка PNG/JPG → автоматическое кодирование в валидные VTF v7.2 + `.vmt` (`srcoop_logo`, `background01` + `_widescreen`, `srcoop_loading`) и опциональный `resource/ui/LoadingDialog.res`.
   - **Диалоги и ветвления:** карточки с именем, портретом, эффектом печатной машинки и до 4 вариантов ответа (в `F6` Playtest — полноценное диалоговое окно с выбором кликом или клавишами `1–4` и отправкой `Trigger` на `targetname`; для ванильного HL2 без C++ — экспорт в `scripts/titles.txt`, UTF-16LE токены и вставка `game_text` в 1 клик).
2. **Живой кастомный HUD и прокачанный рендер `F6` Playtest (`src/renderer/playtest.ts`).**
   - Настроенные в GUI панели (`HP`, `SUIT`, скорость, `AUX`), тема и форма/цвет прицела сразу применяются в `F6`.
   - Исправлены мировые Source-UV в `buildSolidGeo` (учитывают `pos`, `size`, `uvScale`, `uvShift`, `uvRot`).
   - Настоящий 6-сторонний skybox (`assets:skybox` → `CubeTexture` + IBL `PMREMGenerator`), отдельный проход 3D Skybox (`sky_camera`), `ACESFilmicToneMapping`, `PCFSoftShadowMap`, `MeshStandardMaterial`, физическое затухание света под Three.js r169 (`light`, `light_spot`, `light_environment`, `flashlight`), VTF-текстуры на `.mdl` (`flipY = false`), кнопка **`Real HL2 (F5)`** (и автоматическое закрытие оверлея `F6` при нажатии `F5`).
3. **Предрелизная закалка и упаковка (`src/main/main.ts`, `index.html`, `.github/workflows/build.yml`).**
   - `app.requestSingleInstanceLock()`, `sandbox: true`, запрет `will-navigate` / `setWindowOpenHandler`, строгий CSP (без `innerHTML`/`eval`), диалог несохранённых правок при закрытии (`beforeunload` + `will-prevent-unload`).
   - `copyModForRelease` исключает донорские `bin/` DLL, `save/`, `screenshots/`, `cache/`, `downloads/`, `config.cfg`, `sound.cache`, `*.dem`, `*.cache` и `srcoop.gui.json`; запоминается `last-workshop.txt`; `escKv` экранирует `\`; пустые главы чистят старые `chapterbackgrounds.txt`/`titles.txt`.
   - Регистронезависимый поиск файлов для `bspzip` на Linux + очистка временных файлов в `finally`, гард параллельного `compile()`, поиск Steam во Flatpak/Snap, защита Co-op `hostStart` (`MAX_CLIENTS = 16`, валидация порта, обработка ошибок после `listening`).
   - Починена ссылка `[manual.md](manual.md)`, переименован `.gitattributes`, в CI добавлены `SHA256SUMS.txt` и `generate_release_notes: true`.

## Что нового в v0.8.0

1. **Настоящие `.mdl` модели во вьюпорте и `F6` Playtest (`src/shared/mdl.ts`, `src/renderer/viewport/textures.ts`).** Чистый TS-парсер триплета `.mdl` + `.vvd` (включая fixup-таблицы) + `.dx90.vtx` (v7) с подгрузкой VTF-материалов из VPK/мода.
2. **Точное превью UV (`uvScale`/`uvShift`/`uvRot`) и `infodecal`/`info_overlay`.** Шейдер вьюпорта использует реальные Source-выровненные UV при нестандартных параметрах текстуры; добавлены декали и оверлеи с текстурированным превью и автоматическим учётом в `bspzip`.
3. **Displacement Alpha Blend (`disp.alphas`).** Хранение, валидация, полный VMF round-trip (`dispinfo/alphas`), отображение через вершинные цвета во вьюпорте и `F6`, а также кисть покраски в инструменте Terrain (`G` + `Alt` или команда *Terrain Blend Alpha Paint Mode* в `Ctrl+K`).
4. **Авто-`buildcubemaps` и расширенный `bspzip`.** В `.bsp` теперь дополнительно упаковываются кастомные скайбоксы (`materials/skybox/<skyname>*`), `detail.vbsp`, `scripts/soundscapes_*.txt`, декали и оверлеи. Кнопка **`Кубмапы`** в `Mod / Game → Maps` (и в `Ctrl+K`) автоматически пропекает отражения в `.bsp`.
5. **Мастер 3D Skybox (`sky_camera`), `Lit` превью, `Hint/Skip` и связи `info_node`.**
   - Кнопка **`3D Skybox`** создаёт герметичную миниатюрную коробку 1/16 масштаба с `sky_camera`.
   - Кнопка **`Свет` (`Lit`)** на панели включает превью реального света от `light`/`light_spot`/`light_environment`.
   - **`Hint/Skip`** вставляет готовый срез видимости `TOOLSHINT`/`TOOLSSKIP`.
   - При включённом `I/O` (`L`) дополнительно рисуются связи навигационной сетки `info_node`.
6. **Умный разбор лога компиляции (`src/shared/compilelog.ts`).** После `F5` выводится сводка времени `vbsp`/`vvis`/`vrad`, `numportals`, `brushes`, `displacements`, а ошибки/предупреждения с координатами кликабельны и переносят камеру к проблемному месту.
7. **Co-op v2 (`src/renderer/collab.ts`, `src/renderer/viewport.ts`).** 3D-лучи взгляда напарников, уведомления о входе/выходе и предупреждения, если двое одновременно редактируют один и тот же объект.

## Что нового в v0.7.0

1. **Настоящие VTF-текстуры во вьюпорте и `F6` Playtest.** Кнопка `VTF` на панели (включено по умолчанию): ленивая подгрузка текстур из VPK/папки активного мода в triplanar-шейдер вьюпорта и материалы `Playtest` с мгновенным переключением на процедурную сетку.
2. **Автоупаковка кастомных ассетов в `.bsp` (`bspzip.exe`).** После `vrad` компилятор ищет используемые картой локальные `.vmt`/`.vtf` (включая `$basetexture`, `$bumpmap`, `$detail`, `$include`), `.mdl` (с `.vvd`/`.vtx`/`.phy`/`.ani`) и звуки мода и вшивает их в `.bsp` через `bspzip -addlist`.
3. **Превью Workshop (`preview.png`) и обложки глав (`materials/vgui/chapters/chapterN.vtf`).** В `Mod / Game → Maps` появились кнопки **`Превью PNG`** (512×512) и **`Обложка`** напротив глав (`encodeVtfRgba()` кодирует валидный VTF v7.2 + `.vmt`).
4. **Vertex Edit (`Shift+V`) и 3D-хендлы `func_useableladder`.**
   - Инструмент **`Вершины`** позволяет таскать отдельные вершины браша в 3D (выпекая валидный `polys` через `solidToNormalizedPolys`).
   - У выделенного `func_useableladder` на концах `point0` (низ) и `point1` (верх) появляются перетаскиваемые 3D-маркеры.
5. **Прокачанный `F6` Playtest (`src/renderer/playtest.ts` + `src/shared/collision.ts`).**
   - Точная 3D SAT-коллизия (`aabbIntersectsConvex` + `convexSurfaceY`) для повёрнутых брашей, `polys`, цилиндров, призм, конусов, крыш и `wedge_top`.
   - Настоящее вращение `func_door_rotating` вокруг центра.
   - Звук `ambient_generic` через Web Audio (`PlaySound`/`StopSound`/`ToggleSound`/`Volume`, флаги `Play Everywhere`, `Start Silent`, `Is NOT Looped`, затухание по радиусу).
   - Реальные габариты `prop_*` из заголовка `.mdl`.
6. **Оптимизация, ИИ-навигация и межкартные проверки (`src/shared/optimize.ts`).**
   - **`Авто-Nodraw`**: красит полностью перекрытые грани мировых брашей в `TOOLS/TOOLSNODRAW` одним `Ctrl+Z`.
   - **`Сетка info_node`**: автоматически расставляет навигационные узлы NPC по полу внутри помещений.
   - Проверка `func_areaportal` в `Check Map` и кнопка **`Проверить переходы`** (`trigger_changelevel` ↔ `info_landmark` между всеми `maps_src/*.srcoop.json` с авто-добавлением недостающего `info_landmark`).

## Что нового в v0.6.4

1. **Рабочие лестницы для Half-Life 2 SP (`func_useableladder` + `info_ladder_dismount`).**
   - Префаб `ladder` пересобран: две разнесённые металлические стойки (зазор 36u под габарит игрока 32u) + 15 перекладин в единой группе `func_detail`, нативная точечная энтити `func_useableladder` (`point0`/`point1`) и две точки схода `info_ladder_dismount`.
   - В редакторе ([viewport.ts](src/renderer/viewport.ts)) ось `point0`–`point1` рисуется жёлтой линией с перемычками и автоматически сдвигается/поворачивается/зеркалится вместе с энтити (в том числе при `prefab ladder ... rot=90`).
   - В `F6` Playtest ([playtest.ts](src/renderer/playtest.ts)) поддержан подъём по `func_useableladder` с любой стороны, прыжок с лестницы на `Space` и плавный выход на верхнюю площадку.
   - `Check Map` предупреждает о неработающем в HL2 SP браше `func_ladder` и проверяет `point0`/`point1` у `func_useableladder`.
2. **Несколько глав в моде и подготовка пакета для Workshop (`src/main/main.ts`, `Mod / Game → Maps`).**
   - Кнопка назначения главы (`Ch 1..15`) для каждой карты: автоматически генерируются `cfg/chapterN.cfg`, `scripts/chapterbackgrounds.txt`, `scripts/titles.txt` и `resource/<slug>_english.txt` / `<slug>_russian.txt` в UTF-16LE с BOM (кириллица в меню Source).
   - Кнопка **«Пакет Workshop...»** собирает чистую копию мода вне `steamapps/sourcemods` (без `maps_src/`, `.vmf` и логов), создаёт черновик `workshopitem.vdf` (`visibility "2"`) и инструкцию `README_WORKSHOP.txt` для публикации через HL2 Workshop Manager или `steamcmd` (без хранения пароля Steam в редакторе).
3. **Уточнённый `AI_INSTRUCTIONS.md`.** Исправлены габариты префабов (`teleporter`, `hazard_pit`, `ambush_spawner`, `intro_director`, `corridor_seg`, `ladder`), добавлены `func_useableladder` и `info_ladder_dismount`, уточнены порядок углов `rot="rx ry rz"` (Three.js YXZ), знак `pitch` у света vs `angles`/`movedir`/`pushdir`, формула внутренних стен `room`, правила `func_areaportal`/`sky_camera`/`changelevel`/`info_node`, ограничения `F6` Playtest и чеклист самопроверки. В `scripts/test-tools.ts` добавлены автотесты на лестницу и проверки `checkScene`.

## Что нового в v0.6.0

1. **Окно `SrcText` (`Ctrl+J`, кнопка «SrcText»).** Валидатор и предпросмотр текста карты (включая ```` ```srcoop ```` из чата) **до** вставки: счётчик брашей, энтити и `meta`, построчные ошибки и предупреждения, центрирование на камере и вставка одним `Ctrl+Z`. Плюс кнопки **«Коп. выделение»** и **«Коп. карту»** (подключён `serializeTextMap()`), те же команды есть в палитре `Ctrl+K`. Код: `src/renderer/textmodal.ts`.
2. **Расширенный формат `SrcText` (`src/shared/textmap.ts`).** Новые команды `meta skyname=... title="..."`, `arch` (готовые арки на базе `archParts`) и `terrain` (рельеф `dispinfo` через `makeDisplacement`); у `room` — раздельные материалы `floor=/wall=/ceil=` и фикс зажима проёмов у углов; у `brush`/`bent` — `yaw=` и `rot="rx ry rz"` (теперь сохраняются при round-trip); у `prefab` — поворот `rot=0|90|180|270` (включая формы и `angles`/`movedir`/`pushdir`). `pasteText` применяет `meta` в той же транзакции Yjs.
3. **Прокачанный `F6` Playtest (`src/renderer/playtest.ts`).**
   - Исправлен знак `pitch` у `light_spot` и `light_environment` (отрицательный `pitch` теперь светит вниз, как в Source Engine).
   - Добавлены эффекты: `env_shake` (тряска камеры с учётом радиуса), `env_spark` (искры + `StartSpark`/`StopSpark`/`ToggleSpark`/`SparkOnce`), `env_explosion` (вспышка, взрывная волна, урон игроку и NPC, тряска), `point_spotlight` (объёмный конус света + `LightOn`/`LightOff`).
   - Расширена логика: `logic_case` (`InValue`, `PickRandom`, `PickRandomShuffle`), `logic_branch` (`SetValue`, `SetValueTest`, `Toggle`, `ToggleTest`, `Test`), `math_counter` (`SetValue`, `Multiply`, `Divide`), `func_button` (`Press`, `Lock`, `Unlock`).
4. **Умнее `Check Map` (`src/shared/check.ts`) и обновлённый `AI_INSTRUCTIONS.md`.** Проверка дубликатов `targetname` (с учётом групп брашей), недоступных `func_door` без кнопок/триггеров и флагов `Use`/`Touch`, неверного `NPCType` у `npc_maker` и игнорируемых I/O/`targetname` на `func_detail`. В `types.ts` исправлена опечатка `cititzentype` → `citizentype`. `AI_INSTRUCTIONS.md` дополнен всеми 23 формами (`wedge_top0..3`, `prism0..3`), новыми командами, `mat=` у `bent`, габаритами и ориентацией префабов, шпаргалкой HL2-ассетов и гайдом по левел-дизайну и освещению. В `scripts/test-tools.ts` добавлены проверки на все новые возможности.

## Что нового в v0.5.0

1. **Граф логики (`F7`, кнопка «Граф»).** Все связи I/O (`Output,target,Input,param,delay,refires`) показаны схемой: узел = энтити, стрелка = связь, на стрелке задержка и «1×». Узлы двигаются мышью, связь создаётся перетаскиванием **●** на другой узел, правится в панели справа, `Del` удаляет. Подсвечиваются несуществующие цели, подстановки `door_*`, спец-цели `!activator`/`!player`, мгновенные петли без задержки. Кнопка *Проследить* строит приблизительную цепочку срабатываний по времени; переименование узла обновляет все ссылки. Правка строк сохраняет комментарии и «битые» строки. Логика в `src/shared/logicgraph.ts`, интерфейс в `src/renderer/graphview.ts`.
2. **Текстовый формат карты (`SrcText`).** `Ctrl+V` кроме собственного буфера редактора понимает простой текст в координатах Source (боксы по двум углам): `brush`, `room` (с проёмами `hole=`), `wall`, `stairs`, `ramp`, `ent`, `bent`, `out`, `prefab`. Результат и замечания по строкам выводятся в нижнюю консоль, вставка отменяется одним `Ctrl+Z`; блок ```` ```srcoop ````, скопированный из чата, тоже распознаётся. В самом редакторе нет ни нейросетей, ни обращений в сеть. Единственный файл про нейросети в репозитории: **`AI_INSTRUCTIONS.md`**. Его можно прикрепить к любому чату как инструкцию (описание формата, правила масштаба и герметичности, каталог классов, два примера), следующим сообщением описать задачу и вставить ответ в редактор. Тест `npm test` следит, чтобы файл не расходился с кодом (каждый класс, префаб, материал и команда описаны, примеры разбираются без ошибок). Код: `src/shared/textmap.ts`.
3. **Библиотека ассетов (`F8`, кнопка «Библиотека»).** Индекс материалов, моделей и звуков активного мода и VPK базовой игры (читатель VPK v1/v2 `src/main/vpk.ts`, пути берутся из `SearchPaths` вашего `gameinfo.txt`). Материалы с превью (декодер VTF: DXT1/3/5, RGBA/BGRA, RGB/BGR888 и др.), модели с габаритами из заголовка `.mdl`, звуки с прослушиванием. Фильтры «В этой карте» и «Отсутствуют (используются, не найдены)», применение материала к выделению, размещение `prop_static/physics/dynamic` с размером по габаритам модели. Код: `src/main/assets.ts`, `src/shared/vtf.ts`, `src/shared/kv.ts`, `src/renderer/library.ts`.
4. Тесты: `npm test` теперь дополнительно запускает `scripts/test-tools.ts` (текстовый формат, граф, KeyValues, VTF, VPK, индекс ассетов; ему не нужны Electron/Three/Yjs).

## Что нового в v0.4.0

1. **Исправлен запуск собственных модов Source (`Could not load library`):**
   - `makeGameInfo()` адаптирует реальный `gameinfo.txt` установленной игры-донора (сохраняя её `SteamAppId`, `episodic` / `hl2_complete` VPK-пути и корректно переписывая относительные пути на `|all_source_engine_paths|`).
   - При создании мода и перед каждым запуском/компиляцией автоматически копируются `client.dll` и `server.dll` как для 32-битного `bin/`, так и для 64-битного `bin/x64/` (Half-Life 2 20th Anniversary / Source SDK 2013 x64), выставляются `SteamAppId` и `PATH`.
2. **Исправлена иконка `.exe` в Windows / GitHub Actions:**
   - Сформирован строго соответствующий Win32 DIB-спецификации `assets/icon.ico` (`16, 24, 32, 48, 64, 128` 32-bit BGRA с учётом `AND`-маски в `biSizeImage` + `256×256` PNG), перенесён из `build/` в `assets/icon.ico`, версия поднята до `0.4.0` для сброса кэша иконок Проводника Windows.
3. **Инструменты уровня Hammer и выше:**
   - **Срез плоскостью (`Clip Tool`, клавиша `X`):** интерактивный разрез любых выпуклых брашей под любым углом в 2D и 3D видах (режимы `Split AB` / `Keep A` / `Keep B`).
   - **Свободное 3D-вращение (`E`) и импорт `.vmf` без потерь:** гизмо вращения по 3 осям; наклонные и срезанные браши из классического Hammer импортируются как точные выпуклые многогранники (`polys`), а не приближённые коробки.
   - **Покраска отдельных граней (`Shift+A` / `U`):** назначение текстур на конкретные стороны браша, сдвиг `Shift U/V`, кнопка *Nodraw Other* в 1 клик.
   - **Ландшафт Source (`Displacement Terrain`, клавиша `G`):** кисть скульптинга рельефа в 3D (подъём, опускание `Shift`, сглаживание `Ctrl`, автоматическая сшивка краёв соседних блоков), пресеты `Hills / Crater / Ridge`, экспорт/импорт `dispinfo` и физика ходьбы по рельефу в `F6` Playtest.
   - **Поддержка `.FGD`, Кордон (`Cordon`) и пользовательские префабы:** автозагрузка `.fgd` активной игры + ручной импорт `.fgd`, компиляция выделенного участка карты в режиме `Cordon` с авто-герметизацией, сохранение любых выделенных объектов в меню `+ Префаб`.

Подробное руководство по клавишам и инструментам — в [manual.md](manual.md) и внутри редактора по клавише `F1`.
