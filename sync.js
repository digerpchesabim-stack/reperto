'use strict';
/* Repertone — grup paylaşımı: kişisel kodla üye ekleme, uçtan uca şifreli repertuvar.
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
  const MAX_MEMBERS = 30;

  let state = {};       // { team }
  let me = null;        // { name, code, pub, priv, registered }
  let invites = [];
  let backend = null;   // Firebase bağlantısı
  let aesKey = null;
  let unwatch = [];
  let unwatchInvites = null;
  let pushTimer = 0;
  let busy = false;
  let failure = '';     // kurucu: son gönderim hatası
  let generation = 0;   // gruptan ayrılınca bekleyen işler geçersiz olur
  let retryTimer = 0;
  let retryDelay = 3000;
  let pending = null;   // üye: Sahne modundayken bekletilen grup verisi

  // Gönderme, alma ve üyelik işlemleri sırayla yapılır
  let chain = Promise.resolve();
  const inOrder = (job) => {
    const result = chain.then(job);
    chain = result.catch(() => {});
    return result;
  };

  const team = () => state.team || null;
  const isOwner = () => team()?.role === 'owner';
  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); return true; } catch { toast('Grup bilgisi kaydedilemedi'); return false; }
  };
  const saveMe = () => {
    try { localStorage.setItem(ME, JSON.stringify(me)); return true; } catch { toast('Ad ve kod kaydedilemedi'); return false; }
  };
  const config = () => DEFAULT_FIREBASE_CONFIG;
  const path = (rest = '') => `teams/${team().id}${rest}`;
  const pretty = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
  const cleanCode = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-8);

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
      const ref = (p) => store.doc(db, p);
      const data = (snap) => (snap.exists() ? snap.data() : null);
      backend = {
        uid: session.currentUser.uid,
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
      const mark = markOf(me);
      if (me.registered !== mark) {
        const found = await server.get(`users/${me.code}`);
        if (found && found.uid !== server.uid) {
          // Oturum sıfırlanmış: eski kod artık bu telefonun değil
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

  /* ---- Repertuvar ---- */
  // Görseller ve kişisel çalınma geçmişi gönderilmez
  const libraryPayload = () => ({
    categories: [...Store.categories],
    songs: Store.snapshot.songs.map(({ images, playHistory, ...song }) => song),
    orders: { ...Store.snapshot.orders },
  });

  const counts = (lib) => `${lib.categories.length} liste · ${lib.songs.length} şarkı`;

  const stamp = (lib) => {
    team().lastSync = Date.now();
    team().summary = counts(lib);
    persist();
    renderUI();
  };

  const fingerprint = async (value) => hex(await crypto.subtle.digest('SHA-256', utf8.encode(JSON.stringify(value))));

  // Grup anahtarını her üyeye kendi anahtarıyla sarıp yazar
  const distribute = async (server, run) => {
    const current = team();
    // Kendisi ayrılan ya da daveti reddeden üyeye yeniden anahtar yazılmaz
    const staying = [];
    for (const member of current.members) {
      if (await server.get(path(`/members/${member.uid}`))) staying.push(member);
      if (run !== generation) return false;
    }
    current.members = staying;
    persist();
    for (const member of current.members) {
      const sealed = await seal({ key: current.key, name: current.name }, await wrapKey(member.pub, current.id));
      if (run !== generation) return false;
      await server.set(path(`/members/${member.uid}`), { ...sealed, epoch: current.epoch });
    }
    return run === generation;
  };

  // Kurucu: repertuvarı gönder. Aynı içerik yeniden yazılmaz (force hariç).
  const push = (force = false) => inOrder(() => doPush(force));
  const doPush = async (force) => {
    clearTimeout(pushTimer);
    if (!isOwner()) return null;
    const run = generation;
    if (team().paused) {
      if (!force) return null;
      if (!confirm('Gruptaki repertuvar bu telefondakiyle değiştirilecek. Gönderilsin mi?')) return null;
    }
    const pause = team().paused;
    const lib = libraryPayload();
    const mark = await fingerprint(lib);
    if (!force && !team().rekey && mark === team().mark) return lib;
    // Kurucunun verisi sıfırlanırsa herkesinki silinmesin
    const sent = team().sentIds || [];
    const present = new Set(lib.songs.map((s) => s.id));
    const removed = sent.filter((id) => !present.has(id)).length;
    if (!team().paused && (removed >= 3 || (removed >= 2 && removed > sent.length / 2))) {
      if (!force) { toast('Birden çok şarkı eksik; göndermek için menüde "Şimdi Eşitle"ye dokun'); return null; }
      if (!confirm(`${removed} şarkı gruptan ve üyelerin telefonundan silinecek. Gönderilsin mi?`)) return null;
    }
    const { key, epoch } = team();
    aesKey = await importGroupKey(key);
    const sealed = await seal(lib);
    if (sealed.ciphertext.length > MAX_CIPHER) throw new Error('too-big');
    const server = await connectFirebase();
    if (run !== generation) return null;
    if (team().rekey && !(await distribute(server, run))) return null;
    if (run !== generation || team().epoch !== epoch || team().paused !== pause) return null;
    await server.set(path('/library/main'), { ...sealed, epoch });
    if (run !== generation || team().epoch !== epoch) return null;
    failure = '';
    delete team().rekey;
    if (team().paused === pause) delete team().paused;
    team().mark = mark;
    team().sentIds = [...present];
    stamp(lib);
    return lib;
  };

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

  const onMode = () => {
    const doc = pending;
    if (Store.settings.live || !doc || !team()) return;
    pending = null;
    showPending();
    receive(doc).catch(() => toast('Bekleyen güncelleme uygulanamadı'));
  };

  // Üye: kendisine sarılmış grup anahtarını açar. null = gruptan çıkarılmış
  const fetchKey = async (server, teamId, ownerPub) => {
    const mine = await server.get(`teams/${teamId}/members/${server.uid}`);
    if (!mine) return null;
    const { key, name } = await open(mine, await wrapKey(ownerPub, teamId));
    return { key, name: String(name).slice(0, 40), epoch: mine.epoch };
  };

  const dropped = () => {
    const { name } = team();
    leave();
    toast(`"${name}" grubundan çıkarıldın ya da grup kapatıldı. Şarkılar cihazda kaldı`);
  };

  // Üye: gelen repertuvarı cihaza işle (kurucunun hali geçerli)
  const receive = (doc) => inOrder(() => doReceive(doc));
  const doReceive = async (doc) => {
    const run = generation;
    if (!team() || isOwner()) return null;
    if (doc.epoch !== team().epoch) {
      const fresh = await fetchKey(await connectFirebase(), team().id, team().ownerPub);
      if (run !== generation) return null;
      if (!fresh) { dropped(); return null; }
      Object.assign(team(), fresh);
      persist();
      if (fresh.epoch !== doc.epoch) return null; // kurucunun gönderimi bekleniyor
    }
    aesKey = await importGroupKey(team().key);
    const lib = await open(doc);
    if (run !== generation || isOwner() || held(doc)) return null;
    pending = null;
    showPending();
    const openId = Stage.currentId;
    const openSong = openId && JSON.stringify(Store.get(openId));
    const music = () => new Map(Store.snapshot.songs.map((s) => [s.id, `${s.key}\n${s.lyrics}`]));
    const before = music();
    const seen = musicOf();
    const first = !team().lastSync;
    const result = Store.syncTeamLibrary(lib, team().state);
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
        const lib = await push(true);
        if (lib) toast(`Tüm listeler ve şarkılar gruba gönderildi (${counts(lib)})`);
      } else {
        const doc = await (await connectFirebase()).get(path('/library/main'));
        if (!doc) { toast('Grupta henüz repertuvar yok'); return; }
        const lib = await receive(doc);
        if (lib) toast(`Tüm listeler ve şarkılar eşitlendi (${counts(lib)})`);
      }
    } catch (error) {
      if (run === generation && !isOwner() && /permission/i.test(error?.code || '')) await checkMembership();
      else toast(explain(error));
    } finally {
      busy = false;
      renderUI();
    }
  };

  const stopWatching = () => {
    unwatch.forEach((stop) => stop());
    unwatch = [];
  };

  // İzin reddedildiyse: gerçekten çıkarıldık mı?
  const checkMembership = async () => {
    const run = generation;
    try {
      const server = await connectFirebase();
      const mine = await server.get(path(`/members/${server.uid}`));
      if (run === generation && !mine) { dropped(); return; }
      if (run === generation) toast('Sunucu izin vermedi (güvenlik kurallarını kontrol et)');
    } catch { /* bağlantı yok: sonra yeniden denenir */ }
  };

  const watch = () => {
    stopWatching();
    const run = generation;
    // Dinleme koparsa artan aralıklarla yeniden bağlan
    const lost = (error) => {
      stopWatching();
      renderUI();
      if (/permission/i.test(error?.code || '')) checkMembership();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(start, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 60000);
    };
    unwatch.push(backend.watch(path('/library/main'), (doc) => {
      retryDelay = 3000;
      if (run === generation) receive(doc).catch(() => {});
    }, lost));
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

  let connecting = null;
  const ensureConnected = () => {
    if (!team()) return Promise.reject(new Error('grup yok'));
    if (backend && (isOwner() || unwatch.length)) return Promise.resolve();
    if (connecting) return connecting;
    const job = (async () => {
      const run = generation;
      await connectFirebase();
      if (run !== generation) return;
      if (!isOwner()) { watch(); renderUI(); }
    })().finally(() => { if (connecting === job) connecting = null; });
    connecting = job;
    return job;
  };

  const start = () => {
    if (!config() || !navigator.onLine) return;
    if (me) watchInvites().catch(() => {});
    if (!team()) return;
    ensureConnected()
      .then(() => (isOwner() ? push() : null))
      .catch((error) => { if (isOwner()) { failure = explain(error); renderUI(); } });
  };

  /* ---- Grup kur / davet / üyeler / ayrıl ---- */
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

  const leave = () => {
    reset();
    delete state.team;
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
    action(async () => {
      const server = await register();
      const id = hex(crypto.getRandomValues(new Uint8Array(16)));
      const key = newGroupKey();
      await server.set(`teams/${id}`, { ownerUid: server.uid, ownerPub: me.pub });
      reset();
      state.team = { id, name, key, epoch: 1, role: 'owner', members: [] };
      persist();
      $('teamName').value = '';
      await push(true);
      toast('Grup kuruldu. Üyeleri kodlarıyla ekle');
    });
  };

  const addMember = () => {
    const code = cleanCode($('memberCode').value);
    if (code.length !== 8) { toast('Kod 8 karakter olmalı, örnek K7M4-Q2XD'); return; }
    action(async () => {
      const server = await register();
      const run = generation;
      if (code === me.code) { toast('Bu senin kodun'); return; }
      if (team().members.length >= MAX_MEMBERS) { toast(`En çok ${MAX_MEMBERS} üye eklenebilir`); return; }
      const user = await server.get(`users/${code}`);
      if (run !== generation) return;
      if (!user || await codeOf(user.pub) !== code) { toast('Bu kodla kimse bulunamadı. Arkadaşın uygulamayı internete bağlıyken açsın'); return; }
      const name = String(user.name).slice(0, 40);
      if (!confirm(`${name} (${pretty(code)}) gruba eklensin mi?`)) return;
      await inOrder(async () => {
        if (run !== generation) return;
        const current = team();
        const member = { uid: user.uid, code, name, pub: user.pub };
        const sealed = await seal({ key: current.key, name: current.name }, await wrapKey(user.pub, current.id));
        if (run !== generation) return;
        // Yazma yarıda kalsa da kurucu üyeyi görsün ve çıkarabilsin
        team().members = [...team().members.filter((m) => m.uid !== user.uid && m.code !== code), member];
        persist();
        renderUI();
        await server.set(path(`/members/${user.uid}`), { ...sealed, epoch: current.epoch });
        await server.set(`users/${code}/invites/${current.id}`, { ownerName: me.name, at: Date.now() });
        if (run !== generation) return;
        $('memberCode').value = '';
        toast(`${name} eklendi; davet onun telefonunda görünecek`);
      });
    });
  };

  const removeMember = (member) => {
    if (!confirm(`${member.name} gruptan çıkarılsın mı? Yeni güncellemeleri göremez; daha önce inen şarkılar telefonunda kalır.`)) return;
    action(async () => {
      const server = await register();
      const run = generation;
      await inOrder(async () => {
        if (run !== generation) return;
        await server.remove(path(`/members/${member.uid}`));
        await server.remove(`users/${member.code}/invites/${team().id}`);
        // Yeni anahtar: önce cihaza kaydedilir, yarıda kalırsa sonraki gönderim tamamlar
        const current = team();
        current.members = current.members.filter((m) => m.uid !== member.uid);
        current.key = newGroupKey();
        current.epoch += 1;
        current.rekey = true;
        persist();
      });
      await push();
      toast(`${member.name} gruptan çıkarıldı`);
    });
  };

  const dropInvite = async (server, invite) => server.remove(`users/${me.code}/invites/${invite.id}`);

  const accept = (invite) => {
    if (team()?.id === invite.id) { action(async () => dropInvite(await register(), invite)); return; }
    if (team()) { toast(`Önce "${team().name}" grubundan ayrıl`); return; }
    action(async () => {
      const server = await register();
      // Yalnızca "izin yok" geçersiz davettir; bağlantı hatasında davet silinmez
      const info = await server.get(`teams/${invite.id}`).catch((error) => {
        if (/permission/i.test(error?.code || '')) return null;
        throw error;
      });
      const got = info && await fetchKey(server, invite.id, info.ownerPub);
      if (!got) {
        await server.remove(`users/${me.code}/invites/${invite.id}`);
        toast('Davet artık geçerli değil');
        return;
      }
      // Kurucunun adı beyandır; kodu anahtarından hesaplanır
      const founder = pretty(await codeOf(info.ownerPub));
      if (!confirm(`"${got.name}" grubuna katılınsın mı?\nGrup kurucusunun kodu: ${founder}`)) return;
      reset();
      state.team = {
        id: invite.id, role: 'member', ownerPub: info.ownerPub,
        ...got, state: { songIds: [], categories: [] },
      };
      persist();
      await server.remove(`users/${me.code}/invites/${invite.id}`);
      watch();
      const doc = await server.get(path('/library/main'));
      if (doc) await receive(doc);
      toast('Gruba katıldın');
    });
  };

  const decline = (invite) => action(async () => {
    const server = await register();
    // Zaten üye olunan grubun tekrar daveti reddedilirse üyelik silinmez
    if (team()?.id !== invite.id) await server.remove(`teams/${invite.id}/members/${server.uid}`);
    await dropInvite(server, invite);
  });

  const quit = () => {
    if (!team()) return;
    const owner = isOwner();
    if (!confirm(owner ? 'Grup kapatılsın mı? Üyeler güncelleme alamaz. Şarkılar herkesin cihazında kalır.' : 'Gruptan ayrılınsın mı? Şarkılar cihazda kalır.')) return;
    action(async () => {
      const server = await connectFirebase();
      const run = generation;
      const clean = () => inOrder(async () => {
        if (run !== generation) return;
        const uids = owner ? team().members.map((m) => m.uid) : [server.uid];
        for (const uid of uids) await server.remove(path(`/members/${uid}`));
        if (owner) {
          for (const m of team().members) await server.remove(`users/${m.code}/invites/${team().id}`);
        }
      });
      try {
        await clean();
      } catch (error) {
        // Sunucu bu telefonu artık tanımıyor: yine de cihazdan ayrıl
        if (!/permission/i.test(error?.code || '')) throw error;
        toast('Sunucu bu telefonu tanımıyor; grup yalnızca bu cihazdan kaldırıldı');
      }
      leave();
    });
  };

  // Kütüphane topluca değiştirilmeden önce: kurucunun otomatik gönderimi durur
  const beforeReplace = () => {
    if (!isOwner()) return;
    clearTimeout(pushTimer);
    team().paused = (team().paused || 0) + 1;
    persist();
    toast('Gruba göndermek için menüde "Şimdi Eşitle"ye dokun');
  };

  /* ---- Arayüz ---- */
  const button = (className, text, onclick) => {
    const b = el('button', className, text);
    b.type = 'button';
    b.disabled = busy;
    b.onclick = onclick;
    return b;
  };

  function renderUI() {
    const current = team();
    const ready = Boolean(config());
    $('nameCard').hidden = Boolean(me);
    $('meCode').textContent = me ? `${me.name} · ${pretty(me.code)}` : 'Adını kaydedince kodun oluşur';
    if (document.activeElement !== $('meName')) $('meName').value = me?.name || '';
    $('btnMeCopy').hidden = !me;

    $('invites').replaceChildren(...invites.map((invite) => {
      const card = el('div', 'invite');
      const row = el('div', 'trash-actions');
      row.append(button('btn accent', 'Kabul et', () => accept(invite)), button('btn', 'Reddet', () => decline(invite)));
      card.append(el('b', '', `${String(invite.ownerName).slice(0, 40)} seni gruba ekledi`), row);
      return card;
    }));

    $('teamNew').hidden = Boolean(current);
    $('teamPanel').hidden = !current;
    $('teamNote').hidden = ready;
    $('btnTeamCreate').disabled = busy || !ready;
    ['btnSyncNow', 'btnTeamLeave', 'btnMemberAdd'].forEach((id) => { $(id).disabled = busy; });
    if (!current) return;
    const owner = isOwner();
    $('teamTitle').textContent = current.name;
    $('teamRole').textContent = owner ? 'Grup kurucusu' : 'Üye';
    $('btnTeamLeave').textContent = owner ? 'Grubu Kapat' : 'Gruptan Ayrıl';
    $('teamMembers').hidden = !owner;
    if (owner) {
      $('memberList').replaceChildren(...current.members.map((member) => {
        const item = el('li', 'member');
        item.append(el('span', '', `${member.name} · ${pretty(member.code)}`), button('btn danger', 'Çıkar', () => removeMember(member)));
        return item;
      }));
    }
    $('teamStatus').textContent = busy ? 'Eşitleniyor…'
      : failure ? `Gönderilemedi: ${failure}`
      : current.paused ? 'Otomatik gönderim durdu: "Şimdi Eşitle"ye dokun'
      : current.lastSync
        ? `Son eşitleme: ${new Date(current.lastSync).toLocaleTimeString('tr', { hour: '2-digit', minute: '2-digit' })} · ${current.summary}`
        : 'Henüz eşitlenmedi';
  }

  const copyCode = async () => {
    const text = `Repertone kodum: ${pretty(me.code)} (${me.name})`;
    try {
      await navigator.clipboard.writeText(text);
      toast('Kodun kopyalandı');
    } catch {
      prompt('Kopyala:', text);
    }
  };

  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

  const init = () => {
    state = read(KEY) || {};
    // Eski şifreli grup kaydı bu sürümde geçersiz
    if (state.team && !state.team.id) delete state.team;
    me = read(ME);
    $('btnNameSave').onclick = () => saveName($('nameInput').value);
    $('btnMeSave').onclick = () => saveName($('meName').value);
    [['nameInput', 'btnNameSave'], ['meName', 'btnMeSave'], ['teamName', 'btnTeamCreate'], ['memberCode', 'btnMemberAdd']]
      .forEach(([input, btn]) => $(input).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $(btn).click(); } }));
    $('btnMeCopy').onclick = copyCode;
    $('btnTeamCreate').onclick = createTeam;
    $('btnMemberAdd').onclick = addMember;
    $('btnSyncNow').onclick = syncNow;
    $('btnTeamLeave').onclick = quit;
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
    // Başka sekmede ad ya da grup değiştiyse bu sekme eski bilgiyle yazmasın
    window.addEventListener('storage', (e) => {
      if (e.key === ME) { me = read(ME); renderUI(); }
      if (e.key !== KEY) return;
      const previous = team()?.id;
      state = read(KEY) || {};
      if (team()?.id !== previous) { reset(); start(); }
      renderUI();
    });
    renderUI();
    start();
  };

  return { init, beforeReplace, onMode };
})();

Sync.init();
