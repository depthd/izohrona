/* Локальная библиотека окружения. Один слот соответствует одному исходному
   игровому пути на карте. Примерки живут только в открытой прогулке. */
const ПАЛИТРА_CS2 = (() => {
  const режим = document.documentElement.dataset.cs2Library;
  const исходники = режим === 'server';
  let библиотека;

  function загрузить() {
    if (!режим) return Promise.resolve(null);
    if (!библиотека) {
      const данные = исходники
        ? fetch('/cs2/materials').then(r => {
            if (!r.ok) throw new Error('Палитра недоступна');
            return r.json();
          }).then(rows => ({rows}))
        : new Promise((ok, fail) => {
            const script = document.createElement('script');
            script.src = 'cs2-palette.js';
            script.onload = () => ok(window.cs2LocalPalette);
            script.onerror = () => fail(new Error('Рядом со сборкой нужен файл cs2-palette.js'));
            document.head.append(script);
          });
      библиотека = данные.then(data => {
        const byPath = new Map();
        const rank = r => /\/game\/csgo\/pak01_dir\.vpk$/i.test(r.archive) ? 0
          : r.origin === 'Штатные файлы' ? 1 : r.origin === 'Официальные аддоны' ? 2 : 3;
        for (const row of data.rows) {
          const path = row.path.toLowerCase(), prev = byPath.get(path);
          if (!prev || rank(row) < rank(prev)) byPath.set(path, row);
        }
        return {...data, byPath, preview: key => исходники ? '/cs2/preview/' + key : data.images[key]};
      }).catch(e => { библиотека = null; throw e; });
    }
    return библиотека;
  }

  function дляКарты(база, сетка, обновить) {
    const слоты = new Map();
    const loader = new THREE.TextureLoader();
    let живо = true;
    function назначить(slot, row, original = false) {
      const token = ++slot.token;
      slot.row = row;
      const показать = texture => {
        if (!живо || slot.token !== token) { if (texture) texture.dispose(); return false; }
        if (slot.mat.map !== сетка.map) slot.mat.map.dispose();
        if (texture) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        slot.mat.map = texture || сетка.map;
        slot.mat.vertexColors = !texture;
        slot.mat.needsUpdate = true;
        обновить();
        return true;
      };
      if (!row || !row.image) { показать(null); return Promise.resolve('Нет изображения'); }
      const читать = url => new Promise((ok, fail) => loader.load(url, ok, undefined, fail));
      return читать(база.preview(row.image)).then(async texture => {
        if (!показать(texture) || !original || !исходники) return 'Превью';
        try {
          const полная = await читать('/cs2/original/' + row.image);
          показать(полная);
          return полная.image.width + ' × ' + полная.image.height;
        } catch { return 'Исходная текстура недоступна, показано превью'; }
      }).catch(() => { показать(null); return 'Не удалось прочитать изображение'; });
    }
    function слот(path) {
      if (!слоты.has(path)) {
        const row = база.byPath.get('materials/' + path.toLowerCase() + '.vmat_c');
        const slot = {path, base: row, row, mat: сетка.clone(), token: 0};
        slot.mat.name = path;
        слоты.set(path, slot);
        назначить(slot, row);
      }
      return слоты.get(path);
    }
    function закрыть() {
      живо = false;
      for (const {mat} of слоты.values()) {
        if (mat.map !== сетка.map) mat.map.dispose();
        mat.dispose();
      }
    }
    return {слоты, слот, назначить, закрыть};
  }

  function панель(dialog, база, карта) {
    const el = tag => document.createElement(tag);
    const q = s => dialog.querySelector(s);
    const target = q('.pg-target'), search = q('input[type=search]'), group = q('.pg-tag');
    const origin = q('.pg-origin'), results = q('.pg-results'), status = q('.pg-palette-status');
    const feedback = q('.pg-applied');
    const options = (select, values) => values.forEach(v => select.add(new Option(v, v)));
    options(target, [...карта.слоты.keys()].sort());
    options(group, [...new Set(база.rows.flatMap(r => r.tags))].sort());
    options(origin, [...new Set(база.rows.map(r => r.origin))].sort());
    let page = 0, selected = 0;
    const perPage = 30;
    function draw() {
      const term = search.value.toLowerCase().trim();
      const rows = база.rows.filter(r => (!group.value || r.tags.includes(group.value)) &&
        (!origin.value || origin.value === r.origin) &&
        (!term || [r.path, r.archive, ...r.tags, ...r.maps].some(s => s.toLowerCase().includes(term))));
      results.replaceChildren();
      status.textContent = rows.length ? (page * perPage + 1) + '–' +
        Math.min(rows.length, (page + 1) * perPage) + ' из ' + rows.length : 'Совпадений нет';
      q('.pg-prev').disabled = page === 0;
      q('.pg-next').disabled = (page + 1) * perPage >= rows.length;
      results.scrollTop = 0;
      for (const row of rows.slice(page * perPage, (page + 1) * perPage)) {
        const card = el('article');
        const name = el('strong');
        name.textContent = row.path.split('/').pop().replace(/\.vmat_c$/i, '');
        name.title = row.path;
        if (row.image) {
          const img = el('img');
          img.alt = ''; img.loading = 'lazy'; img.src = база.preview(row.image); card.append(img);
        } else {
          const empty = el('span'); empty.className = 'pg-no-image';
          empty.textContent = row.status === 'texture-missing' ? 'Текстура не найдена' : 'Нет превью';
          card.append(empty);
        }
        const path = el('small'); path.textContent = row.path;
        const source = el('small'); source.textContent = row.archive;
        const btn = el('button'); btn.type = 'button'; btn.textContent = 'Примерить';
        btn.disabled = !row.image || !target.value;
        btn.onclick = () => apply(row);
        card.append(name, path, source, btn); results.append(card);
      }
    }
    function current() {
      const slot = карта.слоты.get(target.value);
      feedback.textContent = slot?.row?.path || target.value;
    }
    async function apply(row) {
      const slot = карта.слоты.get(target.value);
      if (!slot) return;
      const request = ++selected;
      feedback.textContent = 'Загрузка…';
      const message = await карта.назначить(slot, row, исходники && q('.pg-original').checked);
      if (request === selected) feedback.textContent = (row?.path || slot.path) + ' · ' + message;
    }
    q('.pg-quality').hidden = !исходники;
    target.onchange = () => { selected++; current(); };
    q('.pg-reset').onclick = () => apply(карта.слоты.get(target.value)?.base);
    for (const control of [search, group, origin]) control.oninput = () => { page = 0; draw(); };
    q('.pg-prev').onclick = () => { page--; draw(); };
    q('.pg-next').onclick = () => { page++; draw(); };
    q('.pg-back').onclick = () => dialog.close();
    current(); draw();
  }
  return {режим, загрузить, дляКарты, панель};
})();
