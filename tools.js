'use strict';
/* Repertone — Metronom ve Tuner
   Modüller: Audio · Metronome · Tone · Tuner · Tools (pencere) */

const AudioEngine = (() => {
  let context;
  return () => {
    // iPhone sessiz modunda da ses çıksın
    if (!context && navigator.audioSession) navigator.audioSession.type = 'playback';
    context = context || new (window.AudioContext || window.webkitAudioContext)();
    if (context.state !== 'running') context.resume().catch(() => {});
    return context;
  };
})();

/* ================= Metronome ================= */
const Metronome = (() => {
  // ad -> vuruş grupları; /8 usullerde BPM dörtlüktür (sekizlik = 2 × BPM)
  const PATTERNS = {
    '2/4': [2], '3/4': [3], '4/4': [4],
    '5/8 (2+3)': [2, 3], '5/8 (3+2)': [3, 2], '6/8': [3, 3],
    '7/8 (3+2+2)': [3, 2, 2], '7/8 (2+2+3)': [2, 2, 3],
    '9/8 (2+2+2+3)': [2, 2, 2, 3], '9/8 (3+2+2+2)': [3, 2, 2, 2],
    '10/8 (3+2+2+3)': [3, 2, 2, 3],
  };
  let bpm = 100;
  let pattern = '4/4';
  let volume = 0.8;
  let timer = 0;
  let next = 0;
  let beat = 0;
  let output = null;
  let onBeat = () => {};
  const visuals = new Set();
  let clicks = []; // son tık zamanları

  // Her vuruşun gücü: 2 = ölçü başı, 1 = grup başı, 0 = ara
  const accents = () => PATTERNS[pattern].flatMap((size, g) =>
    Array.from({ length: size }, (_, i) => (i ? 0 : g ? 1 : 2)));

  const click = (ctx, time, level) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = [900, 1200, 1700][level];
    gain.gain.setValueAtTime([0.35, 0.65, 1][level], time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    osc.connect(gain).connect(output);
    osc.start(time);
    osc.stop(time + 0.06);
  };

  const schedule = () => {
    const ctx = AudioEngine();
    // Arka plandan dönüşte birikmiş vuruşlar topluca çalmasın
    if (next < ctx.currentTime - 0.1) next = ctx.currentTime + 0.05;
    while (next < ctx.currentTime + 0.12) {
      const list = accents();
      const index = beat % list.length;
      click(ctx, next, list[index]);
      clicks = [...clicks.slice(-7), next];
      const id = setTimeout(() => { visuals.delete(id); onBeat(index, list[index]); },
        Math.max(0, (next - ctx.currentTime) * 1000));
      visuals.add(id);
      next += 60 / bpm / (pattern.includes('/8') ? 2 : 1);
      beat = index + 1;
    }
  };

  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = 0;
    visuals.forEach(clearTimeout);
    visuals.clear();
    output.disconnect(); // sıradaki tıklar da susar
    clicks = [];
    onBeat(-1);
  };

  // Mikrofon o anda metronom tıkını mı duyuyor? (çok hızlı tempoda süzülmez)
  const heard = (ctx) => {
    if (!timer || 60 / bpm / (pattern.includes('/8') ? 2 : 1) < 0.25) return false;
    const delay = ctx.outputLatency || 0;
    return clicks.some((t) => ctx.currentTime - t > delay && ctx.currentTime - t < delay + 0.15);
  };

  const start = () => {
    stop();
    const ctx = AudioEngine();
    output = ctx.createGain();
    output.gain.value = volume;
    output.connect(ctx.destination);
    beat = 0;
    next = ctx.currentTime + 0.06;
    timer = setInterval(schedule, 25);
    schedule();
  };

  return {
    PATTERNS, start, stop, accents, heard,
    toggle: () => (timer ? stop() : start()),
    // "9/8" gibi şarkı usulünü listedeki ilk uyan düzene çevirir
    match: (rhythm) => Object.keys(PATTERNS).find((k) => k === rhythm || k.split(' ')[0] === rhythm) || '4/4',
    get running() { return !!timer; },
    get bpm() { return bpm; },
    set bpm(v) { bpm = Math.min(400, Math.max(20, Math.round(v) || 100)); },
    get pattern() { return pattern; },
    set pattern(v) { if (PATTERNS[v]) { pattern = v; beat = 0; } },
    get volume() { return volume; },
    set volume(v) { volume = v; if (output) output.gain.value = v; },
    set onBeat(fn) { onBeat = fn; },
  };
})();

/* ================= Tone (karar sesi) ================= */
const Tone = (() => {
  // Sesler kayıt değil, benzetimdir (internetsiz çalışsın diye üretilir)
  const osc = (ctx, out, type, freq, level, detune = 0) => {
    const node = ctx.createOscillator();
    const gain = ctx.createGain();
    node.type = type;
    node.frequency.value = freq;
    node.detune.value = detune;
    gain.gain.value = level;
    node.connect(gain).connect(out);
    node.start();
    return { node, gain };
  };

  const vibrato = (ctx, targets, cents) => {
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    lfo.frequency.value = 5;
    depth.gain.value = cents;
    lfo.connect(depth);
    targets.forEach((t) => depth.connect(t.node.detune));
    lfo.start();
    return lfo;
  };

  const filter = (ctx, out, type, freq) => {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = freq;
    node.connect(out);
    return node;
  };

  // Tel benzetimi (Karplus-Strong); playbackRate perdeyi tam ayarlar
  const pluckBuffer = (ctx, freq) => {
    const rate = ctx.sampleRate;
    const period = Math.floor(rate / freq);
    const buffer = ctx.createBuffer(1, rate * 3, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < period; i++) data[i] = Math.random() * 2 - 1;
    for (let i = period; i < data.length; i++) {
      data[i] = 0.498 * (data[i - period] + data[i - period + 1 - (i === period ? 1 : 0)]);
    }
    return { buffer, playbackRate: (freq * (period - 0.5)) / rate };
  };

  // Tek vuruş: harmonik güçlü başlar, sustain düzeyine inip durdurulana kadar sürer
  const held = (ctx, out, freq, partials) => partials.map(([peak, sustain, decay], i) => {
    const part = osc(ctx, out, 'sine', freq * (i + 1), 0);
    const now = ctx.currentTime;
    part.gain.gain.setValueAtTime(0, now);
    part.gain.gain.linearRampToValueAtTime(peak, now + 0.008);
    part.gain.gain.setTargetAtTime(sustain, now + 0.008, decay);
    return part.node;
  });

  // Her ses çaldığı kaynakları döndürür
  const VOICES = {
    duz: { name: 'Düz ton', play: (ctx, out, f) => [osc(ctx, out, 'triangle', f, 0.6).node] },
    piyano: {
      name: 'Piyano',
      play: (ctx, out, f) => held(ctx, out, f,
        [[0.5, 0.26, 0.9], [0.22, 0.08, 0.6], [0.11, 0.035, 0.4], [0.06, 0.012, 0.3], [0.03, 0.005, 0.2]]),
    },
    org: {
      name: 'Org',
      play: (ctx, out, f) => [[1, 0.35], [2, 0.18], [3, 0.1], [4, 0.08], [6, 0.04]]
        .map(([n, level]) => osc(ctx, out, 'sine', f * n, level).node),
    },
    baglama: {
      name: 'Bağlama / telli',
      play: (ctx, out, f) => {
        // Mızrap vuruşu (tel benzetimi) + ardından süren tınlama
        const source = ctx.createBufferSource();
        const level = ctx.createGain();
        const { buffer, playbackRate } = pluckBuffer(ctx, f);
        source.buffer = buffer;
        source.playbackRate.value = playbackRate;
        level.gain.value = 0.55;
        source.connect(level).connect(out);
        source.start();
        return [source, ...held(ctx, out, f,
          [[0.16, 0.16, 0.2], [0.14, 0.12, 0.8], [0.12, 0.08, 0.7], [0.08, 0.04, 0.5], [0.05, 0.025, 0.4]])];
      },
    },
    ney: {
      name: 'Ney / flüt',
      play: (ctx, out, f) => {
        const parts = [[1, 0.55], [2, 0.1], [3, 0.05]].map(([n, level]) => osc(ctx, out, 'sine', f * n, level));
        // Nefes hışırtısı
        const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.12;
        const breath = ctx.createBufferSource();
        breath.buffer = buffer;
        breath.loop = true;
        const band = filter(ctx, out, 'bandpass', f * 2);
        breath.connect(band);
        breath.start();
        return [...parts.map((p) => p.node), breath, vibrato(ctx, parts, 6)];
      },
    },
    yayli: {
      name: 'Yaylı',
      play: (ctx, out, f) => {
        const soft = filter(ctx, out, 'lowpass', Math.min(f * 6, 5000));
        const parts = [-4, 4].map((cents) => osc(ctx, soft, 'sawtooth', f, 0.2, cents));
        return [...parts.map((p) => p.node), vibrato(ctx, parts, 5)];
      },
    },
  };

  const frequency = (note, octave) => 440 * 2 ** ((note - 9) / 12 + octave);

  let voice = 'duz';
  let octave = 0; // -1 pes, 0 orta, 1 tiz
  let current = -1;
  let master = null;
  let sources = [];

  const stop = () => {
    if (!master) return;
    const ctx = AudioEngine();
    const old = { master, sources };
    master.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    setTimeout(() => {
      old.sources.forEach((s) => { try { s.stop(); } catch { /* zaten durmuş */ } });
      old.master.disconnect();
    }, 200);
    master = null;
    sources = [];
    current = -1;
  };

  const start = (note) => {
    stop();
    const ctx = AudioEngine();
    const { play } = VOICES[voice];
    master = ctx.createGain();
    const attack = voice === 'yayli' || voice === 'ney' ? 0.12 : 0.01;
    master.gain.value = 0;
    master.gain.setTargetAtTime(0.7, ctx.currentTime, attack);
    master.connect(ctx.destination);
    sources = play(ctx, master, frequency(note, octave));
    current = note;
  };

  // note: 0 = Do ... 11 = Si
  const toggle = (note) => {
    if (note === current) stop(); else start(note);
    return current;
  };

  const restart = () => { if (current >= 0) start(current); };

  return {
    VOICES, toggle, stop, frequency,
    get playing() { return current >= 0; },
    get note() { return current; },
    get voice() { return voice; },
    set voice(v) { if (VOICES[v] && v !== voice) { voice = v; restart(); } },
    get octave() { return octave; },
    set octave(v) { if ([-1, 0, 1].includes(v) && v !== octave) { octave = v; restart(); } },
  };
})();

/* ================= Tuner (mikrofon) ================= */
const Tuner = (() => {
  let stream = null;
  let source = null;
  let timer = 0;
  let session = 0;

  // YIN yöntemi; ses zayıf ya da belirsizse 0 döner
  const detect = (data, rate) => {
    const size = data.length >> 1;
    let energy = 0;
    for (let i = 0; i < size; i++) energy += data[i] * data[i];
    if (Math.sqrt(energy / size) < 0.008) return 0;

    const max = Math.min(size, Math.floor(rate / 40));
    const min = Math.floor(rate / 1200);
    const diff = new Float32Array(max);
    let sum = 0;
    diff[0] = 1;
    for (let lag = 1; lag < max; lag++) {
      let d = 0;
      for (let i = 0; i < size; i++) { const x = data[i] - data[i + lag]; d += x * x; }
      sum += d;
      diff[lag] = sum ? (d * lag) / sum : 1;
    }
    let lag = min;
    while (lag < max && diff[lag] > 0.12) lag++;
    if (lag >= max) return 0;
    while (lag + 1 < max && diff[lag + 1] < diff[lag]) lag++;
    const a = diff[lag - 1], b = diff[lag], c = diff[lag + 1] ?? b;
    const shift = (a - c) / (2 * (a - 2 * b + c)) || 0;
    return rate / (lag + shift);
  };

  const stop = () => {
    session++;
    clearInterval(timer);
    source?.disconnect();
    stream?.getTracks().forEach((t) => t.stop());
    stream = source = null;
    timer = 0;
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  };

  const start = async (onPitch) => {
    stop();
    const mine = session;
    const ctx = AudioEngine();
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    const media = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    // İzin beklerken pencere kapandıysa mikrofonu hemen bırak
    if (mine !== session) { media.getTracks().forEach((t) => t.stop()); return false; }
    stream = media;
    source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const recent = [];
    let silent = 0;
    timer = setInterval(() => {
      if (Metronome.heard(ctx)) return;
      analyser.getFloatTimeDomainData(data);
      const hz = detect(data, ctx.sampleRate);
      if (!hz) {
        if (++silent > 8) { recent.length = 0; onPitch(0); }
        return;
      }
      silent = 0;
      recent.push(hz);
      if (recent.length > 5) recent.shift();
      onPitch([...recent].sort((x, y) => x - y)[recent.length >> 1]);
    }, 80);
    return true;
  };

  return { start, stop, detect, get running() { return !!timer; } };
})();

/* ================= Tools (pencere) ================= */
const Tools = (() => {
  const { $, el, toast } = Util;
  const NAMES = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
  const LETTERS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  let songId = null;
  let loaded = ''; // şarkı açılınca seçilen düzen
  let taps = [];

  const PREF = 'reperto_tone';

  const showOctave = () => {
    $('octaves').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.octave) === Tone.octave)));
  };

  const savePref = () => {
    try { localStorage.setItem(PREF, JSON.stringify({ voice: Tone.voice, octave: Tone.octave })); } catch { /* yok */ }
  };

  const initTone = () => {
    $('voice').replaceChildren(...Object.entries(Tone.VOICES).map(([id, v]) => new Option(v.name, id)));
    try {
      const pref = JSON.parse(localStorage.getItem(PREF)) || {};
      Tone.voice = pref.voice;
      Tone.octave = pref.octave;
    } catch { /* varsayılan kalır */ }
    $('voice').value = Tone.voice;
    $('voice').onchange = (e) => { Tone.voice = e.target.value; savePref(); };
    $('octaves').querySelectorAll('button').forEach((b) => {
      b.onclick = () => { Tone.octave = Number(b.dataset.octave); showOctave(); savePref(); };
    });
    showOctave();
  };

  const showRunning = () => {
    const active = Metronome.running || Tone.playing;
    document.querySelectorAll('.tools-open').forEach((b) => b.classList.toggle('running', active));
    $('btnToneOff').disabled = !Tone.playing;
    $('notes').querySelectorAll('button').forEach((n, i) => n.setAttribute('aria-pressed', String(i === Tone.note)));
    Stage.syncTone();
  };

  // Aynı sese ikinci kez basmak susturur
  const toggleNote = (note) => { Tone.toggle(note); showRunning(); };

  const showMetronome = () => {
    $('bpmValue').textContent = Metronome.bpm;
    $('bpmSlider').value = Metronome.bpm;
    $('pattern').value = Metronome.pattern;
    UI.label($('btnMetro'), Metronome.running ? 'stop' : 'play', Metronome.running ? 'Durdur' : 'Başlat');
    $('beats').replaceChildren(...Metronome.accents().map((level) => el('span', `beat l${level}`)));
    showRunning();
  };

  const onBeat = (index, level) => {
    [...$('beats').children].forEach((dot, i) => dot.classList.toggle('on', i === index));
    if (index < 0) return;
    document.querySelectorAll('.tools-open').forEach((b) => {
      b.animate?.([{ transform: `scale(${level === 2 ? 1.35 : 1.15})` }, { transform: 'scale(1)' }], 150);
    });
  };

  const setBpm = (value) => { Metronome.bpm = value; showMetronome(); };

  const tap = () => {
    const now = performance.now();
    if (now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now);
    if (taps.length > 6) taps.shift();
    if (taps.length > 1) setBpm(60000 / ((now - taps[0]) / (taps.length - 1)));
  };

  const showPitch = (hz) => {
    const needle = $('needle');
    if (!hz) {
      $('tunerNote').textContent = '–';
      $('tunerInfo').textContent = 'Bir tel ya da nota çal';
      needle.style.left = '50%';
      $('tuner').classList.remove('ok');
      return;
    }
    const exact = 69 + 12 * Math.log2(hz / 440);
    const midi = Math.round(exact);
    const cents = Math.round((exact - midi) * 100);
    const note = ((midi % 12) + 12) % 12;
    $('tunerNote').textContent = `${LETTERS[note]} · ${NAMES[note]}`;
    $('tunerInfo').textContent = `${hz.toFixed(1)} Hz · ${cents > 0 ? '+' : ''}${cents} cent · ` +
      (Math.abs(cents) <= 5 ? 'akortlu' : cents < 0 ? 'pes, sık' : 'tiz, gevşet');
    needle.style.left = `${50 + cents}%`;
    $('tuner').classList.toggle('ok', Math.abs(cents) <= 5);
  };

  const stopMic = () => {
    Tuner.stop();
    UI.label($('btnMic'), 'mic', 'Mikrofonu Aç');
    showPitch(0);
  };

  const stopTone = () => {
    Tone.stop();
    showRunning();
  };

  const toggleMic = async () => {
    if (Tuner.running) { stopMic(); return; }
    try {
      if (await Tuner.start(showPitch)) UI.label($('btnMic'), 'stop', 'Mikrofonu Kapat');
    } catch {
      toast('Mikrofon açılamadı: izin ver ve tekrar dene');
    }
  };

  const showTab = (name) => {
    ['metro', 'tuner'].forEach((t) => {
      $(`panel-${t}`).hidden = t !== name;
      $(`tab-${t}`).setAttribute('aria-selected', String(t === name));
    });
  };

  // Sahneye şarkı gelince tempo ve usul ondan alınır
  const useSong = (song) => {
    Metronome.stop();
    stopTone();
    songId = song?.id || null;
    if (song) {
      Metronome.bpm = song.bpm || 100;
      const saved = song.pattern in Metronome.PATTERNS && song.pattern.split(' ')[0] === song.rhythm;
      Metronome.pattern = saved ? song.pattern : Metronome.match(song.rhythm);
      loaded = Metronome.pattern;
    }
    showMetronome();
  };

  const open = () => {
    const song = songId && Store.get(songId);
    $('btnSaveTempo').hidden = !song;
    const root = song?.key.match(/^[A-G][#b]?/)?.[0];
    const alias = { Db: 'C#', 'D#': 'Eb', Gb: 'F#', 'G#': 'Ab', 'A#': 'Bb' };
    const keyNote = root ? LETTERS.indexOf(alias[root] || root) : -1;
    $('notes').querySelectorAll('button').forEach((b, i) => b.classList.toggle('song-key', i === keyNote));
    showMetronome();
    $('toolsDialog').showModal();
  };

  const close = () => { if ($('toolsDialog').open) $('toolsDialog').close(); };

  const init = () => {
    $('pattern').replaceChildren(...Object.keys(Metronome.PATTERNS).map((k) => new Option(k, k)));
    $('notes').replaceChildren(...NAMES.map((name, i) => {
      const b = el('button', 'btn', name);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.onclick = () => toggleNote(i);
      return b;
    }));
    initTone();
    Metronome.onBeat = onBeat;
    document.querySelectorAll('.tools-open').forEach((b) => { b.onclick = open; });
    $('btnMetro').onclick = () => { Metronome.toggle(); showMetronome(); };
    $('btnToneOff').onclick = stopTone;
    $('bpmDown').onclick = () => setBpm(Metronome.bpm - 1);
    $('bpmUp').onclick = () => setBpm(Metronome.bpm + 1);
    $('bpmSlider').oninput = (e) => setBpm(Number(e.target.value));
    $('pattern').onchange = (e) => { Metronome.pattern = e.target.value; showMetronome(); };
    $('volume').oninput = (e) => { Metronome.volume = Number(e.target.value) / 100; };
    $('btnTap').addEventListener('pointerdown', tap);
    $('btnSaveTempo').onclick = () => {
      const song = Store.get(songId);
      if (!song) return;
      const { pattern } = Metronome;
      // Usule dokunulmadıysa şarkıdaki yazı (örn. 12/8) aynen kalır
      const meter = pattern === loaded ? {} : { rhythm: pattern.split(' ')[0], pattern };
      Store.upsert({ ...song, bpm: Metronome.bpm, ...meter });
      loaded = pattern;
      Stage.refresh();
      toast('Tempo ve usul şarkıya kaydedildi');
    };
    $('btnMic').onclick = toggleMic;
    $('tab-metro').onclick = () => showTab('metro');
    $('tab-tuner').onclick = () => showTab('tuner');
    const dialog = $('toolsDialog');
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    // Pencere kapanınca yalnızca mikrofon kapanır; metronom ve nota sesi sürer
    dialog.addEventListener('close', stopMic);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { stopMic(); stopTone(); }
    });
    showTab('metro');
    showMetronome();
  };

  return { init, useSong, close, toggleNote };
})();
