'use strict';
/* Repertone — PDF dışa aktarma
   Şarkı (akorlu söz) ve liste (yalnız liste ya da tüm şarkılar) A4 PDF olarak indirilir.
   Sayfalar tuvale çizilip JPEG olarak PDF'e konur: çevrimdışı çalışır, Türkçe karakterler
   ve akor hizası ekrandaki gibi çıkar. Modül: Exporter */

const Exporter = (() => {
  const { $, el, toast } = Util;
  const DPI = 150;
  const PT = DPI / 72; // 1 punto kaç piksel
  const W = Math.round(595.28 * PT);
  const H = Math.round(841.89 * PT);
  const MARGIN = Math.round(16 * DPI / 25.4);
  const FOOT = Math.round(10 * DPI / 25.4);
  const FONT = "'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
  // Başlık bantları (PDF): yumuşak renkler
  const BAND = { none: '#ececec', rose: '#f6cdd8', peach: '#f9dcc6', sun: '#f4e8b8', green: '#d3e9c8', teal: '#c4e8e5', blue: '#cddcf6', purple: '#e0d4f2', gray: '#dedee4' };
  const SIZES = { small: 11, medium: 13, large: 16 }; // söz yazısı, punto
  const PREF = 'repertone_export';

  const readPrefs = () => {
    try { return { size: 'medium', chords: true, kind: 'all', ...JSON.parse(localStorage.getItem(PREF)) }; } catch { return { size: 'medium', chords: true, kind: 'all' }; }
  };
  const savePrefs = (p) => { try { localStorage.setItem(PREF, JSON.stringify(p)); } catch { /* dolu */ } };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

  /* ---------- Şarkı modeli (ekrandaki sözle aynı kurallar) ---------- */
  const PLAIN_HEADING = /^(\d+\s*[.)]?\s*)?([iı]ntro|g[iı]r[iı]ş|k[ıi]ta|nakarat|köprü|solo|ara|f[iı]nal|outro|verse|chorus|br[iı]dge)(\s*\d+)?(\s*\(?[x×]\s*\d+\)?)?\s*:?$/;
  const REPEAT = /[x×]\s*\d+|\d+\s*[x×]/i;
  const kindOf = (label) => {
    const text = label.toLocaleLowerCase('tr');
    if (/nakarat|chorus|refrain/.test(text)) return 'chorus';
    return /^(\d+\s*[.)]?\s*)?(kıta|kita|verse)(?![a-zçğıöşü])/.test(text) ? 'verse' : 'minor';
  };

  const blocksOf = (lyrics, shift, flats, withChords) => {
    const blocks = [];
    (lyrics || '').replace(/\r/g, '').split('\n').forEach((raw) => {
      const section = Music.parseSection(raw);
      if (section && Music.isNote(section)) {
        if (section.note) blocks.push({ type: 'note', text: section.note });
        return;
      }
      const plain = !section && PLAIN_HEADING.test(raw.trim().toLocaleLowerCase('tr'));
      if (section || plain) {
        const label = section ? section.label : raw.trim().replace(/\s*:$/, '');
        let kind = kindOf(label);
        const extra = label.replace(REPEAT, '').replace(/k[ıi]ta|verse/i, '').replace(/[\d\s().:\-–]/g, '');
        if (kind === 'verse' && extra) kind = 'minor';
        const times = label.match(REPEAT)?.[0].match(/\d+/)[0];
        const shown = kind === 'verse' ? (times ? `×${times}` : '') : label.toLocaleUpperCase('tr');
        blocks.push({ type: 'section', kind, label: shown, note: section?.note || '' });
        return;
      }
      if (!raw.trim()) { blocks.push({ type: 'blank' }); return; }
      const items = Music.parseLine(raw).map((item) => {
        if (item.space) return { space: item.space };
        return {
          word: item.word.map(({ chord, text }) => ({
            chord: withChords && chord ? Music.transposeChord(chord, shift, flats) : '',
            text,
          })),
        };
      });
      const hasChord = items.some((i) => i.word && i.word.some((s) => s.chord));
      blocks.push({ type: 'line', items, hasChord });
    });
    return blocks;
  };

  const modelOf = (song, steps, opts, number) => {
    const view = Store.settings.view || 0;
    const shift = steps + view;
    const flats = Karar.flatsAfter(song.key || song.startKey, shift);
    const key = Karar.shift(song.key, steps);
    const sub = [
      song.artist,
      key && `Ton: ${key}`,
      song.rhythm,
      song.bpm && `${song.bpm} BPM`,
      song.capo && `Capo ${song.capo}`,
      steps && `Transpoze ${steps > 0 ? '+' : ''}${steps}`,
      opts.chords && view && `Akorlar ${view === 2 ? 'Si♭' : 'Mi♭'} çalgıya göre`,
    ].filter(Boolean).join('  ·  ');
    return {
      title: number ? `${number}. ${song.title}` : song.title,
      sub,
      notes: song.notes || '',
      blocks: blocksOf(song.lyrics, shift, flats, opts.chords),
    };
  };

  /* ---------- Sayfa çizimi ---------- */
  const GUTTER = Math.round(8 * DPI / 25.4);
  let scratch; // deneme çizimleri için ortak tuval
  const scratchCanvas = () => {
    if (!scratch) { scratch = document.createElement('canvas'); scratch.width = W; scratch.height = H; }
    return scratch;
  };

  class Doc {
    // dry: yalnızca sayfa sayısını bulmak için çizer (tek ortak tuval, bellek harcamaz)
    constructor(sizePt, cols = 1, dry = false) {
      this.px = sizePt * PT;
      this.cols = cols;
      this.dry = dry;
      this.pages = [];
      this.newPage();
    }

    newPage() {
      const canvas = this.dry ? scratchCanvas() : document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      ctx.textBaseline = 'alphabetic';
      this.canvas = canvas;
      this.ctx = ctx;
      this.top = MARGIN;
      this.y = MARGIN;
      this.col = 0;
      this.x0 = MARGIN;
      this.maxW = W - 2 * MARGIN;
      if (this.colW) this.useColumns();
      this.pages.push(canvas);
    }

    // Başlıktan sonra gövdeyi iki sütuna böler
    startColumns() {
      if (this.cols < 2) return;
      this.colW = Math.floor((W - 2 * MARGIN - GUTTER) / 2);
      this.top = this.y;
      this.useColumns();
    }

    useColumns() {
      this.maxW = this.colW;
      this.x0 = MARGIN + this.col * (this.colW + GUTTER);
    }

    get empty() { return this.y === this.top; }

    ensure(height) {
      if (this.y + height <= H - MARGIN - FOOT || this.empty) return;
      if (this.colW && this.col === 0) {
        this.col = 1;
        this.y = this.top;
        this.useColumns();
        return;
      }
      const wasColumns = Boolean(this.colW);
      const top = this.top;
      this.newPage();
      if (wasColumns) { this.top = MARGIN; this.y = MARGIN; }
      else this.top = top;
    }

    font(style, size) { this.ctx.font = `${style} ${size}px ${FONT}`; }

    // Uzun metni genişliğe göre satırlara böler
    wrap(text, maxW) {
      const lines = [];
      let line = '';
      text.split(/\s+/).filter(Boolean).forEach((word) => {
        const test = line ? `${line} ${word}` : word;
        if (line && this.ctx.measureText(test).width > maxW) { lines.push(line); line = word; } else line = test;
      });
      if (line) lines.push(line);
      return lines;
    }

    paragraph(text, style, size, color, gap) {
      this.font(style, size);
      const lines = this.wrap(text, W - 2 * MARGIN);
      lines.forEach((line) => {
        this.ensure(size * 1.4);
        // Yeni sayfada tuval ayarları sıfırlanır: yazı tipi ve renk her satırda yeniden verilir
        this.font(style, size);
        this.ctx.fillStyle = color;
        this.ctx.fillText(line, MARGIN, this.y + size);
        this.y += size * 1.4;
      });
      this.y += gap;
    }

    header(model) {
      this.paragraph(model.title, 'bold', this.px * 1.7, '#111', this.px * 0.1);
      if (model.sub) this.paragraph(model.sub, '', this.px * 0.85, '#555', this.px * 0.1);
      if (model.notes) this.paragraph(model.notes, 'italic', this.px * 0.85, '#555', this.px * 0.1);
      this.ctx.strokeStyle = '#bbb';
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(MARGIN, this.y + this.px * 0.15);
      this.ctx.lineTo(W - MARGIN, this.y + this.px * 0.15);
      this.ctx.stroke();
      this.y += this.px * 0.9;
    }

    section(block) {
      const { px } = this;
      this.ensure(px * 4);
      this.y += px * 0.55;
      const text = [block.label, block.note && `(${block.note})`].filter(Boolean).join('  ');
      if (!text) return;
      this.font(block.kind === 'verse' ? '' : 'bold', px * 0.85);
      this.ctx.fillStyle = block.kind === 'chorus' ? '#000' : '#555';
      this.ctx.fillText(text, this.x0, this.y + px * 0.85);
      this.y += px * 1.3;
    }

    // Akorlu ya da akorsuz bir söz satırını çizer; uzun satır küçülerek tek satıra sığar
    line(block) {
      const { px, maxW } = this;
      const measure = this.ctx;
      const rowH = block.hasChord ? px * 2.55 : px * 1.4;
      const MIN_SCALE = 0.6; // bundan fazla küçülmesi gerekiyorsa satır bölünür

      const layout = (scale) => {
        const size = px * scale;
        const gap = size * 0.3;
        const lyricFont = `${size}px ${FONT}`;
        const chordFont = `bold ${size}px ${FONT}`;
        let total = 0;
        const tokens = block.items.map((item) => {
          if (item.space) {
            measure.font = lyricFont;
            const w = measure.measureText(' ').width * Math.min(item.space.length, 3);
            total += w;
            return { space: true, w };
          }
          let w = 0;
          const segs = item.word.map((seg) => {
            measure.font = lyricFont;
            const tw = measure.measureText(seg.text).width;
            let cw = 0;
            if (seg.chord) { measure.font = chordFont; cw = measure.measureText(seg.chord).width + gap; }
            const sw = Math.max(tw, cw);
            const out = { ...seg, x: w, w: sw };
            w += sw;
            return out;
          });
          total += w;
          return { segs, w };
        });
        return { tokens, total, size, lyricFont, chordFont };
      };

      let lay = layout(1);
      if (lay.total > maxW) {
        const scale = Math.max(MIN_SCALE, maxW / lay.total * 0.995);
        lay = layout(scale);
      }

      // Hâlâ sığmıyorsa kelime sınırından satırlara böl
      const rows = [];
      let row = [];
      let x = 0;
      lay.tokens.forEach((token) => {
        if (token.space) { if (row.length) { row.push({ ...token, x }); x += token.w; } return; }
        if (x + token.w > maxW && row.length) { rows.push(row); row = []; x = 0; }
        row.push({ ...token, x });
        x += token.w;
      });
      if (row.length) rows.push(row);
      if (!rows.length) rows.push([]);

      rows.forEach((items) => {
        this.ensure(rowH);
        const ctx = this.ctx; // sayfa değişmiş olabilir: güncel tuval
        items.forEach((token) => {
          if (token.space) return;
          token.segs.forEach((seg) => {
            const sx = this.x0 + token.x + seg.x;
            if (seg.chord) {
              ctx.font = lay.chordFont;
              ctx.fillStyle = '#000';
              ctx.fillText(seg.chord, sx, this.y + px * 1.05);
            }
            if (seg.text) {
              ctx.font = lay.lyricFont;
              ctx.fillStyle = '#222';
              ctx.fillText(seg.text, sx, this.y + (block.hasChord ? px * 2.2 : px * 1.05));
            }
          });
        });
        this.y += rowH;
      });
    }

    note(block) {
      this.ensure(this.px * 1.6);
      this.font('italic', this.px * 0.9);
      this.ctx.fillStyle = '#555';
      this.ctx.fillText(`(${block.text})`, this.x0, this.y + this.px);
      this.y += this.px * 1.5;
    }

    song(model) {
      this.header(model);
      this.startColumns();
      if (!model.blocks.some((b) => b.type === 'line')) { this.paragraph('(Söz yok)', 'italic', this.px, '#777', 0); return; }
      model.blocks.forEach((block) => {
        if (block.type === 'section') this.section(block);
        else if (block.type === 'line') this.line(block);
        else if (block.type === 'note') this.note(block);
        else this.y += this.px * 0.7;
      });
    }

    index(title, rows, subtitle) {
      const { px } = this;
      this.paragraph(title, 'bold', px * 1.9, '#111', px * 0.1);
      this.paragraph(subtitle, '', px * 0.9, '#555', px * 0.8);
      const num = px * 2.6;
      let n = 0;
      rows.forEach((row) => {
        if (row.head) {
          n = 0;
          this.ensure(px * 3.4);
          this.y += px * 0.5;
          this.ctx.fillStyle = BAND[row.head.color] || BAND.none;
          this.ctx.fillRect(MARGIN, this.y, W - MARGIN * 2, px * 1.9);
          this.font('bold', px * 1.15);
          this.ctx.fillStyle = '#111';
          this.ctx.fillText(row.head.title, MARGIN + px * 0.6, this.y + px * 1.35);
          this.y += px * 2.5;
          return;
        }
        const { song } = row;
        this.ensure(px * 2);
        this.font('bold', px * 1.1);
        const head = this.ctx.measureText(song.title).width;
        this.ctx.fillStyle = '#777';
        this.ctx.textAlign = 'right';
        this.ctx.fillText(`${++n}.`, MARGIN + num - px * 0.5, this.y + px * 1.1);
        this.ctx.textAlign = 'left';
        this.ctx.fillStyle = '#111';
        this.ctx.fillText(song.title, MARGIN + num, this.y + px * 1.1);
        if (song.artist.trim()) {
          this.font('', px * 0.95);
          this.ctx.fillStyle = '#666';
          this.ctx.fillText(`—  ${song.artist.trim()}`, MARGIN + num + head + px * 0.6, this.y + px * 1.1);
        }
        this.y += px * 1.9;
      });
    }
  }

  const footers = (pages, label) => {
    const total = pages.length;
    pages.forEach((canvas, i) => {
      const ctx = canvas.getContext('2d');
      ctx.font = `${8 * PT}px ${FONT}`;
      ctx.fillStyle = '#999';
      ctx.textAlign = 'center';
      ctx.fillText(`${label}  ·  ${i + 1} / ${total}`, W / 2, H - MARGIN * 0.55);
      ctx.textAlign = 'left';
    });
  };

  /* Bir şarkı tek sayfaya sığmalı: önce yazı boyutu küçültülür (en çok 9 punto),
     olmazsa iki sütuna geçilir; en son çare olarak sayfa sayısı artar. */
  const fitSong = (model, sizePt) => {
    const fits = (pt, cols) => { const d = new Doc(pt, cols, true); d.song(model); return d.pages.length === 1; };
    let best = null;
    for (let pt = sizePt; pt >= 9 && !best; pt -= 0.5) if (fits(pt, 1)) best = { pt, cols: 1 };
    for (let pt = sizePt; pt >= 7 && !best; pt -= 0.5) if (fits(pt, 2)) best = { pt, cols: 2 };
    if (!best) best = { pt: 9, cols: 1 };
    const doc = new Doc(best.pt, best.cols);
    doc.song(model);
    return { doc, ...best };
  };

  /* ---------- Basit PDF yazıcı (her sayfa bir JPEG) ---------- */
  const toJpeg = (canvas) => new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then((b) => resolve(new Uint8Array(b))) : reject(new Error('jpeg'))), 'image/jpeg', 0.82);
  });

  const buildPdf = async (canvases, title) => {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = (data) => { const bytes = typeof data === 'string' ? enc.encode(data) : data; chunks.push(bytes); length += bytes.length; };
    const begin = (n) => { offsets[n] = length; push(`${n} 0 obj\n`); };
    const count = canvases.length;
    const info = 3 + 3 * count;
    const hexTitle = `\uFEFF${title}`.split('').map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('').toUpperCase();

    push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    begin(1); push('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    begin(2);
    push(`<< /Type /Pages /Count ${count} /Kids [${canvases.map((_, i) => `${5 + 3 * i} 0 R`).join(' ')}] >>\nendobj\n`);
    for (let i = 0; i < count; i += 1) {
      const jpeg = await toJpeg(canvases[i]);
      begin(3 + 3 * i);
      push(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
      push(jpeg);
      push('\nendstream\nendobj\n');
      const content = 'q 595.28 0 0 841.89 0 0 cm /Im0 Do Q';
      begin(4 + 3 * i);
      push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
      begin(5 + 3 * i);
      push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${3 + 3 * i} 0 R >> >> /Contents ${4 + 3 * i} 0 R >>\nendobj\n`);
      canvases[i].width = 1; // belleği bırak
      if (i % 4 === 3) await pause();
    }
    begin(info);
    push(`<< /Title <FEFF${hexTitle.slice(4)}> /Producer (Repertone) >>\nendobj\n`);
    const xref = length;
    push(`xref\n0 ${info + 1}\n0000000000 65535 f \n`);
    for (let n = 1; n <= info; n += 1) push(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
    push(`trailer\n<< /Size ${info + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, { type: 'application/pdf' });
  };

  const deliver = async (blob, name) => {
    const file = new File([blob], name, { type: 'application/pdf' });
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    // iPhone/iPad'de doğrudan indirme sınırlı: paylaşım sayfası "Dosyalara Kaydet" ve "Yazdır" sunar
    if (ios && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob);
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const fileName = (text) => `${text.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Repertone'}.pdf`;

  /* ---------- Pencere ---------- */
  let dialog;
  let busy = false;

  const build = () => {
    dialog = el('dialog');
    dialog.id = 'printDialog';
    dialog.innerHTML = `
      <header class="dlg-head">
        <h3 id="prTitle">PDF indir</h3>
        <button type="button" class="btn icon" data-close aria-label="Kapat"><svg class="i" aria-hidden="true"><use href="#i-close"/></svg></button>
      </header>
      <div class="dlg-body">
        <fieldset id="prKindBox"><legend>Ne indirilsin?</legend>
          <div class="seg" id="prKind">
            <button type="button" class="btn" data-v="names">Yalnız şarkı listesi</button>
            <button type="button" class="btn" data-v="all">Tüm şarkılar (söz + akor)</button>
          </div>
        </fieldset>
        <fieldset><legend>Yazı boyutu</legend>
          <div class="seg" id="prSize">
            <button type="button" class="btn" data-v="small">Küçük</button>
            <button type="button" class="btn" data-v="medium">Orta</button>
            <button type="button" class="btn" data-v="large">Büyük</button>
          </div>
        </fieldset>
        <div class="checks" id="prChordsBox"><label><input type="checkbox" id="prChords"> Akorlar dahil</label></div>
        <p class="hint" id="prInfo"></p>
      </div>
      <footer class="dlg-foot">
        <span id="prStatus" class="hint" role="status"></span>
        <span class="spacer"></span>
        <button type="button" class="btn" data-close>Vazgeç</button>
        <button type="button" id="prGo" class="btn accent" data-icon="download">PDF indir</button>
      </footer>`;
    document.body.append(dialog);
    dialog.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => { if (!busy) dialog.close(); }; });
    dialog.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
  };

  const choose = (id, value) => {
    $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === value)));
  };
  const chosen = (id) => $(id).querySelector('[aria-pressed="true"]')?.dataset.v;

  const open = ({ title, info, list, onGo }) => {
    if (!dialog) build();
    const prefs = readPrefs();
    $('prTitle').textContent = title;
    $('prInfo').textContent = info;
    $('prStatus').textContent = '';
    $('prKindBox').hidden = !list;
    choose('prKind', prefs.kind);
    choose('prSize', prefs.size);
    $('prChords').checked = prefs.chords;
    const sync = () => { $('prChordsBox').hidden = Boolean(list) && chosen('prKind') === 'names'; };
    sync();
    $('prKind').onclick = (e) => { const b = e.target.closest('button'); if (b) { choose('prKind', b.dataset.v); sync(); } };
    $('prSize').onclick = (e) => { const b = e.target.closest('button'); if (b) choose('prSize', b.dataset.v); };
    $('prGo').onclick = async () => {
      if (busy) return;
      const next = { size: chosen('prSize') || 'medium', chords: $('prChords').checked, kind: chosen('prKind') || 'all' };
      savePrefs(next);
      busy = true;
      $('prGo').disabled = true;
      try {
        await onGo(next, (text) => { $('prStatus').textContent = text; });
        dialog.close();
      } catch (e) {
        console.error(e);
        $('prStatus').textContent = 'PDF hazırlanamadı';
        toast('PDF hazırlanamadı');
      } finally {
        busy = false;
        $('prGo').disabled = false;
      }
    };
    dialog.showModal();
  };

  /* ---------- Girişler ---------- */
  const openSong = (id, steps = 0) => {
    const song = Store.get(id);
    if (!song) return;
    open({
      title: 'Şarkıyı PDF indir',
      info: `"${song.title}" · ekranda gördüğün ton ve akorlarla${steps ? ` (transpoze ${steps > 0 ? '+' : ''}${steps} dahil)` : ''}.`,
      list: false,
      onGo: async (opts, status) => {
        status('Hazırlanıyor…');
        const { doc } = fitSong(modelOf(song, steps, { chords: opts.chords }), SIZES[opts.size]);
        footers(doc.pages, 'Repertone');
        await deliver(await buildPdf(doc.pages, song.title), fileName(song.title));
      },
    });
  };

  const openList = (name) => {
    if (!name) return;
    const songs = Store.list(name);
    const rows = Store.rows(name);
    if (!songs.length) { toast('Listede şarkı yok'); return; }
    open({
      title: 'Listeyi PDF indir',
      info: `"${name}" · ${songs.length} şarkı, listedeki sırayla. Her şarkı tek sayfaya sığar (gerekirse yazı otomatik küçülür). Kendi kayıtlı tonuyla yazılır.`,
      list: true,
      onGo: async (opts, status) => {
        if (opts.kind === 'names') {
          status('Hazırlanıyor…');
          const doc = new Doc(SIZES[opts.size]);
          doc.index(name, rows, `${songs.length} şarkı`);
          footers(doc.pages, name);
          await deliver(await buildPdf(doc.pages, name), fileName(`${name} - şarkı listesi`));
          return;
        }
        const pages = [];
        let n = 0;
        const numbered = rows.map((r) => (r.head ? (n = 0, null) : { song: r.song, n: ++n })).filter(Boolean);
        for (let i = 0; i < numbered.length; i += 1) {
          status(`Şarkı ${i + 1} / ${numbered.length}`);
          pages.push(...fitSong(modelOf(numbered[i].song, 0, { chords: opts.chords }, numbered[i].n), SIZES[opts.size]).doc.pages);
          await pause();
        }
        footers(pages, name);
        status('PDF oluşturuluyor…');
        await deliver(await buildPdf(pages, name), fileName(`${name} - tüm şarkılar`));
      },
    });
  };

  // YouTube adresini kısaltır (aynı videoya gider); başka siteler olduğu gibi kalır
  const shortLink = (href) => {
    try {
      const u = new URL(href);
      const host = u.hostname.replace(/^(www|m)\./, '');
      let id = '';
      if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
      else if (host === 'youtube.com') id = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/) || [])[1];
      if (!id || !/^[\w-]{6,}$/.test(id)) return href;
      const t = u.searchParams.get('t') || u.searchParams.get('start');
      return `https://youtu.be/${id}${t && /^\d+s?$/.test(t) ? `?t=${t}` : ''}`;
    } catch { return href; }
  };

  // WhatsApp: liste metni. Başlıklar renk simgesiyle ayrı satır, numara her başlıkta 1'den;
  // her şarkı arasında boş satır; links=true ise linkli şarkının altına link konur
  const DOT = { rose: '🌸', peach: '🟠', sun: '🟡', green: '🟢', teal: '🔹', blue: '🔵', purple: '🟣', gray: '⚪' };
  const listText = (name, rows, links) => {
    let n = 0;
    const lines = rows.map((r) => {
      if (r.head) { n = 0; return `${DOT[r.head.color] ? `${DOT[r.head.color]} ` : ''}*${r.head.title}*`; }
      const s = r.song;
      return `${++n}. ${s.title.trim()}${s.artist && s.artist.trim() ? ` - ${s.artist.trim()}` : ''}${links && s.referenceUrl ? `\n▶ ${shortLink(s.referenceUrl)}` : ''}`;
    });
    return `${name}\n\n${lines.join('\n\n')}`;
  };

  const sendWhatsApp = (text) => {
    const a = document.createElement('a');
    a.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    a.target = '_blank';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  let waDialog = null;
  const shareList = (name) => {
    if (!name) { toast('Önce bir liste seç'); return; }
    const songs = Store.list(name);
    if (!songs.length) { toast('Listede şarkı yok'); return; }
    const withLinks = songs.filter((s) => s.referenceUrl).length;
    if (!waDialog) {
      waDialog = document.createElement('dialog');
      waDialog.id = 'waDialog';
      waDialog.innerHTML = `
        <header class="dlg-head">
          <h3>WhatsApp ile gönder</h3>
          <button type="button" class="btn icon" data-close aria-label="Kapat"><svg class="i" aria-hidden="true"><use href="#i-close"/></svg></button>
        </header>
        <div class="dlg-body">
          <p class="hint" id="waInfo"></p>
          <div class="seg" id="waChoice">
            <button type="button" class="btn accent" data-links="1" id="waLinks">Linkli gönder</button>
            <button type="button" class="btn" data-links="0">Linksiz gönder</button>
          </div>
        </div>`;
      document.body.append(waDialog);
      waDialog.querySelector('[data-close]').onclick = () => waDialog.close();
    }
    $('waInfo').textContent = `"${name}" · ${songs.length} şarkı. ${withLinks ? `${withLinks} şarkıda link var.` : 'Linki olan şarkı yok.'} Şarkılar arasında boş satır olur.`;
    $('waLinks').disabled = !withLinks;
    waDialog.querySelectorAll('#waChoice button').forEach((btn) => {
      btn.onclick = () => {
        waDialog.close();
        sendWhatsApp(listText(name, Store.rows(name), btn.dataset.links === '1'));
      };
    });
    waDialog.showModal();
  };

  const init = () => {
    $('btnWaList').onclick = () => shareList(Library.category);
    $('btnPrint').onclick = () => openSong(Stage.currentId, Stage.offset);
    $('btnPrintList').onclick = () => openList(Library.category);
  };

  return { init, openSong, openList, shareList };
})();

window.addEventListener('DOMContentLoaded', () => Exporter.init());
