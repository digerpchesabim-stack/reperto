'use strict';
/* Repertone — internetten ekleme
   Modüller: WebResults (sonuç listesi) · Importer (pano ve paylaşım) */

/* ================= WebResults (Tavily araması) ================= */
const WebResults = (() => {
  const { $, el, toast } = Util;
  const KEY = 'repertone_search_key'; // yalnızca bu cihazda; dışa aktarmaya girmez
  let request = 0;

  const getKey = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };

  const clear = () => {
    request++;
    $('webResults').replaceChildren();
    $('btnWebList').disabled = false;
  };

  const message = (text) => $('webResults').replaceChildren(el('li', 'hint', text));

  // Yalnızca başlık ve site adı gösterilir
  const item = ({ title, url }) => {
    let address;
    try { address = new URL(url); } catch { return null; }
    if (!/^https?:$/.test(address.protocol)) return null;
    const li = el('li');
    const link = el('a', 'result');
    link.href = address.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.append(el('span', 'card-title', String(title || address.hostname)), el('span', 'card-artist', address.hostname.replace(/^www\./, '')));
    li.append(link);
    return li;
  };

  const search = async () => {
    const text = $('search').value.trim();
    if (!text || Store.settings.live) return;
    const key = getKey();
    if (!key) {
      $('menuDialog').showModal();
      toast('Önce arama anahtarını gir');
      $('searchKey').focus();
      return;
    }
    clear();
    const mine = request;
    $('btnWebList').disabled = true;
    message('Aranıyor…');
    try {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query: `${text} şarkı sözü akor`, max_results: 8, search_depth: 'basic' }),
        signal: AbortSignal.timeout?.(15000),
      });
      if (!response.ok) {
        const reason = { 401: 'Anahtar geçersiz. ☰ menüsünden kontrol et.', 429: 'Çok sık arandı, biraz bekle.', 432: 'Aylık arama hakkı doldu.' };
        throw new Error(reason[response.status] || `Arama servisi hata verdi (${response.status}).`);
      }
      const data = await response.json();
      if (mine !== request) return;
      const items = (data.results || []).map(item).filter(Boolean);
      if (items.length) $('webResults').replaceChildren(...items);
      else message('Sonuç bulunamadı.');
    } catch (error) {
      if (mine !== request) return;
      message(error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Arama servisine ulaşılamadı. İnterneti kontrol et ya da "İnternette ara"yı kullan.'
        : error.message);
    }
    $('btnWebList').disabled = false;
  };

  const update = () => {
    clear();
    $('btnWebList').hidden = !$('search').value.trim();
  };

  const init = () => {
    $('btnWebList').onclick = search;
    $('search').addEventListener('input', update);
    $('search').addEventListener('keydown', (e) => { if (e.key === 'Enter' && getKey()) search(); });
    $('searchKey').value = getKey();
    $('searchKey').addEventListener('change', (e) => {
      const key = e.target.value.trim();
      try {
        if (key) localStorage.setItem(KEY, key); else localStorage.removeItem(KEY);
        toast(key ? 'Anahtar kaydedildi' : 'Anahtar silindi');
      } catch {
        toast('Anahtar kaydedilemedi');
      }
    });
    update();
  };

  return { init };
})();

/* ================= Importer (panodan / paylaşımdan yeni şarkı) ================= */
const Importer = (() => {
  const { $, toast } = Util;
  const SHARE_CACHE = 'repertone-share';
  const NOISE = /^\s*(https?:\/\/\S+|www\.\S+)\s*$|bedava-sitem|ücretsiz kayıt ol/i;

  // Paylaşılan/kopyalanan metni temizler, akorları çevirir, tonu akorlardan tahmin eder
  const prepare = (raw) => {
    let text = String(raw || '').replace(/\r/g, '').split('\n').filter((l) => !NOISE.test(l)).join('\n');
    // Chrome seçili metni tırnak içinde paylaşır
    // Baştaki boşluklar akorun sütunudur, silinmez
    text = text.replace(/^(\s*\n)+/, '').trimEnd();
    if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1);
    text = ChordSheet.convert(text).text.replace(/\n{3,}/g, '\n\n').trimEnd().slice(0, Store.MAX_LYRICS);
    return { lyrics: text, key: Music.detectKey(text) };
  };

  const openForm = (values, files, keep) => {
    if (keep) Editor.append(values);
    else Editor.open(null, Library.category, values);
    if (files?.length) Editor.addFiles(files);
    return Boolean(values.lyrics) && Editor.announce();
  };

  const fromClipboard = async () => {
    const title = $('search').value.trim().slice(0, 120);
    let raw = '';
    try { raw = await navigator.clipboard.readText(); } catch { /* izin yok */ }
    const values = prepare(raw);
    if (!openForm({ title, ...values })) {
      toast(values.lyrics ? 'Panodaki metin eklendi, kontrol et' : 'Pano okunamadı: Sözler alanına uzun basıp yapıştır');
    }
  };

  const fromShare = async (restored) => {
    const params = new URLSearchParams(location.search);
    if (!params.has('shared')) return;
    // Sahne modunda paylaşım bekletilir, kaybolmaz
    if (Store.settings.live) { toast('Sahne modu: paylaşılan şarkı Prova moduna dönünce açılacak'); return; }
    history.replaceState(history.state, '', location.pathname);
    try {
      const cache = await caches.open(SHARE_CACHE);
      const meta = await (await cache.match('share/meta'))?.json();
      if (!meta) return;
      const files = [];
      for (let i = 0; i < meta.files; i++) {
        const response = await cache.match(`share/file-${i}`);
        if (response) files.push(await response.blob());
      }
      await caches.delete(SHARE_CACHE);
      const values = prepare(meta.text);
      openForm({ title: String(meta.title || '').slice(0, 120), ...values }, files, restored);
      if (!values.lyrics && !files.length) toast('Yalnızca link geldi: sayfada metni seçip paylaş');
    } catch {
      toast('Paylaşılan içerik okunamadı');
    }
  };

  const init = () => {
    $('btnPaste').onclick = fromClipboard;
    fromShare(Editor.restore());
  };

  return { init, prepare, resume: () => fromShare(false) };
})();

WebResults.init();
Importer.init();
