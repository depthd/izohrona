# Опись локальной CS2

Проверка от 2 декабря 2026 года. Исходная ветка `claude/busy-mccarthy-r6gy7g`, коммит `73bb0284559a52d1011a89ea77cbc6147c8338bd`. Steam app 730, сборка `27045800`.

## Результат

- Прочитано **286** индексов VPK, включая **69** вложенных. В описи **252 730** записей.
- Каталог содержит **32 434** записи `.vmat_c` по **30 546** уникальным игровым путям. Из них **32 121** с превью. Всего получено **24 668** разных файлов WebP.
- В описи **281** запись. У **35** прочитаны геометрия, радар с настройками и навигация. Геометрия отдельными файлами отсутствует у 66, изображение радара у 246, настройки радара у 244, навигация у 178.
- Среди материалов без превью 281 без внешней ссылки на текстуру, 32 без найденного ресурса по ссылке.
- В журнале чтения и декодирования **32** записи.

![Читаемые компоненты карт](map-components.png)

На этой машине каталог и опись находятся в папке `outputs/cs2-audit` рабочей папки запуска. `index.html` открывается с диска и ищет по игровому пути, архиву, сегменту и выбранной текстуре. `maps.html` показывает исходные пути каждого компонента. `materials.json`, `maps.json`, `archives.json` и `issues.tsv` содержат полные данные для повторной сверки. VPK, веб-превью и выгруженная карта хранятся локально.

## Что проверено

- По обеим копиям `libraryfolders.vdf` Steam зарегистрировал одну библиотеку. Дополнительный поиск на доступных участках диска нашёл тот же манифест приложения 730. Обход включил `game`, `content`, локальные аддоны и `steamapps/workshop/content/730`.
- У каждой записи материала сохранены игровой путь, источник, физический сегмент, размер и CRC32 при наличии. Повторяющиеся игровые пути сохранены со своими источниками. Список из `csgo/pak01_dir.vpk` совпал с выводом Source 2 Viewer по всем 23 404 путям. Вложенные VPK проверены через диапазоны родительских файлов.
- Для 32 записей со ссылками на отсутствующие текстуры отдельно проверены точные пути во всех прочитанных индексах. Эти ссылки сохранены в журнале.
- Пробная партия дала 23 превью из 24 материалов. У одного материала не было внешней ссылки на текстуру. В Chrome проверены поиск, фильтр, загрузка изображения и таблица карт. В полном каталоге сверены все строки и декодированы для проверки все файлы WebP.
- У карт проверены чтение файлов геометрии, изображения и настроек радара, навигации. Для записей VPK сверены CRC32. Запись соответствует пути карты в одной области загрузки. У файлов Hammer исходная геометрия может быть внутри `.vmap`. Для карт из официальных аддонов проверены радары в соответствующем `csgo_community_addons`.
- При нажатии «Скачать .vmap» в `builds/izohrona_v142.html` получен файл `de_izohrona_2511287493.vmap`. На строке 4 601 399 найден `materials/dev/default_sky.vmat`. Скомпилированный `materials/dev/default_sky.vmat_c` прочитан из `game/core/pak01_dir.vpk`, сегмент `pak01_005.vpk`, CRC32 `63da5be6`. Штатный `tools/vmapcheck.py` завершился с кодом 0.

## Команды

На Windows из корня репозитория. Нужны Python 3.10+, Pillow с WebP, Node.js, Playwright и распакованный Source 2 Viewer CLI 21.2. SHA-256 архива `cli-windows-x64.zip` указан на [странице релиза](https://github.com/ValveResourceFormat/ValveResourceFormat/releases/expanded_assets/21.2).

```powershell
python -m pip install Pillow==10.1.0
npm ci
$vrf = 'C:\tools\Source2Viewer-CLI.exe'
python tools/cs2_audit.py --out out/cs2-pilot --limit 24 --cli $vrf
node tools/check-cs2.cjs catalog out/cs2-pilot/index.html 24
python tools/cs2_audit.py --out out/cs2-audit --cli $vrf --threads 8
node tools/check-cs2.cjs catalog out/cs2-audit/index.html 32434
node tools/check-cs2.cjs export builds/izohrona_v142.html out/cs2-audit/izohrona-export.vmap
python tools/vmapcheck.py out/cs2-audit/izohrona-export.vmap
$game = 'C:\Program Files (x86)\Steam\steamapps\common\Counter-Strike Global Offensive\game'
& $vrf -i (Join-Path $game 'csgo\pak01_dir.vpk') --vpk_list -e vmat_c
& $vrf -i (Join-Path $game 'core\pak01_dir.vpk') --vpk_list -f 'materials/dev/default_sky.vmat_c'
```

Для Chrome по нестандартному пути задайте переменную `CS2_CHECK_CHROME`. Параметр `--steam` позволяет явно указать путь к Steam. Повторный запуск в ту же папку проверяет и переиспользует готовые миниатюры.

Превью показывает одну связанную текстуру до применения шейдера и освещения сцены. Приоритет получают цветовые текстуры.

## Пример описи

| Карта | Геометрия | Радар | Навигация |
|---|---|---|---|
| Dust II | `csgo/maps/de_dust2.vpk::maps/de_dust2/world.vwrld_c` | `csgo/pak01_dir.vpk::resource/overviews/de_dust2.txt` и `panorama/images/overheadmaps/de_dust2_radar_psd.vtex_c` | `csgo/maps/de_dust2.vpk::maps/de_dust2.nav` |
| Nuke | `csgo/maps/de_nuke.vpk::maps/de_nuke/world.vwrld_c` | `panorama/images/overheadmaps/de_nuke_radar_psd.vtex_c` и `de_nuke_lower_radar_psd.vtex_c` в `csgo/pak01_dir.vpk` | `csgo/maps/de_nuke.vpk::maps/de_nuke.nav` |
