'use strict';
/* Repertone — Faz 1
   Modüller: Util · Music · ChordSheet · ChordEditor · Images · Store · Library · Editor · Stage · Scroller · WakeLock · Transfer */

// Metronom/tuner ayrı dosyada; yüklenemezse sessizce atlanır
const withTools = (action) => { if (typeof Tools !== 'undefined') action(Tools); };

/* ================= Util ================= */
const Util = (() => {
  const $ = (id) => document.getElementById(id);

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  const uid = () => `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  // Türkçe karakter duyarsız karşılaştırma metni
  const MAP = { 'ı': 'i', 'ş': 's', 'ğ': 'g', 'ç': 'c', 'ö': 'o', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u' };
  const fold = (s) => String(s || '').normalize('NFC').toLocaleLowerCase('tr')
    .replace(/[ışğçöüâîû]/g, (c) => MAP[c]);

  let toastTimer;
  const toast = (message) => {
    const node = $('toast');
    // Açık modal varsa bildirim onun üstünde görünsün
    (document.querySelector('dialog[open]') || document.body).append(node);
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2200);
  };

  return { $, el, uid, clamp, fold, toast };
})();

/* ================= Music (akor / transpoze) ================= */
const Music = (() => {
  const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const CHORD = /^([A-G][#b]?)((?:maj|min|dim|aug|sus|add|alt|m|M|[0-9]|#|b|\+|-|°|ø|\(|\)|,|\/(?=[0-9]))*)(?:\/([A-G][#b]?))?$/;
  const TOKEN = /\[([^\[\]]*)\]/g;

  const isChord = (s) => CHORD.test(s.trim());

  const shiftNote = (note, steps) => {
    const acc = note[1] === '#' ? 1 : note[1] === 'b' ? -1 : 0;
    return NOTES[(BASE[note[0]] + acc + steps + 120) % 12];
  };

  // Akor değilse (örn. "Nakarat", "Hicaz") aynen döner
  const transposeChord = (chord, steps) => {
    const m = steps % 12 && chord.trim().match(CHORD);
    if (!m) return chord;
    return shiftNote(m[1], steps) + m[2] + (m[3] ? '/' + shiftNote(m[3], steps) : '');
  };

  const transposeLyrics = (lyrics, steps) =>
    lyrics.replace(TOKEN, (_, c) => `[${transposeChord(c, steps)}]`);

  const plainText = (lyrics) => lyrics.replace(TOKEN, (_, c) => (isChord(c) ? '' : c.replace('|', ' ')));

  /* Satırı kelimelere, kelimeleri {chord, text} parçalarına ayırır.
     Satır kırılması yalnızca kelime aralarında olur, akor hecesinden kopmaz. */
  const parseLine = (line) => {
    const items = [];
    let word = [];
    let chord = '';
    const flush = () => { if (word.length) items.push({ word }); word = []; };

    line.split(/(\[[^\[\]]*\])/).forEach((part) => {
      if (!part) return;
      const m = part.match(/^\[([^\[\]]*)\]$/);
      if (m && isChord(m[1])) {
        if (chord) word.push({ chord, text: '' });
        chord = m[1].trim();
        return;
      }
      (m ? m[1] : part).split(/(\s+)/).forEach((piece) => {
        if (!piece) return;
        if (/^\s+$/.test(piece)) {
          if (chord) { word.push({ chord, text: '' }); chord = ''; }
          flush();
          items.push({ space: piece });
        } else {
          word.push({ chord, text: piece });
          chord = '';
        }
      });
    });
    if (chord) word.push({ chord, text: '' });
    flush();
    return items;
  };

  // Bölüm satırı: [Nakarat] veya [Nakarat|×2]
  const parseSection = (line) => {
    const m = line.trim().match(/^\[([^\[\]]*)\]$/);
    if (!m || isChord(m[1])) return null;
    const [label, ...rest] = m[1].split('|');
    return { label: label.trim(), note: rest.join(' ').trim() };
  };

  const setSectionNote = (lyrics, index, note) => {
    const lines = lyrics.replace(/\r/g, '').split('\n');
    const section = parseSection(lines[index] || '');
    if (!section) return lyrics;
    const clean = note.replace(/[\[\]|\r\n]/g, ' ').trim();
    lines[index] = clean ? `[${section.label}|${clean}]` : `[${section.label}]`;
    return lines.join('\n');
  };

  const renderLyrics = (container, lyrics, steps) => {
    const frag = document.createDocumentFragment();
    lyrics.replace(/\r/g, '').split('\n').forEach((raw, index) => {
      const line = Util.el('div', 'line');
      const section = parseSection(raw);
      if (section) {
        line.classList.add('section');
        const btn = Util.el('button', 'section-btn');
        btn.type = 'button';
        btn.dataset.line = index;
        btn.title = 'Bölüme not ekle';
        btn.append(Util.el('span', '', section.label.toLocaleUpperCase('tr')));
        if (section.note) btn.append(Util.el('span', 'section-note', section.note));
        line.append(btn);
        frag.append(line);
        return;
      }
      const items = parseLine(raw);
      const segs = items.flatMap((i) => i.word || []);
      const hasChord = segs.some((s) => s.chord);
      if (hasChord && segs.every((s) => !s.text)) line.classList.add('chords-only');

      items.forEach((item) => {
        if (item.space) { line.append(item.space); return; }
        const word = Util.el('span', 'word');
        item.word.forEach(({ chord, text }) => {
          if (!hasChord) { word.append(text); return; }
          const seg = Util.el('span', 'seg');
          seg.append(
            Util.el('span', 'ch', chord ? transposeChord(chord, steps) : ''),
            Util.el('span', 'tx', text || ' ')
          );
          word.append(seg);
        });
        line.append(word);
      });
      frag.append(line);
    });
    container.replaceChildren(frag);
  };

  return { isChord, transposeChord, transposeLyrics, plainText, parseSection, setSectionNote, renderLyrics };
})();

/* ================= ChordSheet (akoru üst satırda olan metni çevirir) ================= */
const ChordSheet = (() => {
  const FILLER = /^(\||-|–|\/|\(?[x×]\d+\)?)$/i;
  const JUNK = /bedava-sitem|ücretsiz kayıt ol/i;

  const HEADING = /^(intro|giriş|kıta|nakarat|köprü|solo|ara|final|outro|verse|chorus|bridge)(\s*[\d:().×x-]*)$/;
  const TAB = /-{3,}|\|.*-{2,}/;

  const expandTabs = (line) => {
    let out = '';
    for (const c of line) out += c === '\t' ? ' '.repeat(8 - (out.length % 8)) : c;
    return out;
  };

  const isChordLine = (line) => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    // "E E E" gibi ünlemler akor sayılmaz
    if (/^([A-G])( \1)+$/.test(line.trim())) return false;
    return tokens.some(Music.isChord) && tokens.every((t) => Music.isChord(t) || FILLER.test(t));
  };

  const chordsOf = (line) => [...line.matchAll(/\S+/g)]
    .map((m) => ({ col: m.index, chord: Music.isChord(m[0]), text: Music.isChord(m[0]) ? `[${m[0]}]` : m[0] }));

  const isLyric = (line) => {
    const text = (line || '').trim();
    return text !== '' && !isChordLine(text) && !/\[[^\]]*\]/.test(text) && !text.endsWith(':')
      && !TAB.test(text) && !HEADING.test(text.toLocaleLowerCase('tr'));
  };

  const mergePair = (chordLine, lyric) => {
    const text = lyric.trimEnd();
    const start = text.length - text.trimStart().length;
    let out = '';
    let done = 0;
    const tail = [];
    chordsOf(chordLine).forEach(({ col, text: chord, chord: real }) => {
      if (!real) { tail.push(chord); return; } // "|", "x2" sözün içine girmez
      let at = Math.max(col, start, done);
      while (at < text.length && /\s/.test(text[at])) at++;
      if (at >= text.length) { tail.push(chord); return; }
      out += text.slice(done, at) + chord;
      done = at;
    });
    out += text.slice(done);
    return [out.trim(), ...tail].join(' ');
  };

  // count: çevrilen akor satırı sayısı (0 ise metin aynen döner)
  const convert = (input) => {
    const lines = input.replace(/\r/g, '').replace(/ /g, ' ').split('\n').map(expandTabs);
    if (!lines.some(isChordLine)) return { text: input, count: 0 };

    // Her satırın arasında boş satır olan (çift aralıklı) kopyalar
    const filled = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
    const gaps = filled.slice(1).filter((n, i) => n - filled[i] > 1).length;
    const spaced = gaps >= 3 && gaps >= (filled.length - 1) * 0.8;

    const out = [];
    let blanks = 0;
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (JUNK.test(line)) continue;
      if (!line.trim()) { blanks++; continue; }
      if (out.length && blanks >= (spaced ? 2 : 1)) out.push('');
      blanks = 0;
      if (!isChordLine(line)) { out.push(line.trimEnd()); continue; }
      count++;
      let next = i + 1;
      if (spaced && !(lines[next] || '').trim()) next++;
      if (isLyric(lines[next]) && !JUNK.test(lines[next])) {
        out.push(mergePair(line, lines[next]));
        i = next;
      } else {
        out.push(chordsOf(line).map((c) => c.text).join(' '));
      }
    }
    return { text: out.join('\n'), count };
  };

  return { convert };
})();

/* ================= ChordEditor (dokunarak akor düzenleme) ================= */
const ChordEditor = (() => {
  const { el } = Util;
  const VOWEL = /[aeıioöuüâîûAEIİOÖUÜÂÎÛ]/;
  const LETTER = /\p{L}/u;

  const split = (lyrics) => lyrics.replace(/\r/g, '').split('\n');

  // Satır -> düz metin + akor konumları
  const parse = (raw) => {
    let text = '';
    const chords = [];
    raw.split(/(\[[^\[\]]*\])/).forEach((part) => {
      const m = part.match(/^\[([^\[\]]*)\]$/);
      if (m && Music.isChord(m[1])) chords.push({ pos: text.length, chord: m[1].trim() });
      else text += part;
    });
    return { text, chords };
  };

  const serialize = ({ text, chords }) => {
    let out = '';
    let done = 0;
    [...chords].sort((a, b) => a.pos - b.pos).forEach(({ pos, chord }) => {
      out += text.slice(done, pos) + `[${chord}]`;
      done = pos;
    });
    return out + text.slice(done);
  };

  const brackets = (text) => [...text.matchAll(/\[[^\[\]]*\]/g)].map((m) => [m.index, m.index + m[0].length]);

  // Akoru bir harf kaydırır; parantezli notun üstünden atlar
  const step = (text, pos, dir) => {
    const next = Util.clamp(pos + dir, 0, text.length);
    const inside = brackets(text).find(([from, to]) => next > from && next < to);
    return inside ? inside[dir > 0 ? 1 : 0] : next;
  };

  // Türkçe hece başlangıçları
  const syllables = (text) => {
    const starts = new Set([0]);
    for (const m of text.matchAll(/\S+/g)) {
      starts.add(m.index);
      starts.add(m.index + m[0].length);
      let seen = false;
      for (let i = 0; i < m[0].length; i++) {
        if (!VOWEL.test(m[0][i])) continue;
        const prev = m[0][i - 1];
        if (seen) starts.add(m.index + (prev && LETTER.test(prev) && !VOWEL.test(prev) ? i - 1 : i));
        seen = true;
      }
    }
    return starts;
  };

  const button = (className, label, line, data) => {
    const node = el('button', className, label);
    node.type = 'button';
    Object.assign(node.dataset, { line, ...data });
    return node;
  };

  const renderLine = (raw, index) => {
    const row = el('div', 'line');
    const { text, chords } = parse(raw);
    const cuts = syllables(text);
    chords.forEach((c) => cuts.add(c.pos));
    for (let i = 1; i < text.length; i++) {
      if (/\s/.test(text[i]) !== /\s/.test(text[i - 1])) cuts.add(i);
    }
    brackets(text).forEach(([from, to]) => {
      cuts.add(from);
      cuts.add(to);
      cuts.forEach((p) => { if (p > from && p < to) cuts.delete(p); });
    });
    const points = [...cuts].filter((p) => p < text.length).sort((a, b) => a - b);
    let word = null;

    const segment = (pos, piece) => {
      const seg = el('span', 'seg');
      const top = el('span', 'ch');
      chords.forEach((c, n) => {
        if (c.pos === pos) top.append(button('ed-chord', c.chord, index, { chord: n }));
      });
      seg.append(top);
      if (piece !== null) seg.append(button('ed-text', piece, index, { pos }));
      return seg;
    };

    points.forEach((pos, n) => {
      const piece = text.slice(pos, points[n + 1] ?? text.length);
      const space = /^\s+$/.test(piece);
      if (space) {
        word = null;
        if (chords.some((c) => c.pos === pos)) row.append(segment(pos, ' '));
        row.append(' ');
        return;
      }
      if (!word) { word = el('span', 'word'); row.append(word); }
      word.append(segment(pos, piece));
    });
    if (chords.some((c) => c.pos >= text.length)) row.append(segment(text.length, null));
    row.append(button('ed-add', '+', index, { pos: text.length }));
    return row;
  };

  const render = (container, lyrics) => {
    container.replaceChildren(...split(lyrics).map((raw, index) => {
      const section = Music.parseSection(raw);
      if (section) return el('div', 'line section', [section.label, section.note].filter(Boolean).join(' · '));
      return renderLine(raw, index);
    }));
  };

  // Bir satırı değiştirip yeni sözleri döndürür
  const change = (lyrics, index, edit) => {
    const lines = split(lyrics);
    const model = parse(lines[index]);
    edit(model);
    lines[index] = serialize(model);
    return lines.join('\n');
  };

  const chordAt = (lyrics, line, n) => parse(split(lyrics)[line]).chords[n];
  const used = (lyrics) => [...new Set(split(lyrics).flatMap((l) => parse(l).chords.map((c) => c.chord)))];

  return { render, change, chordAt, used, step };
})();

/* ================= Images (IndexedDB) ================= */
const Images = (() => {
  const STORE = 'images';
  const DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
  let opening;

  const db = () => opening || (opening = new Promise((resolve, reject) => {
    const req = indexedDB.open('reperto', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = null; reject(req.error); };
  }));

  const run = async (mode, work) => {
    const tx = (await db()).transaction(STORE, mode);
    const request = work(tx.objectStore(STORE));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(request?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  };

  const get = (id) => run('readonly', (s) => s.get(id));
  const put = (entries) => run('readwrite', (s) => {
    entries.forEach(([id, url]) => { if (DATA_URL.test(url)) s.put(url, id); });
  });

  // Hiçbir şarkının kullanmadığı görselleri siler
  const prune = async (used) => {
    const keys = await run('readonly', (s) => s.getAllKeys());
    const extra = keys.filter((k) => !used.has(k));
    if (extra.length) await run('readwrite', (s) => { extra.forEach((k) => s.delete(k)); });
  };

  // Küçültüp JPEG'e çevirir
  const compress = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1200 / img.naturalWidth, 6000 / img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Görsel açılamadı')); };
    img.src = url;
  });

  const element = (id, source) => {
    const img = Util.el('img', 'song-image');
    img.alt = 'Şarkı görseli';
    Promise.resolve(source || get(id)).then((url) => {
      if (url) img.src = url; else img.alt = 'Görsel bulunamadı';
    }).catch(() => { img.alt = 'Görsel okunamadı'; });
    return img;
  };

  return { get, put, prune, compress, element };
})();

/* Repertone — görünüm: simgeler, tema ve vurgu rengi */
const UI = (() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const THEMES = {
    'akustik-kafe': 'Akustik Kafe',
    'studyo-konsolu': 'Stüdyo Konsolu',
    'gece-cazi': 'Gece Cazı',
    'vinil-plak': 'Vinil & Plak',
    'analog-teyp': 'Analog Teyp',
    'minimalist-monokrom': 'Minimalist Monokrom',
    'gunduz-provasi': 'Gündüz Provası',
    gece: 'Gece',
  };

  const icon = (name) => {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'i');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  };

  const label = (button, name, text) => button.replaceChildren(icon(name), ...(text ? [text] : []));

  const apply = () => {
    const { theme } = Store.settings;
    const root = document.documentElement;
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg-main').trim();
    document.querySelectorAll('[data-theme-choice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === theme)));
  };

  const card = ([id, name]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-card';
    button.dataset.theme = id;
    button.dataset.themeChoice = id;
    const title = document.createElement('span');
    title.className = 'theme-name';
    title.textContent = name;
    const dots = document.createElement('span');
    dots.className = 'theme-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.append(...[0, 1, 2].map(() => document.createElement('i')));
    button.append(title, dots);
    button.onclick = () => {
      Store.settings.theme = id;
      Store.save();
      apply();
    };
    return button;
  };

  const init = () => {
    document.querySelectorAll('[data-icon]').forEach((node) => node.prepend(icon(node.dataset.icon)));
    document.getElementById('themes')?.replaceChildren(...Object.entries(THEMES).map(card));
    apply();
  };

  return { icon, label, init, apply, THEMES: Object.keys(THEMES) };
})();

/* ================= Store (localStorage) ================= */
const Store = (() => {
  const KEY = 'reperto_v1';
  const MAX_LYRICS = 20000;
  const { uid, clamp, fold, toast } = Util;
  let data;

  const str = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
  const int = (v, min, max, fallback) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? clamp(n, min, max) : fallback;
  };
  const unique = (list) => [...new Set(list.map((c) => str(c, 40)).filter(Boolean))];

  // Dışarıdan gelen her şarkı bu süzgeçten geçer
  const normalize = (s = {}) => ({
    id: str(s.id, 64) || uid(),
    title: str(s.title, 120) || 'Adsız',
    artist: str(s.artist, 120),
    key: str(s.key, 12),
    rhythm: str(s.rhythm, 12),
    pattern: str(s.pattern, 24), // metronom vuruş düzeni
    bpm: int(s.bpm, 20, 400, null),
    capo: int(s.capo, 0, 12, 0),
    notes: str(s.notes, 500),
    categories: unique(Array.isArray(s.categories) ? s.categories : []),
    lyrics: typeof s.lyrics === 'string' ? s.lyrics.slice(0, MAX_LYRICS) : '',
    images: unique(Array.isArray(s.images) ? s.images : []),
    scrollSpeed: int(s.scrollSpeed, 1, 10, 3),
    updatedAt: Number(s.updatedAt) || 0,
  });

  const parseData = (raw) => {
    if (!raw || !Array.isArray(raw.songs)) throw new Error('Geçersiz Repertone verisi');
    const songs = raw.songs.filter((s) => s && typeof s === 'object').map(normalize);
    const categories = unique([
      ...(Array.isArray(raw.categories) ? raw.categories : []),
      ...songs.flatMap((s) => s.categories),
    ]);
    const settings = raw.settings || {};
    return {
      version: 1,
      songs,
      categories,
      settings: {
        fontSize: int(settings.fontSize, 12, 44, 20),
        showChords: settings.showChords !== false,
        theme: UI.THEMES.includes(settings.theme) ? settings.theme : 'akustik-kafe',
      },
    };
  };

  // Örnek sözler bu uygulama için uydurulmuştur
  const seed = () => parseData({
    categories: ['1. Set', 'Slow', 'Oyun Havası'],
    songs: [
      {
        id: 'ornek-1', title: 'Akşam Vapuru', artist: 'Örnek Şarkı', key: 'Am', rhythm: '4/4', bpm: 76,
        notes: 'Giriş sadece gitar, davul ikinci kıtada girer.', categories: ['1. Set', 'Slow'], scrollSpeed: 2,
        lyrics: '[Giriş]\n[Am] [F] [G] [Am]\n\n[Kıta]\n[Am]Akşam iner usulca [F]kıyıya\n[G]Son vapur da döner [Am]yuvaya\n[Dm]Bir ışık yanar [Am]uzakta\n[E7]Beklerim seni [Am]burada\n\n[Nakarat]\n[F]Dalga dalga [G]gelir sesin\n[C]Rüzgâr olur [Am]nefesin\n[Dm]Gece uzun, [E7]yol serin\n[Am]Bende kaldı gülüşün',
      },
      {
        id: 'ornek-2', title: 'Çınar Altı', artist: 'Örnek Ege Havası', key: 'Dm', rhythm: '9/8', bpm: 112,
        categories: ['1. Set', 'Oyun Havası'], scrollSpeed: 3,
        lyrics: '[Giriş]\n[Dm] [C] [Bb] [A7]\n\n[Kıta]\n[Dm]Çınarın altında [C]kurduk sofrayı\n[Bb]Davulun sesiyle [A7]açtık havayı\n[Dm]Gelen otursun da [Gm]giden kalmasın\n[A7]Bu gece kimsenin [Dm]yüzü solmasın\n\n[Nakarat|×2]\n[Gm]Haydi dön de [Dm]bir daha\n[A7]Gün doğmadan [Dm]sabaha',
      },
      {
        id: 'ornek-3', title: 'Yayla Yolu', artist: 'Örnek Karadeniz Havası', key: 'Em', rhythm: '7/8', bpm: 132, capo: 2,
        notes: 'Sonda tempo hızlanır.', categories: ['Oyun Havası'], scrollSpeed: 4,
        lyrics: '[Kıta]\n[Em]Yaylanın yolları [D]dolanır gider\n[C]Sisin arasından [Em]bir türkü yeter\n[Em]Yağmur ince ince [G]değer yüzüme\n[D]Köyümün kokusu [Em]gelir burnuma\n\n[Nakarat]\n[G]Yürü yürü [D]bitmez yol\n[C]Şimşir açmış [B7]sağ ve sol\n[Em]Gel beraber [D]söyleyelim\n[Em]Dağlar bize yoldaş ol',
      },
    ],
  });

  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch {
      toast('Kaydedilemedi: tarayıcı depolaması dolu veya kapalı');
      return false;
    }
  };

  const load = () => {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch { /* depolama kapalı */ }
    if (raw === null) { data = seed(); save(); return; }
    try {
      data = parseData(JSON.parse(raw));
    } catch {
      // Bozuk veri silinmesin, yedek anahtara alınsın
      try { localStorage.setItem(KEY + '_bozuk', raw); } catch { /* yok */ }
      data = seed();
      save();
      toast('Kayıtlı veri okunamadı, yedeği alındı');
    }
  };

  const get = (id) => data.songs.find((s) => s.id === id);
  const pruneImages = () => Images.prune(new Set(data.songs.flatMap((s) => s.images))).catch(() => {});

  const list = (category) => data.songs
    .filter((s) => !category || s.categories.includes(category))
    .sort((a, b) => a.title.localeCompare(b.title, 'tr'));

  const upsert = (song) => {
    const clean = normalize({ ...song, updatedAt: Date.now() });
    const i = data.songs.findIndex((s) => s.id === clean.id);
    if (i < 0) data.songs.push(clean); else data.songs[i] = clean;
    data.categories = unique([...data.categories, ...clean.categories]);
    save();
    return clean;
  };

  const remove = (id) => { data.songs = data.songs.filter((s) => s.id !== id); save(); };

  const addCategory = (name) => {
    const clean = str(name, 40);
    if (!clean) return '';
    const existing = data.categories.find((c) => fold(c) === fold(clean));
    if (existing) return existing;
    data.categories.push(clean);
    save();
    return clean;
  };

  const removeCategory = (name) => {
    data.categories = data.categories.filter((c) => c !== name);
    data.songs.forEach((s) => {
      if (!s.categories.includes(name)) return;
      s.categories = s.categories.filter((c) => c !== name);
      s.updatedAt = Date.now();
    });
    save();
  };

  // Aynı id veya aynı ad+sanatçı = aynı şarkı; yeni olan kazanır
  const merge = (incoming) => {
    const sig = (s) => `${fold(s.title)}|${fold(s.artist)}`;
    const result = { added: 0, updated: 0, same: 0 };
    incoming.songs.forEach((song) => {
      let i = data.songs.findIndex((s) => s.id === song.id);
      if (i < 0) i = data.songs.findIndex((s) => sig(s) === sig(song));
      if (i < 0) { data.songs.push(song); result.added++; return; }
      const mine = data.songs[i];
      const categories = unique([...mine.categories, ...song.categories]);
      if (song.updatedAt > mine.updatedAt) {
        data.songs[i] = { ...song, id: mine.id, categories };
        result.updated++;
      } else {
        mine.categories = categories;
        result.same++;
      }
    });
    data.categories = unique([...data.categories, ...incoming.categories]);
    save();
    return result;
  };

  const replace = (incoming) => {
    data = { ...incoming, settings: data.settings };
    save();
  };

  return {
    KEY, MAX_LYRICS, load, save, get, pruneImages, list, upsert, remove, addCategory, removeCategory, merge, replace, parseData,
    get categories() { return data.categories; },
    get settings() { return data.settings; },
    get snapshot() { return data; },
  };
})();

/* ================= Library (arama, çipler, liste) ================= */
const Library = (() => {
  const { $, el, fold } = Util;
  let category = ''; // '' = Tümü

  const chip = (label, name) => {
    const wrap = el('div', 'chip' + (category === name ? ' active' : ''));
    const btn = el('button', '', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(category === name));
    btn.onclick = () => { category = name; render(); };
    wrap.append(btn);
    if (name && category === name) {
      const del = el('button', 'chip-del');
      del.append(UI.icon('close'));
      del.type = 'button';
      del.setAttribute('aria-label', `${name} listesini sil`);
      del.onclick = () => {
        if (!confirm(`"${name}" listesi silinsin mi? Şarkılar silinmez.`)) return;
        Store.removeCategory(name);
        category = '';
        render();
      };
      wrap.append(del);
    }
    return wrap;
  };

  const renderChips = () => {
    if (category && !Store.categories.includes(category)) category = '';
    const add = el('div', 'chip add');
    const btn = el('button', '', '+ Liste');
    btn.type = 'button';
    btn.onclick = () => {
      const name = Store.addCategory(prompt('Yeni liste / setlist adı:') || '');
      if (name) { category = name; render(); }
    };
    add.append(btn);
    $('chips').replaceChildren(chip('Tümü', ''), ...Store.categories.map((c) => chip(c, c)), add);
  };

  // Eşleşme: başlık, sanatçı veya akorsuz sözler. Sözde bulunduysa o satır da döner.
  const match = (song, query) => {
    if (!query) return { snippet: '' };
    if (fold(song.title).includes(query) || fold(song.artist).includes(query)) return { snippet: '' };
    const text = Music.plainText(song.lyrics).replace(/[ \t]+/g, ' ');
    const flat = fold(text.replace(/\s+/g, ' '));
    if (!flat.includes(query)) return null;
    const line = text.split('\n').find((l) => fold(l).includes(query));
    return { snippet: (line || '').trim() };
  };

  const card = (song, snippet) => {
    const li = el('li');
    const btn = el('button', 'card');
    btn.type = 'button';
    const main = el('span', 'card-main');
    main.append(el('span', 'card-title', song.title), el('span', 'card-artist', song.artist));
    if (snippet) main.append(el('span', 'card-snippet', `“${snippet}”`));
    const badges = el('span', 'badges');
    badges.append(el('span', 'badge key', song.key), el('span', 'badge', song.rhythm));
    btn.append(main, badges);
    btn.onclick = () => Stage.open(song.id);
    li.append(btn);
    return li;
  };

  const renderWebSearch = () => {
    const text = $('search').value.trim();
    const link = $('webSearch');
    link.hidden = !text;
    if (text) link.href = `https://www.google.com/search?q=${encodeURIComponent(text + ' akor')}`;
  };

  const renderList = () => {
    renderWebSearch();
    const query = fold($('search').value).trim().replace(/\s+/g, ' ');
    const cards = [];
    Store.list(category).forEach((song) => {
      const hit = match(song, query);
      if (hit) cards.push(card(song, hit.snippet));
    });
    $('songList').replaceChildren(...cards);
    const empty = $('emptyState');
    empty.hidden = cards.length > 0;
    empty.textContent = query ? 'Eşleşen şarkı yok.'
      : category ? 'Bu listede şarkı yok. Şarkıyı düzenleyip bu listeyi işaretle.'
      : 'Henüz şarkı yok.';
  };

  const render = () => { renderChips(); renderList(); };

  const init = () => {
    $('search').addEventListener('input', renderList);
    $('btnNew').onclick = () => Editor.open(null, category);
  };

  return { init, render, get category() { return category; } };
})();

/* ================= Editor (ekle / düzenle) ================= */
const Editor = (() => {
  const { $, el, toast } = Util;
  let editing = null;
  let initial = '';
  let images = [];      // formdaki görsel id'leri
  let added = new Map(); // henüz kaydedilmemiş görseller
  let busy = false;
  let session = 0;      // her açılışta artar
  const DRAFT = 'repertone_draft';
  const TEXT = ['title', 'artist', 'key', 'rhythm', 'bpm', 'capo', 'notes', 'newCategory', 'lyrics', 'scrollSpeed'];

  const form = () => $('songForm');
  const field = (name) => form().elements.namedItem(name);
  const snapshot = () => JSON.stringify([...new FormData(form()), images]);
  const showSpeed = () => { $('formSpeedVal').textContent = field('scrollSpeed').value; };

  const showImages = () => {
    $('formImages').replaceChildren(...images.map((id) => {
      const box = el('div', 'thumb');
      const del = el('button', 'btn icon');
      del.append(UI.icon('close'));
      del.type = 'button';
      del.setAttribute('aria-label', 'Görseli kaldır');
      del.onclick = () => { images = images.filter((i) => i !== id); showImages(); saveDraft(); };
      box.append(Images.element(id, added.get(id)), del);
      return box;
    }));
  };

  const addFiles = async (files) => {
    const mine = session;
    busy = true;
    for (const file of files) {
      try {
        const url = await Images.compress(file);
        const id = Util.uid();
        // Taslak kurtarılabilsin diye hemen yazılır; kaydedilmezse silinir
        await Images.put([[id, url]]).catch(() => {});
        if (mine !== session) return;
        added.set(id, url);
        images.push(id);
        showImages();
        saveDraft();
      } catch {
        toast('Görsel açılamadı');
      }
    }
    if (mine === session) busy = false;
  };

  let beforeConvert = null;

  const setUndo = (value) => {
    beforeConvert = value;
    $('btnUndoConvert').hidden = value === null;
  };

  const convertAll = () => {
    const box = field('lyrics');
    const result = ChordSheet.convert(box.value);
    if (!result.count) { toast('Çevrilecek akor satırı bulunamadı'); return; }
    if (result.text.length > Store.MAX_LYRICS) { toast('Sözler çok uzun, çevrilemedi'); return; }
    setUndo(box.value);
    box.value = result.text;
    saveDraft();
    toast('Akorlar çevrildi, kontrol et');
  };

  const onPaste = (event) => {
    const pasted = event.clipboardData?.getData('text/plain') || '';
    const result = ChordSheet.convert(pasted);
    if (!result.count || !pasted.trim().includes('\n')) return;
    const box = field('lyrics');
    const { value, selectionStart: a, selectionEnd: b } = box;
    if (value.length - (b - a) + result.text.length > Store.MAX_LYRICS) return;
    event.preventDefault();
    setUndo(value.slice(0, a) + pasted + value.slice(b));
    box.value = value.slice(0, a) + result.text + value.slice(b);
    box.selectionStart = box.selectionEnd = a + result.text.length;
    saveDraft();
    toast('Akorlar otomatik çevrildi');
  };

  const readDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT)); } catch { return null; } };
  const clearDraft = () => { try { localStorage.removeItem(DRAFT); } catch { /* yok */ } };

  const saveDraft = () => {
    if (!$('songDialog').open || snapshot() === initial) return;
    const draft = {
      id: editing?.id || null,
      values: Object.fromEntries(TEXT.map((n) => [n, field(n).value])),
      cats: new FormData(form()).getAll('cat'),
      images,
    };
    try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch { /* dolu */ }
  };

  const restore = () => {
    const draft = readDraft();
    if (!draft?.values) return false;
    open(draft.id && Store.get(draft.id) ? draft.id : null);
    TEXT.forEach((n) => { field(n).value = draft.values[n] ?? ''; });
    $('formCats').querySelectorAll('input').forEach((box) => { box.checked = (draft.cats || []).includes(box.value); });
    images = [...(draft.images || [])];
    showImages();
    showSpeed();
    initial = '';
    toast('Kaydedilmemiş şarkı geri getirildi');
    return true;
  };

  // Açık forma dışarıdan gelen içeriği ekler, yazılanları ezmez
  const append = (values) => {
    ['title', 'key'].forEach((n) => { if (!field(n).value) field(n).value = values[n] || ''; });
    if (values.lyrics) {
      field('lyrics').value = [field('lyrics').value.trimEnd(), values.lyrics].filter(Boolean).join('\n\n').slice(0, Store.MAX_LYRICS);
    }
    saveDraft();
  };

  const addImages = (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    addFiles(files);
  };

  const open = (id, presetCategory, prefill) => {
    session++;
    busy = false;
    editing = id ? Store.get(id) : null;
    const song = editing || { scrollSpeed: 3, categories: presetCategory ? [presetCategory] : [] };
    form().reset();
    $('formTitle').textContent = editing ? 'Şarkıyı Düzenle' : 'Yeni Şarkı';
    $('btnDelete').hidden = !editing;
    ['title', 'artist', 'key', 'rhythm', 'bpm', 'notes', 'lyrics', 'scrollSpeed'].forEach((n) => {
      field(n).value = song[n] ?? '';
    });
    field('capo').value = song.capo || '';
    $('formCats').replaceChildren(...Store.categories.map((c) => {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.name = 'cat';
      box.value = c;
      box.checked = song.categories.includes(c);
      label.append(box, c);
      return label;
    }));
    showSpeed();
    setUndo(null);
    images = [...(editing?.images || [])];
    added = new Map();
    showImages();
    if (prefill) {
      ['title', 'key', 'lyrics'].forEach((n) => { field(n).value = prefill[n] || ''; });
    }
    // Dışarıdan gelen içerik, onaysız kapanıp kaybolmasın
    initial = prefill?.lyrics ? '' : snapshot();
    $('songDialog').showModal();
    $('songForm').querySelector('.dlg-body').scrollTop = 0;
    saveDraft();
  };

  // Kaydedilmemiş değişiklik varsa onay iste
  const canClose = () => snapshot() === initial || confirm('Değişiklikler kaydedilmeden kapatılsın mı?');

  const submit = async (event) => {
    event.preventDefault();
    if (busy) { toast('Görsel hazırlanıyor, bekle'); return; }
    const data = new FormData(form());
    if (!String(data.get('title')).trim()) {
      toast('Şarkı adı gerekli');
      field('title').focus();
      return;
    }
    busy = true;
    try {
      const fresh = images.filter((id) => added.has(id)).map((id) => [id, added.get(id)]);
      if (fresh.length) await Images.put(fresh);
    } catch {
      toast('Görsel kaydedilemedi: depolama dolu veya kapalı');
      return;
    } finally {
      busy = false;
    }
    const categories = data.getAll('cat');
    const newList = Store.addCategory(data.get('newCategory'));
    if (newList) categories.push(newList);
    const values = Object.fromEntries(['title', 'artist', 'key', 'rhythm', 'bpm', 'capo', 'notes', 'lyrics', 'scrollSpeed']
      .map((n) => [n, data.get(n)]));
    const saved = Store.upsert({ ...(editing || {}), ...values, categories, images });
    clearDraft();
    $('songDialog').close();
    Library.render();
    Stage.refresh(saved.id);
    toast('Kaydedildi');
  };

  const removeSong = () => {
    if (!editing || !confirm(`"${editing.title}" silinsin mi?`)) return;
    Store.remove(editing.id);
    Store.pruneImages();
    $('songDialog').close();
    Stage.close();
    Library.render();
    toast('Silindi');
  };

  const init = () => {
    form().addEventListener('submit', submit);
    field('scrollSpeed').addEventListener('input', showSpeed);
    $('btnDelete').onclick = removeSong;
    $('btnAddImage').onclick = () => $('imageFile').click();
    $('imageFile').onchange = addImages;
    $('btnConvert').onclick = convertAll;
    $('btnUndoConvert').onclick = () => { field('lyrics').value = beforeConvert; setUndo(null); };
    field('lyrics').addEventListener('paste', onPaste);
    // Elle yazmaya başlayınca eski hale dönme kapanır (yeni yazılan kaybolmasın)
    field('lyrics').addEventListener('input', () => setUndo(null));
    const dialog = $('songDialog');
    // Kaydet / vazgeç / sil: taslak ve kullanılmayan görseller temizlenir
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      session++;
      busy = false;
      clearDraft();
      Store.pruneImages();
    });
    form().addEventListener('input', saveDraft);
    form().addEventListener('change', saveDraft);
    document.addEventListener('visibilitychange', saveDraft);
    window.addEventListener('pagehide', saveDraft);
    dialog.querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = () => { if (canClose()) dialog.close(); };
    });
    dialog.addEventListener('cancel', (e) => { if (!canClose()) e.preventDefault(); });
  };

  return { init, open, addFiles, restore, append };
})();

/* ================= Scroller (otomatik kaydırma) ================= */
const Scroller = (() => {
  const HOLD_MS = 700; // elle kaydırmadan sonra bekleme
  let box, onChange;
  let running = false;
  let frame = 0;
  let speed = 3;
  let position = 0;
  let expected = 0;
  let lastTime = 0;
  let holdUntil = 0;
  let touching = false;

  const pxPerSecond = () => (6 + (speed - 1) * 7) * (Store.settings.fontSize / 20);
  const atEnd = () => box.scrollTop + box.clientHeight >= box.scrollHeight - 2;

  const sync = () => { position = expected = box.scrollTop; };

  const tick = (now) => {
    if (!running) return;
    const dt = Math.min((now - lastTime) / 1000, 0.1);
    lastTime = now;
    // Konum bizim bıraktığımız yerden farklıysa kullanıcı kaydırıyor demektir
    if (Math.abs(box.scrollTop - expected) > 1.5) {
      sync();
      holdUntil = now + HOLD_MS;
    }
    if (touching || now < holdUntil) {
      sync();
    } else {
      position += pxPerSecond() * dt;
      box.scrollTop = position;
      expected = box.scrollTop;
      if (atEnd()) { stop(); return; }
    }
    frame = requestAnimationFrame(tick);
  };

  const start = () => {
    if (box.scrollHeight - box.clientHeight < 4) { Util.toast('Kaydırılacak içerik yok'); return; }
    if (atEnd()) box.scrollTop = 0;
    running = true;
    holdUntil = 0;
    touching = false;
    onChange(true);
    sync();
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  };

  const stop = () => {
    running = false;
    cancelAnimationFrame(frame);
    onChange(false);
  };

  const init = (element, listener) => {
    box = element;
    onChange = listener;
    box.addEventListener('touchstart', () => { touching = true; }, { passive: true });
    const release = (e) => {
      if (e.touches.length) return;
      touching = false;
      holdUntil = performance.now() + HOLD_MS;
    };
    box.addEventListener('touchend', release, { passive: true });
    box.addEventListener('touchcancel', release, { passive: true });
    box.addEventListener('wheel', () => { holdUntil = performance.now() + HOLD_MS; }, { passive: true });
  };

  return {
    init, stop,
    toggle: () => (running ? stop() : start()),
    set speed(v) { speed = v; },
    get speed() { return speed; },
  };
})();

/* ================= WakeLock ================= */
const WakeLock = (() => {
  let wanted = false;
  let sentinel = null;
  let pending = false;

  const acquire = async () => {
    if (!wanted || sentinel || pending || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    pending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!wanted) {
        await lock.release();
      } else {
        sentinel = lock;
        lock.addEventListener('release', () => { if (sentinel === lock) sentinel = null; });
      }
    } catch { /* düşük pil vb. durumlarda reddedilebilir */ }
    pending = false;
  };

  document.addEventListener('visibilitychange', acquire);
  document.addEventListener('pointerdown', acquire);

  return {
    on() { wanted = true; acquire(); },
    off() {
      wanted = false;
      if (sentinel) sentinel.release().catch(() => {});
      sentinel = null;
    },
  };
})();

/* ================= Stage (sahne ekranı) ================= */
const Stage = (() => {
  const { $, clamp, toast } = Util;
  const offsets = new Map(); // şarkı id -> geçici transpoze
  let currentId = null;
  let queue = [];
  let editingChords = false;
  let undoStack = [];  // geri alma yığını
  let target = null;  // { line, pos } ya da { line, chord }

  const isOpen = () => currentId !== null;
  const offset = () => offsets.get(currentId) || 0;

  const render = () => {
    const song = Store.get(currentId);
    const steps = offset();
    const index = queue.indexOf(currentId);

    $('stTitle').textContent = song.title;
    const key = Music.transposeChord(song.key, steps);
    $('stKey').textContent = key || (steps > 0 ? `+${steps}` : steps || 'Ton');
    $('stStrip').textContent = [song.title, key, song.rhythm, '▾'].filter(Boolean).join(' · ');
    $('stSub').textContent = [
      song.rhythm,
      song.bpm && `${song.bpm} BPM`,
      song.capo && `Capo ${song.capo}`,
      steps && `Transpoze ${steps > 0 ? '+' : ''}${steps}`,
      queue.length > 1 && `${index + 1}/${queue.length}`,
      song.artist,
    ].filter(Boolean).join(' · ');
    $('stNotes').textContent = song.notes;
    $('stNotes').hidden = !song.notes;
    if (editingChords) ChordEditor.render($('stLyrics'), song.lyrics);
    else Music.renderLyrics($('stLyrics'), song.lyrics, steps);
    // Görseller yalnızca değişince yeniden çizilir (kaydırma yeri bozulmasın)
    const box = $('stImages');
    if (box.dataset.ids !== song.images.join()) {
      box.dataset.ids = song.images.join();
      box.replaceChildren(...song.images.map((id) => Images.element(id)));
    }

    $('btnSaveKey').hidden = !steps;
    $('btnPrev').disabled = index <= 0;
    $('btnNext').disabled = index < 0 || index >= queue.length - 1;
    applySettings();
  };

  const applySettings = () => {
    const { fontSize, showChords } = Store.settings;
    document.documentElement.style.setProperty('--lyric-size', fontSize + 'px');
    $('stLyrics').classList.toggle('hide-chords', !showChords && !editingChords);
    $('btnChords').setAttribute('aria-pressed', String(showChords));
  };

  const POPS = [['btnFont', 'popFont'], ['btnMore', 'popMore']];

  const showPop = (openId) => {
    POPS.forEach(([button, pop]) => {
      $(pop).hidden = pop !== openId;
      $(button).setAttribute('aria-expanded', String(pop === openId));
    });
  };

  // Menü gizlenip açılırken okunan satır yerinde kalsın
  const setCompact = (compact) => {
    const box = $('stScroll');
    const before = box.getBoundingClientRect().top;
    $('stageView').classList.toggle('compact', compact);
    const delta = box.getBoundingClientRect().top - before;
    if (delta) box.scrollTop += delta;
  };

  /* ---- Akor düzenleme ---- */
  const setEditing = (on) => {
    editingChords = on;
    undoStack = [];
    $('stageView').classList.toggle('chord-edit', on);
    $('btnUndo').disabled = true;
    if ($('chordDialog').open) $('chordDialog').close();
  };

  const startChordEdit = () => {
    Scroller.stop();
    showPop();
    offsets.delete(currentId); // düzenleme orijinal tonda yapılır
    setEditing(true);
    render();
    toast('Akora ya da heceye dokun');
  };

  const finishChordEdit = () => { setEditing(false); render(); };

  const writeLyrics = (lyrics) => {
    Store.upsert({ ...Store.get(currentId), lyrics });
    render();
  };

  const applyEdit = (edit) => {
    const before = Store.get(currentId).lyrics;
    const after = ChordEditor.change(before, target.line, edit);
    if (after === before) return;
    if (after.length > Store.MAX_LYRICS) { toast('Sözler çok uzun, değişiklik yapılamadı'); return; }
    undoStack.push(before);
    $('btnUndo').disabled = false;
    writeLyrics(after);
  };

  const undo = () => {
    if (!undoStack.length) return;
    writeLyrics(undoStack.pop());
    $('btnUndo').disabled = !undoStack.length;
  };

  const setChord = (value) => {
    const chord = value.trim().replace(/^\[|\]$/g, '');
    const name = chord.charAt(0).toUpperCase() + chord.slice(1);
    if (!Music.isChord(name)) { toast('Geçerli bir akor yaz (örn. Am, F#m, G7)'); return; }
    applyEdit((line) => {
      if (target.chord !== undefined) line.chords[target.chord].chord = name;
      else line.chords.push({ pos: target.pos, chord: name });
    });
    $('chordDialog').close();
  };

  const moveChord = (dir) => {
    let index = target.chord;
    applyEdit((line) => {
      const item = line.chords[index];
      item.pos = ChordEditor.step(line.text, item.pos, dir);
      line.chords.sort((a, b) => a.pos - b.pos);
      index = line.chords.indexOf(item);
    });
    target.chord = index;
  };

  const openChord = (next) => {
    target = next;
    const { lyrics } = Store.get(currentId);
    const current = next.chord !== undefined ? ChordEditor.chordAt(lyrics, next.line, next.chord) : null;
    $('chordTitle').textContent = current ? `Akor: ${current.chord}` : 'Akor Ekle';
    $('chordInput').value = current ? current.chord : '';
    $('chordTools').hidden = !current;
    $('chordQuick').replaceChildren(...ChordEditor.used(lyrics).map((name) => {
      const b = Util.el('button', 'btn', name);
      b.type = 'button';
      b.onclick = () => setChord(name);
      return b;
    }));
    $('chordDialog').showModal();
  };

  const initChordEdit = () => {
    const dialog = $('chordDialog');
    $('btnChordEdit').onclick = startChordEdit;
    $('btnUndo').onclick = undo;
    $('btnDone').onclick = finishChordEdit;
    $('stLyrics').addEventListener('click', (e) => {
      const hit = editingChords && e.target.closest('button[data-line]');
      if (!hit) return;
      const { line, pos, chord } = hit.dataset;
      openChord(chord !== undefined ? { line: +line, chord: +chord } : { line: +line, pos: +pos });
    });
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    $('chordForm').addEventListener('submit', (e) => { e.preventDefault(); setChord($('chordInput').value); });
    $('btnChordLeft').onclick = () => moveChord(-1);
    $('btnChordRight').onclick = () => moveChord(1);
    $('btnChordDelete').onclick = () => {
      applyEdit((line) => line.chords.splice(target.chord, 1));
      dialog.close();
    };
  };

  const buildQueue = (id) => {
    let ids = Store.list(Library.category).map((s) => s.id);
    if (!ids.includes(id)) ids = Store.list('').map((s) => s.id);
    return ids;
  };

  const load = (id) => {
    const song = Store.get(id);
    Scroller.stop();
    showPop();
    setEditing(false);
    withTools((t) => { t.close(); t.useSong(song); });
    currentId = id;
    Scroller.speed = song.scrollSpeed;
    $('speed').value = song.scrollSpeed;
    $('speedVal').textContent = song.scrollSpeed;
    render();
    $('stScroll').scrollTop = 0;
  };

  const show = (id) => {
    if (!Store.get(id)) return;
    queue = buildQueue(id);
    $('stageView').hidden = false;
    $('libraryView').inert = true;
    document.body.classList.add('stage-open');
    load(id);
    $('stScroll').focus({ preventScroll: true });
    WakeLock.on();
  };

  const hide = () => {
    if (!isOpen()) return;
    Scroller.stop();
    setEditing(false);
    withTools((t) => { t.close(); t.useSong(null); });
    WakeLock.off();
    currentId = null;
    $('stageView').hidden = true;
    $('libraryView').inert = false;
    document.body.classList.remove('stage-open');
    Library.render();
  };

  // Geçmiş kaydı: telefonun geri tuşu sahneden kütüphaneye döner
  const open = (id) => {
    history.pushState({ song: id }, '');
    show(id);
  };

  const close = () => {
    if (!isOpen()) return;
    hide();
    if (history.state?.song) history.back();
  };

  const step = (dir) => {
    const id = queue[queue.indexOf(currentId) + dir];
    if (!id) return;
    history.replaceState({ song: id }, '');
    load(id);
  };

  // Düzenleme veya içe aktarma sonrası ekranı tazele
  const refresh = (changedId) => {
    if (!isOpen()) return;
    if (!Store.get(currentId)) { close(); return; }
    if (changedId === currentId) {
      offsets.delete(currentId);
      withTools((t) => t.useSong(Store.get(currentId)));
    }
    queue = buildQueue(currentId);
    ['chordDialog', 'sectionDialog'].forEach((id) => { if ($(id).open) $(id).close(); });
    undoStack = [];
    $('btnUndo').disabled = true;
    const song = Store.get(currentId);
    Scroller.speed = song.scrollSpeed;
    $('speed').value = song.scrollSpeed;
    $('speedVal').textContent = song.scrollSpeed;
    render();
  };

  const transpose = (dir) => {
    offsets.set(currentId, (offset() + dir) % 12);
    render();
  };

  const saveKey = () => {
    const song = Store.get(currentId);
    const steps = offset();
    const key = Music.transposeChord(song.key, steps);
    Store.upsert({ ...song, key, lyrics: Music.transposeLyrics(song.lyrics, steps) });
    offsets.delete(currentId);
    render();
    toast(key ? `Yeni ton kaydedildi: ${key}` : 'Yeni ton kaydedildi');
  };

  const zoom = (dir) => {
    Store.settings.fontSize = clamp(Store.settings.fontSize + dir * 2, 12, 44);
    Store.save();
    applySettings();
  };

  /* ---- Bölüm notu ---- */
  let sectionLine = -1;
  let repeat = '';

  const showRepeat = () => {
    $('sectionDialog').querySelectorAll('[data-repeat]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.repeat === repeat));
    });
  };

  const openSection = (index) => {
    const section = Music.parseSection(Store.get(currentId).lyrics.split('\n')[index] || '');
    if (!section) return;
    Scroller.stop();
    sectionLine = index;
    const [, rep = '', text = ''] = section.note.match(/^(×\d+)?(?:\s*·\s*)?(.*)$/);
    repeat = rep;
    $('sectionTitle').textContent = section.label;
    $('sectionText').value = text;
    showRepeat();
    $('sectionDialog').showModal();
  };

  const saveSection = (note) => {
    const song = Store.get(currentId);
    // Yalnızca bölüm satırı değişir; geçici transpoze korunur
    Store.upsert({ ...song, lyrics: Music.setSectionNote(song.lyrics, sectionLine, note) });
    $('sectionDialog').close();
    render();
  };

  const initSection = () => {
    const dialog = $('sectionDialog');
    $('stLyrics').addEventListener('click', (e) => {
      const btn = e.target.closest('.section-btn');
      if (editingChords) return;
      if (btn) openSection(Number(btn.dataset.line));
    });
    dialog.querySelectorAll('[data-repeat]').forEach((b) => {
      b.onclick = () => {
        repeat = repeat === b.dataset.repeat ? '' : b.dataset.repeat;
        showRepeat();
      };
    });
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    $('btnSectionClear').onclick = () => saveSection('');
    $('sectionForm').addEventListener('submit', (e) => {
      e.preventDefault();
      saveSection([repeat, $('sectionText').value.trim()].filter(Boolean).join(' · '));
    });
  };

  const onKey = (e) => {
    if (!isOpen() || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.matches('input, textarea')) return;
    if (editingChords) { if (e.key === 'Escape') finishChordEdit(); return; }
    if (e.code === 'Space') { e.preventDefault(); Scroller.toggle(); }
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'Escape') close();
  };

  const init = () => {
    Scroller.init($('stScroll'), (playing) => {
      UI.label($('btnPlay'), playing ? 'pause' : 'play');
      $('btnPlay').setAttribute('aria-label', playing ? 'Kaydırmayı durdur' : 'Kaydırmayı başlat');
      showPop();
      setCompact(playing);
    });
    initSection();
    initChordEdit();
    $('btnBack').onclick = close;
    $('btnDown').onclick = () => transpose(-1);
    $('btnUp').onclick = () => transpose(1);
    $('btnSaveKey').onclick = saveKey;
    $('stKey').onclick = () => { offsets.delete(currentId); render(); };
    $('stStrip').onclick = () => setCompact(false);
    POPS.forEach(([button, pop]) => {
      $(button).onclick = () => showPop($(pop).hidden ? pop : undefined);
    });
    // Dışarı dokununca açılır kutular kapanır
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.pop-wrap')) showPop();
    });
    $('btnChords').onclick = () => {
      Store.settings.showChords = !Store.settings.showChords;
      Store.save();
      applySettings();
    };
    $('btnFontDown').onclick = () => zoom(-1);
    $('btnFontUp').onclick = () => zoom(1);
    $('btnEdit').onclick = () => { Scroller.stop(); showPop(); Editor.open(currentId); };
    $('btnPrev').onclick = () => step(-1);
    $('btnNext').onclick = () => step(1);
    $('btnPlay').onclick = () => Scroller.toggle();
    $('speed').oninput = (e) => {
      Scroller.speed = Number(e.target.value);
      $('speedVal').textContent = e.target.value;
    };
    $('btnSaveSpeed').onclick = () => {
      Store.upsert({ ...Store.get(currentId), scrollSpeed: Scroller.speed });
      toast(`Hız ${Scroller.speed} bu şarkıya kaydedildi`);
    };
    // Boşluk tuşu odaklı butonu tekrar tetiklemesin
    $('stageView').addEventListener('click', (e) => {
      if (e.target.closest('button') && e.detail > 0) $('stScroll').focus({ preventScroll: true });
    });
    document.addEventListener('keydown', onKey);
    window.addEventListener('popstate', (e) => {
      if (e.state?.song && Store.get(e.state.song)) show(e.state.song);
      else hide();
    });
    history.replaceState(null, '');
  };

  return { init, open, close, refresh };
})();

/* ================= Transfer (dışa / içe aktar) ================= */
const Transfer = (() => {
  const { $, toast } = Util;
  let incoming = null;
  let pictures = [];

  const exportFile = async () => {
    const { songs, categories } = Store.snapshot;
    const images = {};
    try {
      for (const id of new Set(songs.flatMap((s) => s.images))) {
        const picture = await Images.get(id);
        if (picture) images[id] = picture;
      }
    } catch {
      toast('Görseller okunamadı, dışa aktarılmadı');
      return;
    }
    const payload = { app: 'reperto', version: 1, exportedAt: new Date().toISOString(), categories, songs, images };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `repertone-${new Date().toLocaleDateString('sv')}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('menuDialog').close();
    toast(`${songs.length} şarkı dışa aktarıldı`);
  };

  const readFile = async (file) => {
    try {
      if (file.size > 60 * 1024 * 1024) throw new Error('Dosya çok büyük');
      const raw = JSON.parse(await file.text());
      incoming = Store.parseData(raw);
      pictures = Object.entries(raw.images || {}).filter(([, url]) => typeof url === 'string');
    } catch {
      toast('Geçerli bir Repertone dosyası değil');
      return;
    }
    $('menuDialog').close();
    $('importSummary').textContent =
      `Dosyada ${incoming.songs.length} şarkı, ${incoming.categories.length} liste var.`;
    $('importDialog').showModal();
  };

  // Önce görseller yazılır; yazılamazsa kütüphaneye dokunulmaz
  const apply = async (change) => {
    const data = incoming;
    const files = pictures;
    if (!data) return;
    incoming = null;
    try {
      if (files.length) await Images.put(files);
    } catch {
      incoming = data;
      toast('Görseller kaydedilemedi, içe aktarılmadı');
      return;
    }
    const message = change(data);
    Store.pruneImages();
    finish(message);
  };

  const finish = (message) => {
    pictures = [];
    $('importDialog').close();
    Library.render();
    toast(message);
  };

  const init = () => {
    $('btnMenu').onclick = () => $('menuDialog').showModal();
    $('btnExport').onclick = exportFile;
    $('btnImport').onclick = () => $('importFile').click();
    $('importFile').onchange = (e) => {
      const [file] = e.target.files;
      e.target.value = '';
      if (file) readFile(file);
    };
    $('btnMerge').onclick = () => apply((data) => {
      const r = Store.merge(data);
      return `${r.added} yeni, ${r.updated} güncellendi, ${r.same} aynı kaldı`;
    });
    $('btnReplace').onclick = () => {
      if (!confirm('Bu cihazdaki tüm şarkılar silinecek. Emin misin?')) return;
      apply((data) => {
        Store.replace(data);
        return 'Kütüphane dosyadakiyle değiştirildi';
      });
    };
    ['menuDialog', 'importDialog'].forEach((id) => {
      $(id).querySelector('[data-close]').onclick = () => $(id).close();
    });
  };

  return { init };
})();

/* ================= Başlat ================= */
Store.load();
UI.init();
Library.init();
Editor.init();
Stage.init();
Transfer.init();
Library.render();
// tools.js bu dosyadan sonra yüklenir
document.addEventListener('DOMContentLoaded', () => withTools((t) => t.init()));

// Başka sekmede yapılan değişiklikleri al
window.addEventListener('storage', (e) => {
  if (e.key !== Store.KEY) return;
  Store.load();
  UI.apply();
  Library.render();
  Stage.refresh();
});

// Tarayıcının veriyi kendiliğinden silmesini zorlaştır
navigator.storage?.persist?.().catch(() => {});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
