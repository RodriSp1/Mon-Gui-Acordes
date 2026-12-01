/* ==========================================================================
   SINCRONIZACIÓN CON SUPABASE (opcional)
   - Sin configuración válida en config.js la app funciona solo con localStorage.
   - Con la sesión iniciada, aslos acordes y canciones se guardan en la cuenta
     del usuario y se cargan desde cualquier dispositivo.
   - localStorage sigue siendo el caché local de la app.
   ========================================================================== */
const cloud = { client: null, user: null, enabled: false, pulledFor: null, mode: 'login' };

function cloudConfigured() {
  const url = window.SUPABASE_URL || '';
  const key = window.SUPABASE_ANON_KEY || '';
  return !!(
    window.supabase &&
    /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url) &&
    !/TU-PROYECTO/i.test(url) &&
    key && !/^TU_/.test(key)
  );
}

function cloudInit() {
  if (!cloudConfigured()) {
    document.getElementById('authBtn')?.classList.add('hidden');
    return;
  }
  cloud.client = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);
  cloud.enabled = true;
  // No se llama a Supabase dentro del callback (puede bloquearse): se difiere.
  cloud.client.auth.onAuthStateChange((event, session) => {
    setTimeout(() => cloudOnAuth(event, session), 0);
  });
}

function cloudOnAuth(event, session) {
  cloud.user = session?.user ?? null;
  renderAuthUI();
  if (cloud.user && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN')) {
    cloudPullAndMerge();
  }
}

function cloudError(error) {
  console.error('[Supabase]', error);
  showToast('No se pudo sincronizar con tu cuenta; quedó guardado en este dispositivo');
}

/* ---------- Conversión fila <-> objeto de la app ---------- */
const CHORD_INSTRUMENTS = ['guitar', 'ukulele', 'flute'];

function validChord(c) {
  return c && typeof c === 'object' && typeof c.name === 'string' && c.name.length > 0 &&
    CHORD_INSTRUMENTS.includes(c.instrument);
}
function validSong(s) {
  return s && typeof s === 'object' && typeof s.title === 'string' && Array.isArray(s.sheetChords);
}
function chordRow(ch) {
  return { user_id: cloud.user.id, id: ch.id, name: ch.name.slice(0, 60), instrument: ch.instrument, data: ch };
}
function songRow(s) {
  return { user_id: cloud.user.id, id: s.id, title: (s.title || 'Canción sin título').slice(0, 200), data: s };
}

// Un acorde por defecto solo se sube si el usuario lo modificó
function isUserChord(ch) {
  if (!String(ch.id).startsWith('def_')) return true;
  const original = DEFAULT_CHORDS.find(d => d.id === ch.id);
  return !original || JSON.stringify(original) !== JSON.stringify(ch);
}

/* ---------- Descargar de la nube y combinar con lo local ---------- */
async function cloudPullAndMerge() {
  if (!cloud.user || cloud.pulledFor === cloud.user.id) return;
  cloud.pulledFor = cloud.user.id;
  try {
    const [c, s] = await Promise.all([
      cloud.client.from('chords').select('id, data').order('updated_at', { ascending: false }),
      cloud.client.from('songs').select('id, data').order('updated_at', { ascending: false })
    ]);
    if (c.error) throw c.error;
    if (s.error) throw s.error;

    const cloudChords = c.data.map(r => ({ ...r.data, id: r.id })).filter(validChord);
    const cloudSongs = s.data.map(r => ({ ...r.data, id: r.id })).filter(validSong);

    // Lo que solo existe en este dispositivo se sube a la cuenta
    const chordIds = new Set(cloudChords.map(x => x.id));
    const songIds = new Set(cloudSongs.map(x => x.id));
    const localChords = state.savedChords.filter(x => !chordIds.has(x.id) && isUserChord(x));
    const localSongs = state.savedSongs.filter(x => !songIds.has(x.id));

    if (localChords.length) {
      const { error } = await cloud.client.from('chords')
        .upsert(localChords.map(chordRow), { onConflict: 'user_id,id' });
      if (error) throw error;
    }
    if (localSongs.length) {
      const { error } = await cloud.client.from('songs')
        .upsert(localSongs.map(songRow), { onConflict: 'user_id,id' });
      if (error) throw error;
    }

    const chords = [...localChords, ...cloudChords];
    state.savedChords = [...chords, ...DEFAULT_CHORDS.filter(d => !chords.some(x => x.id === d.id))];
    state.savedSongs = [...localSongs, ...cloudSongs];

    persistAll();
    renderQuickChordsBar();
    renderChordsModalGrid();
    renderSongsModalList();
    const subidos = localChords.length + localSongs.length;
    showToast(subidos ? `Cuenta sincronizada (${subidos} elementos subidos)` : 'Cuenta sincronizada');
  } catch (error) {
    cloud.pulledFor = null;
    cloudError(error);
  }
}

/* ---------- Escrituras (las llama app.js al guardar o borrar) ---------- */
async function cloudSaveChord(ch) {
  if (!cloud.user || !validChord(ch)) return;
  const { error } = await cloud.client.from('chords').upsert(chordRow(ch), { onConflict: 'user_id,id' });
  if (error) cloudError(error);
}
async function cloudDeleteChord(id) {
  if (!cloud.user) return;
  const { error } = await cloud.client.from('chords').delete().eq('user_id', cloud.user.id).eq('id', id);
  if (error) cloudError(error);
}
async function cloudSaveSong(song) {
  if (!cloud.user || !validSong(song)) return;
  const { error } = await cloud.client.from('songs').upsert(songRow(song), { onConflict: 'user_id,id' });
  if (error) cloudError(error);
}
async function cloudDeleteSong(id) {
  if (!cloud.user) return;
  const { error } = await cloud.client.from('songs').delete().eq('user_id', cloud.user.id).eq('id', id);
  if (error) cloudError(error);
}
async function cloudSyncAll() {
  if (!cloud.user) return;
  const chords = state.savedChords.filter(c => validChord(c) && isUserChord(c));
  const songs = state.savedSongs.filter(validSong);
  if (chords.length) {
    const { error } = await cloud.client.from('chords').upsert(chords.map(chordRow), { onConflict: 'user_id,id' });
    if (error) return cloudError(error);
  }
  if (songs.length) {
    const { error } = await cloud.client.from('songs').upsert(songs.map(songRow), { onConflict: 'user_id,id' });
    if (error) return cloudError(error);
  }
}

/* ---------- Interfaz de cuenta ---------- */
function renderAuthUI() {
  const label = document.getElementById('authBtnText');
  if (label) label.textContent = cloud.user ? cloud.user.email.split('@')[0] : 'Iniciar sesión';
  document.getElementById('authLoggedOut')?.classList.toggle('hidden', !!cloud.user);
  document.getElementById('authLoggedIn')?.classList.toggle('hidden', !cloud.user);
  const email = document.getElementById('authEmail');
  if (email) email.textContent = cloud.user ? cloud.user.email : '';
}

function openAuthModal() {
  setAuthMessage('', false);
  document.getElementById('authModal').classList.remove('hidden');
}
function closeAuthModal() {
  document.getElementById('authModal').classList.add('hidden');
}

function setAuthMode(mode) {
  cloud.mode = mode;
  const signup = mode === 'signup';
  document.getElementById('authSubmitText').textContent = signup ? 'Crear cuenta' : 'Entrar';
  document.getElementById('authPassword').autocomplete = signup ? 'new-password' : 'current-password';
  ['login', 'signup'].forEach(m => {
    const tab = document.getElementById('authTab-' + m);
    const active = m === mode;
    tab.classList.toggle('bg-yellow-400', active);
    tab.classList.toggle('text-black', active);
    tab.classList.toggle('text-zinc-400', !active);
  });
  setAuthMessage('', false);
}

function setAuthMessage(text, isError) {
  const el = document.getElementById('authMsg');
  el.textContent = text;
  el.className = 'text-xs min-h-[1rem] ' + (isError ? 'text-red-400' : 'text-emerald-400');
}

function translateAuthError(err) {
  const m = String(err?.message || '');
  if (/invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos';
  if (/email not confirmed/i.test(m)) return 'Confirma tu correo antes de iniciar sesión';
  if (/at least \d+ characters/i.test(m)) return 'La contraseña debe tener al menos 6 caracteres';
  if (/rate limit|too many/i.test(m)) return 'Demasiados intentos. Espera un momento e inténtalo de nuevo';
  if (/already registered/i.test(m)) return 'Ese correo ya tiene una cuenta';
  return m || 'No se pudo completar la acción';
}

async function submitAuth(event) {
  event.preventDefault();
  if (!cloud.enabled) return;
  const email = document.getElementById('authEmailInput').value.trim();
  const password = document.getElementById('authPassword').value;
  const btn = document.getElementById('authSubmit');
  btn.disabled = true;
  setAuthMessage('Procesando…', false);
  try {
    if (cloud.mode === 'signup') {
      const { data, error } = await cloud.client.auth.signUp({
        email, password,
        options: { emailRedirectTo: window.location.origin + window.location.pathname }
      });
      if (error) throw error;
      if (!data.session) {
        setAuthMessage('Te enviamos un correo para confirmar tu cuenta. Después inicia sesión.', false);
        return;
      }
    } else {
      const { error } = await cloud.client.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
    document.getElementById('authForm').reset();
    closeAuthModal();
  } catch (err) {
    setAuthMessage(translateAuthError(err), true);
  } finally {
    btn.disabled = false;
  }
}

async function cloudSignOut() {
  if (!cloud.enabled) return;
  await cloud.client.auth.signOut();
  // Se limpia el caché local para que otra persona que use este navegador no vea
  // (ni suba a su propia cuenta) los datos de esta sesión.
  Object.values(STORAGE_KEYS).forEach(k => localStorage.removeItem(k));
  window.location.reload();
}

window.addEventListener('DOMContentLoaded', cloudInit);
