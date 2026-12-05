'use strict';
/* Repertone — grup paylaşımı: uçtan uca şifreli repertuvar eşitleme.
   Yazma yetkisi Firebase Anonim Giriş kimliğiyle yalnızca kurucudadır (bkz. firestore.rules).
   Firebase yalnızca grup işlemlerinde yüklenir; yoksa uygulama aynen çevrimdışı çalışır. */

// Firebase web ayarı buraya yazılırsa üyeler ayar yapıştırmak zorunda kalmaz (gizli bilgi değildir)
const DEFAULT_FIREBASE_CONFIG = null;

const Sync = (() => {
  const { $, toast } = Util;
  const SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';
  const KEY = 'repertone_sync';
  const ITERATIONS = 600000;
  const MAX_CIPHER = 1000000;      // Firestore belge sınırı ~1 MiB
  const MIN_PASSWORD = 8;

  let state = {};       // { team }
  let backend = null;   // Firebase bağlantısı
  let aesKey = null;
  let unwatch = [];
  let pushTimer = 0;
  let busy = false;
  let failure = '';     // kurucu: son gönderim hatası
  let generation = 0;   // gruptan ayrılınca bekleyen işler geçersiz olur
  let retryTimer = 0;
  let retryDelay = 3000;
  let pending = null;   // üye: Sahne modundayken bekletilen grup verisi

  // Gönderme ve alma sırayla yapılır; eski veri yeniyi ezmesin
  let chain = Promise.resolve();
  const inOrder = (job) => {
    const result = chain.then(job);
    chain = result.catch(() => {});
    return result;
  };

  const team = () => state.team || null;
  const isOwner = () => team()?.role === 'owner';
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { toast('Grup bilgisi kaydedilemedi'); }
  };
  const config = () => DEFAULT_FIREBASE_CONFIG;

  /* ---- Şifreleme ---- */
  const utf8 = new TextEncoder();
  const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

  const toBase64 = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  // Grup adı: büyük/küçük harf, I/İ/ı farkı ve fazla boşluk önemsiz
  const normalizeCode = (code) => code.trim().replace(/\s+/g, ' ').replace(/[İIı]/g, 'i').toLowerCase().normalize('NFC');

  // Parola yavaş türetilir (tahmin zorlaşsın); oda adresi ve şifre anahtarı birbirinden bağımsızdır
  const derive = async (code, password) => {
    const { subtle } = crypto;
    const material = await subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits']);
    const master = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: utf8.encode(`repertone:v1:${normalizeCode(code)}`), iterations: ITERATIONS },
      material, 256,
    );
    const hkdf = await subtle.importKey('raw', master, 'HKDF', false, ['deriveBits', 'deriveKey']);
    const params = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8.encode(info) });
    return {
      room: hex(await subtle.deriveBits(params('room'), hkdf, 256)),
      key: await subtle.deriveKey(params('key'), hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    };
  };

  const pipe = async (bytes, stream) =>
    new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

  const seal = async (value, key = aesKey) => {
    let bytes = utf8.encode(JSON.stringify(value));
    const z = typeof CompressionStream === 'function' ? 1 : 0;
    if (z) bytes = await pipe(bytes, new CompressionStream('gzip'));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    return { iv: toBase64(iv), ciphertext: toBase64(cipher), z, updatedAt: Date.now() };
  };

  const open = async (doc, key = aesKey) => {
    let bytes = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(doc.iv) }, key, fromBase64(doc.ciphertext)));
    if (doc.z) bytes = await pipe(bytes, new DecompressionStream('gzip'));
    return JSON.parse(new TextDecoder().decode(bytes));
  };

  /* ---- Firebase ---- */
  const within = (promise, ms = 15000) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('zaman aşımı')), ms)),
  ]);

  let loading = null;
  const connectFirebase = () => {
    if (backend) return Promise.resolve(backend);
    loading ||= (async () => {
      const [app, auth, store] = await within(Promise.all(
        ['app', 'auth', 'firestore'].map((name) => import(`${SDK}firebase-${name}.js`))));
      const settings = config();
      const name = `repertone-${settings.projectId}`;
      const instance = app.getApps().find((a) => a.name === name) || app.initializeApp(settings, name);
      const session = auth.getAuth(instance);
      await within(session.authStateReady());
      if (!session.currentUser) await within(auth.signInAnonymously(session));
      const db = store.getFirestore(instance);
      const ref = (path) => store.doc(db, path);
      const data = (snap) => (snap.exists() ? snap.data() : null);
      backend = {
        uid: session.currentUser.uid,
        get: async (path) => data(await within(store.getDocFromServer(ref(path)))),
        set: (path, value) => within(store.setDoc(ref(path), value)),
        watch: (path, next, error) => store.onSnapshot(ref(path), (snap) => { const d = data(snap); if (d) next(d); }, error),
      };
      return backend;
    })().catch((error) => { loading = null; throw error; });
    return loading;
  };

  const path = (rest = '') => `teams/${team().room}${rest}`;

  /* ---- Repertuvar ---- */
  // Görseller ve kişisel çalınma geçmişi gönderilmez
  const libraryPayload = () => ({
    categories: [...Store.categories],
    songs: Store.snapshot.songs.map(({ images, playHistory, ...song }) => song),
    orders: { ...Store.snapshot.orders },
  });

  const counts = (library) => `${library.categories.length} liste · ${library.songs.length} şarkı`;

  const stamp = (library) => {
    team().lastSync = Date.now();
    team().summary = counts(library);
    persist();
    renderUI();
  };

  const fingerprint = async (library) => hex(await crypto.subtle.digest('SHA-256', utf8.encode(JSON.stringify(library))));

  // Kurucu: repertuvarı gönder. Aynı içerik yeniden yazılmaz (force hariç).
  const push = (force = false) => inOrder(() => doPush(force));
  const doPush = async (force) => {
    clearTimeout(pushTimer);
    if (!isOwner()) return null;
    const run = generation;
    const library = libraryPayload();
    const mark = await fingerprint(library);
    if (!force && mark === team().mark) return library;
    // Kurucunun verisi sıfırlanırsa herkesinki silinmesin
    const sent = team().sentIds || [];
    const present = new Set(library.songs.map((s) => s.id));
    const removed = sent.filter((id) => !present.has(id)).length;
    if (removed >= 3 || (removed >= 2 && removed > sent.length / 2)) {
      if (!force) { toast('Birden çok şarkı eksik; göndermek için menüde "Şimdi Eşitle"ye dokun'); return null; }
      if (!confirm(`${removed} şarkı gruptan ve üyelerin telefonundan silinecek. Gönderilsin mi?`)) return null;
    }
    const sealed = await seal(library);
    if (sealed.ciphertext.length > MAX_CIPHER) throw new Error('too-big');
    const server = await connectFirebase();
    if (run !== generation) return null;
    await server.set(path('/library/main'), sealed);
    if (run !== generation) return null;
    failure = '';
    team().mark = mark;
    team().sentIds = [...present];
    stamp(library);
    return library;
  };

  const onMode = () => {
    const doc = pending;
    if (Store.settings.live || !doc || !team()) return;
    pending = null;
    showPending();
    receive(doc).catch(() => toast('Bekleyen güncelleme uygulanamadı'));
  };

  // Üye: gelen repertuvarı cihaza işle (kurucunun hali geçerli)
  const receive = (doc) => inOrder(() => doReceive(doc));
  const showPending = () => ['stPending', 'libPending'].forEach((id) => { $(id).hidden = !pending; });

  // Sahne modunda ekran değişmesin: yeni veri Provaya dönünce işlenir
  const held = (doc) => {
    if (!Store.settings.live || !team().lastSync) return false;
    pending = doc.iv === team().applied ? null : doc;
    showPending();
    return true;
  };

  const musicOf = () => new Map(Store.snapshot.songs.map((s) => [s.id,
    JSON.stringify([s.title, s.artist, s.key, s.startKey, s.lyrics, s.notes, s.rhythm, s.bpm, s.capo])]));

  const doReceive = async (doc) => {
    const run = generation;
    const library = await open(doc);
    if (run !== generation || isOwner() || held(doc)) return null;
    pending = null;
    showPending();
    const openId = Stage.currentId;
    const openSong = openId && JSON.stringify(Store.get(openId));
    const music = () => new Map(Store.snapshot.songs.map((s) => [s.id, `${s.key}\n${s.lyrics}`]));
    const before = music();
    const seen = musicOf();
    const first = !team().lastSync;
    const result = Store.syncTeamLibrary(library, team().state);
    if (!result) { // kaydedilemedi: bekleyen veri kaybolmasın
      pending = doc;
      showPending();
      return null;
    }
    const after = music();
    Stage.forget([...before.keys()].filter((id) => before.get(id) !== after.get(id)));
    if (!first) {
      const now = musicOf();
      result.state.songIds.forEach((id) => {
        if (id === openId || seen.get(id) === now.get(id)) return;
        Marks.set(id, !seen.has(id) || Marks.get(id) === 'new' ? 'new' : 'changed');
      });
    }
    team().state = result.state;
    team().applied = doc.iv;
    stamp(result.incoming);
    if (result.changed) {
      Library.render();
      Stage.refresh(undefined, openSong === (openId && JSON.stringify(Store.get(openId))));
    }
    return result.incoming;
  };

  const explain = (error) => {
    if (!navigator.onLine) return 'İnternet yok';
    if (error?.message === 'too-big') return 'Repertuvar eşitleme için çok büyük';
    if (/permission/i.test(error?.code || '')) return 'Sunucu izin vermedi (güvenlik kurallarını kontrol et)';
    return 'Sunucuya bağlanılamadı; sürerse uygulamayı kapatıp aç';
  };

  const syncNow = async () => {
    if (!team() || busy) return;
    const run = generation;
    if (!navigator.onLine) { toast('İnternet yok'); return; }
    busy = true;
    renderUI();
    try {
      await ensureConnected();
      if (run !== generation) return;
      if (isOwner()) {
        const library = await push(true);
        if (library) toast(`Tüm listeler ve şarkılar gruba gönderildi (${counts(library)})`);
      } else {
        const doc = await (await connectFirebase()).get(path('/library/main'));
        if (!doc) { toast('Grupta henüz repertuvar yok'); return; }
        const library = await receive(doc);
        if (library) toast(`Tüm listeler ve şarkılar eşitlendi (${counts(library)})`);
      }
    } catch (error) {
      toast(explain(error));
    } finally {
      busy = false;
      renderUI();
    }
  };

  const stopWatching = () => {
    unwatch.forEach((stop) => stop());
    unwatch = [];
  };

  const watch = () => {
    stopWatching();
    const run = generation;
    // Dinleme koparsa artan aralıklarla yeniden bağlan
    const lost = () => {
      stopWatching();
      renderUI();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(start, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60000);
    };
    unwatch.push(backend.watch(path('/library/main'), (doc) => {
      retryDelay = 3000;
      if (run === generation) receive(doc).catch(() => {});
    }, lost));
  };

  let connecting = null;
  const ensureConnected = () => {
    if (!team()) return Promise.reject(new Error('grup yok'));
    if (backend && aesKey && (isOwner() || unwatch.length)) return Promise.resolve();
    if (connecting) return connecting;
    const job = (async () => {
      const run = generation;
      const derived = await derive(team().code, team().password);
      await connectFirebase();
      if (run !== generation) return;
      aesKey = derived.key;
      if (!isOwner()) { watch(); renderUI(); }
    })().finally(() => { if (connecting === job) connecting = null; });
    connecting = job;
    return job;
  };

  const start = () => {
    if (!team() || !config() || !navigator.onLine) return;
    ensureConnected()
      .then(() => (isOwner() ? push() : null))
      .catch((error) => { if (isOwner()) { failure = explain(error); renderUI(); } });
  };

  /* ---- Kur / katıl / ayrıl ---- */
  const reset = () => {
    generation++;
    stopWatching();
    clearTimeout(pushTimer);
    clearTimeout(retryTimer);
    connecting = null;
    failure = '';
    aesKey = null;
    pending = null;
    showPending();
  };

  const enter = async (create) => {
    if (busy) return;
    const name = $('teamName').value.trim().slice(0, 40);
    const password = $('teamPassword').value;
    if (!name) { toast('Grup adı gerekli'); return; }
    if (password.length < MIN_PASSWORD) { toast(`Şifre en az ${MIN_PASSWORD} karakter olmalı`); return; }
    if (!navigator.onLine) { toast('İnternet yok'); return; }
    const code = normalizeCode(name);
    busy = true;
    renderUI();
    try {
      const { room, key } = await derive(code, password);
      const server = await connectFirebase();
      const found = await server.get(`teams/${room}`);
      if (create) {
        if (found) { toast('Bu ad ve şifreyle bir grup var; “Katıl”a dokun'); return; }
        const meta = await seal({ name }, key);
        await server.set(`teams/${room}`, { ownerUid: server.uid, ...meta });
        reset();
        aesKey = key;
        state.team = { name, code, password, room, role: 'owner' };
        persist();
        await push(true);
        toast('Grup kuruldu ve repertuvar yüklendi');
      } else {
        let meta = null;
        try { if (found) meta = await open(found, key); } catch { /* yanlış şifre */ }
        if (!meta) { toast('Grup bulunamadı veya şifre hatalı'); return; }
        const doc = await server.get(`teams/${room}/library/main`);
        const library = doc ? await open(doc, key) : null;
        const owner = found.ownerUid === server.uid;
        reset();
        aesKey = key;
        state.team = {
          name: String(meta.name).slice(0, 40), code, password, room,
          role: owner ? 'owner' : 'member', state: { songIds: [], categories: [] },
        };
        persist();
        if (owner) {
          // Kurucu aynı cihazdan geri dönüyor: önce birleştir, sonra gönder
          if (library) {
            const keep = confirm('Gruptaki repertuvar bu telefondakiyle birleştirilsin mi?\n\nTamam: birleştir (silinmiş şarkılar geri gelebilir).\nİptal: gruba yalnızca bu telefondaki gönderilsin.');
            if (keep) Store.merge(Store.parseData(library), true);
            // Eksilen şarkı varsa gönderimden önce ayrıca onay istenir
            else state.team.sentIds = library.songs.map((s) => s.id);
          }
          Library.render();
          await push(true);
        } else {
          if (doc) await receive(doc);
          watch();
        }
        toast('Gruba katıldın');
      }
      $('teamPassword').value = '';
    } catch (error) {
      toast(explain(error));
    } finally {
      busy = false;
      renderUI();
    }
  };

  const leave = () => {
    reset();
    delete state.team;
    persist();
    renderUI();
  };

  // Kütüphane topluca değiştirilmeden önce: kurucuysa bağlantıyı kes
  const beforeReplace = () => {
    if (!isOwner()) return;
    leave();
    toast('Grup bağlantısı kesildi');
  };

  /* ---- Arayüz ---- */
  function renderUI() {
    const current = team();
    const ready = Boolean(config());
    $('teamJoin').hidden = Boolean(current);
    $('teamPanel').hidden = !current;
    $('teamNote').hidden = ready;
    ['btnTeamCreate', 'btnTeamJoin'].forEach((id) => { $(id).disabled = busy || !ready; });
    ['btnSyncNow', 'btnTeamLeave'].forEach((id) => { $(id).disabled = busy; });
    if (!current) return;
    $('teamTitle').textContent = current.name;
    $('teamRole').textContent = isOwner() ? 'Kurucu' : 'Üye';
    $('teamStatus').textContent = busy ? 'Eşitleniyor…'
      : failure ? `Gönderilemedi: ${failure}`
      : current.lastSync
        ? `Son eşitleme: ${new Date(current.lastSync).toLocaleTimeString('tr', { hour: '2-digit', minute: '2-digit' })} · ${current.summary}`
        : 'Henüz eşitlenmedi';
  }

  const copyInvite = async () => {
    const { name, password } = team();
    // Bağlantıda şifre yoktur; yalnızca grup adını doldurur
    const link = `${location.origin}${location.pathname}#davet=${encodeURIComponent(name)}`;
    const text = `Repertone grup daveti\n${link}\nGrup adı: ${name}\nŞifre: ${password}`;
    try {
      await navigator.clipboard.writeText(text);
      toast('Davet bilgisi kopyalandı');
    } catch {
      prompt('Kopyala:', text);
    }
  };

  const openInvite = () => {
    const match = location.hash.match(/^#davet=(.+)$/);
    if (!match) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    let name = '';
    try { name = decodeURIComponent(match[1]).slice(0, 40); } catch { return; }
    if (team()) { toast(`Zaten "${team().name}" grubundasın; önce gruptan ayrıl`); return; }
    if (Store.settings.live) { toast('Katılmak için Prova moduna geç, sonra daveti yeniden aç'); return; }
    $('teamName').value = name;
    if (!$('menuDialog').open) $('menuDialog').showModal();
    $('teamName').scrollIntoView({ block: 'center' });
    toast(config() ? 'Şifreyi yazıp "Katıl"a dokun' : 'Grup paylaşımı henüz kurulmadı');
  };

  const init = () => {
    try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { state = {}; }
    $('btnTeamCreate').onclick = () => enter(true);
    $('btnTeamJoin').onclick = () => enter(false);
    $('teamPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter' && config()) enter(false); });
    $('btnSyncNow').onclick = syncNow;
    $('btnTeamInvite').onclick = copyInvite;
    $('btnTeamLeave').onclick = () => {
      const warning = isOwner() ? ' Bu cihaz kurucu; aynı ad ve şifreyle “Katıl” diyerek dönebilirsin.' : '';
      if (confirm(`Gruptan ayrılınsın mı? Şarkılar cihazda kalır.${warning}`)) leave();
    };
    Store.onChange = () => {
      if (!isOwner()) return;
      clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        if (!navigator.onLine) return; // bağlantı gelince start() gönderir
        ensureConnected().then(() => push()).catch((error) => { failure = explain(error); renderUI(); toast(failure); });
      }, 1500);
    };
    window.addEventListener('online', start);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
    // Başka sekmede grup değiştiyse bu sekme eski yetkiyle göndermesin
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY) return;
      const previous = team()?.room;
      try { state = JSON.parse(e.newValue) || {}; } catch { state = {}; }
      if (team()?.room !== previous) { reset(); start(); }
      renderUI();
    });
    window.addEventListener('hashchange', openInvite);
    renderUI();
    start();
    openInvite();
  };

  return { init, beforeReplace, onMode };
})();

Sync.init();
