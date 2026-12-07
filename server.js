
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';

import {
  getAllScholarships,
  getFeaturedScholarships,
  findScholarshipById,
  getApplicationState,
  toCatalogSummary,
} from './data/scholarships.js';

import { enrichScholarshipRecord } from './data/scholarshipCatalog.js';

import {
  syncBeasiswaToAppState,
  getSyncState,
} from './services/beasiswaApiService.js';

import {
  authenticateUser,
  registerUser,
} from './services/authService.js';

import { supabase } from './services/supabase.js';

// Pengaturan dasar server
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const sessionCookieName = 'caribeasiswa_session';

// Pengaturan EJS
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Middleware utama
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Mengamankan token sesi dengan SHA-256
function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

// Membuat cookie login
function setSessionCookie(res, token) {
  const secure =
    process.env.NODE_ENV === 'production' ? '; Secure' : '';

  res.setHeader(
    'Set-Cookie',
    `${sessionCookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secure}`
  );
}

// Menghapus cookie login
function expireSessionCookie(res) {
  const secure =
    process.env.NODE_ENV === 'production' ? '; Secure' : '';

  res.setHeader(
    'Set-Cookie',
    `${sessionCookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`
  );
}

// Membuat sesi login di Supabase
async function createSession(user, res) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(
    Date.now() + sessionLifetimeMs
  ).toISOString();

  const { error } = await supabase
    .from('sessions')
    .insert({
      token_hash: tokenHash,
      user_id: user.id,
      expires_at: expiresAt,
    });

  if (error) throw error;

  setSessionCookie(res, token);
}

// Menghapus sesi login dari Supabase
async function clearSession(req, res) {
  if (req.authSessionToken) {
    const tokenHash = hashSessionToken(req.authSessionToken);

    const { error } = await supabase
      .from('sessions')
      .delete()
      .eq('token_hash', tokenHash);

    if (error) throw error;
  }

  expireSessionCookie(res);
}

// Middleware untuk membaca sesi pengguna
// Harus berada sebelum semua route halaman
app.use(async (req, res, next) => {
  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) =>
      part.startsWith(`${sessionCookieName}=`)
    );

  const token = cookie
    ? cookie.slice(sessionCookieName.length + 1)
    : '';

  res.locals.currentUser = null;

  if (!token) return next();

  try {
    const tokenHash = hashSessionToken(token);

    const { data: session, error: sessionError } =
      await supabase
        .from('sessions')
        .select('user_id, expires_at')
        .eq('token_hash', tokenHash)
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

    if (sessionError) throw sessionError;

    if (!session) {
      expireSessionCookie(res);
      return next();
    }

    const { data: user, error: userError } =
      await supabase
        .from('users')
        .select('id, username')
        .eq('id', session.user_id)
        .maybeSingle();

    if (userError) throw userError;

    if (user) {
      req.authSessionToken = token;

      res.locals.currentUser = {
        id: user.id,
        name: user.username,
        username: user.username,
      };
    } else {
      expireSessionCookie(res);
    }

    return next();
  } catch (error) {
    console.error('Gagal memeriksa sesi:', error);

    return res.status(503).send(
      'Layanan akun sedang mengalami kendala. Silakan coba lagi.'
    );
  }
});

// Fungsi untuk menampilkan kesalahan login/register
function renderAuthError(
  res,
  mode,
  error,
  values = {},
  status = 400
) {
  return res.status(status).render('auth', {
    mode,
    error,
    ...values,
  });
}

// HALAMAN UTAMA
app.get('/', (req, res) => {
  const all = getAllScholarships();
  const featuredScholarships = getFeaturedScholarships(6);

  res.render('welcome', {
    featuredScholarships,
    beasiswasCount: all.length,
  });
});

// LOGIN
app.get('/login', (req, res) => {
  res.render('auth', {
    mode: 'login',
    error: null,
    username: '',
  });
});

app.post('/login', async (req, res) => {
  try {
    const user = await authenticateUser(req.body);

    if (!user) {
      return renderAuthError(
        res,
        'login',
        'Username atau kata sandi tidak sesuai.',
        {
          username: String(req.body.username || ''),
        }
      );
    }

    await createSession(user, res);

    return res.redirect('/');
  } catch (error) {
    console.error('Gagal memproses login:', error);

    return renderAuthError(
      res,
      'login',
      'Terjadi kendala saat masuk. Silakan coba lagi.',
      {
        username: String(req.body.username || ''),
      },
      500
    );
  }
});

// REGISTER
app.get('/register', (req, res) => {
  res.render('auth', {
    mode: 'register',
    error: null,
    username: '',
  });
});

app.post('/register', async (req, res) => {
  try {
    const user = await registerUser({
      username: req.body.username,
      password: req.body.password,
    });

    await createSession(user, res);

    return res.redirect('/');
  } catch (error) {
    if (
      error.code === 'USERNAME_EXISTS' ||
      error.code === 'VALIDATION'
    ) {
      return renderAuthError(
        res,
        'register',
        error.message,
        {
          username: String(req.body.username || ''),
        }
      );
    }

    console.error('Gagal memproses pendaftaran:', error);

    return renderAuthError(
      res,
      'register',
      'Terjadi kendala saat mendaftar. Silakan coba lagi.',
      {
        username: String(req.body.username || ''),
      },
      500
    );
  }
});

// LOGOUT
app.post('/logout', async (req, res) => {
  try {
    await clearSession(req, res);
    return res.redirect('/');
  } catch (error) {
    console.error('Gagal logout:', error);

    return res.status(503).send(
      'Gagal keluar. Silakan coba lagi.'
    );
  }
});

// PENCARIAN & KATALOG BEASISWA
app.get('/cari-beasiswa', (req, res) => {
  const campusScholarships =
    getAllScholarships().map(toCatalogSummary);

  res.render('cari-beasiswa', {
    campusScholarships,
  });
});

// DETAIL BEASISWA
app.get('/scholarship/:id', (req, res) => {
  const found = findScholarshipById(req.params.id);

  if (found) {
    return res.render('detail', {
      scholarship: found,
    });
  }

  if (req.query.title) {
    const rawUrl = req.query.url
      ? String(req.query.url)
      : null;

    let safeUrl = null;

    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);

        if (
          parsed.protocol === 'http:' ||
          parsed.protocol === 'https:'
        ) {
          safeUrl = parsed.toString();
        }
      } catch {
        safeUrl = null;
      }
    }

    const scholarship = enrichScholarshipRecord({
      id: req.params.id,
      title: String(req.query.title),
      provider: req.query.provider
        ? String(req.query.provider)
        : null,
      institution: req.query.provider
        ? String(req.query.provider)
        : null,
      level: req.query.level
        ? String(req.query.level)
        : null,
      education_level: req.query.level
        ? String(req.query.level)
        : null,
      funding: req.query.funding
        ? String(req.query.funding)
        : null,
      funding_type: req.query.funding
        ? String(req.query.funding)
        : null,
      location: req.query.location
        ? String(req.query.location)
        : null,
      deadline: req.query.deadline
        ? String(req.query.deadline)
        : null,
      status: req.query.status
        ? String(req.query.status)
        : 'active',
      url: safeUrl,
      source_url: safeUrl,
      program_type: req.query.category
        ? String(req.query.category)
        : 'Beasiswa',
      category: req.query.category
        ? String(req.query.category)
        : 'Beasiswa',
      description: req.query.description
        ? String(req.query.description)
        : null,
    });

    return res.render('detail', {
      scholarship,
    });
  }

  return res.status(404).send(
    'Beasiswa tidak ditemukan.'
  );
});

// HALAMAN BOOKMARK
app.get('/bookmark', (req, res) => {
  res.render('bookmark');
});

// HALAMAN TIPS & PANDUAN
app.get('/tips-panduan', (req, res) => {
  res.render('tips-panduan');
});

// HALAMAN KONTAK
app.get('/kontak', (req, res) => {
  res.render('kontak');
});

// API DAFTAR BEASISWA
app.get('/api/scholarships', (req, res) => {
  const state = getApplicationState();
  let list = state.scholarships;

  const q =
    typeof req.query.q === 'string'
      ? req.query.q.trim().toLowerCase()
      : '';

  const category =
    typeof req.query.category === 'string'
      ? req.query.category.trim().toLowerCase()
      : '';

  const level =
    typeof req.query.level === 'string'
      ? req.query.level.trim().toLowerCase()
      : '';

  const status =
    typeof req.query.status === 'string'
      ? req.query.status.trim().toLowerCase()
      : '';

  if (q) {
    list = list.filter((item) =>
      [
        item.title,
        item.institution,
        item.category,
        item.education_level,
        item.location,
        item.description,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }

  if (category) {
    list = list.filter((item) =>
      String(item.category || '')
        .toLowerCase()
        .includes(category)
    );
  }

  if (level) {
    list = list.filter((item) =>
      String(
        item.education_level || item.level || ''
      )
        .toLowerCase()
        .includes(level)
    );
  }

  if (status) {
    list = list.filter(
      (item) =>
        String(item.status || '').toLowerCase() === status
    );
  }

  const page = Math.max(
    Number(req.query.page) || 1,
    1
  );

  const hasLimit = req.query.limit !== undefined;

  const limit = hasLimit
    ? Math.min(
        Math.max(Number(req.query.limit) || 20, 1),
        500
      )
    : list.length;

  const offset = hasLimit
    ? (page - 1) * limit
    : 0;

  const paginated = hasLimit
    ? list.slice(offset, offset + limit)
    : list;

  return res.json({
    data: paginated,
    meta: {
      total: state.total,
      filtered: list.length,
      page: hasLimit ? page : 1,
      limit,
      totalPages: hasLimit
        ? Math.max(Math.ceil(list.length / limit), 1)
        : 1,
      sync: getSyncState(),
    },
  });
});

// API DETAIL BEASISWA
app.get('/api/scholarships/:id', (req, res) => {
  const found = findScholarshipById(req.params.id);

  if (!found) {
    return res.status(404).json({
      error: 'Beasiswa tidak ditemukan',
    });
  }

  return res.json({
    data: found,
  });
});

// API SINKRONISASI BEASISWA
app.post('/api/scholarships/sync', async (req, res) => {
  try {
    const result = await syncBeasiswaToAppState();
    const state = getApplicationState();

    const statusCode = result.ok ? 200 : 502;

    return res.status(statusCode).json({
      ok: result.ok,
      syncedCount: result.syncedCount,
      fetchedCount: result.fetchedCount || 0,
      totalCount: state.total,
      sync: state.sync,
      error: result.error || null,
    });
  } catch (error) {
    console.error('Gagal sinkronisasi beasiswa:', error);

    return res.status(500).json({
      ok: false,
      error: 'Gagal melakukan sinkronisasi beasiswa.',
    });
  }
});

// STUB ROUTE LAMA
const stubbedExactPaths = new Set([
  '/dashboard',
  '/profile',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/confirm-password',
  '/password',
  '/admin',
]);

app.use((req, res, next) => {
  if (
    stubbedExactPaths.has(req.path) ||
    req.path.startsWith('/reset-password/') ||
    req.path.startsWith('/verify-email/') ||
    req.path.startsWith('/admin/')
  ) {
    return res.status(501).json({
      error: 'Not yet migrated',
    });
  }

  return next();
});

// HALAMAN TIDAK DITEMUKAN
app.use((req, res) => {
  return res.status(404).send(
    'Halaman tidak ditemukan.'
  );
});

// MENJALANKAN SERVER
app.listen(PORT, '0.0.0.0', () => {
  console.log(
    `CariBeasiswa ID server listening on http://localhost:${PORT}`
  );

  if (process.env.BEASISWA_API_BASE_URL) {
    syncBeasiswaToAppState().catch((error) => {
      console.error('Sinkronisasi awal gagal:', error);
    });
  }
});
