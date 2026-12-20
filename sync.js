'use strict';
/* Repertone — grup paylaşımı: birden çok grup, liste seçimi, düzenleme yetkisi, öneri, canlı takip, kurtarma.
   Her telefonun bir anahtar çifti ve ondan türeyen bir kodu vardır. Kurucu, grup anahtarını her
   üyeye onun açık anahtarıyla sarar; üye çıkınca anahtar yenilenir. Yetkiler firestore.rules'ta.
   Firebase yalnızca grup işlemlerinde yüklenir; yoksa uygulama aynen çevrimdışı çalışır. */

// Firebase web ayarı buraya yazılırsa üyeler ayar yapıştırmak zorunda kalmaz (gizli bilgi değildir)
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyArIhy8CdAkcPDDsDk8Z7FJAzgtZVSGWHU',
  authDomain: 'repertone.firebaseapp.com',
  projectId: 'repertone',
  storageBucket: 'repertone.firebasestorage.app',
  messagingSenderId: '203855363808',
  appId: '1:203855363808:web:e1d2809a389d31f8855a85',
};

const Sync = (() => {
  const { $, el, toast } = Util;
  const SDK = 'https://www.gstatic.com/firebasejs/13.4.0/';
  const KEY = 'repertone_sync';
  const ME = 'repertone_me';
  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // karışan 0/O ve 1/I yok
  const MAX_CIPHER = 1000000;      // Firestore belge sınırı ~1 MiB
  const MAX_CHANGE = 100000;
  const MAX_PROPOSAL = 400000;
  const MAX_MEMBERS = 30;
  const MAX_TEAMS = 10;
  const LIVE_FRESH = 10 * 60 * 1000;
  const HEARTBEAT_TTL = 150 * 1000; // yönetici sinyali bu süre gelmezse yayın bitmiş sayılır
  const PLAY_FRESH = 30 * 1000; // eski bir Başlat sonradan kaydırmayı çalıştırmasın

  let state = { teams: [] };
  let me = null;        // { name, code, pub, priv, registered, secret }
  let invites = [];
  let backend = null;   // Firebase bağlantısı
  let unwatchInvites = null;
  let busy = false;

  // Grup başına yalnızca bellekte duran durum
  const runtime = new Map();
  const rt = (t) => {
    if (!runtime.has(t.id)) {
      runtime.set(t.id, { stops: [], watching: false, connecting: null, base: null, changes: [], proposals: [],
        live: null, liveSeen: '', pending: false, failure: '', timer: 0, retry: 0, delay: 3000 });
    }
    return runtime.get(t.id);
  };

  // Gönderme, alma ve üyelik işlemleri sırayla yapılır
  let chain = Promise.resolve();
  const inOrder = (job) => {
    const result = chain.then(job);
    chain = result.catch(() => {});
    return result;
  };

  const teams = () => state.teams;
  const alive = (t) => state.teams.includes(t); // ayrılınca bekleyen işler geçersiz olur
  const isOwner = (t) => t.role === 'owner';
  const owned = () => teams().filter(isOwner);
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); vaultSoon?.(); return true; } catch { toast('Grup bilgisi kaydedilemedi'); return false; }
  };
  const saveMe = () => {
    try { localStorage.setItem(ME, JSON.stringify(me)); return true; } catch { toast('Ad ve kod kaydedilemedi'); return false; }
  };
  const config = () => DEFAULT_FIREBASE_CONFIG;
  const path = (t, rest = '') => `teams/${t.id}${rest}`;
  const pretty = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
  const cleanCode = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-8);
  const denied = (error) => /permission/i.test(error?.code || '');
  const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

  // Eksik alanları tamamlar; eski tek gruplu kayıt da buradan geçer
  const upgrade = (t) => {
    t.names ||= {};
    t.own ||= [];
    if (isOwner(t)) {
      if (!t.lists) { // eski grup: her şey paylaşılmış sayılır
        t.lists = [];
        t.all = true; // sonradan açılan listeler de paylaşılır
        t.loose = true;
      }
      t.members ||= [];
      t.perm ||= 'owner';
      t.editors ||= [];
      t.conductors ||= [];
    } else {
      t.state ||= { songIds: [], categories: [] };
      t.hash ||= {};
      t.sent ||= {};
      t.ids ||= {};   // grubun şarkı kimliği -> bu cihazdaki kimlik (çakışanlar)
      t.old ||= [];   // grup listesindeki, gönderilmeyecek kişisel şarkılar
    }
    return t;
  };

  /* ---- Şifreleme ---- */
  const utf8 = new TextEncoder();
  const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

  const toBase64 = (bytes) => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  };
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

  const pipe = async (bytes, stream) =>
    new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

  const seal = async (value, key) => {
    let bytes = utf8.encode(JSON.stringify(value));
    const z = typeof CompressionStream === 'function' ? 1 : 0;
    if (z) bytes = await pipe(bytes, new CompressionStream('gzip'));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    return { iv: toBase64(iv), ciphertext: toBase64(cipher), z, updatedAt: Date.now() };
  };

  const open = async (doc, key) => {
    let bytes = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(doc.iv) }, key, fromBase64(doc.ciphertext)));
    if (doc.z) bytes = await pipe(bytes, new DecompressionStream('gzip'));
    return JSON.parse(new TextDecoder().decode(bytes));
  };

  /* ---- Kimlik: ad + kod ---- */
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

  // Kod açık anahtardan türer: sunucudaki anahtar değiştirilirse kodla tutmaz
  const codeOf = async (pub) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64(pub)))]
    .slice(0, 8).map((b) => ALPHABET[b % 32]).join('');

  const createIdentity = async (name) => {
    const pair = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
    const pub = toBase64(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
    const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
    return { name, pub, priv, code: await codeOf(pub), registered: '' };
  };

  // İki telefonun anahtarından, yalnızca o ikisinin bildiği sarma anahtarı
  const wrapKey = async (theirPub, teamId) => {
    const { subtle } = crypto;
    const mine = await subtle.importKey('jwk', me.priv, ECDH, false, ['deriveBits']);
    const theirs = await subtle.importKey('raw', fromBase64(theirPub), ECDH, false, []);
    const shared = await subtle.deriveBits({ name: 'ECDH', public: theirs }, mine, 256);
    const hkdf = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8.encode(`repertone:wrap:${teamId}`) },
      hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  };

  const importGroupKey = (raw) => crypto.subtle.importKey('raw', fromBase64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const newGroupKey = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));

  const fingerprint = async (value) => hex(await crypto.subtle.digest('SHA-256', utf8.encode(JSON.stringify(value))));

  const saveName = async (value) => {
    const name = value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { toast('Adını yaz'); return; }
    try {
      // Başka sekmede oluşturulmuş kimlik ezilmesin
      me ||= JSON.parse(localStorage.getItem(ME));
      if (me) me.name = name; else me = await createIdentity(name);
    } catch { toast('Kod oluşturulamadı'); return; }
    if (!saveMe()) return;
    renderUI();
    toast(`Kodun: ${pretty(me.code)}`);
    // Süren bir kayıt varsa bitince yeni ad da gönderilir
    if (config() && navigator.onLine) (registering || Promise.resolve()).catch(() => {}).then(register).catch(() => {});
    start();
  };

  /* ---- Firebase ---- */
  const within = (promise, ms = 15000) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('zaman aşımı')), ms)),
  ]);

  let loading = null;
  const resetConnection = () => { backend = null; loading = null; };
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
      if (!session.currentUser) {
        const acct = me?.account;
        // Hesabı olan cihaz oturum kaybolursa aynı hesapla geri girer; böylece kimlik (uid) değişmez
        const back = acct?.authPass
          ? await within(auth.signInWithEmailAndPassword(session, authEmail(acct.h), acct.authPass)).then(() => true, () => false)
          : false;
        if (!back) await within(auth.signInAnonymously(session));
      }
      const db = store.getFirestore(instance);
      const ref = (p) => store.doc(db, p);
      const data = (snap) => (snap.exists() ? snap.data() : null);
      backend = {
        uid: session.currentUser.uid,
        auth, session,
        get: async (p) => data(await within(store.getDocFromServer(ref(p)))),
        set: (p, value) => within(store.setDoc(ref(p), value)),
        remove: (p) => within(store.deleteDoc(ref(p))),
        watch: (p, next, error) => store.onSnapshot(ref(p), (snap) => { const d = data(snap); if (d) next(d); }, error),
        watchList: (p, next, error) => store.onSnapshot(store.collection(db, p),
          (snap) => next(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), error),
      };
      return backend;
    })().catch((error) => { loading = null; throw error; });
    return loading;
  };

  // Kodu sunucudaki rehbere yazar; ad değiştiyse günceller
  let registering = null;
  const register = () => {
    registering ||= (async () => {
      const server = await connectFirebase();
      const markOf = (who) => `${server.uid}|${who.code}|${who.name}`;
      if (me.registered !== markOf(me)) {
        const found = await server.get(`users/${me.code}`);
        if (found && found.uid !== server.uid && me.account) {
          // Hesap başka cihazda açıldı: kimlik yenilenmez, kullanıcı tekrar giriş yapar
          me.displaced = true;
          saveMe();
          renderUI();
          throw soft('Hesabın başka cihazda açıldı; burada kullanmak için tekrar giriş yap');
        }
        if (found && found.uid !== server.uid) {
          // Oturum sıfırlanmış ya da kimlik başka cihaza taşınmış: eski kod artık bu telefonun değil
          me = await createIdentity(me.name);
          toast(`Kodun yenilendi: ${pretty(me.code)}`);
        }
        const sent = { code: me.code, name: me.name, pub: me.pub };
        await server.set(`users/${sent.code}`, { uid: server.uid, name: sent.name, pub: sent.pub });
        me.registered = markOf(sent);
        saveMe();
        renderUI();
      }
      return server;
    })().finally(() => { registering = null; });
    return registering;
  };

  /* ---- Repertuvar içeriği ---- */
  // Görseller ve kişisel çalınma geçmişi gönderilmez
  const bare = ({ images, playHistory, ...song }) => song;

  // Kurucu: yalnızca paylaşılan listeler ve onların şarkıları
  const listsOf = (t) => (t.all ? Store.categories : t.lists);
  const payload = (t) => {
    const categories = Store.categories.filter((c) => listsOf(t).includes(c));
    const shared = new Set(categories);
    const received = new Set(teams().filter((o) => !isOwner(o)).flatMap((o) => o.state.songIds));
    const published = new Set(t.sentIds || []);
    const songs = Store.snapshot.songs
      .filter((s) => (s.categories.length ? s.categories.some((c) => shared.has(c))
        : t.loose && (published.has(s.id) || !received.has(s.id))))
      .map((s) => ({ ...bare(s), categories: s.categories.filter((c) => shared.has(c)) }));
    const orders = {};
    categories.forEach((c) => { if (Store.snapshot.orders[c]) orders[c] = Store.snapshot.orders[c]; });
    // Silinenlerin izi (yalnızca kurucu cihazlar arası): paylaşılan listelerin adları ve şarkı kimlikleri
    const { tomb, catAt } = Store.snapshot;
    const lists = Object.fromEntries(Object.entries(tomb.l).filter(([n]) => shared.has(n) || t.all));
    return { categories, songs, orders, tomb: { s: tomb.s, l: lists }, catAt: Object.fromEntries(Object.entries(catAt).filter(([n]) => shared.has(n))) };
  };

  const counts = (lib) => `${lib.categories.length} liste · ${lib.songs.length} şarkı`;
  const stamp = (t, lib) => {
    t.lastSync = Date.now();
    t.summary = counts(lib);
    persist();
    renderUI();
  };

  // Şarkının içeriği değişti mi? (üyenin düzenlemesini anlamak için)
  const CONTENT = ['title', 'artist', 'key', 'startKey', 'keyLock', 'lyrics', 'notes', 'rhythm', 'pattern', 'bpm', 'capo', 'duration', 'referenceUrl', 'origin'];
  const signature = (song) => {
    const text = JSON.stringify(CONTENT.map((f) => song[f] ?? ''));
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return `${text.length}.${h >>> 0}`;
  };
  const parseSong = (raw) => Store.parseData({ songs: [raw] }).songs[0];
  const docId = async (text) => (await fingerprint(text)).slice(0, 32);

  // Diğer gruplara ait ya da üyenin kendisinin gönderdiği şarkılar silinmesin
  const protectedSongs = (t) => new Set([
    ...t.own,
    ...teams().filter((o) => o !== t).flatMap((o) => (isOwner(o) ? payload(o).songs.map((s) => s.id) : o.state.songIds)),
  ]);

  // İki grupta aynı adlı liste varsa sonradan gelen "Ad (Grup)" olur
  const localName = (t, remote) => {
    if (!Object.hasOwn(t.names, remote)) {
      const claimed = teams().filter((o) => o !== t)
        .flatMap((o) => (isOwner(o) ? listsOf(o) : o.state.categories));
      t.names[remote] = claimed.includes(remote) ? `${remote.slice(0, 20)} (${t.name.slice(0, 17)})` : remote;
    }
    return t.names[remote];
  };
  const remoteName = (t, local) => Object.keys(t.names).find((r) => t.names[r] === local) || local;

  // Başka bir kurucunun grubundaki (ya da kendi paylaştığım) farklı içerikli şarkı ezilmesin
  const founderOf = (t) => (isOwner(t) ? me?.pub : t.ownerPub);
  const localId = (t, song) => {
    const remote = String(song.id);
    if (Object.hasOwn(t.ids, remote)) return t.ids[remote];
    const mine = Store.get(remote);
    if (!mine || signature(mine) === signature(parseSong(song))) return remote;
    const claimed = teams().some((o) => o !== t && founderOf(o) !== founderOf(t)
      && (isOwner(o) ? payload(o).songs.some((s) => s.id === remote) : o.state.songIds.includes(remote)));
    if (!claimed) return remote;
    t.ids[remote] = `${remote.slice(0, 55)}~${t.id.slice(0, 8)}`;
    return t.ids[remote];
  };
  const remoteId = (t, local) => Object.keys(t.ids).find((r) => t.ids[r] === local) || local;

  const mapNames = (t, lib) => {
    const map = (name) => localName(t, String(name).slice(0, 40));
    const orders = {};
    Object.keys(lib.orders || {}).forEach((name) => { orders[map(name)] = lib.orders[name]; });
    return {
      categories: (lib.categories || []).map(map),
      songs: lib.songs.map((s) => ({ ...s, id: localId(t, s), categories: (s.categories || []).map(map) })),
      orders,
    };
  };
  const mapOrders = (t, orders) => {
    Object.keys(orders).forEach((name) => { orders[name] = orders[name].map((id) => t.ids[id] || id); });
  };

  const showPending = () => {
    const any = [...runtime.values()].some((r) => r.pending);
    ['stPending', 'libPending'].forEach((id) => { $(id).hidden = !any; });
  };
  const setPending = (t, value) => {
    rt(t).pending = value;
    showPending();
  };

  const soft = (text) => Object.assign(new Error(text), { soft: true });
  const RULES_MSG = 'Bu özellik için güvenlik kurallarını güncellemek gerekiyor';
  const explain = (error) => {
    if (error?.soft) return error.message;
    if (!navigator.onLine) return 'İnternet yok';
    if (error?.message === 'too-big') return 'Paylaşılan içerik çok büyük';
    if (denied(error)) return 'Sunucu izin vermedi (güvenlik kurallarını kontrol et)';
    return 'Sunucuya bağlanılamadı; sürerse uygulamayı kapatıp aç';
  };

  // Ek özellikler eski güvenlik kurallarıyla çalışmaz; temel paylaşımı durdurmasın
  const optional = (promise) => promise.then(() => true, () => false);

  /* ---- Kurucu ---- */
  const wrapFor = async (t, pub, value) => ({ ...(await seal(value, await wrapKey(pub, t.id))), epoch: t.epoch });

  // Grup anahtarını her üyeye kendi anahtarıyla sarıp yazar
  const distribute = async (server, t) => {
    // Kendisi ayrılan ya da daveti reddeden üyeye yeniden anahtar yazılmaz
    const staying = [];
    for (const member of t.members) {
      if (await server.get(path(t, `/members/${member.uid}`))) staying.push(member);
      if (!alive(t)) return false;
    }
    t.members = staying;
    persist();
    for (const member of t.members) {
      const doc = await wrapFor(t, member.pub, { key: t.key, name: t.name });
      if (!alive(t)) return false;
      await server.set(path(t, `/members/${member.uid}`), doc);
    }
    return true;
  };

  // Yetki kuralı ve kurtarma kaydı
  const saveSettings = async (server, t) => {
    const policy = {
      mode: t.perm,
      editors: t.members.filter((m) => t.editors.includes(m.code)).map((m) => m.uid),
      conductors: t.members.filter((m) => (t.conductors || []).includes(m.code)).map((m) => m.uid),
    };
    const policyMark = `${server.uid}|${JSON.stringify(policy)}`;
    if (t.policyMark !== policyMark && await optional(server.set(path(t, '/policy/main'), policy))) t.policyMark = policyMark;
    const record = {
      name: t.name, key: t.key, epoch: t.epoch, lists: t.lists, all: Boolean(t.all), loose: t.loose, perm: t.perm, editors: t.editors, conductors: t.conductors || [],
      members: t.members,
    };
    const recordMark = `${server.uid}|${await fingerprint(record)}`;
    if (t.recordMark !== recordMark && alive(t)
      && await optional(server.set(path(t, '/private/founder'), await wrapFor(t, me.pub, record)))) t.recordMark = recordMark;
    const secured = `${server.uid}|${me.secret}`;
    if (me.secret && t.secured !== secured
      && await optional(server.set(path(t, '/private/recovery'), { secret: me.secret }))) t.secured = secured;
    persist();
  };

  // Üye telefon değiştirip kurtardıysa anahtarı yeni cihazına yazılır
  const reconcile = async (server, t) => {
    for (const member of [...t.members]) {
      const user = await server.get(`users/${member.code}`);
      if (!alive(t)) return;
      if (!user || user.uid === member.uid || user.pub !== member.pub) continue;
      await server.set(path(t, `/members/${user.uid}`), await wrapFor(t, member.pub, { key: t.key, name: t.name }));
      await server.remove(path(t, `/members/${member.uid}`));
      member.uid = user.uid;
      persist();
    }
  };

  // Yetkili üyelerin değişikliklerini kurucunun kütüphanesine işler; silinecek belgeleri döner
  const absorb = async (t) => {
    const done = [];
    const touched = [];
    let waiting = false;
    for (const doc of rt(t).changes) {
      let change = null;
      try {
        if (doc.epoch === t.epoch) change = await open(doc, await importGroupKey(t.key));
      } catch { /* okunamayan belge atılır */ }
      if (!alive(t)) return { done: [], waiting };
      if (!change?.song?.id) { done.push(doc); continue; }
      if (Store.settings.live) { waiting = true; continue; } // Sahnede ekran değişmesin
      const song = parseSong(change.song);
      const mine = Store.get(song.id);
      const shared = new Set(payload(t).songs.map((s) => s.id));
      const lists = (Array.isArray(change.categories) ? change.categories : []).filter((c) => listsOf(t).includes(c) && Store.categories.includes(c));
      let ok = true;
      if (!mine) {
        // Kurucunun sildiği şarkı geri gelmesin
        if (change.isNew && lists.length && !(t.sentIds || []).includes(song.id)) {
          ok = Store.adopt({ ...song, categories: [] }, lists);
          if (ok) { Marks.set(song.id, 'new'); touched.push(song.id); }
        }
      } else if (shared.has(song.id) && signature(song) !== signature(mine)
        // Kurucu içeriğe dokunmadıysa (yalnızca hız vb. kaydı) üyeninki geçerli
        && (song.updatedAt > mine.updatedAt || t.sigs?.[song.id] === signature(mine))) {
        ok = Store.adopt({ ...song, categories: [] });
        if (ok) { Marks.set(song.id, 'changed'); touched.push(song.id); }
      }
      if (ok) done.push(doc);
    }
    if (touched.length) {
      Stage.forget(touched);
      Library.render();
      Stage.refresh(touched.includes(Stage.currentId) ? Stage.currentId : undefined, !touched.includes(Stage.currentId));
    }
    setPending(t, waiting);
    return { done, waiting };
  };

  const pullSibling = async (server, t) => {
    try {
      const doc = await server.get(path(t, '/library/main'));
      if (!doc || doc.epoch !== t.epoch || doc.iv === t.lastIv) return;
      const lib = await open(doc, await importGroupKey(t.key));
      if (!Array.isArray(lib.songs)) return;
      Store.merge(Store.parseData(lib), true);
      t.lastIv = doc.iv;
      persist();
    } catch { /* okunamazsa bu turda atlanır */ }
  };

  // Kurucu: paylaşılanları gönder. Aynı içerik yeniden yazılmaz (force hariç).
  const push = (t, force = false) => inOrder(() => doPush(t, force));
  const doPush = async (t, force) => {
    clearTimeout(rt(t).timer);
    if (!alive(t) || !isOwner(t)) return null;
    if (t.paused) {
      if (!force) return null;
      if (!confirm(`"${t.name}" grubundaki repertuvar bu telefondakiyle değiştirilecek. Gönderilsin mi?`)) return null;
    }
    const pause = t.paused;
    const server = await connectFirebase();
    if (!alive(t)) return null;
    const { done } = await absorb(t);
    if (!alive(t)) return null;
    // Aynı hesapla girilen diğer kurucu cihazın gönderdikleri önce alınır; böylece üst üste yazılmaz
    await pullSibling(server, t);
    if (!alive(t)) return null;
    const lib = payload(t);
    const mark = await fingerprint(lib);
    if (force || t.rekey || mark !== t.mark) {
      // Kurucunun verisi sıfırlanırsa herkesinki silinmesin
      const sent = t.sentIds || [];
      const present = new Set(lib.songs.map((s) => s.id));
      const removed = sent.filter((id) => !present.has(id)).length;
      if (!t.paused && !t.allow && (removed >= 3 || (removed >= 2 && removed > sent.length / 2))) {
        if (!force) { toast(`"${t.name}": birden çok şarkı eksik; göndermek için menüde "Şimdi Eşitle"ye dokun`); return null; }
        if (!confirm(`${removed} şarkı gruptan ve üyelerin telefonundan silinecek. Gönderilsin mi?`)) return null;
      }
      const { key, epoch } = t;
      const sealed = await seal(lib, await importGroupKey(key));
      if (sealed.ciphertext.length > MAX_CIPHER) throw new Error('too-big');
      if (!alive(t)) return null;
      if (t.rekey && !(await distribute(server, t))) return null;
      if (!alive(t) || t.epoch !== epoch || t.paused !== pause) return null;
      await server.set(path(t, '/library/main'), { ...sealed, epoch });
      t.lastIv = sealed.iv;
      if (!alive(t) || t.epoch !== epoch) return null;
      delete t.rekey;
      delete t.allow;
      if (t.paused === pause) delete t.paused;
      t.mark = mark;
      t.sentIds = [...present];
      t.sigs = Object.fromEntries(lib.songs.map((s) => [s.id, signature(s)]));
      stamp(t, lib);
    }
    rt(t).failure = '';
    await saveSettings(server, t);
    // İşlenen değişiklikler, arada yenisi yazılmadıysa silinir
    for (const doc of done) {
      const now = await server.get(path(t, `/changes/${doc.id}`)).catch(() => null);
      if (now && now.iv === doc.iv) await optional(server.remove(path(t, `/changes/${doc.id}`)));
    }
    return lib;
  };

  const schedule = (t, delay = 1500) => {
    clearTimeout(rt(t).timer);
    rt(t).timer = setTimeout(() => {
      if (!alive(t) || !navigator.onLine) return; // bağlantı gelince start() gönderir
      const job = isOwner(t) ? push(t) : inOrder(() => sendChanges(t));
      job.catch((error) => { rt(t).failure = explain(error); renderUI(); toast(rt(t).failure); });
    }, delay);
  };

  /* ---- Üye ---- */
  // Kendisine sarılmış grup anahtarını açar. null = üyelik yok
  const fetchKey = async (server, teamId, ownerPub) => {
    const mine = await server.get(`teams/${teamId}/members/${server.uid}`);
    if (!mine) return null;
    const { key, name } = await open(mine, await wrapKey(ownerPub, teamId));
    return { key, name: String(name).slice(0, 40), epoch: mine.epoch };
  };

  const dropped = (t) => {
    const { name } = t;
    leave(t);
    toast(`"${name}" grubundan çıkarıldın ya da grup kapatıldı. Şarkılar cihazda kaldı`);
  };

  // Grup listesine denk gelen kişisel şarkılar kendiliğinden gönderilmesin
  const keepPersonal = (t, categories, groupIds) => {
    const lists = new Set(categories);
    const found = Store.snapshot.songs.filter((s) => !groupIds.has(s.id) && s.categories.some((c) => lists.has(c)));
    t.old = [...new Set([...t.old, ...found.map((s) => s.id)])];
  };

  // Gelen repertuvar + henüz kurucuya işlenmemiş üye değişiklikleri
  const apply = (t) => inOrder(() => doApply(t));
  const doApply = async (t) => {
    const r = rt(t);
    let doc = r.base;
    if (!alive(t) || isOwner(t) || !doc) return null;
    if (doc.epoch !== t.epoch) {
      const fresh = await fetchKey(await connectFirebase(), t.id, t.ownerPub);
      if (!alive(t)) return null;
      if (!fresh) { dropped(t); return null; }
      Object.assign(t, fresh);
      // Eski anahtarla gönderilip işlenmemiş değişiklikler yeniden gönderilsin
      Object.keys(t.sent).forEach((id) => { if (id in t.hash) t.hash[id] = ''; });
      t.sent = {};
      persist();
      if (fresh.epoch !== doc.epoch) return null; // kurucunun gönderimi bekleniyor
    }
    doc = r.base;
    const key = await importGroupKey(t.key);
    const lib = await open(doc, key);
    const published = lib.songs.map((s) => parseSong(s));
    const applied = [doc.iv];
    for (const item of r.changes) {
      if (item.epoch !== t.epoch) continue;
      let change;
      try { change = await open(item, key); } catch { continue; }
      if (!change?.song?.id) continue;
      applied.push(item.iv);
      const i = lib.songs.findIndex((s) => s.id === change.song.id);
      const lists = (change.categories || []).filter((c) => lib.categories.includes(c));
      if (i >= 0) {
        if (change.song.updatedAt > lib.songs[i].updatedAt) lib.songs[i] = { ...change.song, categories: lib.songs[i].categories };
      } else if (change.isNew && lists.length) lib.songs.push({ ...change.song, categories: lists });
    }
    const mark = applied.sort().join();
    if (!alive(t)) return null;
    // Sahne modunda ekran değişmesin: yeni veri Provaya dönünce işlenir
    if (Store.settings.live && t.lastSync) { setPending(t, mark !== t.applied); return null; }

    const incoming = mapNames(t, lib);
    mapOrders(t, incoming.orders);
    const server = incoming.songs.map(parseSong);
    const copies = [];
    incoming.songs = incoming.songs.map((song, i) => {
      const local = Store.get(song.id);
      if (!local) return song;
      const mine = signature(local);
      if (mine === signature(server[i])) return song;
      const rejected = t.sent[song.id] === mine; // gönderdim ama geçerli sayılmadı
      const unsent = !rejected && song.id in t.hash && mine !== t.hash[song.id];
      // Henüz gönderilememiş daha yeni düzenlemem kalır
      if (unsent && t.edit && local.updatedAt > song.updatedAt) return { ...bare(local), categories: song.categories };
      // Üzerine yazılacak düzenleme kaybolmasın
      if (rejected || (unsent && (t.edit || t.exEditor))) copies.push(local);
      return song;
    });
    const openId = Stage.currentId;
    const openSong = openId && JSON.stringify(Store.get(openId));
    const music = () => new Map(Store.snapshot.songs.map((s) => [s.id, `${s.key}\n${s.lyrics}`]));
    const content = () => new Map(Store.snapshot.songs.map((s) => [s.id, signature(s)]));
    const before = music();
    const seen = content();
    const first = !t.lastSync;
    const ids = new Set(incoming.songs.map((s) => s.id));
    const previous = {
      songIds: [...t.state.songIds, ...Object.keys(t.sent).filter((id) => ids.has(id))],
      categories: t.state.categories,
    };
    const kept = copies.map((c) => ({ ...c, id: Util.uid(), title: `${c.title} (benim)`.slice(0, 120), categories: [] }));
    const added = incoming.categories.filter((c) => !t.state.categories.includes(c));
    kept.forEach((c) => { Store.adopt(c); t.old.push(c.id); });
    const result = Store.syncTeamLibrary(incoming, previous, protectedSongs(t));
    if (!result) { setPending(t, true); return null; } // kaydedilemedi: bekleyen veri kaybolmasın
    if (kept.length) toast(`Düzenlemen "(benim)" adlı kopyada saklandı`);
    delete t.exEditor;
    keepPersonal(t, added, ids);
    setPending(t, false);
    const after = music();
    Stage.forget([...before.keys()].filter((id) => before.get(id) !== after.get(id)));
    if (!first) {
      const now = content();
      result.state.songIds.forEach((id) => {
        if (id === openId || seen.get(id) === now.get(id)) return;
        Marks.set(id, !seen.has(id) || Marks.get(id) === 'new' ? 'new' : 'changed');
      });
    }
    const fresh = mark !== t.applied || result.changed || !t.lastSync;
    t.state = result.state;
    t.hash = {};
    server.forEach((s) => { t.hash[s.id] = signature(s); });
    published.forEach((s) => {
      const id = t.ids[s.id] || s.id;
      if (t.sent[id] === signature(s)) delete t.sent[id]; // kurucuya ulaştı
    });
    t.published = published.map((s) => t.ids[s.id] || s.id);
    copies.forEach((c) => { delete t.sent[c.id]; });
    t.applied = mark;
    // Değişen bir şey yoksa yazılmaz: açık iki sekme birbirini tetiklemesin
    if (fresh) stamp(t, result.incoming); else { persist(); renderUI(); }
    if (result.changed) {
      Library.render();
      Stage.refresh(undefined, openSong === (openId && JSON.stringify(Store.get(openId))));
    }
    if (t.edit) schedule(t);
    return result.incoming;
  };

  // Yetkili üye: kendi düzenlemelerini ve grup listesine eklediği yeni şarkıları gönderir
  const sendChanges = async (t) => {
    if (!alive(t) || isOwner(t) || !t.edit || !t.key) return;
    const known = new Set(t.state.songIds);
    const lists = new Set(t.state.categories);
    const elsewhere = protectedSongs({ ...t, own: [] });
    const server = await connectFirebase();
    for (const local of [...Store.snapshot.songs]) {
      const categories = local.categories.filter((c) => lists.has(c));
      const sig = signature(local);
      const edited = known.has(local.id) && local.id in t.hash && sig !== t.hash[local.id];
      const added = !known.has(local.id) && categories.length && local.updatedAt > (t.since || Infinity)
        && !elsewhere.has(local.id) && !t.old.includes(local.id);
      if (!(edited || added) || t.sent[local.id] === sig) continue;
      // Kurucu henüz almadıysa sonraki düzeltmede de "yeni" sayılır
      const isNew = Boolean(added) || (t.own.includes(local.id) && !(t.published || []).includes(local.id));
      const id = remoteId(t, local.id);
      const sealed = await seal({ song: { ...bare(local), id }, categories: categories.map((c) => remoteName(t, c)), isNew },
        await importGroupKey(t.key));
      if (sealed.ciphertext.length > MAX_CHANGE) { toast(`"${local.title}" gruba göndermek için çok büyük`); continue; }
      if (!alive(t)) return;
      await server.set(path(t, `/changes/${await docId(id)}`), { ...sealed, epoch: t.epoch });
      t.sent[local.id] = sig;
      if (added) t.own = [...new Set([...t.own, local.id])];
      t.hash[local.id] = sig;
      persist();
    }
  };

  const setPolicy = (t, policy) => {
    const uid = backend?.uid;
    const conduct = Boolean(policy) && Array.isArray(policy.conductors) && policy.conductors.includes(uid);
    if (conduct !== Boolean(t.conduct)) {
      t.conduct = conduct;
      persist();
      if (!conduct && conducting && !conductable().length) stopConduct();
      updateBar();
    }
    const edit = Boolean(policy) && (policy.mode === 'all' || (policy.mode === 'some' && policy.editors.includes(uid)));
    if (edit === Boolean(t.edit)) return;
    t.edit = edit;
    if (!edit) t.exEditor = true;
    else {
      delete t.exEditor;
      keepPersonal(t, t.state.categories, new Set(t.state.songIds));
      // Yetki öncesi yerel farklar gönderilmesin
      t.since = Date.now();
      t.sent = {};
      Object.keys(t.hash).forEach((id) => { const s = Store.get(id); if (s) t.hash[id] = signature(s); });
    }
    persist();
    renderUI();
  };

  // Gelen yayını çözer; yönetici adı şeridi ve devralma buradan beslenir
  const readLive = async (t) => {
    const r = rt(t);
    const doc = r.live;
    if (!doc || doc.epoch !== t.epoch) { r.msg = null; updateBar(); return null; }
    if (r.msgIv !== doc.iv) {
      try { r.msg = { ...(await open(doc, await importGroupKey(t.key))), at: doc.updatedAt }; r.msgIv = doc.iv; } catch { r.msg = null; }
    }
    const msg = r.msg;
    if (msg && conducting && msg.uid !== backend?.uid && !msg.end && Date.now() - msg.at < LIVE_FRESH) {
      stopConduct(true);
      toast(`${msg.by || 'Başka biri'} sahne yönetimini devraldı`);
    }
    updateBar();
    return msg;
  };

  const follow = async (t) => {
    const r = rt(t);
    const doc = r.live;
    if (t.follow === false || !doc || !Store.settings.live || doc.iv === r.liveSeen || doc.epoch !== t.epoch) return;
    if (Date.now() - doc.updatedAt > LIVE_FRESH) return;
    const msg = await readLive(t);
    if (!msg || !alive(t) || t.follow === false || !Store.settings.live) return;
    r.liveSeen = doc.iv;
    // Deneme anahtarı açıksa aynı hesabın öbür cihazı da izler (yönetici olan cihaz kendini izlemez)
    let selfTest = false;
    try { selfTest = localStorage.getItem('repertone_selftest') === '1'; } catch { /* yok */ }
    if ((msg.uid === backend?.uid && (!selfTest || conducting)) || msg.end || msg.hb || !msg.id) return;
    const fresh = Date.now() - doc.updatedAt < PLAY_FRESH;
    Stage.follow(t.ids?.[msg.id] || String(msg.id), fresh ? msg.play : undefined, fresh ? msg.pos : undefined, fresh ? msg.v : undefined);
  };

  /* ---- Bağlantı ---- */
  const stopWatching = (t) => {
    const r = rt(t);
    r.stops.forEach((stop) => stop());
    r.stops = [];
    r.watching = false;
  };

  // İzin reddedildiyse: gerçekten çıkarıldık mı?
  const checkMembership = async (t) => {
    try {
      const server = await connectFirebase();
      const mine = await server.get(path(t, `/members/${server.uid}`));
      if (alive(t) && !mine && !t.waiting) { dropped(t); return; }
      if (alive(t) && mine) toast('Sunucu izin vermedi (güvenlik kurallarını kontrol et)');
    } catch { /* bağlantı yok: sonra yeniden denenir */ }
  };

  const retryLater = (t) => {
    const r = rt(t);
    clearTimeout(r.retry);
    r.retry = setTimeout(() => { if (alive(t)) connect(t); }, r.delay);
    r.delay = Math.min(r.delay * 2, 60000);
  };

  const watch = (server, t) => {
    const r = rt(t);
    stopWatching(t);
    r.watching = true;
    r.first = new Promise((done) => { r.firstDone = done; }); // açılışta ilk gelen repertuvar işlenince çözülür
    const live = () => alive(t) && rt(t) === r;
    const ignore = () => {};
    const quietly = (promise) => promise.catch(ignore);
    if (isOwner(t)) {
      r.stops.push(server.watchList(path(t, '/changes'), (list) => {
        if (!live()) return;
        r.changes = list;
        if (list.length) schedule(t, 300);
      }, ignore));
      r.stops.push(server.watchList(path(t, '/proposals'), async (list) => {
        const found = [];
        for (const doc of list) {
          try {
            const data = await open(doc, await importGroupKey(t.key));
            const from = t.members.find((m) => doc.id.startsWith(`${m.uid}_`));
            if (from && data.pull && Array.isArray(data.songIds)) {
              found.push({ id: doc.id, from: from.name, pull: true, name: String(data.name || '').slice(0, 40), songIds: data.songIds.slice(0, 600).map(String), songs: [] });
            } else if (from && Array.isArray(data.songs)) found.push({ id: doc.id, from: from.name, name: String(data.name).slice(0, 40), songs: data.songs.slice(0, 300) });
          } catch { /* eski anahtarla yazılmış öneri */ }
        }
        if (!live()) return;
        r.proposals = found;
        renderUI();
      }, ignore));
      r.stops.push(server.watch(path(t, '/live/main'), (doc) => {
        if (!live()) return;
        r.live = doc;
        quietly(readLive(t).then(() => follow(t)));
      }, ignore));
      // Başka bir kurucu cihaz repertuvarı değiştirdiyse bu cihaz da alır
      r.stops.push(server.watch(path(t, '/library/main'), (doc) => {
        if (live() && doc.iv !== t.lastIv && !t.paused) schedule(t, 1500);
      }, ignore));
      return;
    }
    // Dinleme koparsa artan aralıklarla yeniden bağlan
    const lost = (error) => {
      stopWatching(t);
      renderUI();
      if (denied(error)) checkMembership(t);
      retryLater(t);
    };
    r.stops.push(server.watch(path(t, '/library/main'), (doc) => {
      r.delay = 3000;
      if (!live()) return;
      r.base = doc;
      quietly(apply(t)).then(() => r.firstDone?.());
    }, lost));
    r.stops.push(server.watchList(path(t, '/changes'), (list) => {
      if (!live()) return;
      const had = r.changes.length;
      r.changes = list;
      if (list.length || had) quietly(apply(t));
    }, ignore));
    r.stops.push(server.watchList(path(t, '/grants'), (list) => { if (live() && list.length) quietly(takeGrants(t, list, server.uid)); }, ignore));
    r.stops.push(server.watch(path(t, '/policy/main'), (policy) => { if (live()) setPolicy(t, policy); }, ignore));
    r.stops.push(server.watch(path(t, '/live/main'), (doc) => {
      if (!live()) return;
      r.live = doc;
      quietly(readLive(t).then(() => follow(t)));
    }, ignore));
  };

  const connect = (t) => {
    const r = rt(t);
    if (r.connecting) return r.connecting;
    if (r.watching) {
      if (!isOwner(t) || Date.now() - r.reconciled < 60000) return Promise.resolve();
      r.reconciled = Date.now();
      return optional(register().then((server) => inOrder(() => reconcile(server, t))));
    }
    r.connecting = (async () => {
      const server = await register();
      if (!alive(t)) return;
      if (isOwner(t)) {
        r.reconciled = Date.now();
        await optional(reconcile(server, t));
        if (!alive(t)) return;
        watch(server, t);
        return;
      }
      if (t.waiting) {
        const got = await fetchKey(server, t.id, t.ownerPub).catch((error) => { if (denied(error)) return null; throw error; });
        if (!alive(t)) return;
        if (!got) { retryLater(t); return; }
        Object.assign(t, got);
        delete t.waiting;
        persist();
      }
      watch(server, t);
      renderUI();
    })().finally(() => { r.connecting = null; });
    return r.connecting;
  };

  const watchInvites = async () => {
    if (unwatchInvites) return;
    const server = await register();
    if (unwatchInvites) return;
    unwatchInvites = server.watchList(`users/${me.code}/invites`, (list) => {
      invites = list;
      renderUI();
    }, () => { unwatchInvites = null; });
  };

  // Kurtarma gizli değeri bir kez sunucuya yazılır
  const secure = async () => {
    const server = await register();
    if (!me.secret) { me.secret = randomHex(32); saveMe(); }
    const mark = `${server.uid}|${me.code}`;
    if (me.secured !== mark) {
      await server.set(`users/${me.code}/private/recovery`, { secret: me.secret });
      me.secured = mark;
      saveMe();
    }
    return server;
  };

  // 'none' = eşitlenecek grup yok, 'ok' = gruplar güncel, 'failed' = en az bir grup bağlanamadı
  const start = () => {
    if (!config() || !navigator.onLine || !me) return Promise.resolve('none');
    watchInvites().catch(() => {});
    return optional(secure()).then(() => Promise.all(teams().map((t) => connect(t)
      .then(() => {
        if (isOwner(t)) return push(t);
        if (t.edit) schedule(t);
        return rt(t).first || null; // üye: gruptan ilk repertuvar gelip işlenene kadar
      })
      .then(() => 'ok')
      .catch((error) => { rt(t).failure = explain(error); renderUI(); return 'failed'; }))))
      .then((results) => (!results.length ? 'none' : results.includes('failed') ? 'failed' : 'ok'))
      .catch(() => 'failed');
  };

  /* ---- Grup kur / davet / üyeler / ayrıl ---- */
  const forgetRuntime = (t) => {
    if (!runtime.has(t.id)) return;
    stopWatching(t);
    clearTimeout(rt(t).timer);
    clearTimeout(rt(t).retry);
    runtime.delete(t.id);
    showPending();
  };

  const leave = (t) => {
    forgetRuntime(t);
    state.teams = state.teams.filter((o) => o !== t);
    persist();
    renderUI();
  };

  // Ortak kalıp: tek seferde bir işlem, internet gerekli, hata bildirilir
  const action = async (job) => {
    if (busy) return;
    if (!navigator.onLine) { toast('İnternet yok'); return; }
    busy = true;
    renderUI();
    try {
      await job();
    } catch (error) {
      toast(explain(error));
    } finally {
      busy = false;
      renderUI();
    }
  };

  const createTeam = () => {
    const name = $('teamName').value.trim().slice(0, 40);
    if (!me) { toast('Önce adını kaydet'); return; }
    if (!name) { toast('Grup adı gerekli'); return; }
    if (teams().length >= MAX_TEAMS) { toast(`En çok ${MAX_TEAMS} grup olabilir`); return; }
    action(async () => {
      const server = await register();
      await optional(secure());
      const id = randomHex(16);
      await server.set(`teams/${id}`, { ownerUid: server.uid, ownerPub: me.pub });
      const t = upgrade({ id, name, key: newGroupKey(), epoch: 1, role: 'owner', members: [], lists: [], loose: false });
      state.teams.push(t);
      rt(t).open = true;
      persist();
      $('teamName').value = '';
      await push(t, true);
      await connect(t);
      toast('Grup kuruldu. Paylaşılacak listeleri seç, üyeleri kodlarıyla ekle');
    });
  };

  const addMember = (t, input) => {
    const code = cleanCode(input);
    if (code.length !== 8) { toast('Kod 8 karakter olmalı, örnek K7M4-Q2XD'); return; }
    action(async () => {
      const server = await register();
      if (code === me.code) { toast('Bu senin kodun'); return; }
      if (t.members.length >= MAX_MEMBERS) { toast(`En çok ${MAX_MEMBERS} üye eklenebilir`); return; }
      const user = await server.get(`users/${code}`);
      if (!alive(t)) return;
      if (!user || await codeOf(user.pub) !== code) { toast('Bu kodla kimse bulunamadı. Arkadaşın uygulamayı internete bağlıyken açsın'); return; }
      const name = String(user.name).slice(0, 40);
      if (!confirm(`${name} (${pretty(code)}) "${t.name}" grubuna eklensin mi?`)) return;
      await inOrder(async () => {
        if (!alive(t)) return;
        const member = { uid: user.uid, code, name, pub: user.pub };
        const doc = await wrapFor(t, user.pub, { key: t.key, name: t.name });
        if (!alive(t)) return;
        // Yazma yarıda kalsa da kurucu üyeyi görsün ve çıkarabilsin
        t.members = [...t.members.filter((m) => m.uid !== user.uid && m.code !== code), member];
        persist();
        renderUI();
        await server.set(path(t, `/members/${user.uid}`), doc);
        await server.set(`users/${code}/invites/${t.id}`, { ownerName: me.name, at: Date.now() });
        if (!alive(t)) return;
        rt(t).draft = '';
        toast(`${name} eklendi; davet onun telefonunda görünecek`);
      });
      await push(t);
    });
  };

  const removeMember = (t, member) => {
    if (!confirm(`${member.name} gruptan çıkarılsın mı? Yeni güncellemeleri göremez; daha önce inen şarkılar telefonunda kalır.`)) return;
    action(async () => {
      const server = await register();
      await push(t); // bekleyen üye değişiklikleri eski anahtarla yazıldı: önce işlensin
      await inOrder(async () => {
        if (!alive(t)) return;
        await server.remove(path(t, `/members/${member.uid}`));
        await server.remove(`users/${member.code}/invites/${t.id}`);
        // Yeni anahtar: önce cihaza kaydedilir, yarıda kalırsa sonraki gönderim tamamlar
        t.members = t.members.filter((m) => m.uid !== member.uid);
        t.editors = t.editors.filter((c) => c !== member.code);
        t.conductors = (t.conductors || []).filter((c) => c !== member.code);
        t.key = newGroupKey();
        t.epoch += 1;
        t.rekey = true;
        persist();
      });
      await push(t);
      toast(`${member.name} gruptan çıkarıldı`);
    });
  };

  const dropInvite = (server, invite) => server.remove(`users/${me.code}/invites/${invite.id}`);
  const joined = (id) => teams().find((t) => t.id === id);

  const accept = (invite) => {
    if (joined(invite.id)) { action(async () => dropInvite(await register(), invite)); return; }
    if (teams().length >= MAX_TEAMS) { toast(`En çok ${MAX_TEAMS} grup olabilir`); return; }
    action(async () => {
      const server = await register();
      // Yalnızca "izin yok" geçersiz davettir; bağlantı hatasında davet silinmez
      const info = await server.get(`teams/${invite.id}`).catch((error) => {
        if (denied(error)) return null;
        throw error;
      });
      const got = info && await fetchKey(server, invite.id, info.ownerPub);
      if (!got) {
        await dropInvite(server, invite);
        toast('Davet artık geçerli değil');
        return;
      }
      // Kurucunun adı beyandır; kodu anahtarından hesaplanır
      const founder = pretty(await codeOf(info.ownerPub));
      if (!confirm(`"${got.name}" grubuna katılınsın mı?\nGrup kurucusunun kodu: ${founder}`)) return;
      if (joined(invite.id)) return;
      const t = upgrade({ id: invite.id, role: 'member', ownerPub: info.ownerPub, ...got });
      state.teams.push(t);
      persist();
      await dropInvite(server, invite);
      await connect(t);
      const doc = await server.get(path(t, '/library/main'));
      if (doc) { rt(t).base = doc; await apply(t); }
      toast('Gruba katıldın');
    });
  };

  const decline = (invite) => action(async () => {
    const server = await register();
    // Zaten üye olunan grubun tekrar daveti reddedilirse üyelik silinmez
    if (!joined(invite.id)) await server.remove(`teams/${invite.id}/members/${server.uid}`);
    await dropInvite(server, invite);
  });

  const quit = (t) => {
    const owner = isOwner(t);
    if (!confirm(owner ? `"${t.name}" grubu kapatılsın mı? Üyeler güncelleme alamaz. Şarkılar herkesin cihazında kalır.` : `"${t.name}" grubundan ayrılınsın mı? Şarkılar cihazda kalır.`)) return;
    action(async () => {
      const server = await connectFirebase();
      try {
        await inOrder(async () => {
          if (!alive(t)) return;
          const uids = owner ? t.members.map((m) => m.uid) : [server.uid];
          for (const uid of uids) await server.remove(path(t, `/members/${uid}`));
          if (owner) for (const m of t.members) await server.remove(`users/${m.code}/invites/${t.id}`);
        });
      } catch (error) {
        // Sunucu bu telefonu artık tanımıyor: yine de cihazdan ayrıl
        if (!denied(error)) throw error;
        toast('Sunucu bu telefonu tanımıyor; grup yalnızca bu cihazdan kaldırıldı');
      }
      leave(t);
    });
  };

  const syncNow = (t) => action(async () => {
    try {
      rt(t).reconciled = 0;
      await connect(t);
      if (!alive(t)) return;
      if (isOwner(t)) {
        const lib = await push(t, true);
        if (lib) toast(`Paylaşılanlar gruba gönderildi (${counts(lib)})`);
      } else {
        if (t.waiting) { toast('Grup kurucusu uygulamayı açınca bağlanacak'); return; }
        const doc = await (await connectFirebase()).get(path(t, '/library/main'));
        if (!doc) { toast('Grupta henüz repertuvar yok'); return; }
        rt(t).base = doc;
        const lib = await apply(t);
        await inOrder(() => sendChanges(t));
        if (lib) toast(`Eşitlendi (${counts(lib)})`);
      }
    } catch (error) {
      if (alive(t) && !isOwner(t) && denied(error)) await checkMembership(t);
      else throw error;
    }
  });

  /* ---- Paylaşım ayarları, öneri, canlı takip ---- */
  const setShared = (t, name, on) => {
    const loose = name === null;
    if (!on) {
      const text = loose ? 'Listesiz şarkılar' : `"${name}" listesi`;
      if (!confirm(`${text} "${t.name}" grubundan kaldırılsın mı? Başka paylaşılan listede olmayan şarkılar üyelerin telefonundan silinir.`)) { renderUI(); return; }
      t.allow = true;
    }
    if (loose) t.loose = on;
    else if (t.all) { t.lists = Store.categories.filter((c) => on || c !== name); delete t.all; }
    else t.lists = on ? [...new Set([...t.lists, name])] : t.lists.filter((c) => c !== name);
    persist();
    renderUI();
    schedule(t, 200);
  };

  const setPerm = (t, perm, editors = t.editors) => {
    t.perm = perm;
    t.editors = editors;
    persist();
    renderUI();
    schedule(t, 200);
  };

  const setConductors = (t, list) => {
    t.conductors = list;
    persist();
    renderUI();
    schedule(t, 200);
  };

  const propose = (t, name) => {
    const songs = Store.list(name);
    if (!songs.length) { toast('Boş liste önerilemez'); return; }
    if (!confirm(`"${name}" listesi (${songs.length} şarkı) grup kurucusuna önerilsin mi?`)) return;
    sendProposal(t, name, songs, true);
  };

  const sendProposal = (t, name, songs, mine = false) => {
    action(async () => {
      const server = await register();
      const sealed = await seal({ name, songs: songs.map((s) => ({ ...bare(s), categories: [] })) }, await importGroupKey(t.key));
      if (sealed.ciphertext.length > MAX_PROPOSAL) { toast('Liste öneri için çok büyük'); return; }
      await server.set(path(t, `/proposals/${server.uid}_${(await docId(`${name}${Date.now()}`)).slice(0, 16)}`), { ...sealed, epoch: t.epoch });
      if (mine) t.own = [...new Set([...t.own, ...songs.map((s) => s.id)])];
      persist();
      toast('Lütfen grup liderinin onayını bekleyin');
    });
  };

  /* Alınan şarkıları hedefe koyar: yetki varsa hemen, yoksa hedef grubun kurucusuna önerir */
  const deliver = (songs, listName, ws) => {
    const tg = ws ? teams().find((t) => t.id === ws) : null;
    if (ws && !tg) { toast('Grup bulunamadı'); return; }
    const inGroup = tg && !isOwner(tg) ? (tg.state?.categories || []).find((c) => c.toLowerCase() === listName.toLowerCase()) : '';
    const direct = !tg || isOwner(tg) || Boolean(tg.edit && inGroup);
    if (!direct) {
      const fresh = songs.map((s) => ({ ...s, id: Util.uid(), src: s.src || s.id, categories: [] }));
      sendProposal(tg, listName, fresh);
      return;
    }
    const plan = Store.planCopy(songs, inGroup || listName, ws);
    if (!plan.added.length && !plan.updated.length) { toast('Şarkılar zaten güncel'); return; }
    if (plan.updated.length && !confirm(`${plan.updated.length} şarkı güncellenecek (kopyadaki elle değişiklikler üzerine yazılır), ${plan.added.length} yeni eklenecek. Devam edilsin mi?`)) return;
    const name = Store.applyCopy(plan);
    if (!name) return;
    if (tg && isOwner(tg) && !tg.all && !tg.lists.includes(name)) { tg.lists = [...tg.lists, name]; persist(); }
    if (tg) schedule(tg, 300);
    Library.render();
    const total = plan.added.length + plan.updated.length;
    toast(tg ? `${total} şarkı "${tg.name}" grubunun "${name}" listesine eklendi` : `${total} şarkı kişisel profiline eklendi: ${name}`);
  };

  // Seçili alandaki şarkıları başka alana alır; başka grubun şarkısı ise o grubun kurucusu onaylar
  const take = (ids, listName, ws) => {
    const src = Store.ws ? teams().find((t) => t.id === Store.ws) : null;
    if (src && !isOwner(src)) { requestPull(src, ids, { ws, list: listName }, `${ids.length} şarkı`); return; }
    deliver(ids.map((id) => Store.get(id)).filter(Boolean).map(bare), listName, ws);
  };

  const decidePull = (t, proposal, approve) => {
    if (!confirm(approve ? `${proposal.from}, "${t.name}" grubundan ${proposal.songIds.length} şarkı alsın mı?` : `${proposal.from} adlı üyenin şarkı alma isteği reddedilsin mi?`)) return;
    action(async () => {
      const server = await register();
      if (approve) {
        const shared = new Set(payload(t).songs.map((s) => s.id));
        const ids = proposal.songIds.filter((id) => shared.has(id)); // yalnızca grubun paylaştıkları
        const sealed = await seal({ reqId: proposal.id, songIds: ids }, await importGroupKey(t.key));
        await server.set(path(t, `/grants/${proposal.id}`), { ...sealed, epoch: t.epoch });
      }
      await server.remove(path(t, `/proposals/${proposal.id}`));
      rt(t).proposals = rt(t).proposals.filter((p) => p.id !== proposal.id);
      renderUI();
    });
  };

  // Üye: onaylanan isteğin şarkılarını seçtiği alana kopyalar
  const takeGrants = async (t, list, uid) => {
    for (const doc of list) {
      if (!doc.id.startsWith(`${uid}_`)) continue;
      let data = null;
      try { data = await open(doc, await importGroupKey(t.key)); } catch { /* eski anahtar */ }
      const want = data && t.pulls?.[data.reqId];
      if (want) {
        const songs = (data.songIds || []).map((id) => Store.get(id)).filter(Boolean).map(bare);
        delete t.pulls[data.reqId];
        persist();
        deliver(songs, want.list, want.ws);
      }
      const server = await register();
      await optional(server.remove(path(t, `/grants/${doc.id}`)));
    }
  };

  const requestPull = (t, songIds, target, label) => {
    action(async () => {
      const server = await register();
      const id = `${server.uid}_pull${Date.now().toString(36)}`;
      const sealed = await seal({ pull: true, name: label, songIds }, await importGroupKey(t.key));
      await server.set(path(t, `/proposals/${id}`), { ...sealed, epoch: t.epoch });
      t.pulls = { ...(t.pulls || {}), [id]: target };
      persist();
      toast('Lütfen grup liderinin onayını bekleyin');
    });
  };

  // Başka gruptan şarkı alma penceresi
  const openPull = () => {
    const sources = teams().filter((t) => !t.waiting);
    if (!sources.length) { toast('Önce bir gruba katıl'); return; }
    const sel = (id) => $(id);
    const wsList = [{ id: '', name: 'Kişisel alan' }, ...teams().map((t) => ({ id: t.id, name: t.name }))];
    const option = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
    sel('pullSrc').replaceChildren(...sources.map((t) => option(t.id, t.name)));
    sel('pullDst').replaceChildren(...wsList.map((w) => option(w.id, w.name)));
    const src = () => teams().find((t) => t.id === sel('pullSrc').value);
    const listsOf2 = (t) => Store.categories.filter((c) => Store.wsOfList(c) === t.id);
    const songsIn = (t, scope) => Store.snapshot.songs.filter((s) => s.categories.some((c) => (scope ? c === scope : listsOf2(t).includes(c))));
    const fill = () => {
      const t = src();
      sel('pullScope').replaceChildren(option('', 'Tüm repertuvar'), ...listsOf2(t).map((c) => option(c, `Liste: ${c}`)));
      songs();
    };
    const songs = () => {
      const t = src();
      const scope = sel('pullScope').value;
      sel('pullList').value = scope || t.name;
      sel('pullSongs').replaceChildren(...songsIn(t, scope).map((s) => {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox'; box.checked = true; box.value = s.id;
        label.append(box, `${s.title}${s.artist ? ' · ' + s.artist : ''}`);
        return label;
      }));
      $('pullNote').textContent = isOwner(t) ? 'Kurucu olduğun için hemen kopyalanır.' : 'İstek grup kurucusuna gider; onaylarsa şarkılar alınır.';
    };
    sel('pullSrc').onchange = fill;
    sel('pullScope').onchange = songs;
    $('pullCancel').onclick = () => $('pullDialog').close();
    $('pullGo').onclick = () => {
      const t = src();
      const ids = [...$('pullSongs').querySelectorAll('input:checked')].map((b) => b.value);
      const list = $('pullList').value.trim();
      const ws = sel('pullDst').value;
      if (!ids.length) { toast('Şarkı seçilmedi'); return; }
      if (!list) { toast('Liste adı yaz'); return; }
      if (ws === t.id) { toast('Kaynak ve hedef aynı'); return; }
      if (isOwner(t)) deliver(ids.map((id) => Store.get(id)).filter(Boolean).map(bare), list, ws);
      else requestPull(t, ids, { ws, list }, `${ids.length} şarkı`);
      $('pullDialog').close();
    };
    fill();
    $('pullDialog').showModal();
  };

  const decide = (t, proposal, approve) => {
    if (proposal.pull) { decidePull(t, proposal, approve); return; }
    if (approve && Store.settings.live) { toast('Önce Prova moduna dön'); return; }
    if (!confirm(approve ? `${proposal.from}: "${proposal.name}" listesi gruba eklensin mi?` : `"${proposal.name}" önerisi reddedilsin mi?`)) return;
    action(async () => {
      const server = await register();
      if (approve) {
        const taken = Store.categories.includes(proposal.name);
        const name = Store.addCategory(taken ? `${proposal.name.slice(0, 20)} (${proposal.from.slice(0, 17)})` : proposal.name);
        if (!name) return;
        // Bende zaten olan şarkının sözleri değişmez, yalnızca listeye eklenir
        const ids = proposal.songs.map(parseSong).map((song) => {
          if (!Store.get(song.id)) Store.adopt({ ...song, categories: [], images: [], playHistory: [] });
          return song.id;
        });
        Store.setCategorySongs(name, [...new Set([...Store.list(name).map((s) => s.id), ...ids])]);
        Store.setOrder(name, [...new Set([...ids, ...Store.list(name).map((s) => s.id)])]);
        t.lists = [...new Set([...t.lists, name])];
        persist();
        Library.render();
        await push(t);
      }
      await server.remove(path(t, `/proposals/${proposal.id}`));
      rt(t).proposals = rt(t).proposals.filter((p) => p.id !== proposal.id);
    });
  };

  /* Sahne yönetimi: kurucu ve yetkilendirdiği üye Sahne modunda yayın yapar; aynı anda tek yönetici etkindir */
  let liveTimer = 0;
  let beat = 0;
  let liveQueue = Promise.resolve(); // yazmalar basıldığı sırayla gider
  let now = { id: '', play: false };
  let conducting = false;
  const conductable = () => teams().filter((t) => isOwner(t) || t.conduct);
  const groupId = (t, id) => (isOwner(t) ? id : Object.keys(t.ids || {}).find((g) => t.ids[g] === id) || id);
  const holds = (t, id) => (isOwner(t) ? payload(t).songs.some((s) => s.id === id) : (t.state?.songIds || []).includes(groupId(t, id)));
  const activeOf = (t) => {
    const m = rt(t).msg;
    return m && !m.end && Date.now() - m.at < HEARTBEAT_TTL ? m : null;
  };
  const send = (message, targets) => {
    liveQueue = liveQueue.then(() => Promise.all(targets.map(async (t) => {
      try {
        const server = await connectFirebase();
        const sealed = await seal({ ...message, id: message.id ? groupId(t, message.id) : '' }, await importGroupKey(t.key));
        if (alive(t)) await server.set(path(t, '/live/main'), { ...sealed, epoch: t.epoch });
      } catch { /* canlı takip isteğe bağlı: sahnede uyarı çıkmasın */ }
    })));
  };
  const broadcast = (wait) => {
    const message = { ...now, by: me?.name || '', uid: backend?.uid || '' };
    const { id } = message;
    clearTimeout(liveTimer);
    if (!conducting || !Store.settings.live || !navigator.onLine) return;
    liveTimer = setTimeout(() => send(message, conductable().filter((t) => !id || holds(t, id))), wait);
  };
  const stopConduct = (silent) => {
    if (!conducting) return;
    conducting = false;
    clearInterval(beat);
    clearTimeout(liveTimer);
    if (!silent) send({ end: true, by: me?.name || '', uid: backend?.uid || '', id: '' }, conductable());
    updateBar();
  };
  const startConduct = () => {
    const targets = conductable();
    if (!targets.length || !Store.settings.live) return false;
    // Yetkili üye, başka biri yönetirken başlatamaz; kurucu devralabilir
    if (!targets.some(isOwner) && targets.every((t) => activeOf(t) && rt(t).msg.uid !== backend?.uid)) { toast(`${activeOf(targets[0])?.by || 'Başka biri'} yönetiyor`); return false; }
    conducting = true;
    now = { id: Stage.currentId || '', play: false };
    send({ ...now, start: true, by: me?.name || '', uid: backend?.uid || '' }, targets);
    clearInterval(beat);
    beat = setInterval(() => {
      if (!conducting) { clearInterval(beat); return; }
      send({ id: '', hb: true, by: me?.name || '', uid: backend?.uid || '' }, conductable());
    }, 60000);
    updateBar();
    return true;
  };

  // Sahne modunun üstündeki şerit
  const updateBar = () => {
    const bar = document.getElementById('liveBar');
    if (!bar) return;
    const all = teams();
    const mine = conductable();
    const other = all.map(activeOf).find((m) => m && m.uid !== backend?.uid);
    const who = conducting ? me?.name : other?.by;
    document.querySelectorAll('.live-tag').forEach((n) => { n.textContent = who ? `SAHNE · ${who} yönetiyor` : 'SAHNE'; });
    if (!all.length || !Store.settings.live) { bar.hidden = true; return; }
    bar.hidden = false;
    const text = bar.querySelector('span');
    const btn = bar.querySelector('button');
    bar.classList.toggle('on', Boolean(who));
    if (conducting) {
      text.textContent = 'Sen yönetiyorsun';
      btn.textContent = 'Sahneyi bitir';
      btn.disabled = false;
      btn.onclick = () => stopConduct();
    } else if (other) {
      text.textContent = `${other.by || 'Biri'} yönetiyor`;
      btn.textContent = mine.some(isOwner) ? 'Ben yöneteyim' : 'Sahneyi başlat';
      btn.disabled = !mine.some(isOwner);
      btn.onclick = () => startConduct();
    } else {
      text.textContent = mine.length ? 'Sahneyi sen başlatabilirsin' : 'Sahneyi yetkili kişi başlatır';
      btn.textContent = 'Sahneyi başlat';
      btn.disabled = !mine.length;
      btn.onclick = () => startConduct();
    }
  };

  const onSong = (id) => { now = { id, play: false }; broadcast(400); };
  const onPlay = (id, play) => { now = { id, play, pos: now.id === id ? now.pos : undefined, v: play ? (now.id === id ? now.v : 0) : 0 }; broadcast(50); };
  // En üstteki satır: [sıra, satır içindeki pay]
  const onScroll = (id, pos, v) => {
    if (now.id === id && String(now.pos) === String(pos) && now.v === v) return;
    now = { id, play: now.id === id && now.play, pos, v };
    broadcast(50);
  };

  const onMode = () => {
    if (!Store.settings.live) stopConduct();
    updateBar();
    teams().forEach((t) => {
      if (Store.settings.live) { follow(t).catch(() => {}); return; }
      if (!rt(t).pending) return;
      setPending(t, false);
      const job = isOwner(t) ? push(t) : apply(t);
      job.catch(() => toast('Bekleyen güncelleme uygulanamadı'));
    });
  };

  // Kütüphane topluca değiştirilmeden önce: otomatik gönderim durur
  const beforeReplace = () => {
    teams().forEach((t) => {
      clearTimeout(rt(t).timer);
      if (isOwner(t)) t.paused = (t.paused || 0) + 1;
      else { t.hash = {}; t.since = Date.now(); }
    });
    persist();
    if (owned().length) toast('Gruba göndermek için menüde "Şimdi Eşitle"ye dokun');
  };

  /* ---- Kurtarma ---- */
  // Kimlik ve grup listesi; kurtarma dosyası, hesap kasası ve kare kodla aktarım aynı içeriği taşır
  // Kimlik aktarımla başka cihaza geçtiyse, gizli değeri bilen bu cihaz geri alabilir
  const reclaimIdentity = async () => {
    const server = await connectFirebase();
    const found = await server.get(`users/${me.code}`).catch(() => null);
    if (!found || found.uid === server.uid || !me.secret) return;
    await server.set(`users/${me.code}/claims/${server.uid}`, { secret: me.secret });
    await server.set(`users/${me.code}`, { uid: server.uid, name: me.name, pub: me.pub });
    await optional(server.remove(`users/${me.code}/claims/${server.uid}`));
    me.registered = `${server.uid}|${me.code}|${me.name}`;
    me.secured = '';
    saveMe();
  };
  const buildRecovery = async () => {
    await reclaimIdentity();
    await secure();
    for (const t of owned()) {
      // Kurucu kaydı başka cihaza geçmişse (ör. tablet devraldı) bu cihaz yazamaz; kaydı kurucu cihaz tutar
      try { await push(t); delete t.stale; } catch (error) {
        if (!denied(error)) throw error;
        // Kurucu kaydı başka cihaza geçmişse gizli değerle geri alınır
        try {
          const server = await connectFirebase();
          await server.set(`teams/${t.id}/claims/${server.uid}`, { secret: me.secret });
          await server.set(`teams/${t.id}`, { ownerUid: server.uid, ownerPub: me.pub });
          await optional(server.remove(`teams/${t.id}/claims/${server.uid}`));
          t.secured = ''; t.recordMark = '';
          await push(t, true);
          delete t.stale;
        } catch { t.stale = true; continue; }
      }
      if (!t.secured || !t.recordMark) throw new Error(`"${t.name}" için kurtarma kaydı yazılamadı; güvenlik kurallarını güncelle`);
    }
    return recoveryContent(true);
  };
  const WSMETA = 'repertone_wsmeta';
  const recoveryContent = (full = false) => ({
    app: 'repertone-recovery', version: 1,
    me: { name: me.name, code: me.code, pub: me.pub, priv: me.priv, secret: me.secret },
    teams: teams().map((t) => ({ id: t.id, role: t.role, name: t.name, ownerPub: t.ownerPub || me.pub })),
    // Kişisel alan ve bütün gruplar: şarkılar, listeler ve profil görselleri de gider
    ...(full ? { library: Store.exportAll(), wsMeta: (() => { try { return JSON.parse(localStorage.getItem(WSMETA)) || {}; } catch { return {}; } })() } : {}),
  });

  const saveRecovery = () => {
    if (!me) { toast('Önce adını kaydet'); return; }
    action(async () => {
      const file = await buildRecovery();
      const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
      const link = el('a');
      link.href = url;
      link.download = 'repertone-kurtarma.json';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Kurtarma dosyası indirildi');
    });
  };

  const restoreOwned = async (server, entry) => {
    await server.set(`teams/${entry.id}/claims/${server.uid}`, { secret: me.secret });
    await server.set(`teams/${entry.id}`, { ownerUid: server.uid, ownerPub: me.pub });
    const doc = await server.get(`teams/${entry.id}/private/founder`);
    if (!doc) throw new Error('kayıt yok');
    const record = await open(doc, await wrapKey(me.pub, entry.id));
    const t = upgrade({ ...record, id: entry.id, role: 'owner' });
    const library = await server.get(`teams/${entry.id}/library/main`);
    if (library) {
      const lib = await open(library, await importGroupKey(t.key));
      const result = Store.syncTeamLibrary(lib, {}, protectedSongs(t));
      if (!result) throw new Error('kaydedilemedi');
      t.sentIds = result.state.songIds;
    }
    await optional(server.remove(`teams/${entry.id}/claims/${server.uid}`));
    return t;
  };

  const validRecovery = async (data) => {
    try {
      return data.app === 'repertone-recovery' && Boolean(data.me.secret) && await codeOf(data.me.pub) === data.me.code;
    } catch { return false; }
  };
  // Alınamayacak durumlarda neden yazılır; boş dönerse alınabilir
  const recoveryBlock = async (data) => {
    if (!await validRecovery(data)) return 'Geçerli bir kurtarma verisi değil';
    if (teams().length && me?.code !== data.me.code) return 'Bu cihazda başka kimliğin grupları var; önce onlardan ayrıl';
    if (Store.settings.live) return 'Önce Prova moduna dön';
    return '';
  };

  // Kimliği ve grupları bu cihaza alır (dosya, hesap ya da kare kod; hepsi aynı yoldan)
  const applyRecovery = async (data, { account = null, ask = true } = {}) => {
    const block = await recoveryBlock(data);
    if (block) { toast(block); return false; }
    if (ask && !confirm(`${data.me.name} (${pretty(data.me.code)}) kimliği bu cihaza alınsın mı? Eski cihaz gruplardan düşer.`)) return false;
    const server = await connectFirebase();
    const { name, code, pub, priv, secret } = data.me;
    await server.set(`users/${code}/claims/${server.uid}`, { secret });
    await server.set(`users/${code}`, { uid: server.uid, name, pub });
    await optional(server.remove(`users/${code}/claims/${server.uid}`));
    me = { name, code, pub, priv, secret, registered: `${server.uid}|${code}|${name}`, secured: `${server.uid}|${code}` };
    if (account) me.account = account;
    saveMe();
    unwatchInvites?.();
    unwatchInvites = null;
    const failed = [];
    for (const entry of (Array.isArray(data.teams) ? data.teams : []).slice(0, MAX_TEAMS)) {
      if (!/^[0-9a-f]{32}$/.test(entry.id) || joined(entry.id)) continue;
      try {
        const t = entry.role === 'owner' ? await restoreOwned(server, entry)
          : upgrade({ id: entry.id, role: 'member', name: String(entry.name).slice(0, 40), ownerPub: entry.ownerPub, key: '', epoch: 0, waiting: true });
        state.teams.push(t);
        persist();
      } catch { failed.push(String(entry.name).slice(0, 40)); }
    }
    // Kişisel alan ve grup şarkıları, listeleri, profil görselleri
    if (data.library && Array.isArray(data.library.songs)) {
      try { Store.merge(Store.parseData(data.library), true); } catch { failed.push('kişisel şarkılar'); }
    }
    if (data.wsMeta && typeof data.wsMeta === 'object') {
      try {
        const have = JSON.parse(localStorage.getItem(WSMETA)) || {};
        Object.keys(data.wsMeta).slice(0, 30).forEach((k) => { if (!have[k]) have[k] = data.wsMeta[k]; });
        localStorage.setItem(WSMETA, JSON.stringify(have));
      } catch { /* görseller alınamadı */ }
    }
    Library.render();
    Workspace.renderButton?.();
    start();
    toast(failed.length ? `Geri getirilemeyen: ${failed.join(', ')}` : 'Kimlik, gruplar ve şarkılar geri getirildi');
    return true;
  };

  const loadRecovery = async (file) => {
    let data;
    try { data = JSON.parse(await file.text()); } catch { toast('Geçerli bir kurtarma dosyası değil'); return; }
    if (!await validRecovery(data)) { toast('Geçerli bir kurtarma dosyası değil'); return; }
    action(() => applyRecovery(data));
  };

  /* ---- Hesap (kullanıcı adı + şifre) ve kare kodla aktarım ---- */
  const KDF_ITER = 600000;
  const ACCT_SALT = toBase64(utf8.encode('v2'));
  const normUser = (text) => String(text || '').trim().toLocaleLowerCase('tr')
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c');
  const userHash = async (user) => hex(await crypto.subtle.digest('SHA-256', utf8.encode(`repertone:user:${user}`)));
  const authEmail = (h) => `${h.slice(0, 32)}@repertone.app`;
  const kdf = async (secret, salt, iterations, bits) => {
    const base = await crypto.subtle.importKey('raw', utf8.encode(secret), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, bits));
  };
  const aesKey = (bytes) => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  // Tek türetmeden iki parça: ilki Firebase giriş şifresi (Google gerçek şifreyi görmez), ikincisi kasa anahtarı
  const deriveAccount = async (user, password) => {
    const bits = await kdf(password, utf8.encode(`repertone:acct:${user}`), KDF_ITER, 512);
    return { authPass: toBase64(bits.slice(0, 32)), kek: await aesKey(bits.slice(32)) };
  };
  // Veri anahtarı şifreden türeyen anahtarla sarılır; şifre cihazda tutulmaz, kasa şifresiz güncellenebilir
  const wrapData = async (kek, dk) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrap = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, kek, dk));
    return { salt: ACCT_SALT, iter: KDF_ITER, wrapIv: toBase64(iv), wrap: toBase64(wrap) };
  };
  const teamsMark = () => JSON.stringify(recoveryContent().teams);
  const vaultDoc = async (acct) => {
    const key = await aesKey(fromBase64(acct.dk));
    const head = { code: me.code, salt: acct.salt, iter: acct.iter, wrapIv: acct.wrapIv, wrap: acct.wrap };
    let sealed = await seal(recoveryContent(true), key);
    if (sealed.ciphertext.length > 190000) sealed = await seal(recoveryContent(), key); // çok büyükse yalnızca kimlik ve gruplar
    return { ...head, ...sealed };
  };
  const libMark = () => { const { songs } = Store.snapshot; return `${songs.length}.${songs.reduce((m, x) => Math.max(m, x.updatedAt), 0)}.${Store.categories.length}`; };
  const readVault = async (server, h) => {
    try { return await server.get(`vaults/${h}`); } catch (error) {
      if (denied(error)) throw soft(RULES_MSG);
      throw error;
    }
  };
  const authFail = (error) => {
    const code = String(error?.code || '');
    if (code.includes('operation-not-allowed')) return soft('Firebase\'te E-posta/Şifre girişi açık değil');
    if (/email-already-in-use|credential-already-in-use/.test(code)) return soft('Bu kullanıcı adı alınmış');
    if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(code)) return soft('Kullanıcı adı ya da şifre yanlış');
    if (code.includes('requires-recent-login')) return soft('Çıkış yapıp tekrar giriş yap, sonra dene');
    if (code.includes('too-many-requests')) return soft('Çok fazla deneme; biraz bekle');
    return error;
  };
  const accountInfo = (acct) => ({ user: acct.user, h: acct.h, dk: acct.dk, authPass: acct.authPass, salt: acct.salt, iter: acct.iter, wrapIv: acct.wrapIv, wrap: acct.wrap });
  const goodAccount = (a) => a && typeof a === 'object' && ['user', 'h', 'dk', 'authPass', 'salt', 'wrapIv', 'wrap'].every((k) => typeof a[k] === 'string')
    && /^[0-9a-f]{64}$/.test(a.h) && Number.isInteger(a.iter) && a.iter <= 2000000;
  // Hesaba giriş: aynı hesapla giren cihazlar aynı kimliği (uid) paylaşır ve birlikte çalışır
  const signInAccount = async (server, acct) => {
    try { await server.auth.signInWithEmailAndPassword(server.session, authEmail(acct.h), acct.authPass); } catch (error) { throw authFail(error); }
    resetConnection();
  };

  const createAccount = async (userText, password) => {
    const user = normUser(userText);
    if (!me) throw soft('Önce adını kaydet');
    if (!/^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/.test(user)) throw soft('Kullanıcı adı 3-30 karakter: harf, rakam, nokta, tire');
    if (password.length < 8) throw soft('Şifre en az 8 karakter olsun');
    await buildRecovery();
    const server = await connectFirebase();
    const h = await userHash(user);
    if (await readVault(server, h)) throw soft('Bu kullanıcı adı alınmış');
    const { authPass, kek } = await deriveAccount(user, password);
    const email = authEmail(h);
    const current = server.session.currentUser;
    if (current.email !== email) {
      // Anonim oturum hesaba bağlanır; uid değişmez, bu yüzden gruplar ve kodun aynen kalır
      try {
        await server.auth.linkWithCredential(current, server.auth.EmailAuthProvider.credential(email, authPass));
      } catch (error) { throw authFail(error); }
    }
    const dk = crypto.getRandomValues(new Uint8Array(32));
    const acct = { user, h, dk: toBase64(dk), authPass, ...(await wrapData(kek, dk)) };
    try { await server.set(`vaults/${h}`, await vaultDoc(acct)); } catch (error) {
      if (denied(error)) throw soft(RULES_MSG);
      throw error;
    }
    acct.mark = teamsMark();
    me.account = acct;
    delete me.displaced;
    saveMe();
  };

  const login = async (userText, password) => {
    const user = normUser(userText);
    const wrong = soft('Kullanıcı adı ya da şifre yanlış');
    if (!user || !password) throw soft('Kullanıcı adı ve şifreyi yaz');
    const server = await connectFirebase();
    const h = await userHash(user);
    const { authPass, kek } = await deriveAccount(user, password);
    const doc = await readVault(server, h);
    if (!doc || !Number.isInteger(doc.iter) || doc.iter > 2000000) throw wrong;
    let dk;
    let bundle;
    try {
      dk = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(doc.wrapIv) }, kek, fromBase64(doc.wrap)));
      bundle = await open(doc, await aesKey(dk));
    } catch { throw wrong; }
    const block = await recoveryBlock(bundle);
    if (block) throw soft(block);
    if (!confirm(`${bundle.me.name} (${pretty(bundle.me.code)}) hesabı bu cihaza alınsın mı? Diğer cihazlarında da çalışmaya devam eder.`)) return false;
    const acct = { user, h, dk: toBase64(dk), authPass, salt: doc.salt, iter: doc.iter, wrapIv: doc.wrapIv, wrap: doc.wrap };
    await signInAccount(server, acct);
    if (!await applyRecovery(bundle, { account: acct, ask: false })) return false;
    me.account.mark = teamsMark();
    saveMe();
    return true;
  };

  const changePassword = async (password) => {
    const acct = me?.account;
    if (!acct) throw soft('Önce giriş yap');
    if (password.length < 8) throw soft('Şifre en az 8 karakter olsun');
    const server = await connectFirebase();
    const { authPass, kek } = await deriveAccount(acct.user, password);
    try { await server.auth.updatePassword(server.session.currentUser, authPass); } catch (error) { throw authFail(error); }
    const next = { ...acct, authPass, ...(await wrapData(kek, fromBase64(acct.dk))) };
    await server.set(`vaults/${acct.h}`, await vaultDoc(next));
    me.account = { ...next, mark: teamsMark() };
    saveMe();
  };

  const signOut = () => {
    if (!me?.account) return;
    delete me.account;
    delete me.displaced;
    saveMe();
    renderUI();
    toast('Hesaptan çıkıldı; kimliğin bu cihazda duruyor');
  };

  // Aynı hesapla girilen cihazlardaki kişisel şarkılar ve listeler kasadan birleştirilir
  const syncLine = () => {
    const acct = me?.account;
    const at = (x) => (x ? new Date(x).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '—');
    return `Sürüm ${typeof APP_VERSION === 'undefined' ? '?' : APP_VERSION} · Kod ${me ? pretty(me.code) : '—'} · ${acct ? `Hesap ${acct.user}` : 'Hesaba girilmemiş: bu cihaz eşitlenmez'}`
      + (acct ? ` · Son alma ${at(acct.pulledAt)} · Son gönderme ${at(acct.wroteAt)}${vaultError ? ` · Hata: ${vaultError}` : ''}` : '');
  };
  let vaultError = '';
  const pullVault = async (force = false) => {
    const acct = me?.account;
    if (!acct || me.displaced || !navigator.onLine || (Store.settings.live && !force)) return;
    try {
      const server = await connectFirebase();
      const doc = await server.get(`vaults/${acct.h}`);
      acct.pulledAt = Date.now();
      vaultError = '';
      if (!doc || (!force && (doc.iv === acct.wroteIv || doc.iv === acct.pulledIv))) return;
      const bundle = await open(doc, await aesKey(fromBase64(acct.dk)));
      acct.pulledIv = doc.iv;
      if (bundle?.library && Array.isArray(bundle.library.songs)) {
        const r = Store.merge(Store.parseData(bundle.library), true);
        if (r.added || r.updated) { Library.render(); Workspace.renderButton?.(); }
      }
      if (bundle?.wsMeta && typeof bundle.wsMeta === 'object') {
        const have = JSON.parse(localStorage.getItem(WSMETA) || '{}') || {};
        let changed = false;
        Object.keys(bundle.wsMeta).slice(0, 30).forEach((k) => { if (!have[k]) { have[k] = bundle.wsMeta[k]; changed = true; } });
        if (changed) { localStorage.setItem(WSMETA, JSON.stringify(have)); Workspace.renderButton?.(); }
      }
      saveMe();
    } catch (error) { vaultError = String(error?.code || error?.message || 'bağlantı').slice(0, 40); }
  };

  const syncAccount = async () => {
    const acct = me?.account;
    if (!acct) { toast('Önce hesaba giriş yap'); return; }
    if (me.displaced) { toast('Hesabın başka cihazda açıldı; tekrar giriş yap'); return; }
    toast('Eşitleniyor…');
    await pullVault(true);
    acct.mark = '';
    await flushVault();
    for (const t of owned()) { try { await push(t); } catch { /* grup bağlantısı yoksa atlanır */ } }
    renderUI();
    toast(vaultError ? `Eşitlenemedi: ${vaultError}` : 'Eşitlendi');
  };

  // Gruplar değişince kasadaki grup listesi de güncellenir
  let vaultTimer = 0;
  const flushVault = async () => {
    const acct = me?.account;
    if (!acct || !navigator.onLine || owned().some((t) => !t.stale && (!t.secured || !t.recordMark))) return;
    await pullVault();
    const mark = teamsMark() + libMark();
    if (acct.mark === mark) return;
    try {
      const server = await connectFirebase();
      const doc = await vaultDoc(acct);
      await server.set(`vaults/${acct.h}`, doc);
      acct.wroteIv = doc.iv;
      acct.wroteAt = Date.now();
      acct.mark = mark;
      saveMe();
    } catch (error) { vaultError = String(error?.code || error?.message || 'bağlantı').slice(0, 40); }
  };
  // Gruplar değişince hızlı, şarkılar değişince daha seyrek
  var vaultSoon = (delay = 4000) => {
    if (!me?.account || me.displaced) return;
    clearTimeout(vaultTimer);
    vaultTimer = setTimeout(flushVault, delay);
  };

  /* Kare kodla aktarım: 8 karakterlik kod şifreyi ve belge adını türetir; belge 10 dakika sonra silinir */
  const cleanPin = (text) => String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-8);
  const pairKeys = async (pin) => {
    const bits = await kdf(pin, utf8.encode('repertone:pair'), 200000, 512);
    return { id: hex(bits.slice(0, 32)), key: await aesKey(bits.slice(32)) };
  };
  let pairing = null;
  const stopPairing = () => {
    if (!pairing) return;
    clearTimeout(pairing.timer);
    const { id } = pairing;
    pairing = null;
    connectFirebase().then((server) => server.remove(`pairings/${id}`)).catch(() => {});
  };
  const startPairing = async () => {
    if (!me) throw soft('Önce adını kaydet');
    const bundle = await buildRecovery();
    if (me.account) bundle.account = accountInfo(me.account);
    const server = await connectFirebase();
    const pin = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % 32]).join('');
    const { id, key } = await pairKeys(pin);
    stopPairing();
    try { await server.set(`pairings/${id}`, { ...(await seal(bundle, key)), epoch: 0 }); } catch (error) {
      if (denied(error)) throw soft(RULES_MSG);
      throw error;
    }
    pairing = { id, timer: setTimeout(stopPairing, 10 * 60 * 1000) };
    return pin;
  };
  const receivePairing = async (text) => {
    const pin = cleanPin(text);
    if (pin.length !== 8) throw soft('Kod 8 karakter olmalı');
    const server = await connectFirebase();
    const { id, key } = await pairKeys(pin);
    let doc;
    try { doc = await server.get(`pairings/${id}`); } catch (error) {
      if (denied(error)) throw soft(RULES_MSG);
      throw error;
    }
    if (!doc) throw soft('Kod geçersiz ya da süresi doldu');
    let bundle;
    try { bundle = await open(doc, key); } catch { throw soft('Kod geçersiz'); }
    let done;
    if (bundle.account) {
      // Hesaplı cihazdan gelen kod: bu cihaz da aynı hesaba girer ve ikisi birlikte çalışır
      const block = await recoveryBlock(bundle);
      if (block) throw soft(block);
      if (!goodAccount(bundle.account)) throw soft('Kod geçersiz');
      if (!confirm(`${bundle.me.name} (${pretty(bundle.me.code)}) hesabı bu cihaza alınsın mı? Diğer cihazlarında da çalışmaya devam eder.`)) return false;
      const acct = accountInfo(bundle.account);
      await signInAccount(server, acct);
      done = await applyRecovery(bundle, { account: acct, ask: false });
    } else {
      done = await applyRecovery(bundle);
    }
    if (!done) return false;
    await optional((await connectFirebase()).remove(`pairings/${id}`));
    return true;
  };
  const pairLink = (pin) => `${location.origin}${location.pathname}#pair=${pin}`;

  /* ---- Hesap ve aktarım pencereleri ---- */
  const wait = async (job, errorBox) => {
    if (busy) return false;
    if (!navigator.onLine) { errorBox.textContent = 'İnternet yok'; return false; }
    busy = true;
    errorBox.textContent = '';
    renderUI();
    try { return await job(); } catch (error) {
      errorBox.textContent = explain(error);
      return false;
    } finally {
      busy = false;
      renderUI();
    }
  };

  const openAccount = (mode) => {
    const create = mode === 'create';
    const change = mode === 'change';
    const dialog = $('acctDialog');
    dialog.dataset.mode = mode;
    $('acctTitle').textContent = create ? 'Hesap oluştur' : change ? 'Şifreyi değiştir' : 'Giriş yap';
    $('acctHint').textContent = create
      ? 'Telefonda ve tablette aynı kullanıcı adı ve şifreyle girersin; ikisi birlikte çalışır. Şifreni unutursan sıfırlanamaz.'
      : change ? 'Yeni şifren en az 8 karakter olsun.'
        : 'Hesabını bu cihaza alırsın; diğer cihazların da çalışmaya devam eder.';
    $('acctUserRow').hidden = change;
    $('acctPass2Row').hidden = !create && !change;
    $('acctPassLabel').firstChild.textContent = change ? 'Yeni şifre' : 'Şifre';
    $('acctPass').autocomplete = create || change ? 'new-password' : 'current-password';
    $('btnAcctGo').textContent = create ? 'Hesap Oluştur' : change ? 'Şifreyi Kaydet' : 'Giriş Yap';
    ['acctUser', 'acctPass', 'acctPass2'].forEach((id) => { $(id).value = ''; });
    $('acctErr').textContent = '';
    if (!dialog.open) dialog.showModal();
  };

  const submitAccount = async () => {
    const dialog = $('acctDialog');
    const mode = dialog.dataset.mode;
    const pass = $('acctPass').value;
    if (mode !== 'login' && pass !== $('acctPass2').value) { $('acctErr').textContent = 'Şifreler aynı değil'; return; }
    const done = await wait(async () => {
      if (mode === 'create') await createAccount($('acctUser').value, pass);
      else if (mode === 'change') await changePassword(pass);
      else return login($('acctUser').value, pass);
      return true;
    }, $('acctErr'));
    if (!done) return;
    dialog.close();
    toast(mode === 'create' ? 'Hesap oluşturuldu' : mode === 'change' ? 'Şifre değişti' : 'Giriş yapıldı');
  };

  let scanning = 0;
  const stopScan = () => {
    scanning = 0;
    const video = $('pairVideo');
    video.srcObject?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
    video.hidden = true;
  };
  const scan = async () => {
    const video = $('pairVideo');
    try {
      const detector = new BarcodeDetector({ formats: ['qr_code'] });
      video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.hidden = false;
      await video.play();
      const mine = ++scanning;
      const tick = async () => {
        if (scanning !== mine) return;
        try {
          const [hit] = await detector.detect(video);
          const found = hit?.rawValue.match(/#pair=([A-Z2-9]{8})$/);
          if (found) { stopScan(); $('pairPin').value = found[1]; $('btnPairGo').click(); return; }
        } catch { /* sonraki kare */ }
        setTimeout(tick, 300);
      };
      tick();
    } catch { stopScan(); toast('Kamera açılamadı; kodu elle yaz'); }
  };

  const openPair = (mode, pin = '') => {
    const send = mode === 'send';
    $('pairTitle').textContent = send ? 'Başka cihaza aktar' : 'Kare kodla bu cihaza al';
    $('pairNote').textContent = me?.account ? 'Hesabın açık: diğer cihaz da aynı hesaba girer, ikisi birlikte çalışır.' : 'Hesap oluşturmadan aktarırsan kimlik yeni cihaza taşınır ve bu cihaz gruplardan düşer. İki cihazda birlikte çalışmak için önce hesap oluştur.';
    $('pairSend').hidden = !send;
    $('pairRecv').hidden = send;
    $('pairErr').textContent = '';
    $('pairPin').value = pin;
    $('pairScan').hidden = send || typeof BarcodeDetector === 'undefined' || !navigator.mediaDevices;
    $('pairDialog').dataset.mode = mode;
    if (!$('pairDialog').open) $('pairDialog').showModal();
    if (!send) return;
    $('pairQr').replaceChildren();
    $('pairCode').textContent = 'Hazırlanıyor…';
    wait(async () => {
      const code = await startPairing();
      $('pairCode').textContent = pretty(code);
      $('pairQr').replaceChildren(Qr.svg(pairLink(code)));
      return true;
    }, $('pairErr')).then((ok) => { if (!ok) $('pairCode').textContent = ''; });
  };

  const submitPair = async () => {
    const done = await wait(() => receivePairing($('pairPin').value), $('pairErr'));
    if (done) $('pairDialog').close();
  };

  const acctUI = () => {
    const acct = me?.account;
    $('acctNote').textContent = !me ? 'Hesap için önce adını kaydet.'
      : me.displaced ? 'Hesabın başka cihazda açıldı. Burada kullanmak için tekrar giriş yap.'
        : acct ? `Giriş yapıldı: ${acct.user}` : 'Hesap yok. Hesap oluşturursan başka cihazda kullanıcı adı ve şifreyle girersin.';
    $('btnAcctCreate').hidden = Boolean(acct);
    $('btnAcctPass').hidden = !acct;
    $('btnAcctOut').hidden = !acct;
    $('btnSyncNow').hidden = !acct;
    $('syncInfo').textContent = syncLine();
    $('btnAcctCreate').disabled = !me || busy;
    $('btnPairSend').disabled = !me || busy;
  };

  /* ---- Davet bağlantısı (kare kod) ---- */
  const memberLink = () => `${location.origin}${location.pathname}#uye=${me.code}`;

  const readLink = () => {
    const pair = location.hash.match(/^#pair=([A-Z2-9]{8})$/);
    if (pair) {
      history.replaceState(history.state, '', location.pathname + location.search);
      openPair('recv', pair[1]);
      return;
    }
    const found = location.hash.match(/^#uye=([A-Z2-9]{8})$/);
    if (!found) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    const code = found[1];
    const mine = owned();
    if (!mine.length) { alert(`Bu tarayıcıda kurduğun bir grup yok. Üye kodu: ${pretty(code)}\nKurucunun uygulamasında "Üye Ekle" alanına yaz.`); return; }
    let t = mine[0];
    if (mine.length > 1) {
      const pick = parseInt(prompt(`Hangi gruba eklensin?\n${mine.map((g, i) => `${i + 1}) ${g.name}`).join('\n')}`, '1'), 10);
      t = mine[pick - 1];
    }
    if (t) addMember(t, code);
  };

  /* ---- Arayüz ---- */
  const button = (className, text, onclick) => {
    const b = el('button', className, text);
    b.type = 'button';
    b.disabled = busy;
    b.onclick = onclick;
    return b;
  };
  const check = (text, checked, onchange, value = '') => {
    const label = el('label', 'check-row');
    const box = el('input');
    box.type = 'checkbox';
    box.value = value;
    box.checked = checked;
    box.disabled = busy;
    box.onchange = () => onchange(box.checked);
    label.append(box, el('span', '', text));
    return label;
  };
  const select = (className, options, value, label) => {
    const node = el('select', className);
    node.setAttribute('aria-label', label);
    options.forEach(([v, text]) => {
      const option = el('option', '', text);
      option.value = v;
      node.append(option);
    });
    node.value = value;
    node.disabled = busy;
    return node;
  };

  const statusText = (t) => {
    const r = rt(t);
    if (busy) return 'Çalışıyor…';
    if (r.failure) return `Gönderilemedi: ${r.failure}`;
    if (t.waiting) return 'Grup kurucusu uygulamayı açınca bağlanacak';
    if (t.paused) return 'Otomatik gönderim durdu: "Şimdi Eşitle"ye dokun';
    return t.lastSync
      ? `Son eşitleme: ${new Date(t.lastSync).toLocaleTimeString('tr', { hour: '2-digit', minute: '2-digit' })} · ${t.summary}`
      : 'Henüz eşitlenmedi';
  };

  const ownerPanel = (t) => {
    const nodes = [el('h5', '', 'Paylaşılan listeler')];
    const lists = el('div', 'team-lists');
    lists.append(...Store.categories.map((c) => check(c, listsOf(t).includes(c), (on) => setShared(t, c, on), c)),
      check('Listesiz şarkılar', Boolean(t.loose), (on) => setShared(t, null, on)));
    nodes.push(lists);

    nodes.push(el('h5', '', 'Kim düzenleyebilir?'));
    const perm = select('team-perm', [['owner', 'Yalnız grup kurucusu'], ['some', 'Seçili üyeler'], ['all', 'Herkes']], t.perm, 'Düzenleme yetkisi');
    perm.onchange = () => setPerm(t, perm.value);
    nodes.push(perm);

    nodes.push(el('h5', '', 'Üyeler'));
    const label = el('label', '', 'Üyenin kodu');
    const input = el('input', 'team-code');
    Object.assign(input, { maxLength: 12, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, placeholder: 'K7M4-Q2XD', value: rt(t).draft || '' });
    input.dataset.team = t.id;
    input.oninput = () => { rt(t).draft = input.value; };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addMember(t, input.value); } };
    label.append(input);
    nodes.push(label, button('btn wide team-add', 'Üye Ekle', () => addMember(t, input.value)));
    const members = el('ul', 'member-list');
    members.append(...t.members.map((member) => {
      const item = el('li', 'member');
      item.append(el('span', '', `${member.name} · ${pretty(member.code)}`), button('btn danger', 'Çıkar', () => removeMember(t, member)));
      const wrap = el('li');
      const row = el('div', 'member');
      row.append(...item.childNodes);
      wrap.append(row);
      if (t.perm === 'some') {
        wrap.append(check('Düzenleyebilir', t.editors.includes(member.code),
          (on) => setPerm(t, 'some', on ? [...t.editors, member.code] : t.editors.filter((c) => c !== member.code)), member.code));
      }
      wrap.append(check('Sahne yöneticisi', (t.conductors || []).includes(member.code),
        (on) => setConductors(t, on ? [...(t.conductors || []), member.code] : (t.conductors || []).filter((c) => c !== member.code)), `c${member.code}`));
      return wrap;
    }));
    nodes.push(members);
    nodes.push(check('Canlı takip (Sahne modundayken)', t.follow !== false, (on) => { t.follow = on; persist(); follow(t).catch(() => {}); }, 'follow'));
    return nodes;
  };

  const memberPanel = (t) => {
    const nodes = [el('p', 'hint', t.edit
      ? 'Grup şarkılarını düzenleyebilirsin. Silme ve sıralama grup kurucusundadır; aynı şarkıda son kaydeden geçerli olur.'
      : 'Grup şarkılarını yalnızca grup kurucusu düzenler.')];
    if (t.conduct) nodes.push(el('p', 'hint', 'Bu grupta sahne yöneticisisin: Sahne modunda “Sahneyi başlat”a basınca herkes seni takip eder.'));
    nodes.push(check('Canlı takip (Sahne modundayken)', t.follow !== false, (on) => {
      t.follow = on;
      persist();
      follow(t).catch(() => {});
    }, 'follow'));
    const own = Store.categories.filter((c) => !t.state.categories.includes(c));
    if (own.length && !t.waiting) {
      const pick = select('team-propose', own.map((c) => [c, c]), own[0], 'Önerilecek liste');
      nodes.push(el('h5', '', 'Liste öner'), pick, button('btn wide team-send', 'Gruba Öner', () => propose(t, pick.value)));
    }
    return nodes;
  };

  const teamCard = (t) => {
    const r = rt(t);
    const card = el('details', 'team');
    card.dataset.id = t.id;
    card.open = r.open ?? teams().length === 1;
    card.ontoggle = () => { r.open = card.open; };
    const head = el('summary');
    head.append(el('b', '', t.name), el('span', 'badge', isOwner(t) ? 'Grup kurucusu' : 'Üye'));
    const status = el('p', 'hint team-status', statusText(t));
    status.setAttribute('role', 'status');
    card.append(head, ...(isOwner(t) ? ownerPanel(t) : memberPanel(t)),
      button('btn wide accent team-sync', 'Şimdi Eşitle', () => syncNow(t)), status,
      button('btn wide danger team-leave', isOwner(t) ? 'Grubu Kapat' : 'Gruptan Ayrıl', () => quit(t)));
    return card;
  };

  const notice = (text, ...buttons) => {
    const card = el('div', 'invite');
    const row = el('div', 'trash-actions');
    row.append(...buttons);
    card.append(el('b', '', text), row);
    return card;
  };

  function renderUI() {
    const ready = Boolean(config());
    $('nameCard').hidden = Boolean(me);
    if (me) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'code-chip';
      chip.textContent = pretty(me.code);
      chip.setAttribute('aria-label', 'Kodu kopyala');
      chip.onclick = () => copyCode();
      $('meCode').replaceChildren(`${me.name} · `, chip);
    } else $('meCode').textContent = 'Adını kaydedince kodun oluşur';
    if (document.activeElement !== $('meName')) $('meName').value = me?.name || '';
    acctUI();
    $('btnMeCopy').hidden = !me;
    $('btnMeQr').hidden = !me;
    if (!me) $('qrBox').hidden = true;

    $('invites').replaceChildren(
      ...invites.map((invite) => notice(`${String(invite.ownerName).slice(0, 40)} seni gruba ekledi`,
        button('btn accent', 'Kabul et', () => accept(invite)), button('btn', 'Reddet', () => decline(invite)))),
      ...owned().flatMap((t) => rt(t).proposals.map((p) => notice(p.pull ? `${p.from}, "${t.name}" grubundan ${p.songIds.length} şarkı almak istiyor` : `${p.from}, "${t.name}" grubuna liste önerdi: ${p.name} (${p.songs.length} şarkı)`,
        button('btn accent', 'Onayla', () => decide(t, p, true)), button('btn', 'Reddet', () => decide(t, p, false))))),
    );

    const count = $('invites').children.length;
    $('bellCount').textContent = count > 9 ? '9+' : String(count);
    $('bellCount').hidden = !count;
    $('bellEmpty').hidden = count > 0;
    $('bellBtn').setAttribute('aria-label', count ? `Bildirimler (${count})` : 'Bildirimler');
    $('teamNote').hidden = ready;
    $('btnTeamCreate').disabled = busy || !ready;
    // Yazılan üye kodu ve imleç yeniden çizimde kaybolmasın
    const focused = document.activeElement?.classList.contains('team-code') ? document.activeElement.dataset.team : '';
    $('teamList').replaceChildren(...teams().map(teamCard));
    if (focused) $('teamList').querySelector(`.team-code[data-team="${focused}"]`)?.focus();
  }

  // Liste çubuğundaki "Grupla Paylaş"
  const canShare = () => owned().length > 0;
  const shareList = (name) => {
    const fill = () => $('shareGroups').replaceChildren(...owned().map((t) => check(t.name, listsOf(t).includes(name), (on) => { setShared(t, name, on); fill(); }, t.id)));
    $('shareTitle').textContent = `"${name}" listesini paylaş`;
    fill();
    $('shareDialog').showModal();
  };

  const copyCode = async () => {
    const text = pretty(me.code);
    try {
      await navigator.clipboard.writeText(text);
      toast('Kodun kopyalandı');
    } catch {
      prompt('Kopyala:', text);
    }
  };

  const toggleQr = () => {
    const box = $('qrBox');
    box.hidden = !box.hidden;
    if (!box.hidden) box.replaceChildren(Qr.svg(memberLink()));
  };

  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

  const load = () => {
    const saved = read(KEY) || {};
    // Tek gruplu eski kayıt; daha eski şifreli kayıt (id yok) geçersiz
    const list = Array.isArray(saved.teams) ? saved.teams : saved.team?.id ? [saved.team] : [];
    state = { teams: list.filter((t) => t?.id).map(upgrade) };
    if (saved.team) persist();
  };

  // Süren işler aynı grup nesnesini tutmayı sürdürsün; dinleyiciler yalnızca grup değiştiyse yenilenir
  const merge = () => {
    const old = new Map(teams().map((t) => [t.id, t]));
    const sign = (t) => `${t.role}|${t.epoch}|${Boolean(t.waiting)}`;
    let restart = false;
    load();
    state.teams = state.teams.map((next) => {
      const t = old.get(next.id);
      old.delete(next.id);
      if (!t) { restart = true; return next; }
      if (sign(t) !== sign(next)) { forgetRuntime(t); restart = true; }
      Object.keys(t).forEach((k) => delete t[k]);
      return Object.assign(t, next);
    });
    old.forEach(forgetRuntime);
    if (restart) start();
  };

  let ready = Promise.resolve('none'); // açılıştaki ilk eşitlemenin sonucu

  const init = () => {
    setInterval(() => { if (!document.hidden) pullVault(); }, 90000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(pullVault, 1500); });
    window.addEventListener('online', () => setTimeout(pullVault, 1500));
    setTimeout(pullVault, 6000);
    load();
    me = read(ME);
    $('btnNameSave').onclick = () => saveName($('nameInput').value);
    $('btnMeSave').onclick = () => saveName($('meName').value);
    [['nameInput', 'btnNameSave'], ['meName', 'btnMeSave'], ['teamName', 'btnTeamCreate']]
      .forEach(([input, btn]) => $(input).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $(btn).click(); } }));
    $('btnMeCopy').onclick = copyCode;
    $('btnMeQr').onclick = toggleQr;
    $('btnTeamCreate').onclick = createTeam;
    $('btnRecoverySave').onclick = saveRecovery;
    $('btnRecoveryLoad').onclick = () => $('recoveryFile').click();
    $('recoveryFile').onchange = (e) => {
      const [file] = e.target.files;
      e.target.value = '';
      if (file) loadRecovery(file);
    };
    $('shareDialog').querySelector('[data-close]').onclick = () => $('shareDialog').close();
    $('btnAcctCreate').onclick = () => openAccount('create');
    $('btnAcctLogin').onclick = () => openAccount('login');
    $('btnAcctPass').onclick = () => openAccount('change');
    $('btnSyncNow').onclick = () => { syncAccount(); };
    $('btnAcctOut').onclick = () => { if (confirm('Hesaptan çıkılsın mı? Kimliğin bu cihazda kalır.')) signOut(); };
    $('btnAcctGo').onclick = submitAccount;
    $('btnPairSend').onclick = () => openPair('send');
    $('btnPairRecv').onclick = () => openPair('recv');
    $('btnPairGo').onclick = submitPair;
    $('pairScan').onclick = scan;
    ['acctUser', 'acctPass', 'acctPass2'].forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnAcctGo').click(); } }));
    $('pairPin').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('btnPairGo').click(); } });
    $('acctDialog').querySelector('[data-close]').onclick = () => $('acctDialog').close();
    $('pairDialog').querySelector('[data-close]').onclick = () => $('pairDialog').close();
    $('pairDialog').addEventListener('close', () => { stopScan(); stopPairing(); });
    $('welcomeLogin').onclick = () => openAccount('login');
    $('welcomePair').onclick = () => openPair('recv');
    $('btnMenu').addEventListener('click', renderUI); // liste adları güncel görünsün
    Store.setResolver({
      // Grubun seçili listeleri o gruba aittir; "hepsi" paylaşan grup yalnızca atanmamış listeleri alır
      exact: (name) => teams().find((t) => (isOwner(t) ? !t.all && t.lists.includes(name) : t.state?.categories?.includes(name)))?.id,
      fallback: (name) => teams().find((t) => isOwner(t) && t.all)?.id,
    });
    Store.onChange = () => { vaultSoon(30000); teams().forEach((t) => { if (isOwner(t) || t.edit) schedule(t); }); };
    window.addEventListener('online', start);
    window.addEventListener('hashchange', readLink);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
    // Başka sekmede ad ya da grup değiştiyse bu sekme eski bilgiyle yazmasın
    window.addEventListener('storage', (e) => {
      if (e.key === ME) { me = read(ME); renderUI(); }
      if (e.key !== KEY) return;
      merge();
      renderUI();
    });
    renderUI();
    Library.render();
    ready = start();
    readLink();
  };

  // Başka birinin kurduğu gruptan gelen şarkı mı? (ton kilidini yalnızca kurucu değiştirir)
  const isMemberCopy = (id) => teams().some((t) => !isOwner(t) && t.state?.songIds?.includes(id));

  return { init, openPull, take, groups: () => teams().map((t) => ({ id: t.id, name: t.name, owner: isOwner(t) })), get ready() { return ready; }, startConduct, stopConduct, updateBar, isMemberCopy, beforeReplace, onMode, onSong, onPlay, onScroll, canShare, shareList, busy: () => busy };
})();

Sync.init();
