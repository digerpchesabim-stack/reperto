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
  const twinKey = (s) => `${fold(s.title).trim().replace(/\s+/g, ' ')}|${fold(s.artist).trim().replace(/\s+/g, ' ')}`;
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

  // Süre: "3:45" <-> saniye. Boş = null, hatalı yazım = undefined
  const parseDuration = (text) => {
    const value = String(text || '').trim();
    if (!value) return null;
    const m = value.match(/^(\d{1,2}):([0-5]\d)$/);
    return m ? Number(m[1]) * 60 + Number(m[2]) || null : undefined;
  };
  const formatDuration = (sec) => (sec
    ? `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
    : '');

  return { $, el, uid, clamp, fold, twinKey, toast, parseDuration, formatDuration };
})();

/* ================= Music (akor / transpoze) ================= */
const Music = (() => {
  const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  // Kök + nitelik (m, maj7, sus4, add9, dim, °, ø, Δ, 7b5, 6/9, (no3)…) + isteğe bağlı bas
  const CHORD = /^([A-G][#b♯♭]?)((?:maj|Maj|MAJ|min|dim|aug|sus|add|alt|omit|no|m|M|[0-9]|#|b|♯|♭|\+|-|–|°|º|ø|Δ|△|\^|\(|\)|,|\/(?=[0-9]|add|maj|[#b♯♭][0-9]))*)(?:\/([A-G][#b♯♭]?))?$/;
  const TOKEN = /\[([^\[\]]*)\]/g;
  const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  const isChord = (s) => CHORD.test(s.trim());

  // ♯ ♭ Δ ve uzun tireleri standart yazıma çevirir
  const clean = (chord) => chord.replace(/♯/g, '#').replace(/♭/g, 'b')
    .replace(/[Δ△](?=maj|Maj)/g, '').replace(/(maj|Maj)?[Δ△^]/g, 'maj').replace(/[–—]/g, '-');

  // Solfej akor: "Lam" -> "Am", "Sibm" -> "Bbm", "Do#m" -> "C#m". Akor değilse null.
  const SOLFEGE = /^(Do|Re|Mi|Fa|Sol|La|Si)([#b♯♭]?)((?:maj|min|dim|aug|sus|add|m|[0-9]|\([^()]*\))*)(?:\/(Do|Re|Mi|Fa|Sol|La|Si|[A-G])([#b♯♭]?))?$/;
  const LETTERS = { Do: 'C', Re: 'D', Mi: 'E', Fa: 'F', Sol: 'G', La: 'A', Si: 'B' };
  const fromSolfege = (text) => {
    const m = text.match(SOLFEGE);
    if (!m) return null;
    const chord = clean(LETTERS[m[1]] + m[2] + m[3] + (m[4] ? `/${LETTERS[m[4]] || m[4]}${m[5]}` : ''));
    return { chord, suffixed: Boolean(m[2] || m[3] || m[4]) };
  };

  const pitch = (note) => {
    const acc = /[#♯]/.test(note[1] || '') ? 1 : /[b♭]/.test(note[1] || '') ? -1 : 0;
    return (BASE[note[0]] + acc + 12) % 12;
  };

  // Ton donanımına göre yazım: Fa, Si♭, Mi♭… tonlarında bemol; Mi, La, Si… tonlarında diyez
  const flatsFor = (pc, minor) => (minor ? [0, 2, 3, 5, 7, 10] : [1, 3, 5, 8, 10]).includes(pc);
  // flats verilmezse karışık, en yaygın yazım kullanılır
  const noteName = (pc, flats) => (flats === undefined ? NOTES : flats ? FLATS : SHARPS)[((pc % 12) + 12) % 12];

  // Akor değilse (örn. "Nakarat", "Hicaz") aynen döner
  const transposeChord = (chord, steps, flats) => {
    const m = steps % 12 && chord.trim().match(CHORD);
    if (!m) return chord;
    const shift = (note) => noteName(pitch(note) + steps + 120, flats);
    return shift(m[1]) + m[2] + (m[3] ? '/' + shift(m[3]) : '');
  };

  const transposeLyrics = (lyrics, steps, flats) =>
    lyrics.replace(TOKEN, (_, c) => `[${transposeChord(c, steps, flats)}]`);

  const chordsIn = (lyrics) => [...lyrics.matchAll(TOKEN)].map((m) => m[1].trim()).filter(isChord);

  const quality = (rest) => {
    if (/^(dim|°|º|ø)|^m7?[(]?b5/.test(rest)) return 'dim';
    if (/^(m(?!aj)|min|-|–)/.test(rest)) return 'min';
    if (/^(sus|5)/.test(rest)) return 'open';
    return 'maj';
  };

  /* Şarkının tonu: 24 tonun dizi uyumu + karar (son) akoru, nakarat sonu ve ilk akor ağırlığı */
  const detectKey = (lyrics) => {
    const all = [];
    let chorusLast = null;
    let inChorus = false;
    lyrics.split('\n').forEach((line) => {
      const section = line.trim().match(/^\[([^\[\]]*)\]$/);
      if (section && !isChord(section[1])) {
        if (!/^not(\||$)/i.test(section[1])) inChorus = /nakarat|chorus/i.test(section[1]);
        return;
      }
      chordsIn(line).forEach((c) => {
        const m = c.match(CHORD);
        const chord = { pc: pitch(m[1]), q: quality(m[2]) };
        all.push(chord);
        if (inChorus) chorusLast = chord;
      });
    });
    if (!all.length) return '';
    const SCALES = {
      maj: { 0: 'maj', 2: 'min', 4: 'min', 5: 'maj', 7: 'maj', 9: 'min', 11: 'dim' },
      min: { 0: 'min', 2: 'dim', 3: 'maj', 5: 'min', 7: 'min', 8: 'maj', 10: 'maj' },
    };
    let best = null;
    ['min', 'maj'].forEach((mode) => {
      for (let tonic = 0; tonic < 12; tonic++) {
        const is = (chord) => chord && chord.pc === tonic && (chord.q === mode || chord.q === 'open');
        let fit = 0;
        let home = 0;
        all.forEach((chord) => {
          const degree = (chord.pc - tonic + 12) % 12;
          const expected = SCALES[mode][degree];
          // Minörde majör beşli (armonik minör) tam uyum sayılır
          if (expected && (chord.q === expected || chord.q === 'open' || (mode === 'min' && degree === 7))) fit += 1;
          else if (expected) fit += 0.4;
          if (is(chord)) home += 1;
        });
        const score = (fit + home * 0.3) / all.length
          + (is(all[all.length - 1]) ? 0.6 : 0)
          + (is(chorusLast) ? 0.25 : 0)
          + (is(all[0]) ? 0.2 : 0);
        if (!best || score > best.score) best = { score, tonic, mode };
      }
    });
    const minor = best.mode === 'min';
    return noteName(best.tonic, flatsFor(best.tonic, minor)) + (minor ? 'm' : '');
  };

  const plainText = (lyrics) => lyrics.replace(TOKEN, (_, c) => (isChord(c) ? '' : c.replace(/^not(\||$)/i, '').replace('|', ' ')));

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

  const isNote = (section) => /^not$/i.test(section.label);

  // Köşeli parantezsiz yazılmış başlık satırları: "Nakarat:", "2. Kıta"
  const PLAIN_HEADING = /^(\d+\s*[.)]?\s*)?([iı]ntro|g[iı]r[iı]ş|k[ıi]ta|nakarat|köprü|solo|ara|f[iı]nal|outro|verse|chorus|br[iı]dge)(\s*\d+)?(\s*\(?[x×]\s*\d+\)?)?\s*:?$/;

  const kindOf = (label) => {
    const text = label.toLocaleLowerCase('tr');
    if (/nakarat|chorus|refrain/.test(text)) return 'chorus';
    return /^(\d+\s*[.)]?\s*)?(kıta|kita|verse)(?![a-zçğıöşü])/.test(text) ? 'verse' : 'minor';
  };

  const setSectionNote = (lyrics, index, note) => {
    const lines = lyrics.replace(/\r/g, '').split('\n');
    const section = parseSection(lines[index] || '');
    if (!section) return lyrics;
    const clean = note.replace(/[\[\]|\r\n]/g, ' ').trim();
    // Boşaltılan serbest not satırı tamamen silinir
    if (!clean && isNote(section)) lines.splice(index, 1);
    else lines[index] = clean ? `[${section.label}|${clean}]` : `[${section.label}]`;
    return lines.join('\n');
  };

  const renderLyrics = (container, lyrics, steps, flats) => {
    const frag = document.createDocumentFragment();
    let chorus = false;
    let blanks = []; // nakarat sonundaki boş satırlar çizgisiz kalır
    const add = (line, blank) => {
      if (chorus) line.classList.add('in-chorus');
      blanks = blank ? [...blanks, line] : [];
      frag.append(line);
    };
    const endChorus = () => {
      blanks.forEach((l) => l.classList.remove('in-chorus'));
      blanks = [];
      chorus = false;
    };
    lyrics.replace(/\r/g, '').split('\n').forEach((raw, index) => {
      const line = Util.el('div', 'line');
      const section = parseSection(raw);
      if (section && isNote(section)) {
        if (!section.note) return;
        line.classList.add('line-note');
        const btn = Util.el('button', 'section-btn', section.note);
        btn.type = 'button';
        btn.dataset.line = index;
        btn.title = 'Notu düzenle';
        line.append(btn);
        add(line, true);
        return;
      }
      const plain = !section && PLAIN_HEADING.test(raw.trim().toLocaleLowerCase('tr'));
      if (section || plain) {
        const label = section ? section.label : raw.trim().replace(/\s*:$/, '');
        const repeatToken = /[x×]\s*\d+|\d+\s*[x×]/i;
        let kind = kindOf(label);
        const extra = label.replace(repeatToken, '').replace(/k[ıi]ta|verse/i, '').replace(/[\d\s().:\-–]/g, '');
        if (kind === 'verse' && extra) kind = 'minor';
        endChorus();
        chorus = kind === 'chorus';
        line.classList.add('section', kind);
        // "Kıta" yazılmaz; yalnızca tekrar sayısı ve notu görünür
        const times = label.match(repeatToken)?.[0].match(/\d+/)[0];
        const shown = kind === 'verse' ? times && `×${times}` : label.toLocaleUpperCase('tr');
        // Notsuz kıtada boşluk yine dokunulabilir: not buradan eklenir
        if (shown || section) {
          const head = Util.el(section ? 'button' : 'span', section ? 'section-btn' : 'section-plain');
          if (section) {
            head.type = 'button';
            head.dataset.line = index;
            head.title = 'Bölüme not ekle';
          }
          if (shown) head.append(Util.el('span', 'section-label', shown));
          if (!shown && !section?.note) head.setAttribute('aria-label', 'Kıtaya not ekle');
          if (section?.note) head.append(Util.el('span', 'section-note', section.note));
          line.append(head);
        }
        add(line);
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
            Util.el('span', 'ch', chord ? transposeChord(chord, steps, flats) : ''),
            Util.el('span', 'tx', text || ' ')
          );
          word.append(seg);
        });
        line.append(word);
      });
      add(line, !raw.trim());
    });
    if (chorus) blanks.forEach((l) => l.classList.remove('in-chorus'));
    container.replaceChildren(frag);
  };

  return { isChord, clean, fromSolfege, pitch, flatsFor, noteName, chordsIn, detectKey, transposeChord, transposeLyrics, plainText, parseLine, parseSection, isNote, setSectionNote, renderLyrics };
})();

/* ================= Karar (başlangıç tonu) ================= */
const Karar = (() => {
  const LABELS = [
    [9, 'La (A)'], [10, 'Si♭ (Bb)'], [11, 'Si (B)'], [0, 'Do (C)'], [1, 'Do# (C#)'], [2, 'Re (D)'],
    [3, 'Mi♭ (Eb)'], [4, 'Mi (E)'], [5, 'Fa (F)'], [6, 'Fa# (F#)'], [7, 'Sol (G)'], [8, 'Sol# (G#)'],
  ];
  const BASE = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11, do: 0, re: 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11 };
  const SOLFEGE = /^(do|re|mi|fa|sol|la|si)\s*(#|♯|diyez|bemol|b|♭)?(?=$|[^a-zçğöşü]|m(?![a-zçğöşü])|maj|min|dim|sus|add|aug)/;
  const LETTER = /^([a-g])(#|♯|b|♭)?(?=$|[^a-zçğöşü]|m|dim|sus|add|aug)/;

  // "Dm", "D7", "Re Minör" -> { pc: 2, minor }; ton değilse null
  const parse = (value) => {
    const text = String(value || '').trim().replace(/[İIı]/g, 'i').toLowerCase();
    const m = text.match(SOLFEGE) || text.match(LETTER);
    if (!m) return null;
    const sharp = /^(#|♯|diyez)$/.test(m[2] || '');
    const flat = /^(b|♭|bemol)$/.test(m[2] || '');
    const rest = text.slice(m[0].length).trim();
    return { pc: (BASE[m[1]] + (sharp ? 1 : flat ? -1 : 0) + 12) % 12, minor: /^(m(?!aj)|min)/.test(rest) };
  };

  const of = (song) => parse(song.startKey || song.key)?.pc ?? null;

  // Bir tonu kaydırınca oluşacak tonun yazım tercihi (ton okunamazsa undefined)
  const flatsAfter = (value, steps) => {
    const found = parse(value);
    if (!found) return undefined;
    const pc = (found.pc + steps + 120) % 12;
    return Music.flatsFor(pc, found.minor);
  };

  // Transpoze: "Re Minör" gibi yazım harfe çevrilir; ton değilse aynen kalır
  const shift = (value, steps, flats) => {
    if (!value || !(steps % 12)) return value;
    const found = parse(value);
    const spelling = flats ?? flatsAfter(value, steps);
    if (Music.isChord(value)) return Music.transposeChord(value, steps, spelling);
    if (!found) return value;
    return Music.noteName(found.pc + steps + 120, spelling) + (found.minor ? 'm' : '');
  };

  // İki ses arasındaki en kısa aralık (-5 … +6)
  const interval = (from, to) => ((to - from + 17) % 12) - 5;

  /* Kalıcı transpoze. İlk ton ve akorlar aynen saklanır (origin); hesap hep onlardan yapılır.
     Ton, karar ya da akorlar başka bir yolla değişirse origin geçersiz olur. */
  const stamp = (song) => JSON.stringify([song.key || '', song.startKey || '', ...Music.chordsIn(song.lyrics || '')]);
  const originOf = (song) => (song.origin && song.origin.now === stamp(song) ? song.origin : null);
  const seal = (song) => (song.origin ? { ...song, origin: { ...song.origin, now: stamp(song) } } : song);

  const withChords = (lyrics, chords) => {
    let i = 0;
    return lyrics.replace(/\[([^\[\]]*)\]/g, (all, c) => (Music.isChord(c) ? `[${chords[i++] ?? c.trim()}]` : all));
  };

  const restoreSong = (song) => {
    const origin = originOf(song);
    if (!origin) return song;
    const { key, startKey, chords } = origin;
    return { ...song, key, startKey, lyrics: withChords(song.lyrics, chords), origin: null };
  };

  const transposeSong = (song, steps, flats) => {
    if (!(steps % 12)) return song;
    const origin = originOf(song)
      || { steps: 0, key: song.key || '', startKey: song.startKey || '', chords: Music.chordsIn(song.lyrics) };
    const total = (origin.steps + steps + 120) % 12;
    if (!total) return restoreSong(seal({ ...song, origin }));
    const spelling = flats ?? flatsAfter(origin.key || origin.startKey, total);
    return seal({
      ...song,
      key: shift(origin.key, total, spelling),
      startKey: shift(origin.startKey, total, spelling),
      lyrics: withChords(song.lyrics, origin.chords.map((c) => Music.transposeChord(c, total, spelling))),
      origin: { ...origin, steps: total },
    });
  };

  return { LABELS, parse, of, shift, interval, flatsAfter, originOf, seal, transposeSong, restoreSong };
})();

/* ================= Plays (çalınma geçmişi, referans linki) ================= */
const Plays = (() => {
  const MAX = 200;

  const clean = (list) => [...new Set((Array.isArray(list) ? list : [])
    .map((v) => (typeof v === 'string' ? Date.parse(v) : NaN))
    .filter(Number.isFinite)
    .map((t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z')))]
    .sort().slice(-MAX);

  const last = (song) => (song.playHistory.length ? Date.parse(song.playHistory[song.playHistory.length - 1]) : 0);

  // Takvim günü farkı
  const ago = (song) => {
    const time = last(song);
    if (!time) return 'Yeni / Çalınmadı';
    const day = (d) => new Date(d).setHours(0, 0, 0, 0);
    const days = Math.round((day(Date.now()) - day(time)) / 86400000);
    return days <= 0 ? 'Bugün çalındı' : days === 1 ? 'Dün çalındı' : `${days} gün önce`;
  };

  // Yalnızca http(s); şema yazılmamışsa https eklenir
  const link = (value) => {
    let text = typeof value === 'string' ? value.trim() : '';
    if (!text || /\s/.test(text)) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
    try {
      const url = new URL(text);
      return /^https?:$/.test(url.protocol) && url.hostname.includes('.') && url.href.length <= 2000 ? url.href : '';
    } catch { return ''; }
  };

  const format = (iso) => new Date(iso).toLocaleString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  return { clean, last, ago, link, format };
})();

/* ================= ChordSheet (akoru üst satırda olan metni çevirir) ================= */
const ChordSheet = (() => {
  // Akor satırında bulunabilen ama akor olmayan parçalar
  const KEEP = /^(\|+:?|:?\|+:?|[(\[]\s*(?:[x×]\s*\d+|\d+\s*[x×])\s*[)\]]|[x×]\d+|\d+[x×]|%|N\.?C\.?)$/i;
  const REPEATS = /[(\[]\s*(?:[x×]\s*\d+|\d+\s*[x×])\s*[)\]]|\S+/gi;
  const DROP = /^([-–—\/,.:;*~_→>()\[\]{}]+)$/;
  const LABELS = 'intro|giriş|giris|nakarat|chorus|ara saz|ara|saz|solo|köprü|bridge|final|outro|verse|kıta';
  const LABELLED = new RegExp(`^\\s*(${LABELS})(?:\\s*\\d+)?\\s*(?:[:：]|(?=\\|))\\s*(.+)$`);

  // "Am/Dm" iki akordur; "C/G", "D/F#", "Am7/E" bas notalı tek akordur
  const twoChords = (text) => {
    const parts = text.split('/');
    if (parts.length < 2 || !parts.every(Music.isChord)) return false;
    if (parts.slice(1).some((p) => !/^[A-G][#b♯♭]?$/.test(p))) return !/^\d/.test(parts[1]);
    // "G/C", "C/F": yalın majör akorun dörtlüsü bas sayılmaz
    return parts.length > 2
      || (/^[A-G][#b♯♭]?$/.test(parts[0]) && (Music.pitch(parts[1]) - Music.pitch(parts[0]) + 12) % 12 === 5);
  };

  /* Satırı akorlara ayırır. Akor satırı değilse null.
     Tire, ölçü çizgisi, parantez ve tekrar işaretleri tanınır; sütun konumları korunur. */
  const tokenize = (line) => {
    const items = [];
    let bare = 0;
    let anchored = false;
    let ok = true;
    const add = (raw, col) => {
      if (!raw || !ok) return;
      if (KEEP.test(raw)) { items.push({ col, chord: false, text: raw }); return; }
      if (DROP.test(raw)) return;
      // Uçlardaki ayraçlar: "(Am)" "[Dm]" "-Am-" "|Am|" "D-" "Am,"
      const lead = raw.match(/^[(\[{|\-–—\/,:~→>*]+/)?.[0].length || 0;
      let text = raw.slice(lead).replace(/[\]}\-–—\/,.;:|~→>*]+$/, '');
      while (text.endsWith(')') && (text.match(/\(/g) || []).length < (text.match(/\)/g) || []).length) {
        text = text.slice(0, -1).replace(/[\-–—]+$/, '');
      }
      const at = col + lead;
      if (Music.isChord(text) && !twoChords(text)) {
        anchored = true;
        items.push({ col: at, chord: true, text: Music.clean(text) });
        return;
      }
      const so = Music.fromSolfege(text);
      if (so) {
        if (so.suffixed) anchored = true; else bare++;
        items.push({ col: at, chord: true, text: so.chord });
        return;
      }
      // Bitişik yazım: "Am-Dm-G", "Am/Dm/E7", "Am|Dm", "Am→Dm"
      const separator = [/\)\s*\(|\]\[/, /[\-–—|,~→>]+/, /\/+/].find((s) => s.test(text));
      if (!separator) { ok = false; return; }
      let offset = 0;
      text.split(new RegExp(`(${separator.source})`)).forEach((part, i) => {
        if (i % 2 === 0) add(part, at + offset);
        offset += part.length;
      });
    };
    for (const m of line.matchAll(REPEATS)) add(m[0], m.index);
    const found = items.filter((i) => i.chord);
    const chords = found.length;
    // "A...", "E, E, E", "E - E", "A, B, C" gibi ünlem ve sayımlar akor değildir
    if (chords && found.every((i) => /^[A-G]$/.test(i.text)) && !line.includes('|')) {
      // N.C. ve (x2) gibi işaretler hesaba katılmaz
      const trimmed = line.replace(REPEATS, (t) => (KEEP.test(t) ? '' : t)).trim();
      if (/[,.…]/.test(trimmed)) return null;
      if (chords === 1 && /[-–—]/.test(trimmed)) return null;
      if (chords > 1 && !/\s{2}/.test(trimmed) && found.every((i) => i.text === found[0].text)) return null;
    }
    // "La La La", "Do re mi" gibi sözler akor sayılmasın
    if (bare && !anchored && !(chords > 1 && line.includes('|'))) return null;
    return ok && chords ? items : null;
  };

  const JUNK = /bedava-sitem|ücretsiz kayıt ol/i;

  const HEADING = /^(?:\d+\s*[.)]\s*)?(intro|giriş|kıta|nakarat|köprü|solo|ara|final|outro|verse|chorus|bridge)(\s*[\d:().×x-]*)$/;
  const TAB = /-{3,}|\|.*-{2,}/;

  const expandTabs = (line) => {
    let out = '';
    for (const c of line) out += c === '\t' ? ' '.repeat(8 - (out.length % 8)) : c;
    return out;
  };

  // Köşeli parantezli satır ancak her parantez bir akorsa akor satırıdır: "(Am) - [Dm]"
  const bracketsOk = (line) => [...line.matchAll(/\[([^\[\]]*)\]/g)]
    .every((m) => Music.isChord(m[1]) || Music.fromSolfege(m[1])?.suffixed || /^\s*([x×]\s*\d+|\d+\s*[x×])\s*$/i.test(m[1]));

  const isChordLine = (line) => {
    // "E E E" gibi ünlemler akor sayılmaz
    if (/^([A-G])( \1)+$/.test(line.trim())) return false;
    return bracketsOk(line) && tokenize(line) !== null;
  };

  // Zaten "[Am] [Dm]" biçimindeki satır yeniden yazılmaz
  const isDone = (line) => /\[/.test(line)
    && line.replace(/\[[^\[\]]*\]/g, ' ').split(/\s+/).every((t) => !t || KEEP.test(t))
    && [...line.matchAll(/\[([^\[\]]*)\]/g)].every((m) => Music.isChord(m[1]) && Music.clean(m[1]) === m[1]);

  const chordsOf = (line) => tokenize(line)
    .map((i) => ({ col: i.col, chord: i.chord, text: i.chord ? `[${i.text}]` : i.text }));

  // "Intro: Am - Dm" -> { label: 'Intro', rest: 'Am - Dm' } (başlık yazıldığı gibi kalır)
  const labelled = (line) => {
    const lower = line.toLocaleLowerCase('tr').replace(/^(\s*)ı(?=ntro)/, '$1i');
    const m = lower.match(LABELLED);
    if (!m) return null;
    const rest = line.slice(line.length - m[2].length);
    if (!isChordLine(rest)) return null;
    const head = line.slice(0, line.length - m[2].length).replace(/[:：\s]+$/, '').trim().toLocaleLowerCase('tr').replace(/^ıntro/, 'intro');
    // "intro" Türkçe büyük İ almasın
    const first = /^intro/.test(head) ? 'I' : head.charAt(0).toLocaleUpperCase('tr');
    return { label: first + head.slice(1), rest };
  };

  // Söz içindeki akorlar: "(Am)Sözler", "{Am}Sözler", "[Lam]Sözler" -> "[Am]Sözler"
  // "(La) la la" gibi eşlik sözleri ve tek başına "(E)" olduğu gibi kalır.
  const inline = (line) => line.replace(/\(([A-Z][^()\[\]{}\s]*)\)|\{([A-Z][^()\[\]{}\s]*)\}|\[([^\[\]]+)\]/g, (all, a, b, c, at) => {
    const text = (a || b || c).trim();
    if (Music.isChord(text)) {
      const attached = /\p{L}/u.test(line[at + all.length] || '');
      const others = /[({\[][A-G][#b♯♭]?(m|7|maj|sus|dim)/.test(line);
      if (a && /^[A-G]$/.test(text) && !attached && !others) return all;
      return `[${Music.clean(text)}]`;
    }
    const so = Music.fromSolfege(text);
    return so && so.suffixed ? `[${so.chord}]` : all;
  });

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

  // count: çevrilen satır sayısı (0 ise metin aynen döner)
  const convert = (input) => {
    const lines = input.replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').map(expandTabs);
    const changes = (l) => (isChordLine(l) && !isDone(l)) || labelled(l) || inline(l) !== l;
    if (!lines.some(changes)) return { text: input, count: 0 };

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
      const head = labelled(line);
      if (head) {
        count++;
        out.push(`[${head.label}]`, chordsOf(head.rest).map((c) => c.text).join(' '));
        continue;
      }
      if (isDone(line) || !isChordLine(line)) {
        const changed = inline(line);
        if (changed !== line) count++;
        out.push(changed.trimEnd());
        continue;
      }
      count++;
      let next = i + 1;
      if (spaced && !(lines[next] || '').trim()) next++;
      if (isLyric(lines[next]) && !JUNK.test(lines[next]) && !labelled(lines[next]) && inline(lines[next]) === lines[next]) {
        out.push(mergePair(line, lines[next]));
        i = next;
      } else {
        out.push(chordsOf(line).map((c) => c.text).join(' '));
      }
    }
    return { text: out.join('\n'), count };
  };

  return { convert, isChordLine, isLyric };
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
  const GLASS = ['seffaf-cam', 'bugulu-cam', 'buzlu-gece', 'buz-mavisi', 'soft-turuncu'];
  const THEMES = {
    'kuru-gul': 'Kuru Gül',
    'adacayi': 'Adaçayı',
    'sis-mavisi': 'Sis Mavisi',
    'tas-kahve': 'Taş Kahve',
    'lavanta-gri': 'Lavanta Gri',
    'krem-kagit': 'Krem Kağıt',
    'gul-kagidi': 'Gül Kağıdı',
    'adacayi-kagidi': 'Adaçayı Kağıdı',
    'kum-kagidi': 'Kum Kağıdı',
    'bulut-gri': 'Bulut Gri',
    'saf-beyaz': 'Saf Beyaz',
    'murekkep': 'Mürekkep',
    'seffaf-cam': 'Şeffaf Cam',
    'bugulu-cam': 'Buğulu Cam',
    'buzlu-gece': 'Buzlu Gece',
    'buz-mavisi': 'Buz Mavisi',
    'soft-turuncu': 'Soft Turuncu',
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
    if (GLASS.includes(theme)) root.dataset.glass = '1'; else delete root.dataset.glass;
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg-main').trim();
    document.querySelectorAll('[data-theme-choice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === theme)));
    const summary = document.getElementById('themeSummary');
    if (summary) summary.textContent = `Görünüm · ${THEMES[theme] || ''}`;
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
      document.getElementById('themeSummary')?.parentElement?.removeAttribute('open');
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

/* ================= Yalnız bu cihaza ait bilgiler =================
   Ayrı anahtarlarda durur: eşitlemede silinmez, dışa aktarıma ve gruba girmez */
const stored = (key, fallback) => {
  const read = () => {
    try { return JSON.parse(localStorage.getItem(key)) || fallback(); } catch { return fallback(); }
  };
  const write = (value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  };
  return { read, write };
};

// Kişisel not ve "Yeni / Güncellendi" işaretleri: { şarkıId: metin }
const songMap = (key) => {
  const box = stored(key, () => ({}));
  return {
    get: (id) => { const map = box.read(); return Object.hasOwn(map, id) ? String(map[id]) : ''; },
    set: (id, value) => {
      const map = box.read();
      if (value) map[id] = value; else delete map[id];
      return box.write(map);
    },
  };
};
const MyNotes = songMap('repertone_notes');
const Marks = songMap('repertone_marks');

const Trash = (() => {
  const box = stored('repertone_trash', () => []);
  const DAYS = 30;
  const MAX_SIZE = 1000000;
  const all = () => {
    const list = box.read();
    return (Array.isArray(list) ? list : []).filter((e) => e && Date.now() - e.at < DAYS * 864e5);
  };
  return {
    DAYS,
    all,
    add: (entry) => {
      const list = [{ ...entry, at: Date.now(), tid: Util.uid() }, ...all()].slice(0, 100);
      while (list.length > 1 && JSON.stringify(list).length > MAX_SIZE) list.pop();
      while (!box.write(list)) {
        if (list.length === 1) return false;
        list.pop();
      }
      return true;
    },
    drop: (tid) => box.write(all().filter((e) => e.tid !== tid)),
    images: () => all().flatMap((e) => e.song?.images || []),
  };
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
    startKey: str(s.startKey, 12),
    keyLock: s.keyLock === true, // kurucu tonu kilitledi: kalıcı ton değişikliği kapalı
    // Kalıcı transpozeden önceki ton ve akorlar (geri alabilmek için)
    origin: s.origin && Array.isArray(s.origin.chords)
      ? Karar.originOf({
        key: str(s.key, 12),
        startKey: str(s.startKey, 12),
        lyrics: str(s.lyrics, MAX_LYRICS),
        origin: {
          steps: int(s.origin.steps, 0, 11, 0),
          key: str(s.origin.key, 12),
          startKey: str(s.origin.startKey, 12),
          chords: s.origin.chords.slice(0, 2000).map((c) => str(c, 24)),
          now: String(s.origin.now || ''),
        },
      })
      : null,
    referenceUrl: Plays.link(s.referenceUrl),
    playHistory: Plays.clean(s.playHistory),
    rhythm: str(s.rhythm, 12),
    pattern: str(s.pattern, 24), // metronom vuruş düzeni
    bpm: int(s.bpm, 20, 400, null),
    capo: int(s.capo, 0, 12, 0),
    duration: Number(s.duration) > 0 ? int(s.duration, 1, 5999, null) : null, // saniye
    notes: str(s.notes, 500),
    categories: unique(Array.isArray(s.categories) ? s.categories : []),
    lyrics: typeof s.lyrics === 'string' ? s.lyrics.slice(0, MAX_LYRICS) : '',
    images: unique(Array.isArray(s.images) ? s.images : []),
    scrollSpeed: Number(s.scrollSpeed) === 0.5 ? 0.5 : int(s.scrollSpeed, 1, 10, 3),
    src: str(s.src, 64), // alınan şarkıda kaynağın kimliği (yeniden alınca güncellemek için)
    updatedAt: Number(s.updatedAt) || 0,
  });

  /* Liste sıraları: { listeAdı: [şarkı id] }. Yalnızca o listedeki şarkılar kalır.
     Prototipsiz nesne: "constructor" gibi liste adları sorun çıkarmasın */
  /* Liste içi başlık: sıra dizisinde şarkı id'leri arasında duran özel bir giriş
     "~h~<id>~<renk>~<başlık>". Diziyle birlikte eşitlenir; şarkı listelerinde görünmez. */
  const HEAD_COLORS = ['rose', 'peach', 'sun', 'green', 'teal', 'blue', 'purple', 'gray'];
  const HEAD_RE = /^~h~([a-z0-9]{3,12})~([a-z]*)~([\s\S]*)$/;
  const isHead = (id) => typeof id === 'string' && HEAD_RE.test(id);
  const parseHead = (key) => {
    const m = HEAD_RE.exec(key);
    return m ? { key, id: m[1], color: HEAD_COLORS.includes(m[2]) ? m[2] : '', title: m[3] } : null;
  };
  const headKey = (id, color, title) => {
    const clean = String(title).replace(/\s+/g, ' ').trim().slice(0, 40);
    return `~h~${id}~${HEAD_COLORS.includes(color) ? color : ''}~${clean || 'Başlık'}`;
  };
  // Aynı başlık iki cihazda düzenlenirse ikisi birden kalmasın: ilk görülen geçerli
  const dedupeHeads = (ids) => {
    const seen = new Set();
    return ids.filter((id) => {
      if (!isHead(id)) return true;
      const k = parseHead(id).id;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };

  const cleanOrders = (raw, songs) => {
    const orders = Object.create(null);
    if (!raw || typeof raw !== 'object') return orders;
    Object.keys(raw).forEach((name) => {
      if (!Array.isArray(raw[name])) return;
      const members = new Set(songs.filter((s) => s.categories.includes(name)).map((s) => s.id));
      const ids = dedupeHeads([...new Set(raw[name])].filter((id) => members.has(id) || isHead(id)));
      if (ids.some((id) => members.has(id))) orders[name] = ids;
    });
    return orders;
  };

  // Listenin ait olduğu alan: { listeAdı: grupId }; yazılmayan liste Kişisel alandadır
  const cleanWs = (raw, categories) => {
    const out = Object.create(null);
    if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach((n) => { if (categories.includes(n) && typeof raw[n] === 'string' && raw[n]) out[n] = raw[n].slice(0, 64); });
    }
    return out;
  };

  // Silinenlerin izi: diğer cihazlar da siler (90 gün tutulur)
  const cleanTomb = (raw) => {
    const out = { s: Object.create(null), l: Object.create(null) };
    const cut = Date.now() - 90 * 864e5;
    ['s', 'l'].forEach((k) => {
      const src = raw && typeof raw[k] === 'object' && raw[k] ? raw[k] : {};
      Object.keys(src).slice(0, 2000).forEach((key) => { if (Number.isFinite(src[key]) && src[key] > cut && key.length <= 80) out[k][key] = src[key]; });
    });
    return out;
  };
  const cleanAt = (raw, categories) => {
    const out = Object.create(null);
    if (raw && typeof raw === 'object') categories.forEach((n) => { if (Number.isFinite(raw[n])) out[n] = raw[n]; });
    return out;
  };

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
      orders: cleanOrders(raw.orders, songs),
      wsOf: cleanWs(raw.wsOf, categories),
      tomb: cleanTomb(raw.tomb),
      catAt: cleanAt(raw.catAt, categories),
      settings: {
        fontSize: int(settings.fontSize, 12, 44, 20),
        chords: settings.chords === true, // akorlar istenince açılır
        theme: UI.THEMES.includes(settings.theme) ? settings.theme : (settings.theme === 'gunduz-provasi' ? 'krem-kagit' : 'kuru-gul'), // eski temalar kaldırıldı
        sort: ['default', 'stale', 'most', 'az'].includes(settings.sort) ? settings.sort : 'default',
        live: settings.live === true, // sahne modu
        view: [2, 9].includes(settings.view) ? settings.view : 0, // akor görünümü: Si♭ +2, Mi♭ +9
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

  // silent: gruptan gelen değişiklik yeniden gönderilmesin
  const save = (silent = false) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      if (!silent) Store.onChange?.();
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
  const pruneImages = () => Images.prune(new Set([...data.songs.flatMap((s) => s.images), ...Trash.images()])).catch(() => {});

  const byTitle = (a, b) => a.title.localeCompare(b.title, 'tr');
  // Özel sırası olan listede o sıra; sırada henüz olmayanlar ada göre sona
  /* Çalışma alanı: '' = Kişisel alan, aksi halde grup kimliği. Listeler alanlara ayrılır */
  const WS_KEY = 'repertone_ws';
  let current = '';
  try { current = localStorage.getItem(WS_KEY) || ''; } catch { /* yok */ }
  let resolver = { exact: () => undefined, fallback: () => undefined }; // Sync: grup listeleri -> grup kimliği
  const explicit = (name) => { const v = data.wsOf && data.wsOf[name]; return v === undefined ? undefined : (v === 'p' ? '' : v); };
  const wsOfList = (name) => resolver.exact(name) ?? explicit(name) ?? resolver.fallback(name) ?? '';
  const inWs = (name, ws = current) => wsOfList(name) === ws;
  const mine = (s) => (s.categories.length ? s.categories.some((c) => inWs(c)) : current === '');
  const list = (category) => {
    const songs = data.songs.filter((s) => (category ? s.categories.includes(category) : mine(s))).sort(byTitle);
    const order = category && data.orders[category];
    if (!order) return songs;
    const rank = new Map(order.map((id, i) => [id, i]));
    const at = (s) => (rank.has(s.id) ? rank.get(s.id) : order.length);
    return songs.sort((a, b) => at(a) - at(b));
  };

  // Listeden çıkan şarkı sıradan silinir, yeni giren sona eklenir
  const syncOrders = () => {
    Object.keys(data.orders).forEach((name) => {
      const members = data.songs.filter((s) => s.categories.includes(name));
      const ids = new Set(members.map((s) => s.id));
      const kept = dedupeHeads(data.orders[name].filter((id) => ids.has(id) || isHead(id)));
      const have = new Set(kept);
      const next = [...kept, ...members.filter((s) => !have.has(s.id)).sort(byTitle).map((s) => s.id)];
      if (next.some((id) => !isHead(id))) data.orders[name] = next; else delete data.orders[name];
    });
  };

  // Şarkı ve başlık satırları sırayla: { song } ya da { head }. Başlık yoksa yalnız şarkılar
  const rows = (category) => {
    const songs = list(category);
    const order = category && data.orders[category];
    if (!order || !order.some(isHead)) return songs.map((song) => ({ song }));
    const byId = new Map(songs.map((s) => [s.id, s]));
    const out = [];
    order.forEach((id) => {
      if (isHead(id)) out.push({ head: parseHead(id) });
      else if (byId.has(id)) { out.push({ song: byId.get(id) }); byId.delete(id); }
    });
    byId.forEach((song) => out.push({ song }));
    return out;
  };
  const rowKeys = (category) => rows(category).map((r) => (r.head ? r.head.key : r.song.id));

  // orderedIds: şarkı id'leri ve başlık anahtarları karışık
  const setOrder = (category, orderedIds) => {
    data.orders[category] = [...new Set(orderedIds)];
    syncOrders();
    save();
  };

  // Başlık ekle: beforeId (şarkı id'si ya da başlık anahtarı) önüne; verilmezse en üste
  const addHead = (category, { title, color = '', beforeId = null }) => {
    const keys = rowKeys(category);
    const key = headKey(Math.random().toString(36).slice(2, 10) || 'h1abc', color, title);
    const at = beforeId ? keys.indexOf(beforeId) : 0;
    keys.splice(at < 0 ? 0 : at, 0, key);
    setOrder(category, keys);
    return key;
  };
  const editHead = (category, key, { title, color }) => {
    const old = parseHead(key);
    if (!old) return key;
    const next = headKey(old.id, color ?? old.color, title ?? old.title);
    setOrder(category, rowKeys(category).map((k) => (k === key ? next : k)));
    return next;
  };
  const removeHead = (category, key) => setOrder(category, rowKeys(category).filter((k) => k !== key));

  // Toplu ekleme/çıkarma. updatedAt değişmez: birleştirmede söz düzeltmesini ezmesin
  const setCategorySongs = (category, selectedIds) => {
    const selected = new Set(selectedIds);
    const before = list(category).map((s) => s.id);
    let changed = false;
    data.songs.forEach((s) => {
      const has = s.categories.includes(category);
      if (has === selected.has(s.id)) return;
      s.categories = has ? s.categories.filter((c) => c !== category) : [...s.categories, category];
      changed = true;
    });
    if (!changed) return false;
    const had = new Set(before);
    const rowsBefore = data.orders[category] ? data.orders[category] : before;
    data.orders[category] = [
      ...rowsBefore.filter((id) => isHead(id) || selected.has(id)),
      ...list('').filter((s) => selected.has(s.id) && !had.has(s.id)).map((s) => s.id),
    ];
    syncOrders();
    save();
    return true;
  };

  const upsert = (song) => {
    const clean = normalize({ ...song, updatedAt: Date.now() });
    const i = data.songs.findIndex((s) => s.id === clean.id);
    // Grup alanında listesiz yeni şarkı kaybolmasın: o alanın ilk listesine girer
    if (i < 0 && current && !clean.categories.some((c) => inWs(c))) {
      const first = data.categories.find((c) => inWs(c));
      if (first) clean.categories = [...clean.categories, first];
    }
    if (i < 0) data.songs.push(clean); else data.songs[i] = clean;
    data.categories = unique([...data.categories, ...clean.categories]);
    syncOrders();
    save();
    return clean;
  };

  // updatedAt değişmez: "çalındı" işareti, birleştirmede başkasının söz düzeltmesini ezmesin
  const setPlays = (id, list) => {
    const song = get(id);
    if (!song) return false;
    song.playHistory = Plays.clean(list);
    return save();
  };

  const remove = (id) => {
    const song = get(id);
    if (!song) return false;
    if (!Trash.add({ type: 'song', name: song.title, song })
      && !confirm('Silinenler kutusuna yazılamadı (depolama dolu). Kalıcı olarak silinsin mi?')) return false;
    data.songs = data.songs.filter((s) => s.id !== id);
    data.tomb.s[id] = Date.now();
    syncOrders();
    save();
    return true;
  };

  // Silinenler kutusundan geri alma; kayıt başarısızsa girdi kutuda kalır
  const restore = (entry) => {
    if (entry.type === 'song') {
      const current = get(entry.song.id);
      if (!current) upsert(entry.song);
      else {
        // Şarkı eşitleme ya da içe aktarmayla geri gelmiş: görsel ve çalınma geçmişi eklenir
        current.images = unique([...current.images, ...(entry.song.images || [])]);
        current.playHistory = Plays.clean([...current.playHistory, ...(entry.song.playHistory || [])]);
      }
    } else {
      const name = addCategory(entry.name);
      if (!name) return false;
      const ids = entry.ids.filter(get);
      setCategorySongs(name, [...new Set([...list(name).map((s) => s.id), ...ids])]);
      setOrder(name, [...ids, ...list(name).map((s) => s.id)]);
    }
    if (!save()) return false;
    Trash.drop(entry.tid);
    return true;
  };

  // Aynı ad ya da çakışma sonrası "Ad (2)" biçimindeki liste, o alanda
  const findList = (name, ws) => {
    const f = fold(name);
    return data.categories.find((c) => wsOfList(c) === ws && (fold(c) === f || (fold(c).startsWith(`${f} (`) && /^ \(\d+\)$/.test(c.slice(name.length)))));
  };
  const addCategory = (name, ws = current) => {
    const clean = str(name, 40);
    if (!clean) return '';
    const existing = findList(clean, ws);
    if (existing) return existing;
    // Liste adları cihaz genelinde tektir: başka alanda aynı ad varsa numara eklenir
    let unique2 = clean;
    for (let n = 2; data.categories.some((c) => fold(c) === fold(unique2)); n++) unique2 = `${clean.slice(0, 34)} (${n})`;
    data.categories.push(unique2);
    data.wsOf[unique2] = ws || 'p';
    data.catAt[unique2] = Date.now();
    delete data.tomb.l[unique2];
    save();
    return unique2;
  };

  const removeCategory = (name, withSongs = false) => {
    const only = withSongs ? data.songs.filter((s) => s.categories.length === 1 && s.categories[0] === name).map((s) => s.id) : [];
    if (!Trash.add({ type: 'list', name, ids: list(name).map((s) => s.id) })
      && !confirm('Silinenler kutusuna yazılamadı (depolama dolu). Liste kalıcı olarak silinsin mi?')) return;
    data.categories = data.categories.filter((c) => c !== name);
    data.songs.forEach((s) => {
      if (!s.categories.includes(name)) return;
      s.categories = s.categories.filter((c) => c !== name);
      s.updatedAt = Date.now();
    });
    delete data.orders[name];
    delete data.wsOf[name];
    delete data.catAt[name];
    data.tomb.l[name] = Date.now();
    if (only.length) {
      only.forEach((id) => { data.tomb.s[id] = Date.now(); });
      only.forEach((id) => {
        const song = get(id);
        if (song) Trash.add({ type: 'song', name: song.title, song });
      });
      data.songs = data.songs.filter((s) => !only.includes(s.id));
    }
    save();
  };

  // Aynı id veya aynı ad+sanatçı = aynı şarkı; yeni olan kazanır
  // keepImages: gruptan gelen veride görsel yoktur, cihazdakiler kalsın
  const merge = (incoming, keepImages = false) => {
    const sig = (s) => `${fold(s.title)}|${fold(s.artist)}`;
    const result = { added: 0, updated: 0, same: 0 };
    const ids = new Map(); // gelen id -> bendeki id
    // Başka cihazda silinenler burada da silinir; burada silinenler geri gelmez
    const tomb = data.tomb;
    Object.keys(incoming.tomb?.s || {}).forEach((id) => {
      const ts = incoming.tomb.s[id];
      const i = data.songs.findIndex((x) => x.id === id);
      if (i >= 0 && data.songs[i].updatedAt <= ts) {
        Trash.add({ type: 'song', name: data.songs[i].title, song: data.songs[i] });
        data.songs.splice(i, 1);
      }
      if ((tomb.s[id] || 0) < ts) tomb.s[id] = ts;
    });
    Object.keys(incoming.tomb?.l || {}).forEach((name) => {
      const ts = incoming.tomb.l[name];
      if (data.categories.includes(name) && (data.catAt[name] || 0) <= ts) {
        data.categories = data.categories.filter((c) => c !== name);
        data.songs.forEach((x) => { x.categories = x.categories.filter((c) => c !== name); });
        delete data.orders[name];
        delete data.wsOf[name];
      }
      if ((tomb.l[name] || 0) < ts) tomb.l[name] = ts;
    });
    const dead = (name) => (tomb.l[name] || 0) > (incoming.catAt?.[name] || 0);
    incoming.songs = incoming.songs.filter((x) => (tomb.s[x.id] || 0) < x.updatedAt)
      .map((x) => ({ ...x, categories: x.categories.filter((c) => !dead(c)) }));
    incoming.categories = incoming.categories.filter((c) => !dead(c));
    Object.keys(incoming.catAt || {}).forEach((n) => { if ((data.catAt[n] || 0) < incoming.catAt[n]) data.catAt[n] = incoming.catAt[n]; });
    // Birleştirmeden önceki sıram korunur
    const mineBefore = new Map(Object.keys(incoming.orders).map((name) => [name, list(name).map((s) => s.id)]));
    incoming.songs.forEach((song) => {
      let i = data.songs.findIndex((s) => s.id === song.id);
      if (i < 0) i = data.songs.findIndex((s) => sig(s) === sig(song));
      if (i < 0) { data.songs.push(song); ids.set(song.id, song.id); result.added++; return; }
      const mine = data.songs[i];
      ids.set(song.id, mine.id);
      const categories = unique([...mine.categories, ...song.categories]);
      // İki cihazın çalınma geçmişi birleşir
      const playHistory = Plays.clean([...mine.playHistory, ...song.playHistory]);
      if (song.updatedAt > mine.updatedAt) {
        data.songs[i] = { ...song, id: mine.id, categories, playHistory, duration: song.duration || mine.duration, images: keepImages ? mine.images : song.images };
        result.updated++;
      } else {
        mine.categories = categories;
        mine.playHistory = playHistory;
        result.same++;
      }
    });
    data.categories = unique([...data.categories, ...incoming.categories]);
    Object.keys(incoming.wsOf || {}).forEach((n) => { if (data.wsOf[n] === undefined) data.wsOf[n] = incoming.wsOf[n]; });
    mineBefore.forEach((before, name) => {
      const theirs = incoming.orders[name].map((id) => (isHead(id) ? id : ids.get(id))).filter(Boolean);
      data.orders[name] = [...new Set([...(data.orders[name] || before), ...theirs])];
    });
    syncOrders();
    save();
    return result;
  };

  /* Kurucunun repertuvarını işler: grup şarkıları, listeleri ve liste sıraları onunla aynı olur;
     üyenin kendi şarkıları, listeleri, görselleri ve çalınma geçmişi korunur.
     previous = daha önce gruptan gelenler: { songIds, categories }
     others = diğer grupların şarkıları: bu grup onları silemez */
  const syncTeamLibrary = (raw, previous = {}, others = new Set()) => {
    const incoming = parseData(raw);
    const state = () => JSON.stringify([data.songs, data.categories,
      Object.keys(data.orders).sort().map((name) => [name, data.orders[name]])]);
    const backup = JSON.stringify([data.songs, data.categories, data.orders]);
    const before = state();
    const oldIds = new Set(previous.songIds || []);
    const oldCategories = new Set(previous.categories || []);
    const teamCategories = new Set(incoming.categories);
    const ids = new Set(incoming.songs.map((s) => s.id));
    // Üyenin kendi şarkısının kullandığı liste, kurucu silse de kalır
    const personal = new Set(data.songs.filter((s) => !oldIds.has(s.id) && !ids.has(s.id)).flatMap((s) => s.categories));
    const wasTeam = new Set(oldCategories); // grup şarkılarından yine kaldırılır
    personal.forEach((c) => oldCategories.delete(c));
    const mineOnly = (c) => !teamCategories.has(c) && !oldCategories.has(c);
    const body = (s) => JSON.stringify(['title', 'artist', 'key', 'rhythm', 'bpm', 'capo', 'notes', 'lyrics', 'link'].map((n) => s[n]));

    // Gruptan silinen şarkıda üyenin görseli varsa şarkı onun kişisel şarkısı olarak kalır
    data.songs = data.songs.filter((s) => !oldIds.has(s.id) || ids.has(s.id) || others.has(s.id) || s.images.length);
    data.songs.forEach((s) => {
      if (oldIds.has(s.id) && !ids.has(s.id)) s.categories = s.categories.filter((c) => !wasTeam.has(c) && !teamCategories.has(c));
    });
    incoming.songs.forEach((song) => {
      const i = data.songs.findIndex((s) => s.id === song.id);
      if (i < 0) { data.songs.push({ ...song, playHistory: [], images: [] }); return; }
      const mine = data.songs[i];
      // İlk katılımda üyenin daha yeni, farklı sürümü (örn. düzenlediği örnek şarkı) ayrı kopya olarak saklanır
      if (!oldIds.has(song.id) && mine.updatedAt > 0 && body(mine) !== body(song)) { // 0 = hiç dokunulmamış örnek
        data.songs.push({ ...mine, id: uid(), title: `${mine.title} (benim)`.slice(0, 120), images: [...mine.images] });
      }
      data.songs[i] = {
        ...song,
        categories: unique([...song.categories, ...mine.categories.filter((c) => !teamCategories.has(c) && !wasTeam.has(c))]),
        playHistory: mine.playHistory,
        images: mine.images,
      };
    });
    data.songs.forEach((s) => {
      if (!ids.has(s.id)) s.categories = s.categories.filter((c) => teamCategories.has(c) || !oldCategories.has(c));
    });
    data.categories = others.size // birden çok grup: çiplerin sırası her eşitlemede değişmesin
      ? unique([...data.categories.filter((c) => teamCategories.has(c) || mineOnly(c)), ...incoming.categories])
      : unique([...incoming.categories, ...data.categories.filter(mineOnly)]);
    // Grup listelerinde kurucunun sırası; üyenin o listeye eklediği kendi şarkısı sona
    teamCategories.forEach((name) => {
      if (incoming.orders[name]) data.orders[name] = [...incoming.orders[name]];
      else delete data.orders[name];
    });
    syncOrders();

    const changed = before !== state();
    if (changed && !save(true)) {
      const [songs, categories, orders] = JSON.parse(backup);
      Object.assign(data, { songs, categories, orders: cleanOrders(orders, songs) });
      return null;
    }
    return { incoming, changed, state: { songIds: [...ids], categories: [...teamCategories] } };
  };

  // Gruptan gelen tek şarkı: updatedAt korunur, görsel ve çalınma geçmişi cihazdaki kalır
  const adopt = (song, categories = []) => {
    const i = data.songs.findIndex((s) => s.id === song.id);
    const mine = data.songs[i];
    const clean = normalize({
      ...song,
      categories: unique([...(mine ? mine.categories : []), ...categories]),
      images: mine ? mine.images : [],
      playHistory: mine ? mine.playHistory : [],
      scrollSpeed: mine ? mine.scrollSpeed : song.scrollSpeed,
    });
    if (mine) data.songs[i] = clean; else data.songs.push(clean);
    data.categories = unique([...data.categories, ...clean.categories]);
    syncOrders();
    return save();
  };

  // Alınan şarkılar bağımsız kopyadır (yeni kimlik). Aynı kaynaktan tekrar alınırsa kopya güncellenir
  const TAKE_FIELDS = ['title', 'artist', 'key', 'startKey', 'keyLock', 'origin', 'referenceUrl', 'rhythm', 'pattern', 'bpm', 'capo', 'duration', 'notes', 'lyrics'];
  const sameContent = (a, b) => JSON.stringify(TAKE_FIELDS.map((f) => a[f] ?? '')) === JSON.stringify(TAKE_FIELDS.map((f) => b[f] ?? ''));
  const planCopy = (songs, listName, ws) => {
    const clean = str(listName, 40);
    const existing = findList(clean, ws);
    const have = existing ? data.songs.filter((s) => s.categories.includes(existing)) : [];
    const key = (s) => `${fold(s.title)}|${fold(s.artist)}`;
    const plan = { name: clean, ws, added: [], updated: [] };
    songs.forEach((song) => {
      const src = song.src || song.id;
      const mine = have.find((m) => m.src === src) || have.find((m) => !m.src && key(m) === key(song));
      if (!mine) plan.added.push({ ...song, src });
      else if (!sameContent(mine, song)) plan.updated.push({ id: mine.id, song: { ...song, src } });
    });
    return plan;
  };
  const applyCopy = (plan) => {
    const name = addCategory(plan.name, plan.ws);
    if (!name) return '';
    plan.added.forEach((song) => data.songs.push(normalize({ ...song, id: uid(), categories: [name], playHistory: [], images: [], updatedAt: Date.now() })));
    plan.updated.forEach(({ id, song }) => {
      const i = data.songs.findIndex((s) => s.id === id);
      if (i < 0) return;
      const old = data.songs[i];
      const next = { ...old, src: song.src, updatedAt: Date.now() };
      TAKE_FIELDS.forEach((f) => { next[f] = song[f]; });
      data.songs[i] = normalize(next);
    });
    syncOrders();
    save();
    return name;
  };

  // Aynı listede aynı kaynaktan (ya da aynı ad+sanatçıdan) gelen yinelenenleri temizler; en yeni kalır
  const findDuplicates = () => {
    const seen = new Map();
    const drop = new Set();
    [...data.songs].sort((a, b) => b.updatedAt - a.updatedAt).forEach((s) => {
      s.categories.forEach((c) => {
        const key = `${c}|${s.src ? `S${s.src}` : `T${fold(s.title)}|${fold(s.artist)}`}`;
        if (seen.has(key) && seen.get(key) !== s.id && !(s.categories.some((x) => x !== c))) drop.add(s.id);
        else if (!seen.has(key)) seen.set(key, s.id);
      });
    });
    return [...drop];
  };

  // Başka cihaza aktarım: bütün şarkılar, listeler ve alan atamaları (görseller dışında)
  const exportAll = () => ({
    songs: data.songs.map(({ images, ...song }) => song),
    categories: data.categories, orders: data.orders, wsOf: data.wsOf, tomb: data.tomb, catAt: data.catAt,
  });

  const replace = (incoming) => {
    data = { ...incoming, settings: data.settings };
    save();
  };

  return {
    onChange: null, syncTeamLibrary, restore, adopt, planCopy, applyCopy, findDuplicates, exportAll,
    KEY, MAX_LYRICS, load, save, get, pruneImages, list, rows, rowKeys, setOrder, addHead, editHead, removeHead, isHead, parseHead, HEAD_COLORS, setCategorySongs, upsert, setPlays, remove, addCategory, removeCategory, merge, replace, parseData,
    get categories() { return data.categories; },
    get lists() { return data.categories.filter((c) => inWs(c)); },
    get ws() { return current; },
    setWs: (id) => {
      current = id || '';
      try { localStorage.setItem(WS_KEY, current); } catch { /* yok */ }
    },
    setResolver: (fn) => { resolver = fn; },
    wsOfList,
    get settings() { return data.settings; },
    get snapshot() { return data; },
  };
})();

/* ================= Library (arama, çipler, liste) ================= */
const Library = (() => {
  const { $, el, fold, toast } = Util;
  let category = ''; // '' = Tümü
  let tone = null;   // karar sesi (0-11), null = tüm tonlar
  let artist = '';   // sanatçı süzgeci (katlanmış yazı), '' = yok
  let artistName = '';
  const byArtist = (s) => !artist || fold(s.artist).trim().replace(/\s+/g, ' ') === artist;
  const setArtist = (name) => {
    const key = fold(name).trim().replace(/\s+/g, ' ');
    artist = key; artistName = key ? String(name).trim() : '';
    if (key) { category = ''; tone = null; }
    reordering = false;
    clearSearch();
    render();
  };
  let reordering = false;

  /* ---- Liste seçimi: tek büyük düğme, dokununca liste penceresi ---- */
  // Tümü'nde aynı şarkının kopyaları tek sayılır (satırlar da öyle gösteriliyor)
  const countOf = (name) => (name ? Store.list(name).length : new Set(Store.list('').map(Util.twinKey)).size);

  /* Son kullanılan liste alan başına hatırlanır; uygulama o listeyle açılır */
  const LAST = 'repertone_lastlist';
  const wsKey = () => Store.ws || 'p';
  const lastLists = () => { try { return JSON.parse(localStorage.getItem(LAST)) || {}; } catch { return {}; } };
  let restored = null; // listesi geri yüklenen (ya da kullanıcının kendi seçtiği) alan
  const remember = () => {
    restored = wsKey();
    if (artist) return;
    try { const all = lastLists(); all[wsKey()] = category; localStorage.setItem(LAST, JSON.stringify(all)); } catch { /* dolu */ }
  };
  const restoreList = () => {
    if (restored === wsKey()) return;
    const saved = lastLists()[wsKey()];
    if (saved && Store.lists.includes(saved) && !artist) { category = saved; restored = wsKey(); }
    else if (!saved) restored = wsKey();
    // kayıtlı liste henüz yüklenmediyse (grup eşitlemesi) sonraki çizimde yeniden denenir
  };

  const renderChips = () => {
    restoreList();
    if (category && !Store.lists.includes(category)) category = '';
    const button = $('listPick');
    button.replaceChildren(
      el('span', 'lp-name', category || 'Tümü'),
      el('span', 'lp-count', `${countOf(category)} şarkı`),
      el('span', 'lp-caret', '▾'),
    );
    button.classList.toggle('on', Boolean(category));
  };

  const choose = (name) => {
    category = name;
    artist = '';
    remember();
    reordering = false;
    $('listDialog').close();
    render();
  };

  const newList = () => {
    const count = Store.lists.length;
    const name = Store.addCategory(prompt('Yeni liste / setlist adı:') || '');
    if (!name) return;
    $('listDialog').close();
    category = name;
    remember();
    reordering = false;
    render();
    if (Store.lists.length > count) BulkPicker.open(name);
  };

  const renderListDialog = () => {
    const row = (label, name) => {
      const item = el('div', 'list-row' + (category === name ? ' active' : ''));
      const pick = el('button', 'list-row-pick');
      pick.type = 'button';
      pick.append(el('span', 'lr-name', label), el('span', 'lr-count', `${countOf(name)} şarkı`));
      pick.setAttribute('aria-pressed', String(category === name));
      pick.onclick = () => { if (listHeld) { listHeld = false; return; } choose(name); };
      if (name) longPress(pick, name, (n) => { listHeld = true; Take.open({ ids: Store.list(n).map((x) => x.id), list: n, label: `"${n}" listesi` }); });
      item.append(pick);
      if (name) {
        const del = el('button', 'list-row-del');
        del.type = 'button';
        del.append(UI.icon('close'));
        del.setAttribute('aria-label', `${name} listesini sil`);
        del.onclick = () => {
          const only = Store.snapshot.songs.filter((x) => x.categories.length === 1 && x.categories[0] === name).length;
          if (!confirm(`"${name}" listesi ve içindeki ${only} şarkı silinecek (başka listede de olan şarkılar kalır; silinenler 30 gün kutuda durur). Emin misin?`)) return;
          Store.removeCategory(name, true);
          if (category === name) { category = ''; remember(); }
          render();
          renderListDialog();
        };
        item.append(del);
      }
      return item;
    };
    $('listRows').replaceChildren(row('Tümü', ''), ...Store.lists.map((c) => row(c, c)));
  };

  const openListDialog = () => {
    renderListDialog();
    $('listDialog').showModal();
    $('listRows').querySelector('.list-row.active')?.scrollIntoView({ block: 'center' });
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

  /* Arama sırası: tam başlık > başlık o kelimeyle başlıyor > başlıkta ayrı kelime > başlıkta geçiyor > sanatçı > söz.
     Aynı öncelikte olanlar kendi sırasını korur. */
  const relevance = (song, query) => {
    const title = fold(song.title).replace(/[^a-z0-9]+/g, ' ').trim();
    const q = query.replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (q && title) {
      if (title === q) return 0;
      if (title.startsWith(q)) return 1;
      if (` ${title} `.includes(` ${q} `) || title.split(' ').some((w) => w.startsWith(q))) return 2;
      if (title.includes(q)) return 3;
    }
    if (fold(song.title).includes(query)) return 3;
    if (fold(song.artist).includes(query)) return 4;
    return 5;
  };

  /* ---- Şarkı menüsü: uzun basma ---- */
  let listHeld = false;
  let menuId = null;
  let held = false; // uzun basmadan sonraki tıklama şarkıyı açmasın

  const renderMenuLists = () => {
    const song = Store.get(menuId);
    $('songMenuLists').replaceChildren(...Store.lists.map((name) => {
      const label = el('label', 'check-row');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = song.categories.includes(name);
      box.onchange = () => {
        const current = Store.get(menuId);
        if (!current) { $('cardDialog').close(); return; }
        const others = current.categories.filter((c) => c !== name);
        Store.upsert({ ...current, categories: box.checked ? [...others, name] : others });
        render();
      };
      label.append(box, el('span', '', name));
      return label;
    }));
  };

  const openMenu = (id) => {
    const song = Store.get(id);
    if (!song || $('cardDialog').open) return;
    if (Store.settings.live) return;
    menuId = id;
    $('cardTitle').textContent = song.title;
    renderMenuLists();
    $('cardDialog').showModal();
  };

  const longPress = (btn, id, action = openMenu) => {
    let timer = 0;
    let x = 0;
    let y = 0;
    const cancel = () => clearTimeout(timer);
    // Sahne modunda uzun basma yok sayılır; dokunuş şarkıyı açar
    const fire = () => { cancel(); if (Store.settings.live) return; held = true; action(id); };
    btn.addEventListener('pointerdown', (e) => {
      cancel();
      held = false;
      if (e.button) return;
      x = e.clientX;
      y = e.clientY;
      timer = setTimeout(fire, 500);
    });
    btn.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) cancel(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => btn.addEventListener(type, cancel));
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); fire(); });
  };

  const initMenu = () => {
    const dialog = $('cardDialog');
    dialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dialog.close(); });
    $('btnCardNewList').onclick = () => {
      const name = Store.addCategory(prompt('Yeni liste / setlist adı:') || '');
      if (!name) return;
      const song = Store.get(menuId);
      if (!song) { $('cardDialog').close(); return; }
      Store.upsert({ ...song, categories: [...song.categories.filter((c) => c !== name), name] });
      renderMenuLists();
      render();
    };
    $('btnCardTake').onclick = () => {
      const song = Store.get(menuId);
      if (!song) { dialog.close(); return; }
      dialog.close();
      Take.open({ ids: [song.id], list: category || song.categories.find((c) => Store.lists.includes(c)) || '', label: `"${song.title}"` });
    };
    $('btnCardEdit').onclick = () => { dialog.close(); if (Store.get(menuId)) Editor.open(menuId); };
    $('btnCardDelete').onclick = () => {
      if (!Store.get(menuId)) { dialog.close(); return; }
      if (SongLock.refuse(menuId)) return;
      if (!confirm(`"${Store.get(menuId).title}" silinsin mi?`)) return;
      dialog.close();
      if (!Store.remove(menuId)) return;
      Store.pruneImages();
      render();
      toast('Silindi');
    };
  };

  /* ---- Sıralama: ↑ ↓ ve sürükle-bırak ---- */
  let drag = null;

  const listIds = () => [...$('songList').children].map((li) => li.dataset.id);

  const shift = (id, dir) => {
    const ids = Store.rowKeys(category);
    const from = ids.indexOf(id);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    Store.setOrder(category, ids);
    renderList();
    // Odak aynı şarkının aynı düğmesinde kalır
    const item = [...$('songList').children].find((li) => li.dataset.id === id);
    if (!item) return;
    const same = item.querySelector(dir < 0 ? '.move-up' : '.move-down');
    (same.disabled ? item.querySelector(dir < 0 ? '.move-down' : '.move-up') : same).focus();
  };

  // Sürüklenen satır DOM'da yerinde kalır (dokunuş kopmasın); komşuları yer değiştirir
  const dragPlace = () => {
    const { item, y } = drag;
    const middle = (node) => { const r = node.getBoundingClientRect(); return r.top + r.height / 2; };
    while (item.previousElementSibling && y < middle(item.previousElementSibling)) item.after(item.previousElementSibling);
    while (item.nextElementSibling && y > middle(item.nextElementSibling)) item.before(item.nextElementSibling);
    let n = 0;
    [...$('songList').children].forEach((li) => {
      if (li.classList.contains('head-row')) { n = 0; return; }
      const num = li.querySelector('.card-num');
      if (num) num.textContent = `${++n}.`;
    });
  };

  // Ekranın üst/alt kenarında sayfa kendiliğinden kayar
  const dragScroll = () => {
    if (!drag) return;
    const head = document.querySelector('.lib-head').getBoundingClientRect().bottom;
    const foot = document.querySelector('.lib-bar').getBoundingClientRect().top || window.innerHeight;
    const step = drag.y < Math.max(0, head) + 40 ? -8 : drag.y > foot - 40 ? 8 : 0;
    if (step && drag.moved) { window.scrollBy(0, step); dragPlace(); }
    drag.frame = requestAnimationFrame(dragScroll);
  };

  const dragMove = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag.y = e.clientY;
    if (Math.abs(e.clientY - drag.start) > 4) drag.moved = true;
    if (drag.moved) dragPlace();
  };

  const dragEnd = (e) => {
    if (!drag || (e && e.pointerId !== drag.pointer)) return;
    const { item, frame, moved, name } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', dragMove);
    window.removeEventListener('pointerup', dragEnd);
    window.removeEventListener('pointercancel', dragEnd);
    item.classList.remove('dragging');
    // İptal edilirse ya da liste bu arada yeniden çizildiyse eski sıra kalır
    if (e?.type === 'pointerup' && moved && item.isConnected && name === category) Store.setOrder(category, listIds());
    if (e) renderList();
  };

  const dragStart = (e, item) => {
    if (drag || e.button) return;
    e.preventDefault();
    drag = { item, pointer: e.pointerId, start: e.clientY, y: e.clientY, moved: false, name: category };
    item.classList.add('dragging');
    window.addEventListener('pointermove', dragMove);
    window.addEventListener('pointerup', dragEnd);
    window.addEventListener('pointercancel', dragEnd);
    drag.frame = requestAnimationFrame(dragScroll);
  };

  const reorderItem = (song, index, total, number) => {
    const li = el('li', 'song-item reorder');
    li.dataset.id = song.id;
    const body = el('div', 'card');
    const main = el('span', 'card-main');
    main.append(el('span', 'card-title', song.title), el('span', 'card-artist', song.artist));
    body.append(main);
    const move = (className, text, dir, label) => {
      const btn = el('button', `btn move ${className}`, text);
      btn.type = 'button';
      btn.disabled = index + dir < 0 || index + dir >= total;
      btn.setAttribute('aria-label', `${song.title}: ${label}`);
      btn.onclick = () => shift(song.id, dir);
      return btn;
    };
    const handle = el('span', 'btn drag-handle', '≡');
    handle.setAttribute('aria-hidden', 'true'); // klavye ve ekran okuyucu ↑ ↓ kullanır
    handle.addEventListener('pointerdown', (e) => dragStart(e, li));
    handle.addEventListener('contextmenu', (e) => e.preventDefault());
    const num = el('span', 'card-num', `${number}.`);
    num.setAttribute('role', 'button');
    num.tabIndex = 0;
    num.setAttribute('aria-label', `${song.title}: taşıma menüsü`);
    num.onclick = () => openMove(song.id);
    num.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMove(song.id); } };
    // Satıra uzun basınca da taşıma menüsü açılır
    let press = null;
    const stop = () => { clearTimeout(press); press = null; };
    body.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      const x = e.clientX, y = e.clientY;
      stop();
      press = setTimeout(() => { press = null; openMove(song.id); }, 550);
      const check = (m) => { if (Math.hypot(m.clientX - x, m.clientY - y) > 8) { stop(); body.removeEventListener('pointermove', check); } };
      body.addEventListener('pointermove', check);
      const done = () => { stop(); body.removeEventListener('pointermove', check); };
      body.addEventListener('pointerup', done, { once: true });
      body.addEventListener('pointercancel', done, { once: true });
    });
    body.addEventListener('contextmenu', (e) => e.preventDefault());
    li.append(num, body,
      move('move-up', '↑', -1, 'yukarı taşı'), move('move-down', '↓', 1, 'aşağı taşı'), handle);
    return li;
  };

  /* ---- Liste içi başlıklar ---- */
  const COLOR_NAMES = { rose: 'Pembe', peach: 'Şeftali', sun: 'Sarı', green: 'Yeşil', teal: 'Turkuaz', blue: 'Mavi', purple: 'Mor', gray: 'Gri' };
  const FOLD_KEY = 'repertone_fold';
  const folds = () => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || {}; } catch { return {}; } };
  const isFolded = (head) => Boolean(folds()[`${category}|${head.id}`]);
  const toggleFold = (head) => {
    const all = folds();
    const k = `${category}|${head.id}`;
    if (all[k]) delete all[k]; else all[k] = 1;
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(all)); } catch { /* depolama kapalı */ }
  };

  let headDialog = null;
  const openHeadDialog = ({ title = '', color = '', onSave, onDelete }) => {
    if (!headDialog) {
      headDialog = document.createElement('dialog');
      headDialog.id = 'headDialog';
      headDialog.innerHTML = `
        <header class="dlg-head"><h3 id="hdTitle">Başlık</h3>
          <button type="button" class="btn icon" data-close aria-label="Kapat"><svg class="i" aria-hidden="true"><use href="#i-close"/></svg></button></header>
        <div class="dlg-body">
          <label>Başlık adı<input id="hdName" maxlength="40" autocomplete="off" placeholder="Örn. Slow, Hareketli"></label>
          <fieldset><legend>Renk (isteğe bağlı)</legend><div id="hdColors" class="swatches"></div></fieldset>
        </div>
        <footer class="dlg-foot">
          <button type="button" id="hdDelete" class="btn danger">Başlığı sil</button>
          <span class="spacer"></span>
          <button type="button" class="btn" data-close>Vazgeç</button>
          <button type="button" id="hdSave" class="btn accent">Kaydet</button>
        </footer>`;
      document.body.append(headDialog);
      headDialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => headDialog.close(); });
    }
    let picked = color;
    const paint = () => $('hdColors').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === picked)));
    $('hdColors').replaceChildren(...['', ...Store.HEAD_COLORS].map((c) => {
      const b = el('button', `swatch${c ? ` sec-${c}` : ' none'}`, c ? '' : '✕');
      b.type = 'button';
      b.dataset.c = c;
      b.setAttribute('aria-label', c ? COLOR_NAMES[c] : 'Renksiz');
      b.onclick = () => { picked = c; paint(); };
      return b;
    }));
    paint();
    $('hdTitle').textContent = onDelete ? 'Başlığı düzenle' : 'Yeni başlık';
    $('hdName').value = title;
    $('hdDelete').hidden = !onDelete;
    $('hdDelete').onclick = () => { headDialog.close(); onDelete(); };
    const save = () => {
      const name = $('hdName').value.trim();
      if (!name) { toast('Başlık adı yaz'); $('hdName').focus(); return; }
      headDialog.close();
      onSave(name, picked);
    };
    $('hdSave').onclick = save;
    $('hdName').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    headDialog.showModal();
    $('hdName').focus();
  };

  const editHeadDialog = (head) => openHeadDialog({
    title: head.title,
    color: head.color,
    onSave: (title, color) => { Store.editHead(category, head.key, { title, color }); renderList(); },
    onDelete: () => { Store.removeHead(category, head.key); renderList(); },
  });
  const addHeadDialog = (beforeId) => openHeadDialog({
    onSave: (title, color) => { Store.addHead(category, { title, color, beforeId }); renderList(); toast('Başlık eklendi'); },
  });

  // Sıralama kipinde başlık satırı: ↑ ↓ ve sürükle ile şarkılar gibi taşınır
  const headReorderItem = (head, index, total) => {
    const li = el('li', `song-item reorder head-row${head.color ? ` sec-${head.color}` : ''}`);
    li.dataset.id = head.key;
    const body = el('button', 'card head-card');
    body.type = 'button';
    body.append(el('span', 'head-dot'), el('span', 'card-title', head.title), el('span', 'head-edit', '✎'));
    body.setAttribute('aria-label', `${head.title}: başlığı düzenle`);
    body.onclick = () => editHeadDialog(head);
    const move = (className, text, dir, label) => {
      const btn = el('button', `btn move ${className}`, text);
      btn.type = 'button';
      btn.disabled = index + dir < 0 || index + dir >= total;
      btn.setAttribute('aria-label', `${head.title}: ${label}`);
      btn.onclick = () => shift(head.key, dir);
      return btn;
    };
    const handle = el('span', 'btn drag-handle', '≡');
    handle.setAttribute('aria-hidden', 'true');
    handle.addEventListener('pointerdown', (e) => dragStart(e, li));
    handle.addEventListener('contextmenu', (e) => e.preventDefault());
    const gap = el('span');
    gap.style.minWidth = '1.8em';
    li.append(gap, body, move('move-up', '↑', -1, 'yukarı taşı'), move('move-down', '↓', 1, 'aşağı taşı'), handle);
    return li;
  };

  // Normal görünümde başlık: dokununca altındaki şarkılar kapanır/açılır
  const headItem = (head, count) => {
    const folded = isFolded(head);
    const li = el('li', `song-item head-row view${head.color ? ` sec-${head.color}` : ''}`);
    li.dataset.id = head.key;
    const btn = el('button', 'card head-card');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', String(!folded));
    btn.append(el('span', 'head-dot'), el('span', 'card-title', head.title), el('span', 'head-count', `${count} şarkı`), el('span', 'head-chev', folded ? '▸' : '▾'));
    btn.onclick = () => { toggleFold(head); renderList(); };
    li.append(btn);
    return li;
  };

  /* ---- Hızlı taşıma: en üste, en alta, sıraya, şu şarkıdan sonra ---- */
  const moveTo = (id, index) => {
    const keys = Store.rowKeys(category);
    const songIds = Store.list(category).map((s) => s.id);
    if (!songIds.includes(id)) return;
    const to = Math.max(0, Math.min(songIds.length - 1, index));
    const rest = keys.filter((k) => k !== id);
    const restSongs = songIds.filter((x) => x !== id);
    const at = to >= restSongs.length ? rest.length : rest.indexOf(restSongs[to]);
    rest.splice(at, 0, id);
    Store.setOrder(category, rest);
    $('moveDialog').close();
    renderList();
    const item = [...$('songList').children].find((li) => li.dataset.id === id);
    if (!item) return;
    item.scrollIntoView({ block: 'center' });
    item.classList.add('moved');
    setTimeout(() => item.classList.remove('moved'), 1600);
  };

  const openMove = (id) => {
    if (!reordering || !category) return;
    const songs = Store.list(category);
    const at = songs.findIndex((s) => s.id === id);
    if (at < 0) return;
    const song = songs[at];
    const btn = (label, onclick, disabled) => {
      const b = el('button', 'btn move-opt', label);
      b.type = 'button';
      b.disabled = Boolean(disabled);
      b.onclick = onclick;
      return b;
    };
    const menu = () => {
      $('moveTitle').textContent = `${at + 1}. ${song.title}`;
      const num = el('input', 'move-num');
      num.type = 'number';
      num.inputMode = 'numeric';
      num.min = '1';
      num.max = String(songs.length);
      num.value = String(at + 1);
      num.setAttribute('aria-label', 'Sıra numarası');
      const go = () => {
        const n = parseInt(num.value, 10);
        if (!Number.isFinite(n) || n < 1 || n > songs.length) { toast(`1 ile ${songs.length} arasında bir sayı yaz`); return; }
        moveTo(id, n - 1);
      };
      num.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      const row = el('div', 'move-row');
      row.append(el('span', '', 'Sıraya taşı:'), num, btn('Taşı', go));
      $('moveBody').replaceChildren(
        btn('⤒  En üste al', () => moveTo(id, 0), at === 0),
        btn('⤓  En alta al', () => moveTo(id, songs.length - 1), at === songs.length - 1),
        row,
        btn('Şu şarkıdan sonra…', pick, songs.length < 2),
        btn('＋ Üstüne başlık ekle', () => { $('moveDialog').close(); addHeadDialog(id); }),
      );
    };
    const pick = () => {
      $('moveTitle').textContent = `"${song.title}" hangi şarkıdan sonra gelsin?`;
      const others = songs.filter((s) => s.id !== id);
      const list = el('div', 'move-pick');
      others.forEach((s) => {
        const i = songs.indexOf(s);
        const b = el('button', 'btn move-opt');
        b.type = 'button';
        b.append(el('span', 'move-n', `${i + 1}.`), el('span', 'move-t', s.title));
        // Kaynak şarkı çıkınca hedefin yeni sırası: hedef önce geliyorsa i + 1, sonra geliyorsa i
        b.onclick = () => moveTo(id, i < at ? i + 1 : i);
        list.append(b);
      });
      $('moveBody').replaceChildren(list, btn('← Geri', menu));
    };
    menu();
    $('moveDialog').showModal();
  };

  const renderSetBar = (songs) => {
    $('setlistBar').hidden = !category;
    if (!category) return;
    $('btnShareList').hidden = typeof Sync === 'undefined' || !Sync.canShare();
    const seconds = songs.reduce((sum, s) => sum + (s.duration || 0), 0);
    $('setInfo').textContent = `${songs.length} şarkı${seconds ? ` · ~${Math.max(1, Math.round(seconds / 60))} dk` : ''}`;
    const btn = $('btnReorder');
    btn.hidden = songs.length < 2;
    btn.textContent = reordering ? '✓ Bitti' : '⇅ Sırala';
    btn.setAttribute('aria-pressed', String(reordering));
    $('btnAddHead').hidden = !reordering;
  };

  // 'input' olayı internet arama düğmelerini de gizletir
  const clearSearch = () => {
    if (!$('search').value) return;
    $('search').value = '';
    $('search').dispatchEvent(new Event('input'));
  };

  const toggleReorder = () => {
    if (!reordering) {
      // Sıra numaraları karışmasın: arama, ton filtresi ve diğer sıralamalar kalkar
      clearSearch();
      tone = null;
      tonesOpen = false;
      Store.settings.sort = 'default';
      Store.save();
      $('sort').value = 'default';
      $('sort').parentElement.classList.remove('on');
    }
    reordering = !reordering;
    renderList();
  };

  /* Şarkı işlemleri: ⋯ menüsü; silmeden önce sorulur */
  const removeFromList = (song) => {
    if (SongLock.refuse(song.id) || !category) return;
    if (!confirm(`"${song.title}" şarkısı "${category}" listesinden silinecek. Emin misin?`)) return;
    const current = Store.get(song.id);
    if (!current) return;
    Store.upsert({ ...current, categories: current.categories.filter((c) => c !== category) });
    render();
    toast('Listeden çıkarıldı');
  };
  const removeSong = (song) => {
    if (SongLock.refuse(song.id)) return;
    if (!confirm(`"${song.title}" şarkısı silinecek. Emin misin?`)) return;
    if (!Store.remove(song.id)) return;
    Store.pruneImages();
    render();
    toast('Silindi');
  };
  const initActions = () => {
    $('btnDedupe').onclick = () => {
      const ids = Store.findDuplicates();
      if (!ids.length) { toast('Yinelenen şarkı yok'); return; }
      if (!confirm(`${ids.length} yinelenen şarkı silinecek (her birinin en yeni kopyası kalır; silinenler 30 gün kutuda durur). Emin misin?`)) return;
      ids.forEach((id) => Store.remove(id));
      Store.pruneImages();
      render();
      toast(`${ids.length} şarkı temizlendi`);
    };
  };

  /* Sağa kaydır: düzenle (yeşil). Sola kaydır: sil (sarı). Satır bütün olarak kayar, panel altında açılır */
  const swipe = (li, slide, btn, song) => {
    const LIMIT = 90;
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let on = false;
    const reset = () => {
      on = false;
      slide.style.transition = '';
      slide.style.transform = '';
      delete li.dataset.swipe;
      li.classList.remove('ready');
    };
    btn.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; dx = 0; on = false; });
    btn.addEventListener('pointermove', (e) => {
      if (!e.buttons || Store.settings.live || reordering) return;
      dx = e.clientX - sx;
      if (!on && Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(e.clientY - sy) * 1.6) {
        on = true;
        held = true;
        try { btn.setPointerCapture(e.pointerId); } catch { /* yok */ }
      }
      if (!on) return;
      slide.style.transition = 'none';
      slide.style.transform = `translateX(${Math.max(-140, Math.min(140, dx))}px)`;
      li.dataset.swipe = dx > 0 ? 'edit' : 'del';
      li.classList.toggle('ready', Math.abs(dx) > LIMIT);
    });
    const end = () => {
      if (!on) return;
      const gone = dx;
      reset();
      if (gone > LIMIT) { if (Store.get(song.id)) Editor.open(song.id); } else if (gone < -LIMIT) { if (category) removeFromList(song); else removeSong(song); }
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', () => { if (on) reset(); });
  };

  /* ---- Karttan ses linki ekle / değiştir / sil ---- */
  const AUDIO_KINDS = [
    { id: 'yt', label: 'YouTube', icon: 'youtube', hint: 'YouTube linkini yapıştır', search: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` },
    { id: 'ytm', label: 'YouTube Music', icon: 'youtube', hint: 'YouTube Music linkini yapıştır', search: (q) => `https://music.youtube.com/search?q=${encodeURIComponent(q)}` },
    { id: 'mp3', label: 'MP3 ve ses dosyası linki', icon: 'audio-file', hint: 'MP3 ya da ses dosyasının linkini yapıştır' },
    { id: 'web', label: 'Başka site linki', icon: 'link', hint: 'Sitenin linkini yapıştır' },
  ];
  const kindOf = (url) => {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (host === 'music.youtube.com') return 'ytm';
      if (/^(www\.|m\.)?(youtube\.com|youtu\.be)$/.test(host)) return 'yt';
      if (/\.(mp3|m4a|wav|ogg|aac|flac)(\?|#|$)/i.test(url)) return 'mp3';
    } catch { /* geçersiz adres */ }
    return url ? 'web' : 'yt';
  };

  let audioDialog = null;
  const openAudio = (song) => {
    if (SongLock.refuse(song.id)) return;
    if (!audioDialog) {
      audioDialog = document.createElement('dialog');
      audioDialog.id = 'audioDialog';
      audioDialog.innerHTML = `
        <header class="dlg-head"><h3 id="auTitle"></h3>
          <button type="button" class="btn icon" data-close aria-label="Kapat"><svg class="i" aria-hidden="true"><use href="#i-close"/></svg></button></header>
        <div class="dlg-body">
          <div class="seg" id="auKinds"></div>
          <label>Link<input id="auUrl" type="url" inputmode="url" maxlength="2000" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://…"></label>
          <div class="au-tools"><button type="button" id="auPaste" class="btn">Panodan yapıştır</button><button type="button" id="auSearch" class="btn">Ara</button></div>
          <p class="hint" id="auHint"></p>
        </div>
        <footer class="dlg-foot">
          <button type="button" id="auDelete" class="btn danger">Linki sil</button>
          <span class="spacer"></span>
          <button type="button" class="btn" data-close>Vazgeç</button>
          <button type="button" id="auSave" class="btn accent">Kaydet</button>
        </footer>`;
      document.body.append(audioDialog);
      audioDialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => audioDialog.close(); });
    }
    let kind = kindOf(song.referenceUrl);
    const current = () => AUDIO_KINDS.find((k) => k.id === kind);
    const paint = () => {
      $('auKinds').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
      $('auHint').textContent = current().hint;
      $('auSearch').hidden = !current().search;
      $('auSearch').textContent = `${current().label}'da ara`;
    };
    $('auTitle').textContent = song.referenceUrl ? 'Linki değiştir' : song.title;
    $('auKinds').replaceChildren(...AUDIO_KINDS.map((k) => {
      const b = el('button', 'btn au-kind');
      b.type = 'button';
      b.dataset.k = k.id;
      b.append(UI.icon(k.icon), k.label);
      b.onclick = () => { kind = k.id; paint(); $('auUrl').focus(); };
      return b;
    }));
    $('auUrl').value = song.referenceUrl || '';
    $('auDelete').hidden = !song.referenceUrl;
    $('auDelete').onclick = () => {
      const now = Store.get(song.id);
      audioDialog.close();
      if (!now) return;
      Store.upsert({ ...now, referenceUrl: '' });
      render();
      toast('Link silindi');
    };
    $('auPaste').onclick = async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) { toast('Panoda link yok'); return; }
        $('auUrl').value = text;
        kind = kindOf(Plays.link(text));
        paint();
      } catch { toast('Yapıştırma izni yok. Kutuya uzun basıp yapıştır'); }
    };
    $('auSearch').onclick = () => {
      const q = `${song.title} ${song.artist}`.trim();
      window.open(current().search(q), '_blank', 'noopener,noreferrer');
    };
    const save = () => {
      const url = Plays.link($('auUrl').value);
      if (!url) { toast('Geçerli bir link yapıştır'); $('auUrl').focus(); return; }
      const now = Store.get(song.id);
      audioDialog.close();
      if (!now) return;
      Store.upsert({ ...now, referenceUrl: url });
      render();
      toast('Link kaydedildi');
    };
    $('auSave').onclick = save;
    $('auUrl').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    paint();
    audioDialog.showModal();
  };

  const card = (song, snippet, number) => {
    const li = el('li', 'song-item');
    li.dataset.id = song.id;
    const btn = el('button', 'card');
    btn.type = 'button';
    const main = el('span', 'card-main');
    const title = el('span', 'card-title', song.title);
    if (number) title.prepend(el('span', 'card-num', `${number}. `));
    const by = el('span', 'card-artist', song.artist);
    main.append(title, by);
    if (snippet) main.append(el('span', 'card-snippet', `“${snippet}”`));
    const badges = el('span', 'badges');
    badges.append(el('span', 'badge', song.rhythm));
    if (category) badges.append(el('span', 'badge played', Plays.ago(song)));
    const mark = Marks.get(song.id);
    if (mark) badges.append(el('span', 'badge mark', mark === 'new' ? 'Yeni' : 'Güncellendi'));
    if (MyNotes.get(song.id)) badges.append(el('span', 'badge', 'Notun var'));
    main.append(badges);
    // Ton karosu: uzun yazımlar ("Re Minör") harfe çevrilir
    const found = song.key.length > 4 ? Karar.parse(song.key) : null;
    const tile = el('span', 'key-tile', found
      ? Music.noteName(found.pc, Music.flatsFor(found.pc, found.minor)) + (found.minor ? 'm' : '')
      : song.key || '♪');
    if (!song.key) tile.setAttribute('aria-hidden', 'true');
    btn.append(tile, main);
    btn.onclick = (e) => {
      if (held && e.detail) { held = false; return; }
      Stage.open(song.id);
    };
    longPress(btn, song.id);
    if (!Store.settings.live) btn.setAttribute('aria-description', 'Seçenekler için basılı tut');
    const slide = el('div', 'song-slide');
    li.append(slide);
    slide.append(btn);
    if (!Store.settings.live) {
      const pe = el('div', 'sw-panel sw-edit');
      pe.append(UI.icon('edit'), el('span', '', 'Düzenle'));
      const pd = el('div', 'sw-panel sw-del');
      pd.append(UI.icon('trash'), el('span', '', 'Sil'));
      li.prepend(pe, pd);
      swipe(li, slide, btn, song);
    }
    if (song.referenceUrl) {
      const yt = /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)$/i.test(new URL(song.referenceUrl).hostname);
      const link = el('a', 'btn listen' + (yt ? ' yt' : ''));
      link.href = song.referenceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('aria-label', yt ? `${song.title}: YouTube'da aç` : `${song.title}: dinle`);
      link.title = yt ? 'YouTube' : 'Dinle';
      link.append(UI.icon(yt ? 'youtube' : 'headphones'));
      btn.classList.add('has-link');
      // Uzun basınca değiştir/sil penceresi; kısa dokunuş linki açar
      let timer = 0;
      let long = false;
      const stop = () => { clearTimeout(timer); };
      link.addEventListener('pointerdown', () => { long = false; stop(); timer = setTimeout(() => { long = true; openAudio(song); }, 550); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => link.addEventListener(t, stop));
      link.addEventListener('click', (e) => { if (long) { e.preventDefault(); long = false; } });
      link.addEventListener('contextmenu', (e) => { e.preventDefault(); });
      slide.append(link);
    } else if (!Store.settings.live) {
      const add = el('button', 'btn listen add');
      add.type = 'button';
      add.setAttribute('aria-label', `${song.title}: link ekle`);
      add.title = 'Link ekle';
      add.append(UI.icon('music-plus'));
      add.onclick = () => openAudio(song);
      btn.classList.add('has-link');
      slide.append(add);
    }
    return li;
  };

  const arrange = (songs) => {
    const { sort } = Store.settings;
    if (sort === 'stale') songs.sort((a, b) => Plays.last(a) - Plays.last(b));
    if (sort === 'most') songs.sort((a, b) => b.playHistory.length - a.playHistory.length);
    if (sort === 'az') songs.sort((a, b) => a.title.localeCompare(b.title, 'tr'));
    return songs; // varsayılan: Store.list sırası (liste sırası ya da ada göre)
  };

  // Sahnedeki önceki/sonraki, ekrandaki liste sırasını izler
  const order = () => arrange(Store.list(category).filter(byArtist).filter((s) => tone === null || Karar.of(s) === tone)).map((s) => s.id);

  let tonesOpen = false;
  const showToneButton = () => {
    const name = Karar.LABELS.find(([pc]) => pc === tone)?.[1].split(' ')[0];
    const btn = $('btnTone');
    btn.textContent = `${name || 'Ton'} ▾`;
    btn.classList.toggle('on', tone !== null);
    btn.setAttribute('aria-expanded', String(tonesOpen));
    $('tones').hidden = !tonesOpen;
  };

  const renderTones = (songs) => {
    const counts = new Array(12).fill(0);
    songs.forEach((s) => { const pc = Karar.of(s); if (pc !== null) counts[pc]++; });
    const button = (pc, label) => {
      const btn = el('button', 'tone' + (pc !== null && !counts[pc] ? ' none' : ''), pc === null ? label : `${label} · ${counts[pc]}`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(tone === pc));
      btn.onclick = () => { tone = tone === pc ? null : pc; renderList(); };
      return btn;
    };
    const bar = $('tones');
    const left = bar.scrollLeft;
    bar.replaceChildren(button(null, 'Tüm Tonlar'), ...Karar.LABELS.map(([pc, label]) => button(pc, label)));
    bar.scrollLeft = left;
    showToneButton();
  };

  const renderWebSearch = () => {
    const text = $('search').value.trim();
    const link = $('webSearch');
    link.hidden = !text;
    if (text) link.href = `https://www.google.com/search?q=${encodeURIComponent(text + ' akor')}`;
  };

  // Sanatçı süzgeci etiketi ve aramada sanatçı önerileri
  const renderArtistBar = (query) => {
    const bar = $('artistBar');
    const rows = [];
    if (artist) {
      const n = new Set(Store.list('').filter(byArtist).map(Util.twinKey)).size;
      const row = el('div', 'artist-row on');
      const label = el('span', '', `Sanatçı: ${artistName} · ${n} şarkı`);
      const x = el('button', 'btn', 'Kaldır ✕');
      x.type = 'button';
      x.setAttribute('aria-label', 'Sanatçı süzgecini kaldır');
      x.onclick = () => setArtist('');
      row.append(label, x);
      rows.push(row);
    } else if (query) {
      const found = new Map();
      Store.list('').forEach((s) => {
        const key = fold(s.artist).trim().replace(/\s+/g, ' ');
        if (key && key.includes(query)) found.set(key, { name: s.artist.trim(), n: (found.get(key)?.n || 0) + 1 });
      });
      [...found.values()].slice(0, 3).forEach((a) => {
        const btn = el('button', 'artist-row', `Sanatçı: ${a.name} · ${a.n} şarkı`);
        btn.type = 'button';
        btn.onclick = () => setArtist(a.name);
        rows.push(btn);
      });
    }
    bar.replaceChildren(...rows);
    bar.hidden = !rows.length;
  };

  const renderList = () => {
    renderWebSearch();
    const members = Store.list(category);
    if (reordering && (!category || Store.settings.live || Store.settings.sort !== 'default' || members.length < 2)) reordering = false;
    renderSetBar(members);
    $('songList').classList.toggle('reordering', reordering);
    // Numaralar her başlıkta 1'den başlar; şarkının bölüm rengi kenar şeridi olur
    const numbers = new Map();
    const colors = new Map();
    const rows = category ? Store.rows(category) : [];
    const hasHeads = rows.some((r) => r.head);
    if (category && Store.settings.sort === 'default') {
      let n = 0;
      let color = '';
      rows.forEach((r) => {
        if (r.head) { n = 0; color = r.head.color; return; }
        numbers.set(r.song.id, ++n);
        if (color) colors.set(r.song.id, color);
      });
    }
    const query = fold($('search').value).trim().replace(/\s+/g, ' ');
    const hits = [];
    const seen = new Set();
    arrange(Store.list(category).filter(byArtist)).forEach((song) => {
      // Aynı şarkı birden fazla kayıtta/listede olsa da ana sayfada tek satır
      if (!category) {
        const k = Util.twinKey(song);
        if (seen.has(k)) return;
        seen.add(k);
      }
      const hit = match(song, query);
      if (hit) hits.push({ song, snippet: hit.snippet });
    });
    if (query && !reordering) hits.sort((a, b) => relevance(a.song, query) - relevance(b.song, query));
    renderTones(hits.map((h) => h.song));
    renderArtistBar(query);
    const paint = (li, id) => { if (colors.has(id)) li.classList.add(`sec-${colors.get(id)}`); return li; };
    const flat = Boolean(query) || tone !== null || Store.settings.sort !== 'default' || Boolean(artistName);
    let cards;
    if (reordering) {
      let n = 0;
      cards = rows.map((r, i) => {
        if (r.head) { n = 0; return headReorderItem(r.head, i, rows.length); }
        return paint(reorderItem(r.song, i, rows.length, ++n), r.song.id);
      });
    } else if (category && hasHeads && !flat) {
      cards = [];
      const hitOf = new Map(hits.map((h) => [h.song.id, h]));
      const groups = [];
      rows.forEach((r) => {
        if (r.head) groups.push({ head: r.head, songs: [] });
        else {
          if (!groups.length) groups.push({ head: null, songs: [] });
          groups[groups.length - 1].songs.push(r.song);
        }
      });
      groups.forEach((g) => {
        if (g.head) cards.push(headItem(g.head, g.songs.length));
        if (g.head && isFolded(g.head)) return;
        g.songs.forEach((song) => {
          const h = hitOf.get(song.id);
          if (h) cards.push(paint(card(song, h.snippet, numbers.get(song.id)), song.id));
        });
      });
    } else {
      cards = hits.filter((h) => tone === null || Karar.of(h.song) === tone).map((h) => paint(card(h.song, h.snippet, numbers.get(h.song.id)), h.song.id));
    }
    $('songList').replaceChildren(...cards);
    const empty = $('emptyState');
    empty.hidden = cards.length > 0;
    empty.textContent = query ? 'Eşleşen şarkı yok.'
      : tone !== null ? 'Bu tonda şarkı yok.'
      : category ? (Store.settings.live ? 'Bu listede şarkı yok.' : 'Bu listede şarkı yok. “+ Şarkı Seç” ile ekle.')
      : 'Henüz şarkı yok.';
  };

  const render = () => { renderChips(); renderList(); };

  /* Sahneden listeye dönüş: arama ve ton filtresi kalkar, gelinen şarkı ekrana getirilir */
  const goTo = (name) => {
    category = name;
    remember();
    reordering = false;
    tone = null;
    tonesOpen = false;
    clearSearch();
  };
  const reveal = (id) => {
    const item = [...$('songList').children].find((li) => li.dataset.id === id);
    if (!item) return;
    item.scrollIntoView({ block: 'center' });
    item.querySelector('.card').focus({ preventScroll: true });
  };

  /* ---- Prova / Sahne modu ---- */
  const HOLD_MS = 1000; // Sahneden yanlışlıkla çıkılmasın
  const applyMode = () => {
    const { live } = Store.settings;
    document.body.classList.toggle('live', live);
    $('btnLive').setAttribute('aria-pressed', String(live));
    $('btnRehearse').setAttribute('aria-pressed', String(!live));
  };
  const setLive = (live) => {
    if (Store.settings.live === live) return;
    Store.settings.live = live;
    Store.save();
    applyMode();
    render();
    toast(live ? 'Sahne modu: düzenleme kapalı' : 'Prova modu');
    if (typeof Sync !== 'undefined') Sync.onMode();
    // Sahnedeyken gelen paylaşım şimdi açılır
    if (!live) Importer.resume();
  };
  const initMode = () => {
    const back = $('btnRehearse');
    let timer = 0;
    let held = false;
    const cancel = () => { clearTimeout(timer); back.classList.remove('holding'); };
    $('btnLive').onclick = () => { held = false; setLive(true); };
    let x = 0;
    let y = 0;
    back.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 12) cancel(); });
    back.addEventListener('pointerdown', (e) => {
      cancel();
      held = false;
      if (e.button || !Store.settings.live) return;
      x = e.clientX;
      y = e.clientY;
      back.classList.add('holding');
      timer = setTimeout(() => { held = true; cancel(); setLive(false); }, HOLD_MS);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => back.addEventListener(type, cancel));
    back.addEventListener('contextmenu', (e) => e.preventDefault());
    back.onclick = (e) => {
      if (held && e.detail) { held = false; return; }
      if (!Store.settings.live) return;
      // Klavyeyle basılı tutulamaz: onay sorulur
      if (e.detail === 0) { if (confirm('Prova moduna dönülsün mü?')) setLive(false); } else toast('Provaya dönmek için 1 saniye basılı tut');
    };
    applyMode();
  };

  const init = () => {
    initMenu();
    initActions();
    initMode();
    $('btnTone').onclick = () => {
      tonesOpen = !tonesOpen;
      if (reordering) { reordering = false; renderList(); } else showToneButton();
    };
    $('search').addEventListener('input', () => { reordering = false; renderList(); });
    $('btnReorder').onclick = toggleReorder;
    $('btnAddHead').onclick = () => addHeadDialog(null);
    $('moveClose').onclick = () => $('moveDialog').close();
    $('listPick').onclick = openListDialog;
    $('btnListNew').onclick = newList;
    $('listDialog').querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => $('listDialog').close(); });
    $('btnPick').onclick = () => BulkPicker.open(category);
    $('btnShareList').onclick = () => Sync.shareList(category);
    $('sort').value = Store.settings.sort;
    const sorted = () => $('sort').parentElement.classList.toggle('on', Store.settings.sort !== 'default');
    $('sort').onchange = (e) => { Store.settings.sort = e.target.value; Store.save(); sorted(); renderList(); };
    sorted();
    $('btnNew').onclick = () => Editor.open(null, category);
  };

  return { init, render, order, goTo, reveal, setArtist, get category() { return category; } };
})();

/* ================= KeyAsk (ton değişince ne yapılsın) ================= */
// 'chords' = akorları da çevir, 'label' = yalnızca tonu düzelt, null = vazgeç
const askKeyChange = (from, to, lyrics) => new Promise((resolve) => {
  const dialog = Util.$('keyDialog');
  const already = Karar.parse(Music.detectKey(lyrics))?.pc === Karar.parse(to)?.pc;
  Util.$('keyQuestion').textContent = already
    ? `Ton ${from} → ${to}. Akorlar zaten ${to} tonunda görünüyor; büyük olasılıkla yalnızca ton düzeltilmeli.`
    : `Ton ${from} → ${to}. Akorlar ne olsun?`;
  const [move, label] = [...dialog.querySelectorAll('button')];
  move.classList.toggle('accent', !already);
  label.classList.toggle('accent', already);
  move.autofocus = !already;
  label.autofocus = already;
  dialog.returnValue = '';
  dialog.addEventListener('close', () => resolve(dialog.returnValue || null), { once: true });
  dialog.showModal();
});

/* ================= Editor (ekle / düzenle) ================= */
const Editor = (() => {
  const { $, el, toast } = Util;
  let editing = null;
  let initial = '';
  let images = [];      // formdaki görsel id'leri
  let added = new Map(); // henüz kaydedilmemiş görseller
  let busy = false;
  let session = 0;      // her açılışta artar
  let plays = [];       // formdaki çalınma geçmişi
  const DRAFT = 'repertone_draft';
  const TEXT = ['title', 'artist', 'key', 'startKey', 'referenceUrl', 'rhythm', 'bpm', 'capo', 'duration', 'notes', 'newCategory', 'lyrics', 'scrollSpeed'];

  const form = () => $('songForm');
  const field = (name) => form().elements.namedItem(name);
  const snapshot = () => JSON.stringify([...new FormData(form()), images, plays]);
  const showSpeed = () => { $('formSpeedVal').textContent = Speed.fromSlider(field('scrollSpeed').value); };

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

  const showPlays = () => {
    $('formPlaysBox').hidden = !editing;
    $('formPlays').replaceChildren(...(plays.length ? [...plays].reverse().map((iso) => {
      const row = el('li');
      const del = el('button', 'btn icon');
      del.type = 'button';
      del.append(UI.icon('close'));
      del.setAttribute('aria-label', `${Plays.format(iso)} kaydını sil`);
      del.onclick = () => { plays = plays.filter((p) => p !== iso); showPlays(); saveDraft(); };
      row.append(el('span', '', Plays.format(iso)), del);
      return row;
    }) : [el('li', 'hint', 'Henüz çalınmadı.')]));
  };

  // OCR sonucu sözlerin sonuna eklenir; "Geri al" ile dönülebilir
  const insertText = (lyrics, key) => {
    const box = field('lyrics');
    const before = box.value;
    const next = [before.trimEnd(), lyrics].filter(Boolean).join('\n\n');
    box.value = next.slice(0, Store.MAX_LYRICS);
    setUndo(before);
    if (!field('key').value && key) field('key').value = guessedKey = key;
    saveDraft();
    return next.length <= Store.MAX_LYRICS;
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
  let guessedKey = '';

  const setUndo = (value) => {
    beforeConvert = value;
    guessedKey = '';
    $('btnUndoConvert').hidden = value === null;
  };

  const convertAll = () => {
    const box = field('lyrics');
    const result = ChordSheet.convert(box.value);
    if (!result.count) { toast('Çevrilecek akor satırı bulunamadı'); return; }
    if (result.text.length > Store.MAX_LYRICS) { toast('Sözler çok uzun, çevrilemedi'); return; }
    setUndo(box.value);
    box.value = result.text;
    announce('Akorlar çevrildi, kontrol et');
    saveDraft();
  };

  // Akor bulunduysa akorları aç, boş Ton alanını doldur ve bildir
  const announce = (fallback) => {
    const lyrics = field('lyrics').value;
    const total = Music.chordsIn(lyrics).length;
    if (!total) { if (fallback) toast(fallback); return false; }
    Store.settings.chords = true;
    Store.save();
    if (!field('key').value.trim()) {
      field('key').value = Music.detectKey(lyrics);
      guessedKey = field('key').value;
    }
    toast(`${total} akor algılandı · Ton: ${field('key').value || '?'}`);
    saveDraft();
    return true;
  };

  const findKey = () => {
    const found = Music.detectKey(ChordSheet.convert(field('lyrics').value).text);
    if (!found) { toast('Sözlerde akor yok'); return; }
    field('key').value = found;
    saveDraft();
    toast(`Bulunan ton: ${found}`);
  };

  // İmleç satır başındaysa not o satırın üstüne, değilse altına girer
  const addNote = () => {
    const text = $('noteText').value.replace(/[\[\]|\r\n]/g, ' ').trim();
    if (!text) { $('noteText').focus(); return; }
    const box = field('lyrics');
    const { value, selectionStart: pos } = box;
    const tag = `[Not|${text}]`;
    const start = pos ? value.lastIndexOf('\n', pos - 1) + 1 : 0;
    let end = value.indexOf('\n', pos);
    if (end < 0) end = value.length;
    const before = pos === start;
    const at = before ? start : end;
    const piece = !value ? tag : before && start < value.length ? `${tag}\n` : `${at && value[at - 1] !== '\n' ? '\n' : ''}${tag}`;
    if (value.length + piece.length > Store.MAX_LYRICS) { toast('Sözler çok uzun'); return; }
    setUndo(null);
    box.value = value.slice(0, at) + piece + value.slice(at);
    box.selectionStart = box.selectionEnd = at + piece.length;
    showNoteRow(false);
    saveDraft();
    toast('Not eklendi');
  };

  const showNoteRow = (on) => {
    $('noteRow').hidden = !on;
    $('noteText').value = '';
    if (on) $('noteText').focus();
  };

  const onPaste = (event) => {
    const pasted = event.clipboardData?.getData('text/plain') || '';
    const result = ChordSheet.convert(pasted);
    if (!result.count || !pasted.trim().includes('\n')) {
      // Zaten [Am] biçiminde yapıştırılan akorlar da algılansın
      if (Music.chordsIn(pasted).length) setTimeout(() => announce(), 0);
      return;
    }
    const box = field('lyrics');
    const { value, selectionStart: a, selectionEnd: b } = box;
    if (value.length - (b - a) + result.text.length > Store.MAX_LYRICS) return;
    event.preventDefault();
    setUndo(value.slice(0, a) + pasted + value.slice(b));
    box.value = value.slice(0, a) + result.text + value.slice(b);
    box.selectionStart = box.selectionEnd = a + result.text.length;
    announce();
    saveDraft();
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
      plays,
    };
    try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch { /* dolu */ }
  };

  const restore = () => {
    const draft = readDraft();
    if (!draft?.values || Store.settings.live) return false;
    open(draft.id && Store.get(draft.id) ? draft.id : null);
    TEXT.forEach((n) => { field(n).value = draft.values[n] ?? ''; });
    $('formCats').querySelectorAll('input').forEach((box) => { box.checked = (draft.cats || []).includes(box.value); });
    images = [...(draft.images || [])];
    showImages();
    if (draft.plays) { plays = Plays.clean(draft.plays); showPlays(); }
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
    if (Store.settings.live) { toast('Sahne modunda ekleme ve düzenleme kapalı'); return; }
    if (id && SongLock.refuse(id)) return;
    session++;
    busy = false;
    editing = id ? Store.get(id) : null;
    const song = editing || { scrollSpeed: 3, categories: presetCategory ? [presetCategory] : [] };
    form().reset();
    $('formTitle').textContent = editing ? 'Şarkıyı Düzenle' : 'Yeni Şarkı';
    $('btnDelete').hidden = !editing;
    ['title', 'artist', 'key', 'startKey', 'referenceUrl', 'rhythm', 'bpm', 'notes', 'lyrics', 'scrollSpeed'].forEach((n) => {
      field(n).value = song[n] ?? '';
    });
    field('scrollSpeed').value = Speed.toSlider(song.scrollSpeed);
    field('capo').value = song.capo || '';
    field('duration').value = Util.formatDuration(song.duration);
    $('formCats').replaceChildren(...Store.lists.map((c) => {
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
    plays = [...(editing?.playHistory || [])];
    showPlays();
    showNoteRow(false);
    Ocr.reset();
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
    if (Ocr.running) { toast('Sözler çıkarılıyor, bekle ya da iptal et'); return; }
    if (!$('noteRow').hidden && $('noteText').value.trim()) {
      addNote();
      if (!$('noteRow').hidden) return;
    }
    let data = new FormData(form());
    if (!String(data.get('title')).trim()) {
      toast('Şarkı adı gerekli');
      field('title').focus();
      return;
    }
    if (Util.parseDuration(data.get('duration')) === undefined) {
      toast('Süre dk:sn yazılmalı, örnek 03:45');
      field('duration').focus();
      return;
    }
    const reference = String(data.get('referenceUrl')).trim();
    if (reference && !Plays.link(reference)) {
      toast('Link geçersiz (örn. youtube.com/…)');
      field('referenceUrl').focus();
      return;
    }
    // Akorlu şarkının tonu değiştirildiyse akorlar da çevrilsin mi?
    let steps = 0;
    let moved = 0;
    const from = editing && Karar.parse(editing.key);
    const to = Karar.parse(data.get('key'));
    if (from && to && from.pc !== to.pc && Music.chordsIn(String(data.get('lyrics'))).length) {
      const mine = session;
      busy = true;
      const choice = await askKeyChange(editing.key, String(data.get('key')).trim(), String(data.get('lyrics')));
      busy = false;
      if (!choice || mine !== session || !$('songDialog').open) return;
      moved = Karar.interval(from.pc, to.pc);
      if (choice === 'chords') steps = moved;
      data = new FormData(form());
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
    const values = Object.fromEntries(['title', 'artist', 'key', 'startKey', 'referenceUrl', 'rhythm', 'bpm', 'capo', 'duration', 'notes', 'lyrics', 'scrollSpeed']
      .map((n) => [n, data.get(n)]));
    values.scrollSpeed = Speed.fromSlider(values.scrollSpeed);
    values.duration = Util.parseDuration(values.duration);
    let song = { ...(editing || {}), ...values, categories, images, playHistory: plays };
    if (moved) {
      // Eski tonla aynı olan ve elle değiştirilmeyen karar sesi de tonla birlikte taşınır
      const follows = values.startKey === editing.startKey && Karar.parse(editing.startKey)?.pc === from.pc;
      // Kullanıcı bemol/diyez yazdıysa akorlar da öyle yazılır
      const typed = String(values.key).trim().slice(1);
      const flats = /^[b♭]/.test(typed) ? true : /^[#♯]/.test(typed) ? false : Karar.flatsAfter(values.key, 0);
      const startKey = follows ? Karar.shift(editing.startKey, moved, flats) : values.startKey;
      if (steps) {
        const turned = Karar.transposeSong(
          { ...editing, lyrics: String(values.lyrics) }, steps, flats,
        );
        song = Karar.seal({ ...song, lyrics: turned.lyrics, startKey, origin: turned.origin });
      } else {
        song = { ...song, startKey, origin: null };
      }
    }
    const saved = Store.upsert(song);
    clearDraft();
    $('songDialog').close();
    Library.render();
    Stage.refresh(saved.id);
    toast('Kaydedildi');
  };

  const removeSong = () => {
    if (!editing || !confirm(`"${editing.title}" silinsin mi?`)) return;
    if (!Store.remove(editing.id)) return;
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
    $('btnFindKey').onclick = findKey;
    $('btnNote').onclick = () => showNoteRow($('noteRow').hidden);
    $('btnNoteAdd').onclick = addNote;
    $('noteText').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addNote(); }
    });
    $('btnClearLyrics').onclick = () => {
      const box = field('lyrics');
      if (!box.value) { toast('Silinecek söz yok'); return; }
      setUndo(box.value); // yanlışlıkla basılırsa "Geri al" ile döner; yeni yazınca kapanır
      box.value = '';
      saveDraft();
      box.focus();
      toast('Sözler ve akorlar silindi · Geri al ile döndürebilirsin');
    };
    $('btnUndoConvert').onclick = () => {
      field('lyrics').value = beforeConvert;
      if (guessedKey && field('key').value === guessedKey) field('key').value = '';
      setUndo(null);
      saveDraft();
    };
    field('lyrics').addEventListener('paste', onPaste);
    // Elle yazmaya başlayınca eski hale dönme kapanır (yeni yazılan kaybolmasın)
    field('lyrics').addEventListener('input', () => setUndo(null));
    const dialog = $('songDialog');
    // Kaydet / vazgeç / sil: taslak ve kullanılmayan görseller temizlenir
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      session++;
      busy = false;
      Ocr.reset();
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

  return { init, open, addFiles, restore, append, announce, insertText, get session() { return session; } };
})();

/* ================= Ocr (ekran görüntüsünden söz ve akor) ================= */
const Ocr = (() => {
  const { $, toast } = Util;
  // Yalnızca ilk kullanımda indirilir; sayfa açılışını yavaşlatmaz
  const SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  let library = null;
  let job = null; // süren iş; iptalde null olur

  const load = () => library || (library = new Promise((resolve, reject) => {
    if (window.Tesseract) { resolve(window.Tesseract); return; }
    const script = document.createElement('script');
    const fail = () => { library = null; script.remove(); reject(new Error('indirilemedi')); };
    script.src = SRC;
    script.crossOrigin = 'anonymous';
    script.onload = () => (window.Tesseract ? resolve(window.Tesseract) : fail());
    script.onerror = fail;
    document.head.append(script);
  }));

  // Gri tona çevirir, küçükse büyütür, koyu zemini ters çevirir
  const prepare = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(img.naturalWidth < 1400 ? 2 : 1, 2400 / img.naturalWidth, 8000 / img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      const picture = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const px = picture.data;
      let total = 0;
      for (let i = 0; i < px.length; i += 4) {
        px[i] = px[i + 1] = px[i + 2] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
        total += px[i];
      }
      if (total / (px.length / 4) < 128) {
        for (let i = 0; i < px.length; i += 4) px[i] = px[i + 1] = px[i + 2] = 255 - px[i];
      }
      ctx.putImageData(picture, 0, 0);
      resolve(canvas);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('görsel')); };
    img.src = url;
  });

  const tidy = (word) => word.replace(/♯/g, '#').replace(/♭/g, 'b').replace(/^[|.,:;'"‘’“”]+|[|.,:;'"‘’“”]+$/g, '');

  // Akorun yatay konumu, alttaki sözde hangi harfe denk geliyor
  const merge = (chords, words) => {
    let text = '';
    const spans = words.map((w) => {
      if (text) text += ' ';
      const start = text.length;
      text += w.text;
      return { start, length: w.text.length, x0: w.bbox.x0, x1: w.bbox.x1 };
    });
    let out = '';
    let done = 0;
    const tail = [];
    chords.forEach((c) => {
      const span = spans.find((s) => c.bbox.x0 < s.x1);
      if (!span) { tail.push(`[${c.text}]`); return; }
      const part = Math.max(0, c.bbox.x0 - span.x0) / Math.max(1, span.x1 - span.x0);
      const at = Math.max(done, span.start + Math.min(span.length - 1, Math.round(part * span.length)));
      out += `${text.slice(done, at)}[${c.text}]`;
      done = at;
    });
    return [out + text.slice(done), ...tail].join(' ');
  };

  // Tesseract satırlarını "[Am]söz" biçimine çevirir
  const assemble = (lines) => {
    const rows = lines.map((line) => {
      const words = (line.words || []).filter((w) => w.text.trim()).map((w) => ({ text: w.text.trim(), bbox: w.bbox }));
      const cleaned = words.map((w) => ({ ...w, text: tidy(w.text) })).filter((w) => w.text);
      const isChords = ChordSheet.isChordLine(cleaned.map((w) => w.text).join(' '));
      return { words: isChords ? cleaned : words, isChords, bbox: line.bbox };
    }).filter((r) => r.words.length);
    if (!rows.length) return '';
    const heights = rows.map((r) => r.bbox.y1 - r.bbox.y0).sort((a, b) => a - b);
    const height = heights[Math.floor(heights.length / 2)];
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (i && row.bbox.y0 - rows[i - 1].bbox.y1 > height * 1.6) out.push('');
      if (!row.isChords) { out.push(row.words.map((w) => w.text).join(' ')); continue; }
      const chords = row.words.filter((w) => Music.isChord(w.text));
      const extra = row.words.filter((w) => !Music.isChord(w.text)).map((w) => w.text);
      const next = rows[i + 1];
      if (next && !next.isChords && next.bbox.y0 - row.bbox.y1 < height * 1.6
        && ChordSheet.isLyric(next.words.map((w) => w.text).join(' '))) {
        out.push([merge(chords, next.words), ...extra].join(' '));
        i++;
      } else {
        out.push(row.words.map((w) => (Music.isChord(w.text) ? `[${w.text}]` : w.text)).join(' '));
      }
    }
    return out.join('\n').trim();
  };

  const show = (text, percent) => {
    $('ocrStatus').hidden = text === null;
    $('btnOcrCancel').hidden = !job;
    $('btnOcr').disabled = $('btnOcrPaste').disabled = Boolean(job);
    if (text === null) return;
    $('ocrText').textContent = percent === undefined ? text : `${text} %${Math.round(percent * 100)}`;
    $('ocrBar').hidden = percent === undefined;
    if (percent !== undefined) $('ocrBar').value = percent;
  };

  const reset = () => {
    const old = job;
    job = null;
    old?.worker?.terminate().catch(() => {});
    old?.cancel();
    show(null);
  };

  const run = async (file) => {
    if (job || !file) return;
    let cancel;
    const cancelled = new Promise((_, reject) => { cancel = () => reject(new Error('iptal')); });
    cancelled.catch(() => {});
    const mine = job = { cancel, worker: null };
    const step = (promise) => Promise.race([promise, cancelled]);
    try {
      show('Hazırlanıyor… (ilk kullanımda internet gerekir)');
      const [engine, canvas] = await step(Promise.all([load(), prepare(file)]));
      const creating = engine.createWorker(['tur', 'eng'], 1, {
        logger: (m) => {
          if (job !== mine) return;
          if (m.status === 'recognizing text') show('Okunuyor', m.progress);
          else show('Dil dosyaları yükleniyor…');
        },
        errorHandler: () => mine.cancel(),
      });
      // İptal sonradan gelirse açılan işçi de kapatılır
      creating.then((w) => { if (job !== mine) w.terminate(); }, () => {});
      mine.worker = await step(creating);
      const { data } = await step(mine.worker.recognize(canvas));
      const text = data.lines?.length ? assemble(data.lines) : ChordSheet.convert(data.text || '').text.trim();
      if (!text) toast('Görselde yazı bulunamadı');
      else if (Editor.insertText(text, Music.detectKey(text))) {
        if (!Editor.announce()) toast('Sözler eklendi, kaydetmeden kontrol et');
      }
      else toast('Sözler çok uzun, sonu kesildi');
    } catch (error) {
      if (job === mine) {
        toast(error.message === 'görsel' ? 'Görsel açılamadı' : 'Okunamadı. İnternet bağlantısını kontrol et.');
      }
    }
    if (job === mine) reset();
  };

  const fromClipboard = async () => {
    const mine = Editor.session;
    const stale = () => mine !== Editor.session || !$('songDialog').open;
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const picture = await item.getType(type);
        if (!stale()) run(picture);
        return;
      }
      toast('Panoda görsel yok');
    } catch {
      toast('Pano okunamadı, görseli "Görsel Seç" ile ekle');
    }
  };

  const init = () => {
    $('btnOcr').onclick = () => $('ocrFile').click();
    $('ocrFile').onchange = (e) => {
      const [file] = e.target.files;
      e.target.value = '';
      run(file);
    };
    $('btnOcrPaste').onclick = fromClipboard;
    $('btnOcrCancel').onclick = reset;
    // Form açıkken Ctrl+V ile görsel (metin yapıştırma etkilenmez)
    $('songDialog').addEventListener('paste', (e) => {
      const items = [...(e.clipboardData?.items || [])];
      const image = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      if (!image || e.clipboardData.getData('text/plain')) return;
      e.preventDefault();
      run(image.getAsFile());
    });
  };

  return { init, reset, assemble, get running() { return Boolean(job); } };
})();

/* ================= Scroller (otomatik kaydırma) ================= */
// Hız sürgüsünde 0 konumu 0.5 hızıdır; diğer konumlar hızın kendisidir
const Speed = {
  fromSlider: (v) => Number(v) || 0.5,
  toSlider: (speed) => (speed < 1 ? 0 : speed),
};

const Scroller = (() => {
  const HOLD_MS = 700; // elle kaydırmadan sonra bekleme
  let box, onChange, onUser;
  let running = false;
  let frame = 0;
  let speed = 3;
  let position = 0;
  let expected = 0;
  let lastTime = 0;
  let holdUntil = 0;
  let touching = false;
  let finishedAt = -10;
  let external = false; // canlı takip: kaydırmayı Stage yapar, burada yalnızca açık/kapalı durumu tutulur

  const pxPerSecond = () => (speed < 1 ? 6 * speed : 6 + (speed - 1) * 7) * (Store.settings.fontSize / 20);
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
    if (external || touching || now < holdUntil) {
      sync(); // takipçide konumu yönetici belirler (Stage.slave)
    } else {
      position += pxPerSecond() * dt;
      box.scrollTop = position;
      expected = box.scrollTop;
      if (atEnd()) { stop(); finishedAt = box.scrollTop; return; }
    }
    frame = requestAnimationFrame(tick);
  };

  const start = () => {
    const nothing = () => Util.toast('Kaydırılacak içerik yok');
    if (box.scrollHeight - box.clientHeight < 4) { nothing(); return; }
    // Sona gelip durduysa baştan başlar
    const ended = atEnd() || Math.abs(box.scrollTop - finishedAt) < 3;
    finishedAt = -10;
    running = true;
    holdUntil = 0;
    touching = false;
    onChange(true);
    // Tuşlar gizlenince ekrana sığan kısa şarkı
    if (box.scrollHeight - box.clientHeight < 4) { stop(); nothing(); return; }
    if (ended) box.scrollTop = 0;
    sync();
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  };

  const stop = () => {
    const was = running;
    running = false;
    cancelAnimationFrame(frame);
    if (was) onChange(false);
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
    resync() { if (running) sync(); },
    // Canlı takipte konum düzeltme: kullanıcı kaydırması sayılmaz
    jump(top) { box.scrollTop = top; sync(); },
    rewind() { finishedAt = -10; },
    get running() { return running; },
    init, stop,
    // Kullanıcının Başlat/Durdur'u (canlı takipte yayınlanır)
    toggle() {
      const play = !running;
      if (play) start(); else stop();
      onUser?.(play);
    },
    set listener(fn) { onUser = fn; },
    // Canlı takipten gelen komut: yeniden yayınlanmaz
    run(play) { if (play !== running) { if (play) start(); else stop(); } },
    set external(v) { external = Boolean(v); },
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
/* ---- Şarkı kilidi: kilitliyken şarkıda hiçbir kalıcı düzenleme yapılamaz; kilidi yalnızca şarkıyı kuran açar ---- */
const SongLock = {
  is: (id) => Boolean(Store.get(id)?.keyLock),
  canToggle: (id) => !(typeof Sync !== 'undefined' && Sync.isMemberCopy?.(id)),
  // Kilitliyse uyarı gösterip true döner
  refuse(id) {
    if (!this.is(id)) return false;
    Util.toast(this.canToggle(id) ? 'Şarkı kilitli. Önce kilidi aç' : 'Şarkı kilitli. Kilidi grup kurucusu açabilir');
    return true;
  },
};

const Stage = (() => {
  const { $, clamp, toast } = Util;
  const offsets = new Map(); // şarkı id -> geçici transpoze
  let currentId = null;
  let queue = [];
  let editingChords = false;
  let undoStack = [];  // geri alma yığını
  let target = null;  // { line, pos } ya da { line, chord }

  const VIEWS = { 0: 'Do', 2: 'Si♭', 9: 'Mi♭' };
  const isOpen = () => currentId !== null;
  const offset = () => offsets.get(currentId) || 0;

  /* ---- Ton kilidi: kalıcı ton değişikliği kapanır; geçici transpoze şarkı kapanınca kilitli tona döner ---- */
  const locked = (song = Store.get(currentId)) => Boolean(song?.keyLock);
  const canLock = (id = currentId) => SongLock.canToggle(id);
  const refuseLocked = () => SongLock.refuse(currentId);
  const resetLocked = () => offsets.forEach((_, id) => { if (Store.get(id)?.keyLock) offsets.delete(id); });

  /* ---- Karar sesi ---- */
  let following = false; // çalan ses karar sesi mi (karar değişince o da değişir)

  const kararBase = (song) => Karar.parse(song.startKey) || Karar.parse(song.key);

  // Ekrandaki karar: geçici transpoze dahil, 0-11 ya da null
  const kararNote = () => {
    const base = kararBase(Store.get(currentId));
    return base ? (base.pc + offset() + 120) % 12 : null;
  };

  const toneNote = () => (typeof Tone !== 'undefined' ? Tone.note : -1);

  const syncTone = () => {
    if (!currentId || !Store.get(currentId)) { following = false; return; }
    const on = toneNote() >= 0 && toneNote() === kararNote();
    if (!on) following = false;
    $('btnKararTone').setAttribute('aria-pressed', String(on));
  };

  const renderKarar = () => {
    const pc = kararNote();
    $('kararName').textContent = Karar.LABELS.find(([value]) => value === pc)?.[1] || 'Seç';
    $('btnKararTone').disabled = pc === null;
    if (following && toneNote() >= 0 && pc !== null && toneNote() !== pc) withTools((t) => t.toggleNote(pc));
    syncTone();
  };

  const playKarar = () => {
    const pc = kararNote();
    if (pc === null) return;
    following = toneNote() !== pc;
    withTools((t) => t.toggleNote(pc));
  };

  // Seçilen ses ekranda görünen karardır. Akorlu şarkıda akorların da çevrilip çevrilmeyeceği sorulur.
  const setKarar = async (pc) => {
    if (locked()) { refuseLocked(); return; }
    const id = currentId;
    let song = Store.get(id);
    const base = kararBase(song);
    const minor = base?.minor ? 'm' : '';
    const name = (n) => Music.noteName(n + 120, Music.flatsFor((n + 12) % 12, Boolean(minor))) + minor;
    const shown = kararNote();
    showPop();
    let choice = 'label';
    if (pc !== null && shown !== null && pc !== shown && Music.chordsIn(song.lyrics).length) {
      choice = await askKeyChange(name(shown), name(pc), song.lyrics);
      if (!choice || currentId !== id) return;
      song = Store.get(id);
    }
    if (choice === 'chords') {
      const steps = offset() + Karar.interval(shown, pc);
      const next = Karar.transposeSong(song, steps);
      // Karar yalnızca "karar tonu"ndan geliyorsa seçilen adla yazılır
      if (next.startKey || !next.key) next.startKey = name(pc);
      if (!Store.upsert(Karar.seal(next))) return;
      offsets.delete(id);
      toast(`Akorlar ${name(pc)} tonuna çevrildi`);
    } else {
      const startKey = pc === null ? '' : name(pc - offset());
      const next = { ...song, startKey };
      // "Yalnızca tonu düzelt": Ton, karar ile uyuşuyorsa o da düzeltilir
      if (pc !== null && shown !== null && pc !== shown && Music.chordsIn(song.lyrics).length
        && Karar.parse(song.key)?.pc === base?.pc) next.key = Karar.shift(song.key, Karar.interval(shown, pc));
      if (!Store.upsert(next)) return;
      toast(pc === null ? 'Karar, şarkının tonundan alınacak' : 'Karar sesi kaydedildi');
    }
    render();
  };

  const restoreOriginal = () => {
    if (locked()) { refuseLocked(); return; }
    if (!Store.upsert(Karar.restoreSong(Store.get(currentId)))) return;
    offsets.delete(currentId);
    showPop();
    render();
    toast('Orijinal tona geri alındı');
  };

  const originalButton = () => {
    const b = Util.el('button', 'btn wide', 'Orijinal tona geri al');
    b.type = 'button';
    b.onclick = restoreOriginal;
    return b;
  };

  const fillKararPop = () => {
    const button = (text, pc, className) => {
      const b = Util.el('button', `btn ${className}`, text);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(pc !== null && pc === kararNote()));
      b.onclick = () => setKarar(pc);
      return b;
    };
    const order = [9, 10, 11, 0, 1, 2, 3, 4, 5, 6, 7, 8];
    $('popKarar').replaceChildren(
      ...order.map((pc) => button(Karar.LABELS.find(([v]) => v === pc)[1], pc, '')),
      button('Tondan al', null, 'wide'),
      ...(Karar.originOf(Store.get(currentId)) && !locked() ? [originalButton()] : []),
    );
  };

  // Listenin içinden açıldıysa o liste; "Tümü"den açıldıysa şarkının listeleri; listesizse ana sayfa
  const renderBack = (song) => {
    const from = Library.category;
    const all = [...new Set(Store.list('').filter((x) => Util.twinKey(x) === Util.twinKey(song)).flatMap((x) => x.categories))];
    const names = from && all.includes(from) ? [from] : all;
    const chips = names.filter(Boolean).map((name) => {
      const c = Util.el('button', 'list-chip', name);
      c.type = 'button';
      c.onclick = (e) => { e.stopPropagation(); backTo(name); };
      return c;
    });
    $('stLists').replaceChildren(...chips);
    $('stLists').hidden = !chips.length;
    $('stBack').replaceChildren(...(names.length ? names : ['']).map((name) => {
      const btn = Util.el('button', 'btn wide');
      btn.type = 'button';
      UI.label(btn, name ? 'list' : 'back', name ? `Listeye Git: ${name}` : 'Ana Sayfa');
      btn.onclick = () => backTo(name);
      return btn;
    }));
  };

  const backTo = (name) => {
    const id = currentId;
    Library.goTo(name);
    // Geri dönüşte tarayıcı eski kaydırma yerini geri yükler; şarkı ondan sonra gösterilir
    window.addEventListener('popstate', () => setTimeout(() => Library.reveal(id)), { once: true });
    const back = Boolean(history.state?.song);
    close();
    if (!back) Library.reveal(id);
  };

  const render = () => {
    const song = Store.get(currentId);
    const steps = offset();
    const index = queue.indexOf(currentId);

    $('stTitle').textContent = song.title;
    const key = Karar.shift(song.key, steps);
    $('stKey').textContent = (song.keyLock ? '🔒 ' : '') + (key || (steps > 0 ? `+${steps}` : steps || 'Ton'));
    $('stSub').textContent = [
      song.rhythm,
      song.bpm && `${song.bpm} BPM`,
      song.capo && `Capo ${song.capo}`,
      steps && `Transpoze ${steps > 0 ? '+' : ''}${steps}`,
      Store.settings.chords && Store.settings.view && `Akorlar ${VIEWS[Store.settings.view]} çalgıya göre`,
      queue.length > 1 && `${index + 1}/${queue.length}`,
      song.artist,
    ].filter(Boolean).join(' · ');
    $('stArtist').hidden = !song.artist.trim();
    $('stArtist').textContent = song.artist.trim() ? `♪ ${song.artist.trim()} · şarkılarını sırala` : '';
    $('stNotes').textContent = song.notes;
    $('stNotes').hidden = !song.notes;
    const mine = MyNotes.get(song.id);
    $('stMyNote').textContent = mine ? `Notum: ${mine}` : '+ Kişisel not';
    $('stMyNote').classList.toggle('empty', !mine);
    renderBack(song);
    if (editingChords) ChordEditor.render($('stLyrics'), song.lyrics);
    else {
      const shift = steps + Store.settings.view; // çalgı görünümü yalnızca akor yazımını kaydırır
      Music.renderLyrics($('stLyrics'), song.lyrics, shift, Karar.flatsAfter(song.key || song.startKey, shift));
    }
    // Görseller yalnızca değişince yeniden çizilir (kaydırma yeri bozulmasın)
    const box = $('stImages');
    if (box.dataset.ids !== song.images.join()) {
      box.dataset.ids = song.images.join();
      box.replaceChildren(...song.images.map((id) => Images.element(id)));
    }

    renderKarar();
    $('btnSaveKey').hidden = !steps || locked(song);
    // Ton kutusu (− Am +) yalnızca akorlar açıkken
    document.querySelector('.transpose').hidden = !Store.settings.chords;
    $('stListen').hidden = !song.referenceUrl;
    if (song.referenceUrl) $('stListen').href = song.referenceUrl; else $('stListen').removeAttribute('href');
    $('btnPrev').disabled = index <= 0;
    $('btnNext').disabled = index < 0 || index >= queue.length - 1;
    applySettings();
  };

  const applySettings = () => {
    const { fontSize, chords } = Store.settings;
    document.documentElement.style.setProperty('--lyric-size', fontSize + 'px');
    $('stLyrics').classList.toggle('hide-chords', !chords && !editingChords);
    $('btnChords').setAttribute('aria-pressed', String(chords));
    const { view } = Store.settings;
    $('btnInstr').hidden = !chords;
    $('btnInstr').textContent = `Çalgı: ${VIEWS[view]}`;
    $('btnInstr').setAttribute('aria-label', `Akor görünümü: ${VIEWS[view]}. Değiştirmek için dokun`);
  };

  const POPS = [['btnFont', 'popFont'], ['btnMore', 'popMore'], ['stKey', 'popKey'], ['btnKarar', 'popKarar']];

  const showPop = (openId) => {
    POPS.forEach(([button, pop]) => {
      $(pop).hidden = pop !== openId;
      $(button).setAttribute('aria-expanded', String(pop === openId));
    });
  };

  /* ---- Görünüm: şarkı öne çıksın ----
     compact: aşağı inince üst bölüm tek satır. immersive: çalarken üst ve alt tamamen gizli. */
  const REVEAL_MS = 4000;
  let revealTimer = 0;
  let lastTop = 0;
  let userScrollAt = -Infinity;

  // Menü gizlenip açılırken okunan satır yerinde kalsın
  const keepLine = (change) => {
    const box = $('stScroll');
    const sheet = box.querySelector('.sheet');
    const before = sheet.getBoundingClientRect().top;
    change($('stageView').classList);
    const delta = sheet.getBoundingClientRect().top - before;
    if (delta) box.scrollTop += delta;
    lastTop = box.scrollTop;
    Scroller.resync();
  };

  const setCompact = (compact) => keepLine((c) => c.toggle('compact', compact));
  const immersive = () => $('stageView').classList.contains('immersive');

  const bars = () => [...$('stageView').querySelectorAll('.stage-top, .stage-bottom, .tools-fab')];
  let pressing = false;

  const hideControls = () => {
    clearTimeout(revealTimer);
    showPop();
    // Gizlenecek tuştaki odak şarkıya geçer
    if (bars().some((bar) => bar.contains(document.activeElement))) $('stScroll').focus({ preventScroll: true });
    keepLine((c) => c.add('immersive', 'compact'));
  };

  // Açık kutu ya da pencere varken tuşlar gizlenmez
  const armHide = () => {
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => {
      if (!Scroller.running) return;
      const busy = pressing || document.querySelector('dialog[open]') || POPS.some(([, pop]) => !$(pop).hidden)
        || bars().some((bar) => bar.querySelector(':focus-visible'));
      if (busy) armHide();
      else hideControls();
    }, REVEAL_MS);
  };

  const reveal = () => {
    keepLine((c) => c.remove('immersive'));
    armHide();
  };

  const onPlayState = (playing) => {
    clearTimeout(revealTimer);
    if (playing) { hideControls(); return; }
    const box = $('stScroll');
    const atTop = box.scrollTop < 40;
    keepLine((c) => {
      c.remove('immersive');
      if (atTop) c.remove('compact');
    });
    if (atTop) box.scrollTop = lastTop = 0;
  };

  const initView = () => {
    const box = $('stScroll');
    const touched = () => { userScrollAt = performance.now(); };
    ['touchstart', 'touchmove', 'wheel'].forEach((type) => box.addEventListener(type, touched, { passive: true }));
    box.addEventListener('scroll', () => {
      const top = box.scrollTop;
      const down = top > lastTop + 2;
      // Çok yavaş sürüklemede de birikim sayılsın
      if (Math.abs(top - lastTop) > 2) lastTop = top;
      if (Scroller.running || editingChords) return;
      const view = $('stageView').classList;
      // En başa dönüş her yolla (parmak, klavye, kaydırma çubuğu) başlığı açar
      if (view.contains('compact')) {
        if (top <= 2) view.remove('compact');
        return;
      }
      // Parmak savurması bitene kadar (1,5 sn) kullanıcı kaydırması sayılır
      if (performance.now() - userScrollAt > 1500) return;
      const head = box.offsetTop;
      // Kısa şarkıda üst bölüm oynamasın
      if (down && top > head + 40 && box.scrollHeight - box.clientHeight > head * 2 + 80) {
        showPop();
        setCompact(true);
      }
    }, { passive: true });
    // Çalarken ilk dokunuş yalnızca tuşları getirir
    box.addEventListener('click', (e) => {
      if (!Scroller.running || !immersive()) return;
      e.preventDefault();
      e.stopPropagation();
      reveal();
    }, true);
    const rearm = () => { if (Scroller.running && !immersive()) armHide(); };
    ['pointerdown', 'input', 'keydown', 'focusin'].forEach((type) => $('stageView').addEventListener(type, rearm));
    $('stageView').addEventListener('pointerdown', (e) => { pressing = Boolean(e.target.closest('.stage-top, .stage-bottom')); });
    ['pointerup', 'pointercancel'].forEach((type) => window.addEventListener(type, () => { pressing = false; rearm(); }));
    const title = $('stageView').querySelector('.stage-info');
    const expand = () => { if ($('stageView').classList.contains('compact')) setCompact(false); };
    title.addEventListener('click', expand);
    title.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      expand();
    });
  };

  /* ---- Akor düzenleme ---- */
  const setEditing = (on) => {
    editingChords = on;
    if (on) $('stageView').classList.remove('compact', 'immersive');
    undoStack = [];
    $('stageView').classList.toggle('chord-edit', on);
    $('btnUndo').disabled = true;
    if ($('chordDialog').open) $('chordDialog').close();
  };

  const startChordEdit = () => {
    if (locked()) { refuseLocked(); return; }
    Scroller.stop();
    showPop();
    offsets.delete(currentId); // düzenleme orijinal tonda yapılır
    setEditing(true);
    render();
    toast('Akora ya da heceye dokun');
  };

  const finishChordEdit = () => { setEditing(false); render(); };

  const writeLyrics = (lyrics) => {
    if (locked()) { refuseLocked(); return; }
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
    let ids = Library.order();
    if (!ids.includes(id)) ids = Store.list('').map((s) => s.id);
    return ids;
  };

  const load = (id) => {
    const song = Store.get(id);
    Scroller.stop();
    showPop();
    setEditing(false);
    resetLocked();
    withTools((t) => { t.close(); t.useSong(song); });
    currentId = id;
    if (typeof Sync !== 'undefined') Sync.onSong(id);
    Marks.set(id, ''); // şarkı görüldü: Yeni / Güncellendi kalkar
    Scroller.speed = song.scrollSpeed;
    $('speed').value = Speed.toSlider(song.scrollSpeed);
    $('speedVal').textContent = song.scrollSpeed;
    render();
    // Yeni şarkı, başlığı açık olarak en baştan gelir
    $('stageView').classList.remove('compact', 'immersive');
    $('stScroll').scrollTop = lastTop = 0;
    Scroller.rewind();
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
    endTurn();
    slaveStop();
    if ($('keyDialog').open) $('keyDialog').close();
    Scroller.stop();
    setEditing(false);
    withTools((t) => { t.close(); t.useSong(null); });
    WakeLock.off();
    resetLocked();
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

  // Canlı takip: grup kurucusunun açtığı şarkıya geç
  // Satır konumu ekran boyutundan bağımsızdır
  const anchors = () => [...$('stLyrics').children, ...$('stImages').children];

  const topLine = () => {
    const top = $('stScroll').getBoundingClientRect().top;
    const list = anchors();
    const index = list.findIndex((node) => node.getBoundingClientRect().bottom > top + 1);
    if (index < 0) return null;
    const rect = list[index].getBoundingClientRect();
    const part = rect.height ? Math.max(0, top - rect.top) / rect.height : 0;
    return [index, Math.round(part * 100) / 100];
  };

  const goToLine = ([index, part]) => {
    const box = $('stScroll');
    const node = anchors()[index];
    if (!node) return;
    const rect = node.getBoundingClientRect();
    // İlk satırın başı: başlık ve notlar da görünsün
    const top = index || part
      ? box.scrollTop + rect.top - box.getBoundingClientRect().top + part * rect.height : 0;
    if (Math.abs(top - box.scrollTop) < 24) return;
    if (Scroller.running) Scroller.jump(top); else box.scrollTo({ top, behavior: 'smooth' });
  };

  let lineTimer = 0;
  let lastSample = null;
  const shareLine = () => {
    if (lineTimer) return;
    // En çok saniyede bir: ücretsiz sunucu kotası
    lineTimer = setTimeout(() => {
      lineTimer = 0;
      const pos = isOpen() && !editingChords && topLine();
      if (!pos || typeof Sync === 'undefined') return;
      // Hız "saniyede kaç satır": ekran boyutundan ve yazı boyutundan bağımsız
      const u = pos[0] + pos[1];
      const t = performance.now();
      let v = 0;
      if (Scroller.running && lastSample && lastSample.id === currentId && t - lastSample.t > 300) {
        const raw = Math.max(0, Math.min(6, (u - lastSample.u) / ((t - lastSample.t) / 1000)));
        v = Math.round((lastSample.v ? (raw + lastSample.v) / 2 : raw) * 1000) / 1000;
      }
      lastSample = { id: currentId, u, t, v };
      Sync.onScroll(currentId, pos, v);
    }, 1000);
  };

  /* Takipçi: yöneticinin satırını izler. Kendi hızı yok; konum her karede
     yöneticinin son satırı + hızı ile hesaplanır, aradaki fark yumuşakça kapanır. */
  let slave = null; // { u, v, play, t0 }
  let slaveFrame = 0;
  let slavePos = 0;
  let slaveLast = 0;
  let slaveHold = 0;
  let slaveHeld = false;

  const lineTop = (u) => {
    const box = $('stScroll');
    const list = anchors();
    if (!list.length) return null;
    if (u <= 0) return 0;
    const i = Math.min(list.length - 1, Math.floor(u));
    const rect = list[i].getBoundingClientRect();
    const part = u >= list.length ? 1 : u - i;
    return box.scrollTop + rect.top - box.getBoundingClientRect().top + part * rect.height;
  };

  const slaveTick = (now) => {
    slaveFrame = 0;
    if (!slave || !isOpen() || editingChords) return;
    const box = $('stScroll');
    const dt = Math.min((now - slaveLast) / 1000, 0.1);
    slaveLast = now;
    if (now < slaveHold) { slaveHeld = true; slaveFrame = requestAnimationFrame(slaveTick); return; }
    if (slaveHeld) { slaveHeld = false; slavePos = box.scrollTop; } // elle kaydırma bitti
    const u = slave.u + (slave.play ? slave.v * (now - slave.t0) / 1000 : 0);
    const raw = lineTop(u);
    if (raw === null) return;
    const target = Math.min(raw, Math.max(0, box.scrollHeight - box.clientHeight));
    const diff = target - slavePos;
    if (Math.abs(diff) > box.clientHeight * 2) slavePos = target; // çok uzak: yumuşatmadan git
    else slavePos += diff * (1 - Math.exp(-dt * 8));
    box.scrollTop = slavePos;
    Scroller.resync();
    if (slave.play || Math.abs(target - slavePos) > 0.5) slaveFrame = requestAnimationFrame(slaveTick);
  };

  const slaveSet = (u, v, play) => {
    const box = $('stScroll');
    slave = { u, v, play, t0: performance.now() };
    if (!slaveFrame) {
      slavePos = box.scrollTop;
      slaveLast = performance.now();
      slaveFrame = requestAnimationFrame(slaveTick);
    }
  };

  const slaveStop = () => {
    slave = null;
    cancelAnimationFrame(slaveFrame);
    slaveFrame = 0;
    Scroller.external = false;
  };

  const follow = (id, play, pos, v) => {
    if (!Store.get(id)) return;
    if (!isOpen()) {
      open(id);
    } else if (document.querySelector('dialog[open]')) {
      return;
    } else if (id !== currentId) {
      slaveStop();
      history.replaceState({ song: id }, '');
      load(id);
    }
    if (play === undefined) return;
    requestAnimationFrame(() => {
      if (!isOpen() || currentId !== id || editingChords) return;
      // Yeni sürüm yönetici: konum satır olarak izlenir (her cihaz kendi ekranında aynı satırda)
      if (Array.isArray(pos) && typeof v === 'number') {
        Scroller.external = Boolean(play);
        Scroller.run(Boolean(play));
        slaveSet(pos[0] + pos[1], v, Boolean(play));
        return;
      }
      slaveStop();
      Scroller.run(Boolean(play));
      if (Array.isArray(pos)) goToLine(pos);
    });
  };

  const close = () => {
    if (!isOpen()) return;
    hide();
    if (history.state?.song) history.back();
  };

  /* ---- Sayfa çevirme ---- */
  let leaf = null;
  const endTurn = () => {
    leaf?.remove();
    leaf = null;
    $('stScroll').classList.remove('turn-in', 'turn-fade');
  };

  // İleri: eski sayfa sola doğru kalkar; geri: yeni sayfa soldan üstüne kapanır
  const turn = (dir, change) => {
    endTurn();
    const box = $('stScroll');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let old = null;
    if (dir > 0 && !reduced) {
      const page = box.querySelector('.sheet').cloneNode(true);
      page.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      page.style.marginTop = `${-box.scrollTop}px`;
      old = Util.el('div', 'leaf');
      old.setAttribute('aria-hidden', 'true');
      old.inert = true;
      const inner = Util.el('div', 'leaf-page');
      inner.append(page);
      old.append(inner);
    }
    change();
    if (old) {
      leaf = old;
      leaf.style.top = `${box.offsetTop}px`;
      leaf.style.height = `${box.offsetHeight}px`;
      $('stageView').append(leaf);
      leaf.firstChild.addEventListener('animationend', endTurn);
    } else {
      void box.offsetWidth; // animasyon yeniden başlasın
      box.classList.add(reduced ? 'turn-fade' : 'turn-in');
    }
    clearTimeout(turn.timer);
    turn.timer = setTimeout(endTurn, 700);
  };

  const step = (dir) => {
    const id = queue[queue.indexOf(currentId) + dir];
    if (!id) return;
    history.replaceState({ song: id }, '');
    turn(dir, () => load(id));
  };

  /* Yatay kaydırma: sola = sonraki, sağa = önceki. Kenardan başlayan hareket telefonun "geri"sine bırakılır. */
  const initSwipe = () => {
    const box = $('stScroll');
    let start = null;
    box.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      const edge = t.clientX < 24 || t.clientX > window.innerWidth - 24;
      start = e.touches.length === 1 && !edge && !editingChords ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    box.addEventListener('touchmove', (e) => { if (e.touches.length > 1) start = null; }, { passive: true });
    box.addEventListener('touchcancel', () => { start = null; }, { passive: true });
    box.addEventListener('touchend', (e) => {
      if (!start || editingChords || (window.visualViewport?.scale || 1) > 1.05) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      start = null;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) step(dx < 0 ? 1 : -1);
    }, { passive: true });
  };

  // Düzenleme veya içe aktarma sonrası ekranı tazele
  // keep: gruptan gelen güncelleme açık şarkıyı değiştirmediyse ekran ve pencereler olduğu gibi kalır
  const refresh = (changedId, keep = false) => {
    if (!isOpen()) return;
    if (!Store.get(currentId)) {
      document.querySelectorAll('#chordDialog[open], #sectionDialog[open], #keyDialog[open]').forEach((d) => d.close());
      close();
      return;
    }
    if (changedId === currentId) {
      offsets.delete(currentId);
      withTools((t) => t.useSong(Store.get(currentId)));
    }
    queue = queue.filter((id) => Store.get(id));
    if (!queue.includes(currentId)) queue = buildQueue(currentId);
    if (keep) { render(); return; }
    ['chordDialog', 'sectionDialog'].forEach((id) => { if ($(id).open) $(id).close(); });
    undoStack = [];
    $('btnUndo').disabled = true;
    const song = Store.get(currentId);
    Scroller.speed = song.scrollSpeed;
    $('speed').value = Speed.toSlider(song.scrollSpeed);
    $('speedVal').textContent = song.scrollSpeed;
    render();
  };

  // Ton rozeti: aynı karar sesiyle başlayan diğer şarkılar
  const fillKeyPop = () => {
    const song = Store.get(currentId);
    const pc = Karar.of(song);
    const items = [];
    const button = (text, action) => {
      const b = Util.el('button', 'btn', text);
      b.type = 'button';
      b.onclick = action;
      items.push(b);
    };
    if (offset()) button('Geçici transpozeyi sıfırla', () => { offsets.delete(currentId); showPop(); render(); });
    if (Karar.originOf(song) && !Store.settings.live && !locked()) items.push(originalButton());
    if (canLock(currentId)) {
      button(song.keyLock ? '🔓 Şarkının kilidini aç' : '🔒 Şarkıyı kilitle', () => toggleLock());
      items.push(Util.el('p', 'hint', song.keyLock
        ? 'Şarkı kilitli: ton, akor, söz ve bilgiler değiştirilemez. Geçici transpoze şarkı kapanınca kilitli tona döner.'
        : 'Kilitlenince şarkı (grupta herkes için) düzenlemeye kapanır; geçici transpoze serbest kalır.'));
    } else if (song.keyLock) items.push(Util.el('p', 'hint', 'Şarkı kilitli: değiştirilemez. Geçici transpoze şarkı kapanınca kilitli tona döner.'));
    const name = Karar.LABELS.find(([value]) => value === pc)?.[1];
    items.push(Util.el('p', 'hint', name ? `Karar: ${name}` : 'Bu şarkıda ton yazılı değil.'));
    if (name) {
      const others = Store.list('').filter((s) => s.id !== currentId && Karar.of(s) === pc);
      others.forEach((s) => button(`${s.title} · ${s.startKey || s.key}`, () => jump(s.id)));
      if (!others.length) items.push(Util.el('p', 'hint', 'Bu tonda başka şarkı yok.'));
    }
    $('popKey').replaceChildren(...items);
  };

  const jump = (id) => {
    if (!queue.includes(id)) queue = buildQueue(id);
    history.replaceState({ song: id }, '');
    load(id);
  };

  const markPlayed = () => {
    const song = Store.get(currentId);
    // Art arda dokunma iki kayıt açmasın
    if (Math.abs(Date.now() - Plays.last(song)) < 120000) { toast('Az önce işaretlendi'); return; }
    if (Store.setPlays(currentId, [...song.playHistory, new Date().toISOString()])) toast('Çalındı olarak işaretlendi');
  };

  const transpose = (dir) => {
    offsets.set(currentId, (offset() + dir) % 12);
    render();
  };

  const toggleLock = () => {
    const song = Store.get(currentId);
    if (!song || !canLock(song.id)) return;
    const on = !song.keyLock;
    // Kilitlenen ton, ekranda görünen geçici ton değil, kayıtlı tondur
    offsets.delete(currentId);
    if (!Store.upsert({ ...song, keyLock: on })) return;
    showPop();
    render();
    toast(on ? 'Şarkı kilitlendi' : 'Kilit açıldı');
  };

  const saveKey = () => {
    if (locked()) { refuseLocked(); return; }
    const song = Store.get(currentId);
    const steps = offset();
    const next = Karar.transposeSong(song, steps);
    const { key } = next;
    Store.upsert(next);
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
    if (locked()) { refuseLocked(); return; }
    const section = Music.parseSection(Store.get(currentId).lyrics.split('\n')[index] || '');
    if (!section) return;
    Scroller.stop();
    sectionLine = index;
    const note = Music.isNote(section);
    const [, rep = '', text = ''] = note ? [null, '', section.note] : section.note.match(/^(×\d+)?(?:\s*·\s*)?(.*)$/);
    repeat = rep;
    $('sectionDialog').querySelector('.repeats').hidden = note;
    $('sectionText').maxLength = note ? 120 : 60;
    $('sectionTitle').textContent = section.label;
    $('sectionText').value = text;
    showRepeat();
    $('sectionDialog').showModal();
  };

  const saveSection = (note) => {
    if (locked()) { refuseLocked(); return; }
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
      if (btn && Store.settings.live) toast('Sahne modunda not eklenemez');
      else if (btn) openSection(Number(btn.dataset.line));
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
      onPlayState(playing);
    });
    initView();
    initSection();
    initChordEdit();
    initSwipe();
    $('btnBack').onclick = close;
    $('btnDown').onclick = () => transpose(-1);
    $('btnUp').onclick = () => transpose(1);
    $('btnSaveKey').onclick = saveKey;
    $('btnPlayed').onclick = markPlayed;
    $('btnKararTone').onclick = playKarar;
    POPS.forEach(([button, pop]) => {
      $(button).onclick = () => {
        const opening = $(pop).hidden;
        if (opening && pop === 'popKey') fillKeyPop();
        if (opening && pop === 'popKarar') fillKararPop();
        if (opening && pop === 'popKarar' && Store.settings.live) { showPop(); toast('Sahne modunda karar değiştirilemez'); return; }
        showPop(opening ? pop : undefined);
      };
    });
    // Dışarı dokununca açılır kutular kapanır
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.pop-wrap, #popKey, #stKey, #btnKarar, #popKarar')) showPop();
    });
    $('btnChords').onclick = () => {
      Store.settings.chords = !Store.settings.chords;
      if (!Store.settings.chords) offsets.delete(currentId);
      Store.save();
      showPop();
      render();
    };
    $('btnInstr').onclick = () => {
      Store.settings.view = { 0: 2, 2: 9, 9: 0 }[Store.settings.view];
      Store.save(true);
      render();
      toast(Store.settings.view ? `Akorlar ${VIEWS[Store.settings.view]} çalgıya göre (yalnız bu telefonda)` : 'Akorlar konser tonunda');
    };
    $('stMyNote').onclick = () => {
      const id = currentId;
      Scroller.stop();
      const text = prompt('Kişisel not (yalnız sen görürsün; boş bırakırsan silinir):', MyNotes.get(id));
      if (text === null) return;
      if (!MyNotes.set(id, text.trim().slice(0, 300))) { toast('Not kaydedilemedi'); return; }
      if (currentId === id) render();
    };
    $('btnFontDown').onclick = () => zoom(-1);
    $('btnFontUp').onclick = () => zoom(1);
    $('btnEdit').onclick = () => { Scroller.stop(); showPop(); Editor.open(currentId); };
    $('btnPrev').onclick = () => step(-1);
    $('btnNext').onclick = () => step(1);
    $('btnPlay').onclick = () => Scroller.toggle();
    $('stArtist').onclick = (e) => {
      e.stopPropagation();
      Library.setArtist(Store.get(currentId).artist);
      render();
      toast('İleri/Geri artık bu sanatçının şarkılarında');
    };
    $('stScroll').addEventListener('scroll', shareLine, { passive: true });
    ['touchstart', 'touchmove', 'wheel'].forEach((type) => $('stScroll').addEventListener(type, () => { if (slave) slaveHold = performance.now() + 2000; }, { passive: true }));
    Scroller.listener = (play) => {
      if (typeof Sync === 'undefined') return;
      lastSample = null;
      if (!play) { const pos = topLine(); if (pos) Sync.onScroll(currentId, pos, 0); } // takipçiler tam durduğun satırda dursun
      Sync.onPlay(currentId, play);
    };
    $('speed').oninput = (e) => {
      Scroller.speed = Speed.fromSlider(e.target.value);
      $('speedVal').textContent = Scroller.speed;
    };
    $('btnSaveSpeed').onclick = () => {
      if (SongLock.refuse(currentId)) return;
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

  const forget = (ids) => ids.forEach((id) => offsets.delete(id));

  return { init, open, close, follow, refresh, forget, syncTone, get currentId() { return currentId; }, get offset() { return offset(); }, get line() { return topLine(); } };
})();

/* ================= BulkPicker (listeye toplu şarkı ekle/çıkar) ================= */
const BulkPicker = (() => {
  const { $, el, fold, toast } = Util;
  let name = '';
  let selected = new Set();
  let opened = new Set(); // pencere açılırken listede olanlar

  const rows = () => [...$('bulkList').querySelectorAll('.check-row')];
  const count = () => { $('bulkCount').textContent = `${selected.size} şarkı seçili`; };

  const row = (song) => {
    const label = el('label', 'check-row');
    label.dataset.text = fold(`${song.title} ${song.artist}`);
    label.dataset.cats = JSON.stringify(song.categories || []);
    const box = el('input');
    box.type = 'checkbox';
    box.value = song.id;
    box.checked = selected.has(song.id);
    box.onchange = () => { if (box.checked) selected.add(song.id); else selected.delete(song.id); count(); };
    const main = el('span', 'bulk-main');
    main.append(el('span', 'card-title', song.title), el('span', 'card-artist', song.artist));
    const tag = el('span', 'badge', [song.key, song.rhythm].filter(Boolean).join(' · '));
    label.append(box, main, tag);
    return label;
  };

  const filter = () => {
    const query = fold($('bulkSearch').value).trim();
    const source = $('bulkSource').value;
    rows().forEach((r) => {
      const inSource = !source || JSON.parse(r.dataset.cats).includes(source);
      r.hidden = !(inSource && r.dataset.text.includes(query));
    });
    const any = rows().some((r) => !r.hidden);
    $('bulkEmpty').hidden = any;
    $('bulkEmpty').textContent = !rows().length ? 'Henüz şarkı yok.' : source && !query ? 'Bu listede şarkı yok.' : 'Eşleşen şarkı yok.';
  };

  // Arama yazılıyken yalnızca görünen şarkılara uygulanır
  const toggleAll = () => {
    const boxes = rows().filter((r) => !r.hidden).map((r) => r.querySelector('input'));
    const check = boxes.some((b) => !b.checked);
    boxes.forEach((b) => { b.checked = check; b.onchange(); });
  };

  const open = (category) => {
    if (!category || Store.settings.live) return;
    name = category;
    opened = new Set(Store.list(category).map((s) => s.id));
    selected = new Set(opened);
    $('bulkTitle').textContent = `${category} · Şarkılar`;
    $('bulkSearch').value = '';
    const source = $('bulkSource');
    source.replaceChildren(new Option('Kaynak: Tümü', ''), ...Store.lists.filter((c) => c !== category).map((c) => new Option(`${c} (${Store.list(c).length})`, c)));
    source.value = '';
    $('bulkList').replaceChildren(...Store.list('').map(row));
    filter();
    count();
    $('bulkDialog').showModal();
    $('bulkList').parentElement.scrollTop = 0;
  };

  const init = () => {
    const dialog = $('bulkDialog');
    dialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => dialog.close(); });
    $('bulkSearch').addEventListener('input', filter);
    $('bulkSource').addEventListener('change', filter);
    $('bulkAll').onclick = toggleAll;
    $('btnBulkSave').onclick = () => {
      dialog.close();
      if (!Store.categories.includes(name)) { Library.render(); toast('Liste artık yok'); return; }
      const next = new Set(Store.list(name).map((s) => s.id));
      selected.forEach((id) => { if (!opened.has(id)) next.add(id); });
      opened.forEach((id) => { if (!selected.has(id)) next.delete(id); });
      const changed = Store.setCategorySongs(name, [...next]);
      Library.render();
      if (changed) toast('Liste güncellendi');
    };
  };

  return { init, open };
})();

/* ================= Transfer (dışa / içe aktar) ================= */
const Transfer = (() => {
  const { $, toast } = Util;
  let incoming = null;
  let pictures = [];

  const exportFile = async () => {
    const { songs, categories, orders } = Store.snapshot;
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
    const payload = { app: 'reperto', version: 1, exportedAt: new Date().toISOString(), categories, orders, songs, images };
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
      if (typeof Sync !== 'undefined') Sync.beforeReplace();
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

/* ================= TrashBox (silinenler penceresi) ================= */
const TrashBox = (() => {
  const { $, el, toast } = Util;

  const button = (className, text, action) => {
    const b = el('button', className, text);
    b.type = 'button';
    b.onclick = action;
    return b;
  };

  const render = () => {
    const entries = Trash.all();
    $('trashEmpty').hidden = Boolean(entries.length);
    $('trashList').replaceChildren(...entries.map((entry) => {
      const item = el('li', 'trash-item');
      const when = new Date(entry.at).toLocaleDateString('tr', { day: 'numeric', month: 'long' });
      const actions = el('div', 'trash-actions');
      actions.append(
        button('btn accent', 'Geri al', () => {
          const ok = Store.restore(entry);
          render();
          Library.render();
          if (ok) toast(`"${entry.name}" geri alındı`);
        }),
        button('btn danger', 'Kalıcı sil', () => {
          if (!confirm(`"${entry.name}" kalıcı olarak silinsin mi? Geri alınamaz.`)) return;
          Trash.drop(entry.tid);
          Store.pruneImages();
          render();
        }),
      );
      item.append(el('b', '', entry.name), el('span', 'hint', `${entry.type === 'song' ? 'Şarkı' : 'Liste'} · ${when}`), actions);
      return item;
    }));
  };

  const init = () => {
    const dialog = $('trashDialog');
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    $('btnTrash').onclick = () => { $('menuDialog').close(); render(); dialog.showModal(); };
  };

  return { init };
})();


/* ================= Çalışma alanları (Kişisel + gruplar) ================= */
const Workspace = (() => {
  const { $, el, toast } = Util;
  const meta = stored('repertone_wsmeta', () => ({}));
  const SEEN = 'repertone_ws_picked';
  const key = (id) => id || 'p';
  const info = (id) => {
    const m = meta.read()[key(id)] || {};
    return { emoji: typeof m.emoji === 'string' ? m.emoji.slice(0, 8) : '', img: typeof m.img === 'string' && m.img.startsWith('data:image/') ? m.img : '' };
  };
  const setInfo = (id, v) => { const all = meta.read(); all[key(id)] = { emoji: v.emoji || '', img: v.img || '' }; return meta.write(all); };
  const groups = () => (typeof Sync !== 'undefined' && Sync.groups ? Sync.groups() : []);
  // Kişisel alan, profildeki adla görünür
  const myName = () => { try { return String(JSON.parse(localStorage.getItem('repertone_me'))?.name || '').trim().slice(0, 30); } catch { return ''; } };
  const items = () => [{ id: '', name: myName() || 'Kişisel alan' }, ...groups()];
  const nameOf = (id) => items().find((i) => i.id === id)?.name || 'Kişisel alan';

  const paint = (node, id, name) => {
    const v = info(id);
    node.style.backgroundImage = v.img ? `url("${v.img}")` : '';
    node.textContent = v.img ? '' : (v.emoji || (name || '?').trim().slice(0, 1).toUpperCase());
  };
  const renderButton = () => paint($('wsBtnAv'), Store.ws, nameOf(Store.ws));

  const choose = (id) => {
    Store.setWs(id);
    try { localStorage.setItem(SEEN, '1'); } catch { /* yok */ }
    $('wsDialog').close();
    renderButton();
    Library.render();
  };

  let editing = null;
  let draft = null;
  const showDraft = () => {
    const n = $('wsEditAv');
    n.style.backgroundImage = draft.img ? `url("${draft.img}")` : '';
    n.textContent = draft.img ? '' : (draft.emoji || nameOf(editing).slice(0, 1).toUpperCase());
  };
  const openEdit = (id) => {
    editing = id;
    draft = { ...info(id) };
    $('wsEditTitle').textContent = nameOf(id);
    $('wsEmoji').value = draft.emoji;
    showDraft();
    $('wsEdit').showModal();
  };
  // Resmi cihazda küçültür (en çok 160 piksel, kare kırpma); sunucuya gitmez
  const shrink = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = 160; c.height = 160;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 160, 160);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('resim')); };
    img.src = url;
  });

  const renderGrid = () => {
    $('wsTitle').textContent = myName() ? `Hoş geldin ${myName()}` : 'Hoş geldin';
    $('wsGrid').replaceChildren(...items().map((i) => {
      const b = el('div', `ws-item${i.id === Store.ws ? ' on' : ''}`);
      b.setAttribute('role', 'button');
      b.tabIndex = 0;
      const av = el('span', 'ws-av');
      paint(av, i.id, i.name);
      const pen = el('button', 'ws-edit-badge', '✎');
      pen.type = 'button';
      pen.setAttribute('aria-label', `${i.name} görünümünü değiştir`);
      pen.onclick = (e) => { e.stopPropagation(); openEdit(i.id); };
      b.append(av, el('span', 'ws-name', i.name), pen);
      b.onclick = () => choose(i.id);
      b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(i.id); } };
      return b;
    }));
  };
  const open = () => {
    if (!items().some((i) => i.id === Store.ws)) Store.setWs('');
    renderGrid();
    if (!$('wsDialog').open) { $('wsDialog').showModal(); document.activeElement?.blur?.(); }
  };

  // Alan seçimi cihazda hatırlanır: seçim ekranı yalnızca ilk kez gelir, sonra son seçilen alanla açılır
  // (alan değiştirmek için sağ üstteki profil dairesi)
  const start = () => {
    if (!items().some((i) => i.id === Store.ws)) { Store.setWs(''); Library.render(); }
    renderButton();
    let seen = false;
    try { seen = localStorage.getItem(SEEN) === '1'; } catch { /* yok */ }
    if (!seen && groups().length) open();
  };

  const init = () => {
    $('wsBtn').onclick = open;
    $('btnPullOpen').onclick = () => { $('menuDialog').close(); Sync.openPull(); };
    // Deneme: aynı hesaptaki iki cihaz birbirinin sahne yayınını izleyebilsin
    try { $('selfTest').checked = localStorage.getItem('repertone_selftest') === '1'; } catch { /* yok */ }
    $('selfTest').onchange = () => { try { localStorage.setItem('repertone_selftest', $('selfTest').checked ? '1' : '0'); } catch { /* yok */ } };
    $('bellBtn').onclick = () => $('bellDialog').showModal();
    $('bellDialog').querySelector('[data-close]').onclick = () => $('bellDialog').close();
    // Ayarlar: başlık düğmeleri; biri açılınca öbürleri kapanır
    document.querySelectorAll('.set-sec').forEach((d) => d.addEventListener('toggle', () => {
      if (d.open && !window.__noAccordion) document.querySelectorAll('.set-sec').forEach((o) => { if (o !== d) o.open = false; });
    }));
    $('wsClose').onclick = () => { try { localStorage.setItem(SEEN, '1'); } catch { /* yok */ } $('wsDialog').close(); };
    $('wsEmoji').oninput = () => { draft.emoji = $('wsEmoji').value.trim(); showDraft(); };
    $('wsFile').onchange = async () => {
      const f = $('wsFile').files[0];
      $('wsFile').value = '';
      if (!f) return;
      try { draft.img = await shrink(f); showDraft(); } catch { toast('Resim okunamadı'); }
    };
    $('wsNoImg').onclick = () => { draft.img = ''; showDraft(); };
    $('wsEditCancel').onclick = () => $('wsEdit').close();
    $('wsEditOk').onclick = () => {
      if (!setInfo(editing, draft)) toast('Kaydedilemedi: depolama dolu');
      $('wsEdit').close();
      renderGrid();
      renderButton();
    };
    renderButton();
  };
  return { init, start, open, renderButton, nameOf, items, paint };
})();

/* ================= Şarkı / liste alma (başka profile ya da gruba) ================= */
const Take = (() => {
  const { $, el, toast } = Util;
  let job = null;
  const open = (spec) => {
    if (Store.settings.live) return;
    if (!spec.ids.length) { toast('Alınacak şarkı yok'); return; }
    job = spec;
    $('takeTitle').textContent = `${spec.label} nereye alınsın?`;
    $('takeGrid').replaceChildren(...Workspace.items().filter((i) => i.id !== Store.ws).map((i) => {
      const b = el('button', 'ws-item');
      b.type = 'button';
      const av = el('span', 'ws-av');
      Workspace.paint(av, i.id, i.name);
      b.append(av, el('span', 'ws-name', i.name));
      b.onclick = () => choose(i);
      return b;
    }));
    $('takeDialog').showModal();
  };
  // İkinci adım: hedef alandaki listeler gösterilir; kaynak listenin adı varsa ilk sırada seçili gelir
  const finish = (target, name) => {
    $('takeDialog').close();
    Sync.take(job.ids, name, target.id);
  };
  const choose = (target) => {
    const existing = Store.categories.filter((c) => Store.wsOfList(c) === target.id);
    const wanted = job.list || 'Alınanlar';
    const auto = existing.find((c) => c === wanted) || wanted;
    $('takeTitle').textContent = `"${target.name}" içinde hangi liste?`;
    const row = (label, name, hint, primary) => {
      const b = el('button', `ws-item${primary ? ' primary' : ''}`);
      b.type = 'button';
      b.append(el('span', 'ws-name', label));
      if (hint) b.append(el('span', 'hint', hint));
      b.onclick = () => finish(target, name);
      return b;
    };
    const others = existing.filter((c) => c !== auto);
    const fresh = el('button', 'ws-item');
    fresh.type = 'button';
    fresh.append(el('span', 'ws-name', '+ Yeni liste…'));
    fresh.onclick = () => {
      const name = (prompt('Yeni listenin adı', '') || '').trim();
      if (name) finish(target, name);
    };
    $('takeGrid').replaceChildren(
      row(auto, auto, existing.includes(auto) ? 'önerilen · var olan liste' : 'önerilen · yeni açılır', true),
      ...others.map((c) => row(c, c)),
      fresh,
    );
  };
  const init = () => { $('takeClose').onclick = () => $('takeDialog').close(); };
  return { init, open };
})();

/* ================= Başlat ================= */
Store.load();
UI.init();
Library.init();
Editor.init();
Ocr.init();
Stage.init();
Transfer.init();
BulkPicker.init();
Workspace.init();
Take.init();
TrashBox.init();
Library.render();
// tools.js bu dosyadan sonra yüklenir
document.addEventListener('DOMContentLoaded', () => withTools((t) => t.init()));

// Başka sekmede yapılan değişiklikleri al
window.addEventListener('storage', (e) => {
  if (e.key !== Store.KEY) return;
  const wasLive = Store.settings.live;
  Store.load();
  if (Store.settings.live !== wasLive) { location.reload(); return; }
  UI.apply();
  Library.render();
  Stage.refresh();
});

// Tarayıcının veriyi kendiliğinden silmesini zorlaştır
navigator.storage?.persist?.().catch(() => {});

/* ---- Açılış: güncelleme ve grup eşitlemesi bitene kadar kısa bekleme ekranı ---- */
const Boot = (() => {
  const WAIT = 6000; // eşitleme en fazla bu kadar beklenir
  const MIN = 2600; // açılış ekranı en az bu kadar görünür
  let updating = Promise.resolve(false); // true = yeni sürüm kuruluyor
  const node = Util.$('boot');
  const text = Util.$('bootText');
  const skip = Util.$('bootSkip');

  const hide = () => {
    node.classList.add('out');
    setTimeout(() => { node.hidden = true; node.classList.remove('out'); Workspace.start(); }, 500);
  };
  const run = () => {
    if (!navigator.onLine) { setTimeout(() => Workspace.start(), 300); return; } // çevrimdışı: bekletme, kayıtlı şarkılarla aç
    const started = Date.now();
    node.hidden = false;
    node.classList.remove('done', 'out');
    text.textContent = 'Güncelleme ve eşitleme için bekleyin…';
    const timer = setTimeout(() => { skip.hidden = false; }, 3600);
    skip.onclick = () => { clearTimeout(timer); hide(); };
    const synced = typeof Sync === 'undefined' ? Promise.resolve('none') : Sync.ready;
    const limit = new Promise((resolve) => setTimeout(() => resolve('slow'), WAIT));
    Promise.all([Promise.race([synced, limit]), Promise.race([updating, limit.then(() => false)])]).then(([result, newVersion]) => {
      clearTimeout(timer);
      if (node.hidden) return; // kullanıcı beklemeden açtı
      if (newVersion) { text.textContent = 'Yeni sürüm yükleniyor…'; return; } // sayfa yenilenecek
      skip.hidden = true;
      // Ekran çok hızlı geçmesin: en az MIN süre görünür
      setTimeout(() => {
        node.classList.add('done');
        text.textContent = result === 'failed' ? 'Gruba bağlanılamadı, kayıtlı şarkılarla açılıyor'
          : result === 'slow' ? 'Eşitleme arkada sürüyor, şarkılar hazır'
          : 'Şarkılarınız güncel';
        setTimeout(hide, result === 'failed' || result === 'slow' ? 1600 : 900);
      }, Math.max(0, MIN - (Date.now() - started)));
    });
  };
  return { run, watchUpdate: (promise) => { updating = promise; } };
})();
window.addEventListener('DOMContentLoaded', () => Boot.run());

/* ---- Sürüm güncelleme ---- */
const APP_VERSION = 80; // sw.js içindeki CACHE numarasıyla aynı olmalı
Util.$('appVersion').textContent = `Sürüm ${APP_VERSION}`;

if ('serviceWorker' in navigator) {
  const sw = navigator.serviceWorker;
  let installed = Boolean(sw.controller); // ilk kurulumda yenileme gerekmez
  let ready = false;
  let reloading = false;

  // Sahne, açık şarkı, açık pencere, yazılan metin ya da süren grup işlemi bölünmez
  const idle = () => !Store.settings.live && !Stage.currentId && !document.querySelector('dialog[open]')
    && !(document.activeElement?.matches('input, textarea') && document.activeElement.value)
    && !Util.$('search').value
    && !(typeof Sync !== 'undefined' && Sync.busy());
  const reload = () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  };
  // Yalnız açılıştan hemen sonra (bekleme ekranı sürerken) sessizce yenilenir.
  // Sonrasında kullanıcı sayfadayken asla kendiliğinden yenilenmez: uyarı çıkar, "Güncelle"ye basınca yenilenir.
  const bootAt = Date.now();
  const apply = () => {
    if (!ready) return;
    if (Date.now() - bootAt < 15000 && idle()) { reload(); return; }
    if (!Store.settings.live) Util.$('updateBar').hidden = false;
  };

  // Ayarlardaki "Güncellemeyi kontrol et": sunucudaki sürümü okur, yeni sürümü indirir, tek dokunuşla yeniler
  const checkBtn = Util.$('btnCheckUpdate');
  const note = Util.$('updateNote');
  let reg = null;
  checkBtn.hidden = false;
  const remoteVersion = () => fetch(`sw.js?vcheck=${Date.now()}`, { cache: 'no-store' }).then((r) => r.text())
    .then((t) => Number((t.match(/reperto-shell-v(\d+)/) || [])[1]) || 0).catch(() => 0);
  checkBtn.onclick = async () => {
    if (ready) { reload(); return; }
    checkBtn.disabled = true;
    note.textContent = 'Kontrol ediliyor…';
    const remote = await remoteVersion();
    if (!remote) { note.textContent = 'Kontrol edilemedi, bağlantını kontrol et.'; checkBtn.disabled = false; return; }
    if (remote <= APP_VERSION) { note.textContent = `Güncelsin (sürüm ${APP_VERSION}).`; checkBtn.disabled = false; return; }
    note.textContent = `Sürüm ${remote} indiriliyor…`;
    try { await reg?.update(); } catch { /* çevrimdışı */ }
    for (let i = 0; i < 30 && !ready; i++) await new Promise((r) => { setTimeout(r, 500); });
    checkBtn.disabled = false;
    if (ready) { checkBtn.textContent = `Sürüm ${remote}'e güncelle`; note.textContent = 'Yeni sürüm hazır. Düğmeye basınca uygulama yenilenir, kaldığın listeye dönersin.'; }
    else note.textContent = 'İndirilemedi, biraz sonra tekrar dene.';
  };

  Util.$('btnUpdate').onclick = reload;
  Util.$('btnUpdateLater').onclick = () => { Util.$('updateBar').hidden = true; };
  sw.addEventListener('controllerchange', () => {
    if (!installed) { installed = true; return; } // ilk kurulumun devralması; sonraki değişiklikler yeni sürümdür
    ready = true;
    apply();
  });
  sw.register('sw.js', { updateViaCache: 'none' }).then((registration) => {
    reg = registration;
    const check = () => registration.update().catch(() => {}); // çevrimdışıysa sessizce geç
    // Açılışta: yeni sürüm kurulmaya başladıysa bekleme ekranı sayfa yenilenene kadar açık kalır
    Boot.watchUpdate(check().then(() => Boolean(registration.installing || registration.waiting)));
    window.addEventListener('online', check);
    setInterval(() => { if (!document.hidden) { check(); apply(); } }, 5 * 60 * 1000); // sayfa açıkken 5 dakikada bir arka planda bak
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      apply();
      check();
    });
  }).catch(() => {});
}
