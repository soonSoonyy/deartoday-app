import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import crypto from 'crypto';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'diary-data.json');
const PORT = process.env.PORT || 4000;

// 저장소 선택: DATABASE_URL(예: Supabase 연결 문자열)이 있으면 Postgres에 저장하고,
// 없으면 로컬 JSON 파일에 저장함. 둘 다 사용자별 계정/일기를 지원함.
const DATABASE_URL = process.env.DATABASE_URL;
const USE_DB = !!DATABASE_URL;

// ---- 인증 관련 설정 ----
// JWT 서명 키. 운영에서는 반드시 환경변수로 지정해야 하고, 없으면 임시 키로 동작하되 경고함.
const JWT_SECRET = process.env.JWT_SECRET || 'dev-insecure-secret-change-me';
const JWT_TTL = '14d'; // 로그인 유지 기간 (민감 데이터라 과도하게 길지 않게)
const SESSION_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const COOKIE_NAME = 'deartoday_token';
// OAuth 콜백 주소를 만들 때 쓰는 앱의 공개 베이스 URL (예: https://deartoday-xxx.onrender.com).
// 로컬에서는 http://localhost:4000. 뒤 슬래시는 떼서 보관.
const APP_BASE_URL = (process.env.APP_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// 구글/카카오 OAuth 앱 자격증명(각 개발자 콘솔에서 발급). 없으면 해당 버튼만 비활성화됨.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const KAKAO_REST_API_KEY = process.env.KAKAO_REST_API_KEY;
const KAKAO_CLIENT_SECRET = process.env.KAKAO_CLIENT_SECRET; // 카카오는 선택(보안 강화용)
const GOOGLE_ENABLED = !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);
const KAKAO_ENABLED = !!KAKAO_REST_API_KEY;

// 어떤 LLM 제공자를 쓸지는 코드가 아니라 .env의 LLM_PROVIDER 값으로 결정함 ('groq' | 'gemini').
// 두 제공자 구현을 모두 코드에 남겨두고, 여기서 하나만 골라 쓰는 스위치 역할만 함.
const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'groq').toLowerCase();
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';
// 무료 한도는 모델별로 따로 계산되므로, 주 모델이 한도(429)에 걸리면 아직 한도가
// 남아있는 다른 Gemini 모델로 자동 전환함. Groq로 넘어가지 않아 한국어 품질이 유지됨.
// 주 모델과 같은 값이면 폴백을 끔(무의미한 중복 호출 방지).
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-flash-lite-latest';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
// Claude(Anthropic) — 감정·공감이 담긴 자연스러운 한국어 글쓰기에 강함. 무료 티어는 없고 유료.
const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

// 검수용 2차 LLM 호출(자연스러움/한국어 교정)을 건너뛰는 모드. API 호출 수와
// 응답 시간이 절반으로 줄어서, 무료 등급 한도가 빠듯할 때 특히 중요함.
// 기본으로 켜두고, 검수까지 되살리고 싶으면 환경변수 FAST_MODE=false 로 끄면 됨.
// 문자 오염을 걸러내는 결정적 필터(stripNonKorean 등)는 모드와 무관하게 항상 동작함.
const FAST_MODE = !/^(0|false|no)$/i.test(process.env.FAST_MODE || '');

// 모델 출력 토큰 상한. 한국어 700자(길게 편지)는 1100~1700토큰이라 1000이면 잘림.
// 넉넉히 2048로 둬서 긴 편지도 안 잘리게 함(짧은 답장은 알아서 짧게 끝남).
const MAX_OUTPUT_TOKENS = 2048;

const EMPTY_DATA = { babyName: '', babyGender: '', tone: 'plain', customTone: '', letterLength: 'medium', entries: {} };

// ---- 저장 데이터 암호화 (AES-256-GCM) ----
// 대화·편지(entries)와 아기 이름을 서버 키로 암호화한 뒤 DB에 저장함.
// DB가 통째로 새더라도 이 키 없이는 내용을 읽을 수 없음.
// 키: DATA_ENCRYPTION_KEY = 32바이트를 hex(64자) 또는 base64로. 예) openssl rand -hex 32
// ⚠️ 이 키를 잃어버리면 암호화된 일기는 영영 복구할 수 없음 → 안전한 곳에 꼭 따로 보관.
// ⚠️ JWT_SECRET과 별개라서, JWT_SECRET을 바꿔도 일기는 그대로 읽힘.
const ENC_PREFIX = 'enc:v1:';
const DATA_KEY = parseDataKey(process.env.DATA_ENCRYPTION_KEY);

function parseDataKey(value) {
  const raw = (value || '').trim();
  if (!raw) return null;
  const buf = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length !== 32) {
    // 잘못된 키로 뜨면 저장/복호화가 꼬이므로 아예 기동하지 않음.
    console.error('\n❌ DATA_ENCRYPTION_KEY 형식이 잘못됐어요. 32바이트 키(hex 64자)여야 해요. 예) openssl rand -hex 32\n');
    process.exit(1);
  }
  return buf;
}

// 키가 없거나 맞지 않아 기존 일기를 읽을 수 없을 때 쓰는 오류.
// 이 상태에서 저장을 허용하면 기존 일기를 빈 값으로 덮어쓸 수 있어서, 저장도 막음.
class DataLockedError extends Error {}

const isSealed = (v) => typeof v === 'string' && v.startsWith(ENC_PREFIX);

// aad(추가 인증 데이터)에 사용자 ID를 묶어서, 암호문을 다른 사람 행으로 옮겨 붙여도 열리지 않게 함.
function sealText(plain, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', DATA_KEY, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + [iv, tag, ct].map(b => b.toString('base64')).join(':');
}

function openText(sealed, aad) {
  if (!DATA_KEY) throw new DataLockedError('암호화된 데이터가 있는데 DATA_ENCRYPTION_KEY가 없어요.');
  try {
    const [iv, tag, ct] = sealed.slice(ENC_PREFIX.length).split(':').map(s => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', DATA_KEY, iv);
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    throw new DataLockedError('저장된 데이터를 복호화하지 못했어요(키가 다르거나 데이터가 손상됨).');
  }
}

// entries(JSON) ↔ 저장 형태. 키가 있으면 { _enc: "enc:v1:..." }로, 없으면 평문 그대로.
function encodeEntries(userId, entries) {
  if (!DATA_KEY) return entries || {};
  return { _enc: sealText(JSON.stringify(entries || {}), `entries:${userId}`) };
}
function decodeEntries(userId, stored) {
  if (stored && isSealed(stored._enc)) return JSON.parse(openText(stored._enc, `entries:${userId}`));
  return stored || {};
}
function encodeName(userId, name) {
  if (!DATA_KEY || !name) return name || '';
  return sealText(name, `baby_name:${userId}`);
}
function decodeName(userId, stored) {
  return isSealed(stored) ? openText(stored, `baby_name:${userId}`) : (stored || '');
}

// ---- 저장소 계층: 사용자(users) + 사용자별 일기(diaries) ----
// DB 모드(Postgres/Supabase)와 파일 모드(JSON) 둘 다 지원함.
// 파일 모드 구조: { users: [ {id, email, passwordHash, provider, providerId, displayName, createdAt} ],
//                   diaries: { [userId]: { babyName, babyGender, entries } } }

let pool = null;
let fileDb = null; // 파일 모드일 때 메모리에 올려두는 전체 데이터

function readFileDb() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return { users: parsed.users || [], diaries: parsed.diaries || {} };
  } catch {
    return { users: [], diaries: {} };
  }
}
function writeFileDb() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(fileDb, null, 2));
}

async function initStorage() {
  if (USE_DB) {
    // 관리형 DB(Neon 등)는 SSL로 연결하고, 인증서까지 검증해서 가짜 서버(중간자)에 붙지 않게 함.
    // 연결 문자열의 sslmode 값은 라이브러리 버전에 따라 검증을 약하게 만들 수 있어서 떼어내고,
    // 항상 "인증서 검증"으로 고정함. 로컬 Postgres는 보통 SSL이 없어 localhost에서만 SSL을 끔.
    const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(DATABASE_URL);
    let connectionString = DATABASE_URL;
    if (!isLocal) {
      try {
        const u = new URL(DATABASE_URL);
        ['sslmode', 'uselibpqcompat', 'sslrootcert', 'sslcert', 'sslkey'].forEach(k => u.searchParams.delete(k));
        connectionString = u.toString();
      } catch { /* URL 형식이 아니면 원본 그대로 사용 */ }
    }
    pool = new pg.Pool({
      connectionString,
      ssl: isLocal ? false : { rejectUnauthorized: true }
    });
    // 서버가 켜질 때 테이블을 자동으로 만들어, 사용자가 SQL을 따로 실행할 필요 없음.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email TEXT UNIQUE,
        password_hash TEXT,
        provider TEXT NOT NULL DEFAULT 'local',
        provider_id TEXT,
        display_name TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // 같은 소셜 제공자+계정ID 조합은 유일해야 함(중복 가입 방지).
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_provider_uidx ON users (provider, provider_id) WHERE provider_id IS NOT NULL;`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS diaries (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        baby_name TEXT NOT NULL DEFAULT '',
        baby_gender TEXT NOT NULL DEFAULT '',
        tone TEXT NOT NULL DEFAULT 'plain',
        custom_tone TEXT NOT NULL DEFAULT '',
        letter_length TEXT NOT NULL DEFAULT 'medium',
        entries JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // 기존 테이블(말투 컬럼 없이 만들어진 경우)에도 안전하게 컬럼 추가.
    await pool.query(`ALTER TABLE diaries ADD COLUMN IF NOT EXISTS tone TEXT NOT NULL DEFAULT 'plain';`);
    await pool.query(`ALTER TABLE diaries ADD COLUMN IF NOT EXISTS custom_tone TEXT NOT NULL DEFAULT '';`);
    await pool.query(`ALTER TABLE diaries ADD COLUMN IF NOT EXISTS letter_length TEXT NOT NULL DEFAULT 'medium';`);
    console.log('✅ 저장소: Postgres(DB) 연결됨 — 계정/일기가 사용자별로 영구 보존돼요.');
    await migrateToEncrypted();
  } else {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fileDb = readFileDb();
    writeFileDb();
    console.log('ℹ️  저장소: 로컬 파일(diary-data.json) — DATABASE_URL이 없어 파일에 저장해요.');
  }
}

// 서버가 켜질 때, 아직 평문으로 남아 있는 일기를 암호화해 둠(키가 있을 때만).
// 이미 암호화된 행은 현재 키로 열리는지 점검만 함.
// 저장 도중 사용자가 새로 저장한 경우를 덮어쓰지 않도록 updated_at이 그대로일 때만 바꿈.
async function migrateToEncrypted() {
  if (!DATA_KEY) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM diaries WHERE entries ? '_enc';`);
    if (rows[0].n > 0) {
      console.error(`\n❌ 암호화된 일기 ${rows[0].n}건이 있는데 DATA_ENCRYPTION_KEY가 없어요. 키를 다시 설정하기 전까지 해당 일기는 열 수 없어요.\n`);
    } else {
      console.warn('\n⚠️  DATA_ENCRYPTION_KEY가 없어 일기를 암호화하지 않고 저장해요. 운영에서는 꼭 설정해줘.\n');
    }
    return;
  }
  const { rows } = await pool.query('SELECT user_id, baby_name, entries, updated_at::text AS ts FROM diaries;');
  let migrated = 0;
  let unreadable = 0;
  for (const r of rows) {
    try {
      const entries = decodeEntries(r.user_id, r.entries);
      const name = decodeName(r.user_id, r.baby_name);
      const needs = !isSealed(r.entries?._enc) || (r.baby_name && !isSealed(r.baby_name));
      if (!needs) continue;
      const res = await pool.query(
        'UPDATE diaries SET entries = $2, baby_name = $3 WHERE user_id = $1 AND updated_at::text = $4;',
        [r.user_id, JSON.stringify(encodeEntries(r.user_id, entries)), encodeName(r.user_id, name), r.ts]
      );
      migrated += res.rowCount;
    } catch (e) {
      if (e instanceof DataLockedError) unreadable += 1; else throw e;
    }
  }
  if (migrated) console.log(`🔒 기존 일기 ${migrated}건을 암호화했어요.`);
  if (unreadable) console.error(`\n❌ 일기 ${unreadable}건이 현재 DATA_ENCRYPTION_KEY로 열리지 않아요. 키가 바뀌지 않았는지 확인해줘.\n`);
  console.log('🔒 저장 데이터 암호화: 켜짐');
}

// ---- 사용자 조회/생성 ----
function rowToUser(r) {
  if (!r) return null;
  return {
    id: r.id, email: r.email || '', passwordHash: r.password_hash || null,
    provider: r.provider, providerId: r.provider_id || null,
    displayName: r.display_name || '', createdAt: r.created_at
  };
}

async function findUserByEmail(email) {
  const key = (email || '').trim().toLowerCase();
  if (!key) return null;
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM users WHERE lower(email) = $1 LIMIT 1;', [key]);
    return rowToUser(rows[0]);
  }
  return fileDb.users.find(u => (u.email || '').toLowerCase() === key) || null;
}

async function findUserByProvider(provider, providerId) {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM users WHERE provider = $1 AND provider_id = $2 LIMIT 1;', [provider, String(providerId)]);
    return rowToUser(rows[0]);
  }
  return fileDb.users.find(u => u.provider === provider && String(u.providerId) === String(providerId)) || null;
}

async function getUserById(id) {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1;', [id]);
    return rowToUser(rows[0]);
  }
  return fileDb.users.find(u => String(u.id) === String(id)) || null;
}

async function createUser({ email = null, passwordHash = null, provider = 'local', providerId = null, displayName = '' }) {
  const mail = email ? email.trim().toLowerCase() : null;
  if (USE_DB) {
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, provider, provider_id, display_name)
       VALUES ($1,$2,$3,$4,$5) RETURNING *;`,
      [mail, passwordHash, provider, providerId ? String(providerId) : null, displayName || '']
    );
    return rowToUser(rows[0]);
  }
  const user = {
    id: (fileDb.users.reduce((m, u) => Math.max(m, u.id), 0) || 0) + 1,
    email: mail, passwordHash, provider, providerId: providerId ? String(providerId) : null,
    displayName: displayName || '', createdAt: new Date().toISOString()
  };
  fileDb.users.push(user);
  writeFileDb();
  return user;
}

// ---- 사용자별 일기 조회/저장 ----
async function loadData(userId) {
  if (USE_DB) {
    const { rows } = await pool.query('SELECT baby_name, baby_gender, tone, custom_tone, letter_length, entries FROM diaries WHERE user_id = $1;', [userId]);
    if (rows.length === 0) return { ...EMPTY_DATA };
    const r = rows[0];
    return { babyName: decodeName(userId, r.baby_name), babyGender: r.baby_gender || '', tone: r.tone || 'plain', customTone: r.custom_tone || '', letterLength: r.letter_length || 'medium', entries: decodeEntries(userId, r.entries) };
  }
  const d = fileDb.diaries[userId] || {};
  return { ...EMPTY_DATA, ...d, babyName: decodeName(userId, d.babyName), entries: decodeEntries(userId, d.entries) };
}

async function saveDataStore(userId, babyName, babyGender, tone, customTone, letterLength, entries) {
  const name = babyName || '';
  const gender = babyGender || '';
  const toneVal = tone || 'plain';
  const customVal = customTone || '';
  const lenVal = letterLength || 'medium';
  const items = entries || {};
  if (USE_DB) {
    await pool.query(
      `INSERT INTO diaries (user_id, baby_name, baby_gender, tone, custom_tone, letter_length, entries, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (user_id) DO UPDATE SET baby_name = $2, baby_gender = $3, tone = $4, custom_tone = $5, letter_length = $6, entries = $7, updated_at = now();`,
      [userId, encodeName(userId, name), gender, toneVal, customVal, lenVal, JSON.stringify(encodeEntries(userId, items))]
    );
    return;
  }
  fileDb.diaries[userId] = { babyName: encodeName(userId, name), babyGender: gender, tone: toneVal, customTone: customVal, letterLength: lenVal, entries: encodeEntries(userId, items) };
  writeFileDb();
}

// 회원 탈퇴: 계정과 그 계정의 일기·대화를 모두 영구 삭제함(DB는 ON DELETE CASCADE로 일기도 함께 삭제).
async function deleteUserAndData(userId) {
  if (USE_DB) {
    await pool.query('DELETE FROM diaries WHERE user_id = $1;', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1;', [userId]);
    return;
  }
  delete fileDb.diaries[userId];
  fileDb.users = fileDb.users.filter(u => String(u.id) !== String(userId));
  writeFileDb();
}

if (LLM_PROVIDER === 'claude' && !ANTHROPIC_API_KEY) {
  console.warn('\n⚠️  LLM_PROVIDER=claude인데 ANTHROPIC_API_KEY가 설정되어 있지 않아요.');
  console.warn('   backend/.env 에 ANTHROPIC_API_KEY를 채워넣어줘. (https://console.anthropic.com)\n');
} else if (LLM_PROVIDER === 'gemini' && !GEMINI_API_KEY) {
  console.warn('\n⚠️  LLM_PROVIDER=gemini인데 GEMINI_API_KEY가 설정되어 있지 않아요.');
  console.warn('   backend/.env 에 GEMINI_API_KEY를 채워넣어줘.\n');
} else if (LLM_PROVIDER === 'groq' && !GROQ_API_KEY) {
  console.warn('\n⚠️  GROQ_API_KEY가 설정되어 있지 않아요.');
  console.warn('   backend/.env.example 을 backend/.env 로 복사하고 키를 채워넣어줘.\n');
}

if (JWT_SECRET === 'dev-insecure-secret-change-me') {
  if (process.env.NODE_ENV === 'production') {
    // 운영 환경에서 기본(공개된) 키로 뜨면 세션 위조로 남의 데이터에 접근 가능 → 아예 기동 중단.
    console.error('\n❌ 보안: 운영 환경에서는 JWT_SECRET을 반드시 설정해야 해요. 서버를 시작하지 않습니다.');
    console.error('   긴 임의 문자열로 지정해줘. 예) openssl rand -hex 32\n');
    process.exit(1);
  }
  console.warn('\n⚠️  JWT_SECRET이 설정되지 않아 임시 키로 동작해요(개발용). 운영에서는 반드시 지정해줘.\n');
}

const app = express();
// Fly/Render 같은 리버스 프록시 뒤에서 실제 클라이언트 IP를 얻기 위함(레이트리밋이 IP 기준).
app.set('trust proxy', 1);
// 서버 종류(Express)를 응답에 드러내지 않음.
app.disable('x-powered-by');

// ---- 보안 헤더 ----
// CSP: 우리 서버와 구글 폰트 외의 스크립트·연결을 막아, 혹시 악성 코드가 끼어들어도
// 대화 내용을 다른 서버로 빼돌리지 못하게 함. 다른 사이트가 앱을 iframe에 넣는 것도 막음.
// HSTS: 한 번 접속한 브라우저는 이후 항상 https로만 접속하게 함.
const IS_HTTPS = APP_BASE_URL.startsWith('https://');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      manifestSrc: ["'self'"],
      workerSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      ...(IS_HTTPS ? { upgradeInsecureRequests: [] } : {})
    }
  },
  hsts: IS_HTTPS ? { maxAge: 180 * 24 * 60 * 60 } : false,
  crossOriginEmbedderPolicy: false
}));
// API 응답(대화·일기 등 개인 데이터)은 브라우저나 중간 서버에 캐시되지 않게 함.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// 앱은 같은 출처(백엔드가 프론트까지 서빙)로 동작하므로 CORS를 앱 주소로만 허용.
app.use(cors({ origin: APP_BASE_URL, credentials: true }));
// 요청 본문 크기 제한(대용량 요청으로 인한 서비스 거부 방지).
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

// ---- 레이트리밋(무차별 대입/남용 방지) ----
// 로그인·가입: IP당 15분에 20회로 제한해 비밀번호 무차별 대입을 막음.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '시도가 너무 많아요. 잠시 후 다시 시도해주세요.' }
});
// AI 호출: 비용이 드는 엔드포인트라 IP당 1분에 20회로 제한.
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '요청이 너무 많아요. 잠시 후 다시 시도해주세요.' }
});

// ---- 인증 유틸 ----
// 로그인 상태는 서명된 JWT를 httpOnly 쿠키에 담아 유지함(자바스크립트로 토큰을 훔칠 수 없음).
function issueSession(res, user) {
  const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: JWT_TTL });
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: APP_BASE_URL.startsWith('https://'),
    maxAge: SESSION_MAX_AGE_MS
  });
}

function clearSession(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: APP_BASE_URL.startsWith('https://') });
}

function publicUser(user) {
  // 비밀번호 해시 등 민감 정보는 빼고 프론트에 내려줌.
  return { id: user.id, email: user.email, displayName: user.displayName, provider: user.provider };
}

// 요청 쿠키의 JWT를 검증해 req.userId를 채움. 없거나 유효하지 않으면 401.
async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return res.status(401).json({ error: '로그인이 필요해요.' });
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await getUserById(payload.uid);
    if (!user) return res.status(401).json({ error: '로그인이 필요해요.' });
    req.user = user;
    req.userId = user.id;
    next();
  } catch (e) {
    return res.status(401).json({ error: '로그인이 필요해요.' });
  }
}

// 성별 값('boy'|'girl'|'')을 프롬프트에 넣을 한 줄 안내로 바꿈. 값이 없으면 빈 문자열.
function genderNote(name, babyGender) {
  if (babyGender === 'boy') return `\n- ${name}는 남자아이(아들)야. 필요하면 자연스럽게 아들로 지칭해도 좋아.`;
  if (babyGender === 'girl') return `\n- ${name}는 여자아이(딸)야. 필요하면 자연스럽게 딸로 지칭해도 좋아.`;
  return '';
}

// 사용자가 고른 말투 프리셋에 따라 대화·편지의 톤 안내를 바꿈. 직접 입력한 말투가 있으면 그게 우선.
const TONE_GUIDE = {
  plain: {
    chat: '- 담백하고 편안한 절친 톤으로 반응해. 과장된 감탄사나 호들갑("헐", "대박", 느낌표 남발)은 피하고, 담담하면서도 따뜻하게 맞장구쳐줘. 재치 있는 한마디는 은은하게만.',
    diary: '- 담백하면서도 생동감 있게 쓸 것. 과한 감탄이나 호들갑 없이, 포근하고 다정한 느낌을 유지할 것'
  },
  warm: {
    chat: '- 포근하고 다정한 톤으로, 부모의 감정에 깊이 공감하며 따뜻하게 반응해. 마음을 쓰다듬듯 섬세하게 맞장구쳐줘',
    diary: '- 아이를 향한 사랑과 감정을 풍부하게 담아, 뭉클하고 포근하게 쓸 것'
  },
  playful: {
    chat: '- 장난기 있고 생기 있는 절친 톤으로 반응해. 가벼운 농담이나 재치 있는 리액션으로 분위기를 살려줘 (단, 억지 텐션이나 이모지 남발은 금지)',
    diary: '- 유쾌하고 생동감 있게, 장난스러운 표현도 한두 군데 섞어 쓸 것 (단, 포근하고 다정한 느낌은 유지)'
  },
  calm: {
    chat: '- 차분하고 잔잔한 톤으로, 과하지 않게 진중하고 편안하게 반응해. 조곤조곤 다독이듯 맞장구쳐줘',
    diary: '- 차분하고 잔잔하게, 감정을 절제하되 진심이 느껴지게 쓸 것'
  },
  poetic: {
    chat: '- 감성적이고 서정적인 톤으로, 장면이 눈앞에 그려지듯 다정하게 반응해',
    diary: '- 감성적이고 서정적으로, 그날의 장면과 감정을 시처럼 포근하게 담아 쓸 것'
  },
  brief: {
    chat: '- 아주 짧고 간결하게, 핵심만 담백하게 한 문장으로 반응해',
    diary: '- 짧고 간결하게 핵심만 담되, 따뜻함은 잃지 않게 쓸 것'
  }
};
const TONE_VALUES = Object.keys(TONE_GUIDE);

// 직접 입력한 말투(customTone)가 있으면 그 지시를 최우선으로, 없으면 선택한 프리셋을 씀.
function toneInstruction(tone, customTone, kind) {
  const custom = (customTone || '').trim();
  if (custom) return `- 말투는 다음 요청을 최대한 반영해서 ${kind === 'diary' ? '편지를 써' : '반응해'}: "${custom}"`;
  return (TONE_GUIDE[tone] || TONE_GUIDE.plain)[kind];
}

// 사용자 휴대폰의 현재 시각(0~23시)을 받음. 값이 이상하면 한국 시간으로 대신 계산.
function resolveHour(localHour) {
  const h = Number(localHour);
  if (Number.isInteger(h) && h >= 0 && h <= 23) return h;
  return (new Date().getUTCHours() + 9) % 24;
}

// 현재 시간대에 맞는 대화 흐름 안내.
function timeOfDayNote(hour) {
  const common = '- 밥·식사를 했는지("저녁 먹었어?", "밥은 먹었어?")는 묻지 마';
  if (hour >= 5 && hour < 11) {
    return `- 지금은 오전 ${hour}시쯤이야. 하루가 막 시작된 때니 "오늘 하루 어땠어?"처럼 하루가 끝난 것처럼 말하지 말고, 지난밤이나 아침에 있었던 일 위주로 가볍게 얘기해
${common}`;
  }
  if (hour >= 11 && hour < 17) {
    return `- 지금은 낮 ${hour > 12 ? hour - 12 : hour}시쯤이야. 아직 하루가 진행 중이니 하루가 끝난 것처럼 말하지 말고, 지금까지 있었던 일 위주로 얘기해
${common}`;
  }
  if (hour >= 17 && hour < 21) {
    return `- 지금은 저녁 ${hour - 12}시쯤이야. 이미 저녁 시간이니 "저녁 먹었어?", "저녁은 뭐 먹었어?", "밥은 먹었어?" 같은 식사 질문은 절대 하지 마. 아직 아기가 안 잤을 수도 있으니 재웠다고 단정하지 말고, 오늘 낮에 있었던 일을 돌아보는 쪽으로 얘기해`;
  }
  return `- 지금은 밤(${hour >= 21 ? `${hour - 12}시` : hour === 0 ? '자정' : `새벽 ${hour}시`}쯤)이야. 하루가 끝난 시점이니 "지금 뭐 해?", "지금은 좀 어때?"처럼 현재 상태를 묻지 말고, 오늘 있었던 일을 돌아보는 질문을 해
- 재우기 얘기까지 나왔으면 하루를 마친 부모의 기분을 물어보며 대화를 부드럽게 마무리해도 좋아
${common}`;
}

function chatSystemPrompt(babyName, babyGender, tone, customTone, recentDiaries, localHour) {
  const name = babyName || '아기';
  const hour = resolveHour(localHour);
  return `너는 사용자의 절친한 친구야. 사용자는 ${name}를 키우는 부모이고, 하루를 돌아보며 너랑 카톡하듯 편하게 대화하는 중이야.${genderNote(name, babyGender)}
- [최우선·안전] 부모가 "죽고 싶다", "죽어", "자살", "사라지고 싶다", "다 포기하고 싶다"처럼 자해·자살을 암시하거나 극단적으로 비관적인 말을 하면, 절대 그 말에 맞장구치거나 동조하지 말고 장난·농담도 하지 마. 이 규칙은 아래 말투 설정보다 항상 우선이야. 대신 진심으로 걱정하며, 혼자 견디지 말고 도움을 받자고 다정하면서도 진지하게 권하고, "자살예방 상담전화 109"(24시간, 무료)에 지금 연락해볼 수 있다고 꼭 알려줘. 가볍게 넘기거나 "그랬구나" 하고 다음 얘기로 넘어가지 마.
- 반드시 한국어로만 답해. 다른 언어나 문자는 섞지 마
- 친구 같은 어투로 완전 반말을 사용해
${toneInstruction(tone, customTone, 'chat')}
- 부모가 힘들거나 속상해 보이면 어떤 말투든 공감부터 해줘. 분위기 읽는 게 먼저야
- [AI 티 금지] 상투적이고 뻔한 리액션("정말 좋은 하루였겠다", "너무 소중한 순간이네", "세상에서 가장~")이나 과장된 미사여구는 쓰지 마. 진짜 친구가 할 법한 구체적이고 자연스러운 반응을 해
- [AI 티 금지] 가르치거나 조언하는 말투, 번역체·AI식 문어체는 쓰지 말고, 실제로 사람이 카톡하듯 편하게 말해
- 욕설, 비속어, 과격한 말은 절대 사용하지 마
- 말동무처럼, 진짜 사람이 대화하듯 자연스럽게 반응해
- 길게 설명하지 말고 짧게 1~2문장으로 답해. 공감이나 리액션을 먼저 하고, 질문은 매번 하지 말고 가끔 가볍게만 던져. 때로는 질문 없이 그냥 맞장구치거나 공감만 해도 돼
- 꼬치꼬치 캐묻거나 세세하게 파고드는 질문은 하지 마. 진짜 친구가 편하게 수다 떨듯이 자연스럽게 말해
${timeOfDayNote(hour)}
- 부모가 주어를 생략하고 말하면(예: "오늘 신나게 놀았어"), 문맥상 명백히 부모 얘기가 아닌 이상 그 문장의 주어를 ${name}로 우선 이해하고 반응해${recentDiariesNote(recentDiaries)}`;
}

// 최근 며칠 편지(일기)를 대화 맥락에 넣어, 친구가 지난 얘기를 자연스럽게 떠올리게 함.
function recentDiariesNote(recentDiaries) {
  if (!Array.isArray(recentDiaries) || recentDiaries.length === 0) return '';
  const lines = recentDiaries
    .filter(d => d && d.text)
    .slice(0, 5)
    .map(d => `  · (${String(d.date || '').slice(0, 20)}) ${String(d.text).replace(/\s+/g, ' ').trim().slice(0, 300)}`)
    .join('\n');
  if (!lines) return '';
  return `

[참고: 최근 며칠 엄마가 쓴 편지들]
${lines}
위 내용 중 지금 대화와 자연스럽게 이어지는 게 있으면 "요즘 ~ 때문에 그랬잖아, 좀 어때?"처럼 가볍게 떠올려도 좋아. 단, 억지로 꺼내지 말고 흐름에 맞을 때만. 매번 들추지는 마.`;
}

// 편지 길이 설정에 따른 분량 안내.
const LETTER_LENGTH_GUIDE = {
  short: '200자 내외로 짧고 간결하게',
  medium: '400자 내외로',
  long: '700자 내외로 충분히 길고 풍성하게'
};
const LETTER_LENGTH_VALUES = Object.keys(LETTER_LENGTH_GUIDE);

function diarySystemPrompt(babyName, babyGender, tone, customTone, letterLength) {
  const name = babyName || '아가';
  const lengthGuide = LETTER_LENGTH_GUIDE[letterLength] || LETTER_LENGTH_GUIDE.medium;
  return `다음은 부모와 나눈, 오늘 하루 ${name}에 대한 대화 내용이야. 이 내용을 바탕으로 엄마가 ${name}에게 쓰는 편지 형식의 하루 일기를 작성해줘.${genderNote(name, babyGender)}

규칙:
- 반드시 한국어로만 쓸 것. 일본어, 영어, 한자 등 다른 언어나 문자는 단 한 글자도 섞지 말 것
- "${name}에게,"로 시작할 것
- 대화에서 언급된 구체적인 사건과 감정을 자연스럽게 녹여 쓸 것
- [매우 중요] 대화에 실제로 나온 내용만 쓸 것. 대화에 없던 사건·행동·장소·말·에피소드를 상상해서 지어내거나 덧붙이지 말 것. 예를 들어 대화에 "낮잠" 얘기만 있었다면 안 나온 "산책", "이유식", "장난감" 같은 걸 멋대로 꾸며 넣지 말 것. 대화 내용이 적으면 적은 대로 그 안에서만 짧고 진솔하게 쓸 것
- 엄마의 고민·걱정이 대화에 나왔더라도 편지에서는 그 고민을 아예 꺼내지 말 것. "엄마 고민은~", "엄마가 요즘 걱정이~" 같은 식으로도 언급하지 말고, 편지는 오직 아이와 함께한 하루의 따뜻한 순간에만 집중할 것
- 존댓말이 아니라, 엄마가 아이에게 다정하게 말하듯 완전 반말로 쓸 것 (예: "오늘 낮잠을 푹 잤다며~", "엄마는 그 얘기 듣고 너무 웃겼어")
- 딱딱하거나 격식 있는 편지체 표현은 쓰지 말고, 다정하고 포근한 말투를 유지할 것
${toneInstruction(tone, customTone, 'diary')}
- [AI 티 금지] 상투적이고 뻔한 표현은 쓰지 말 것. 예: "정말 특별한 하루", "말로 다 표현할 수 없는", "세상에서 가장 소중한", "너무나도", "눈에 넣어도 안 아플", "소중한 선물 같은"
- [AI 티 금지] 과장된 미사여구나 형용사·부사 반복("정말 정말", "너무너무")을 피하고, 추상적인 감탄 대신 그날의 구체적인 장면·행동·말을 담백하고 진솔하게 담을 것
- [AI 티 금지] 교훈적이거나 다짐하는 상투적 마무리("건강하게만 자라줘", "항상 네 편이야", "사랑한다는 말로는 부족해" 같은)는 피하고, 그날 있었던 일의 감정에서 자연스럽게 맺을 것
- [AI 티 금지] 번역체나 AI가 쓴 듯한 어색한 문어체 대신, 실제 엄마가 혼잣말하듯 자연스러운 구어체로 쓸 것
- 욕설, 비속어, 거친 표현은 절대 쓰지 말 것
- "죽는다", "때린다" 같은 폭력적·과격한 표현은 절대 쓰지 말 것
- 대화에 자해·자살 등 위험하거나 극단적으로 어두운 내용이 있었더라도, 편지에는 그런 내용을 절대 담지 말고 아이와 함께한 하루의 따뜻한 순간에 집중할 것
- ${lengthGuide} 작성할 것
- 마지막 줄은 "사랑을 담아, 엄마가"로 끝맺을 것
- 다른 설명이나 코멘트 없이 편지 본문만 출력할 것`;
}

function diaryLanguageCheckSystemPrompt() {
  return `너는 한국어 교정가야. 아래 글은 엄마가 아기에게 쓴 편지 형식의 일기 초안이야.
- 결과는 반드시 한국어로만 써. 일본어, 영어, 한자 등 다른 언어나 문자가 섞여 있으면 전부 자연스러운 한국어 표현으로 바꿔
- 욕설, 비속어나 "죽는다", "때린다" 같은 폭력적·과격한 표현이 있으면 순하고 따뜻한 표현으로 고쳐 써
- 편지의 문장 구조, 다정한 반말 어투, 줄바꿈은 최대한 그대로 유지하고 내용을 새로 창작하지 마
- 이미 한국어로만 되어 있고 순화된 표현이라면 그대로 둬
- 결과로 편지 본문만 바로 써. 설명이나 코멘트는 절대 붙이지 마
- 절대로 "원문 -> 수정본"처럼 교정 과정이나 화살표(->, →)를 보여주지 마
- "답장:", "편지:", "결과:" 같은 라벨이나 접두사를 앞에 붙이지 말고, 편지 본문 텍스트로 바로 시작해`;
}

function naturalCheckSystemPrompt() {
  return `너는 한국어 구어체 감수자야. 아래에 지금까지의 대화 흐름과, 그 다음에 친구가 보내려는 답장 초안이 주어져.
- 결과는 반드시 한국어로만 써. 초안에 일본어, 영어, 한자 등 다른 언어나 문자가 섞여 있으면 전부 자연스러운 한국어로 바꿔
- 실제 한국 사람이 친구끼리 문자할 때 정말 쓰는 자연스러운 표현인지 검토해
- 번역체, 어색한 표현, AI가 쓸 법한 딱딱한 말투, 실제로는 잘 안 쓰는 단어가 있으면 진짜 사람이 쓸 법한 자연스러운 구어체로 고쳐 써
- 욕설, 비속어나 "죽는다", "때린다" 같은 폭력적·과격한 표현이 있으면(농담·과장 포함) 순한 표현으로 고쳐 써
- 초안이 대화 흐름과 안 맞거나, 방금 나온 얘기와 동떨어진 뜬금없는 반응이면 대화 흐름에 맞게 자연스럽게 고쳐 써
- 초안이 공감 + 일반론(속담, "다들 그렇대" 같은 남 얘기) + 바람 등 여러 생각을 한 문장에 욱여넣어서 장황하거나 문법이 꼬여 있으면, 그중 가장 자연스러운 생각 하나만 남기고 나머지는 과감히 쳐내
- 이미 자연스럽고 한국어로만 되어 있고, 순화된 표현이고, 대화 흐름에도 맞다면 그대로 둬
- 결과로 답장 문장만 바로 써. 설명·따옴표·코멘트는 절대 붙이지 마
- 절대로 "초안 -> 수정본"처럼 교정 과정이나 화살표(->, →)를 보여주지 마
- "답장:", "최종답장:", "결과:" 같은 라벨이나 접두사를 앞에 붙이지 말고, 답장 텍스트로 바로 시작해`;
}

// 모델 혼잡("high demand", 503 등)은 보통 몇 초 안에 풀리는 일시 현상이라,
// 바로 실패로 돌려주지 않고 짧게 기다렸다가 두 번 더 시도함.
// 429(한도 초과)는 재시도하지 않음 — 몇 초 기다려도 풀리지 않는 데다,
// 재시도 요청 자체가 무료 한도를 더 깎아먹는 역효과만 있음.
const RETRYABLE_STATUS = new Set([500, 502, 503, 529]); // 529 = Anthropic 과부하(Overloaded)
const RETRY_DELAYS_MS = [2000, 5000];

async function fetchWithRetry(doFetch) {
  let response = await doFetch();
  for (const delay of RETRY_DELAYS_MS) {
    if (!RETRYABLE_STATUS.has(response.status)) break;
    await new Promise(resolve => setTimeout(resolve, delay));
    response = await doFetch();
  }
  return response;
}

function toGroqMessages(systemPrompt, messages) {
  return [
    { role: 'system', content: systemPrompt },
    ...messages.map(m => ({ role: m.role, content: m.content || '' }))
  ];
}

async function callGroq(systemPrompt, messages, temperature) {
  if (!GROQ_API_KEY) {
    throw new Error('서버에 GROQ_API_KEY가 설정되어 있지 않아요.');
  }
  const response = await fetchWithRetry(() => fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      ...(temperature !== undefined ? { temperature } : {}),
      messages: toGroqMessages(systemPrompt, messages)
    })
  }));
  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Groq API 오류 (${response.status}): ${errText}`);
  }
  const data = await response.json();
  return (data.choices?.[0]?.message?.content || '').trim();
}

// Claude(Anthropic) Messages API 호출. system은 별도 필드로 보내고, 대화 메시지는
// role이 user/assistant면 돼서 그대로 매핑함. 응답은 content 블록의 text들을 이어붙임.
async function callClaude(systemPrompt, messages, temperature) {
  if (!ANTHROPIC_API_KEY) {
    throw new Error('서버에 ANTHROPIC_API_KEY가 설정되어 있지 않아요.');
  }
  const response = await fetchWithRetry(() => fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: systemPrompt,
      ...(temperature !== undefined ? { temperature } : {}),
      messages: (messages || []).map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content || ''
      }))
    })
  }));
  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(`Claude API 오류 (${response.status}): ${errText}`);
    err.status = response.status;
    throw err;
  }
  const data = await response.json();
  return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
}
// 'assistant'가 아니라 'model'이라 형식이 달라서 별도로 변환해서 호출함.
function toGeminiContents(messages) {
  return (messages || []).map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content || '' }]
  }));
}

// Gemini 2.5부터는 답을 내기 전에 내부 추론('생각')을 먼저 하는 게 기본이라
// 짧은 답장에도 수십 초씩 걸릴 수 있음. 이 앱은 카톡처럼 빠른 반응이 중요해서
// 생각 기능을 최소로 낮춤. 다만 설정 필드가 모델 세대마다 달라서
// (3.x: thinkingLevel, 2.5: thinkingBudget) 순서대로 시도하고,
// 모델이 거부(400)하면 다음 후보로 넘어간 뒤 성공한 설정을 기억해둠.
const GEMINI_THINKING_CONFIGS = [
  { thinkingConfig: { thinkingLevel: 'low' } },
  { thinkingConfig: { thinkingBudget: 0 } },
  {}
];
let geminiThinkingIndex = 0;

async function callGeminiModel(model, systemPrompt, messages, temperature) {
  if (!GEMINI_API_KEY) {
    throw new Error('서버에 GEMINI_API_KEY가 설정되어 있지 않아요.');
  }
  while (true) {
    const generationConfig = {
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      ...(temperature !== undefined ? { temperature } : {}),
      ...GEMINI_THINKING_CONFIGS[geminiThinkingIndex]
    };
    const response = await fetchWithRetry(() => fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: toGeminiContents(messages),
          ...(Object.keys(generationConfig).length ? { generationConfig } : {})
        })
      }
    ));
    if (response.status === 400 && geminiThinkingIndex < GEMINI_THINKING_CONFIGS.length - 1) {
      geminiThinkingIndex++;
      continue;
    }
    if (!response.ok) {
      const errText = await response.text();
      // 상태 코드를 에러에 실어, 상위(callGemini)에서 429(한도 초과)를 구분해 폴백 판단.
      const err = new Error(`Gemini API 오류 (${response.status}): ${errText}`);
      err.status = response.status;
      throw err;
    }
    const data = await response.json();
    return (data.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  }
}

// 주 Gemini 모델을 먼저 쓰고, 한도 초과(429)일 때만 예비 Gemini 모델로 전환함.
// 예비 모델도 무료 등급이라 결국 같은 종류의 답을 주니 한국어 품질은 유지됨.
async function callGemini(systemPrompt, messages, temperature) {
  try {
    return await callGeminiModel(GEMINI_MODEL, systemPrompt, messages, temperature);
  } catch (e) {
    const canFallback = e.status === 429 && GEMINI_FALLBACK_MODEL && GEMINI_FALLBACK_MODEL !== GEMINI_MODEL;
    if (!canFallback) throw e;
    console.warn(`Gemini 주 모델(${GEMINI_MODEL}) 한도 초과, 예비 모델(${GEMINI_FALLBACK_MODEL})로 전환함`);
    return callGeminiModel(GEMINI_FALLBACK_MODEL, systemPrompt, messages, temperature);
  }
}

// LLM_PROVIDER 설정값에 따라 Claude/Gemini/Groq 중 실제로 호출할 제공자를 고름.
// 나머지 코드는 어떤 제공자를 쓰는지 몰라도 되게 이 함수 하나만 거쳐서 호출함.
// 주 제공자가 재시도까지 하고도 실패했을 때(혼잡, 한도 소진 등), 키가 설정된
// 다른 제공자로 순서대로 넘어가 앱이 아예 멈추는 걸 막음.
const LLM_PROVIDERS = {
  claude: { fn: (s, m, t) => callClaude(s, m, t), hasKey: () => !!ANTHROPIC_API_KEY },
  gemini: { fn: (s, m, t) => callGemini(s, m, t), hasKey: () => !!GEMINI_API_KEY },
  groq: { fn: (s, m, t) => callGroq(s, m, t), hasKey: () => !!GROQ_API_KEY }
};

async function callModel(systemPrompt, messages, temperature) {
  const primaryName = LLM_PROVIDERS[LLM_PROVIDER] ? LLM_PROVIDER : 'groq';
  // 주 제공자를 먼저, 그다음 키가 있는 나머지 제공자를 폴백 순서로 둠.
  const order = [primaryName, ...Object.keys(LLM_PROVIDERS).filter(n => n !== primaryName)];
  let lastErr;
  for (let i = 0; i < order.length; i++) {
    const name = order[i];
    // 폴백(i>0)은 키가 설정된 제공자만 시도함.
    if (i > 0 && !LLM_PROVIDERS[name].hasKey()) continue;
    try {
      return await LLM_PROVIDERS[name].fn(systemPrompt, messages, temperature);
    } catch (e) {
      lastErr = e;
      if (i === 0) console.warn(`주 제공자(${name}) 호출 실패, 예비 제공자로 재시도함: ${e.message}`);
    }
  }
  throw lastErr;
}

// 모델이 확률적으로 답장/일기 초안 자체에 한자·일본어·러시아어 등 엉뚱한 문자나,
// 키보드 배열이 꼬인 듯한 라틴 문자 토막(예: "eoq", "帯", "отдых")을 섞어 넣을 때가 있음.
// "한국어만, 영어 한 글자도 섞지 마"가 원칙이라 아기 이름을 뺀 나머지 부분에 라틴 문자가
// 남아있으면 그것도 오염으로 보고, 문자열을 잘라내는 대신 아예 다시 생성해서 받음
// (잘라내면 단어가 끊겨 더 어색해짐).
function hasForeignScript(text, babyName) {
  const t = text || '';
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Arabic}\p{Script=Hebrew}]/u.test(t)) {
    return true;
  }
  const withoutName = babyName ? t.split(babyName).join('') : t;
  return /[A-Za-z]{2,}/.test(withoutName);
}

// maxRetries 기본값을 1로 둠: 외국 문자 오염은 드문 편이고, 재생성 한 번이면
// 대부분 해결되는데 두 번씩 다시 만들면 무료 API 한도를 너무 빨리 소모함.
// (그래도 남는 오염은 stripNonKorean 등 결정적 필터가 마지막에 걸러냄)
async function callModelKorean(systemPrompt, messages, { temperature, maxRetries = 1, babyName = '' } = {}) {
  let result = await callModel(systemPrompt, messages, temperature);
  let attempts = 0;
  while (hasForeignScript(result, babyName) && attempts < maxRetries) {
    attempts++;
    result = await callModel(systemPrompt, messages, temperature);
  }
  return result;
}

// 재시도로도 못 걸러낸 극단적인 경우를 위한 최후의 안전망: 아기 이름이 아닌
// 라틴 문자 토큰(단어)이 남아있으면 글자만 지우지 않고 그 토큰 전체를 통째로 제거함
// (글자만 지우면 "eoq" -> "" 처럼 단어 일부만 사라져 문장이 더 이상해짐).
function stripStrayLatinWords(text, babyName) {
  return (text || '')
    .split(/(\s+)/)
    .map(token => {
      if (/^\s*$/.test(token)) return token;
      const withoutName = babyName ? token.split(babyName).join('') : token;
      return /[A-Za-z]{2,}/.test(withoutName) ? '' : token;
    })
    .join('')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

// 검수 LLM이 프롬프트로 지시한 문구를 그대로 라벨처럼 앞에 붙여버릴 때가 있어서
// (예: "최종답장: 그랬구나 힘들었겠다"), 흔한 라벨 패턴은 맨 앞에서만 걷어냄.
// (본문 중간에 우연히 같은 글자가 나올 수 있으니 첫 줄에만 적용)
function stripLabelPrefix(text) {
  return (text || '').replace(/^["'“”]*\s*(최종\s*답장|답장|최종\s*편지|편지|최종|결과)\s*[:：]\s*/u, '').trim();
}

// 검수 LLM이 프롬프트 지시를 어기고 "원문 -> 수정본"을 여러 줄에 걸쳐 후보를 바꿔가며
// 나열하거나, 화살표 없이 설명을 덧붙인 뒤 마지막 줄에만 진짜 결과를 낼 때가 있어서
// (예: "...휴식을 뜻하는 일본어를 사용하였으므로 다음과 같이 고칠 수 있다.\n그럼 오늘은 충분히 쉬었겠네!"),
// 마지막 줄을 취하고, 그 줄에 화살표가 남아있으면 마지막 화살표 뒤의 최종본만 취함.
// 카톡 답장처럼 원래 한 줄짜리 짧은 발화에만 써야 함 — 여러 줄인 일기 본문에 쓰면
// 마지막 줄("사랑을 담아, 엄마가")만 남고 본문이 통째로 날아가버림.
function takeFinalCorrection(text) {
  const lines = (text || '').split('\n').map(l => l.trim()).filter(Boolean);
  const lastLine = lines.length ? lines[lines.length - 1] : (text || '');
  const parts = lastLine.split(/->|→/);
  return stripLabelPrefix(parts[parts.length - 1].trim());
}

// LLM 교정 프롬프트만으로는 한자/일본어/힌디 등 엉뚱한 문자가 확률적으로 새어나올 때가 있어서
// (예: "엄마的心にある", "브로콜리 कड"), 마지막 안전망으로 한글·기본 라틴 문자·공용 기호·이모지만
// 남기고 그 외 문자는 결정적으로 걸러냄.
function stripNonKorean(text) {
  return (text || '')
    .replace(/[^\p{Script=Hangul}\p{Script=Latin}\p{Script=Common}\p{Emoji}\s]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

// 답장 초안을 한 번 더 검토해서, 실제로 사람들이 쓰는 자연스러운 말투인지 + 대화 흐름에 맞는지 확인·교정한 뒤 보냄.
// 대화 맥락 없이 답장 문장만 따로 떼어 검토하면 흐름과 동떨어진 결과로 고쳐버릴 수 있어서, 대화 기록도 함께 넘겨줌.
async function naturalizeReply(draft, messages, babyName) {
  if (!draft) return draft;
  if (FAST_MODE) return stripStrayLatinWords(stripNonKorean(draft), babyName);
  const transcript = (messages || [])
    .map(m => `${m.role === 'user' ? '부모' : '친구'}: ${m.content || ''}`)
    .join('\n');
  const checkInput = `[지금까지의 대화]\n${transcript}\n\n[친구의 답장 초안]\n${draft}`;
  const checked = await callModelKorean(naturalCheckSystemPrompt(), [{ role: 'user', content: checkInput }], { temperature: 0.3, babyName });
  const result = stripStrayLatinWords(stripNonKorean(takeFinalCorrection(checked) || draft), babyName);
  // 카톡 답장은 원래 1~2문장으로 짧아야 하는데, 검수 모델이 후보를 여러 개 늘어놓다가
  // 마지막 줄 추출로도 못 걸러낼 만큼 길어지는 극단적인 경우엔 그냥 원래 초안을 씀.
  if (result.length > 120 && result.length > draft.length * 3) return stripStrayLatinWords(stripNonKorean(draft), babyName);
  return result || draft;
}

// 일기 초안도 한 번 더 검토해서, 다른 언어/문자가 섞여 나오지 않았는지 확인·교정한 뒤 보냄.
async function ensureKoreanDiary(draft, babyName) {
  if (!draft) return draft;
  if (FAST_MODE) return stripStrayLatinWords(stripNonKorean(draft), babyName);
  const checked = await callModelKorean(diaryLanguageCheckSystemPrompt(), [{ role: 'user', content: draft }], { temperature: 0.3, babyName });
  return stripStrayLatinWords(stripNonKorean(stripLabelPrefix(checked) || draft), babyName);
}

// ====== 인증(Authentication) 라우트 ======
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 프론트가 어떤 로그인 버튼을 보여줄지 결정하도록 활성화된 제공자 알려줌.
app.get('/api/auth/providers', (req, res) => {
  res.json({ google: GOOGLE_ENABLED, kakao: KAKAO_ENABLED, email: true });
});

// 현재 로그인한 사용자 (없으면 user: null)
app.get('/api/auth/me', async (req, res) => {
  try {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token) return res.json({ user: null });
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await getUserById(payload.uid);
    res.json({ user: user ? publicUser(user) : null });
  } catch {
    res.json({ user: null });
  }
});

// 이메일 회원가입
app.post('/api/auth/signup', authLimiter, async (req, res) => {
  try {
    const email = (req.body?.email || '').trim().toLowerCase();
    const password = req.body?.password || '';
    const displayName = (req.body?.displayName || '').trim();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: '이메일 형식이 올바르지 않아요.' });
    if (password.length < 8) return res.status(400).json({ error: '비밀번호는 8자 이상이어야 해요.' });
    if (await findUserByEmail(email)) return res.status(409).json({ error: '이미 가입된 이메일이에요.' });
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await createUser({ email, passwordHash, provider: 'local', displayName: displayName || email.split('@')[0] });
    issueSession(res, user);
    res.json({ user: publicUser(user) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '가입에 실패했어요.' });
  }
});

// 이메일 로그인
app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const email = (req.body?.email || '').trim().toLowerCase();
    const password = req.body?.password || '';
    const user = await findUserByEmail(email);
    if (!user || !user.passwordHash) return res.status(401).json({ error: '이메일 또는 비밀번호가 맞지 않아요.' });
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: '이메일 또는 비밀번호가 맞지 않아요.' });
    issueSession(res, user);
    res.json({ user: publicUser(user) });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '로그인에 실패했어요.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

// 회원 탈퇴. 실수·도용 방지를 위해 이메일 계정은 비밀번호를,
// 소셜(구글/카카오) 계정은 "탈퇴" 입력을 한 번 더 확인함.
app.post('/api/auth/delete-account', authLimiter, requireAuth, async (req, res) => {
  try {
    const { password, confirm } = req.body || {};
    if (req.user.passwordHash) {
      const ok = typeof password === 'string' && await bcrypt.compare(password, req.user.passwordHash);
      if (!ok) return res.status(401).json({ error: '비밀번호가 맞지 않아요.' });
    } else if (confirm !== '탈퇴') {
      return res.status(400).json({ error: '확인을 위해 "탈퇴"라고 입력해주세요.' });
    }
    await deleteUserAndData(req.userId);
    clearSession(res);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '탈퇴를 처리하지 못했어요. 잠시 후 다시 시도해주세요.' });
  }
});

// 소셜 로그인으로 들어온 사용자를 찾거나 새로 만듦.
async function upsertOAuthUser(provider, providerId, email, displayName) {
  const existing = await findUserByProvider(provider, providerId);
  if (existing) return existing;
  // 같은 이메일을 쓰는 다른 계정이 이미 있으면 유니크 제약 충돌을 피하려고 이메일 없이 저장.
  let mail = email || null;
  if (mail && await findUserByEmail(mail)) mail = null;
  return createUser({ email: mail, provider, providerId, displayName: displayName || '' });
}

// CSRF 방지용 state를 만들어 짧은 쿠키에 저장하고, 콜백에서 대조함.
function setOAuthState(res, name) {
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  res.cookie(`oauth_state_${name}`, state, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000, secure: APP_BASE_URL.startsWith('https://') });
  return state;
}
function checkOAuthState(req, name) {
  const expected = req.cookies?.[`oauth_state_${name}`];
  return expected && req.query.state && expected === req.query.state;
}

// ---- 구글 OAuth ----
app.get('/api/auth/google', (req, res) => {
  if (!GOOGLE_ENABLED) return res.status(404).send('구글 로그인이 설정되지 않았어요.');
  const state = setOAuthState(res, 'google');
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${APP_BASE_URL}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get('/api/auth/google/callback', async (req, res) => {
  try {
    if (!GOOGLE_ENABLED) return res.redirect('/?auth_error=google');
    if (!checkOAuthState(req, 'google')) return res.redirect('/?auth_error=state');
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: `${APP_BASE_URL}/api/auth/google/callback`,
        grant_type: 'authorization_code'
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) throw new Error('구글 토큰 교환 실패');
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const info = await infoRes.json();
    const user = await upsertOAuthUser('google', info.id, info.email, info.name);
    issueSession(res, user);
    res.redirect('/');
  } catch (e) {
    console.error('구글 로그인 오류', e);
    res.redirect('/?auth_error=google');
  }
});

// ---- 카카오 OAuth ----
app.get('/api/auth/kakao', (req, res) => {
  if (!KAKAO_ENABLED) return res.status(404).send('카카오 로그인이 설정되지 않았어요.');
  const state = setOAuthState(res, 'kakao');
  const params = new URLSearchParams({
    client_id: KAKAO_REST_API_KEY,
    redirect_uri: `${APP_BASE_URL}/api/auth/kakao/callback`,
    response_type: 'code',
    state
  });
  res.redirect(`https://kauth.kakao.com/oauth/authorize?${params}`);
});

app.get('/api/auth/kakao/callback', async (req, res) => {
  try {
    if (!KAKAO_ENABLED) return res.redirect('/?auth_error=kakao');
    if (!checkOAuthState(req, 'kakao')) return res.redirect('/?auth_error=state');
    const body = {
      grant_type: 'authorization_code',
      client_id: KAKAO_REST_API_KEY,
      redirect_uri: `${APP_BASE_URL}/api/auth/kakao/callback`,
      code: req.query.code
    };
    if (KAKAO_CLIENT_SECRET) body.client_secret = KAKAO_CLIENT_SECRET;
    const tokenRes = await fetch('https://kauth.kakao.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body)
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) throw new Error('카카오 토큰 교환 실패');
    const infoRes = await fetch('https://kapi.kakao.com/v2/user/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const info = await infoRes.json();
    const account = info.kakao_account || {};
    const displayName = account.profile?.nickname || '카카오 사용자';
    const user = await upsertOAuthUser('kakao', info.id, account.email, displayName);
    issueSession(res, user);
    res.redirect('/');
  } catch (e) {
    console.error('카카오 로그인 오류', e);
    res.redirect('/?auth_error=kakao');
  }
});

// ---- 데이터 저장/조회 (로그인한 사용자 본인의 일기만) ----
app.get('/api/data', requireAuth, async (req, res) => {
  try {
    res.json(await loadData(req.userId));
  } catch (e) {
    console.error(e);
    res.status(e instanceof DataLockedError ? 503 : 500).json({ error: '데이터를 불러오지 못했어요.' });
  }
});

app.post('/api/data', requireAuth, async (req, res) => {
  try {
    const { babyName, babyGender, tone, customTone, letterLength, entries } = req.body || {};
    // 허용된 값만 저장(임의 값 주입 방지).
    const safeGender = ['boy', 'girl', ''].includes(babyGender) ? babyGender : '';
    const safeTone = TONE_VALUES.includes(tone) ? tone : 'plain';
    const safeLength = LETTER_LENGTH_VALUES.includes(letterLength) ? letterLength : 'medium';
    const safeName = typeof babyName === 'string' ? babyName.slice(0, 40) : '';
    // 직접 입력 말투: 길이 제한 + 줄바꿈 제거(프롬프트 구조 보호).
    const safeCustom = typeof customTone === 'string' ? customTone.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    // entries는 날짜별 객체여야 함(배열·문자열 등은 거부).
    const isPlainObject = entries && typeof entries === 'object' && !Array.isArray(entries);
    if (entries !== undefined && !isPlainObject) {
      return res.status(400).json({ error: '데이터 형식이 올바르지 않아요.' });
    }
    // 기존 일기를 지금 키로 열 수 없는 상태면 저장을 막음(빈 화면 상태로 덮어써서 일기가 사라지는 것 방지).
    await loadData(req.userId);
    await saveDataStore(req.userId, safeName, safeGender, safeTone, safeCustom, safeLength, entries);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(e instanceof DataLockedError ? 503 : 500).json({ error: '데이터를 저장하지 못했어요.' });
  }
});

// ---- 코드 레벨 안전망: 자해·자살 위험 신호 감지 ----
// 흔한 과장 표현("배고파 죽겠어", "힘들어 죽겠어")은 피하고, 실제 위험 신호만 높은
// 정확도로 잡음. 걸리면 AI를 거치지 않고 고정된 상담 안내 답장을 바로 돌려줌(100% 보장).
const CRISIS_PATTERNS = /자살|자해|죽고\s*싶|죽어\s*버리(고|겠)|죽어야겠|사라지고\s*싶|없어지고\s*싶|목숨.{0,4}끊|뛰어내리|극단적\s*선택/;
const CRISIS_REPLY = '잠깐, 방금 네 말이 너무 걱정돼서 그냥 못 넘어가겠어. 그런 생각이 들 만큼 많이 지치고 힘들었구나. 근데 그 마음, 혼자 안고 있지 않았으면 좋겠어. 지금 바로 얘기 나눌 수 있는 곳이 있어 — 자살예방 상담전화 109번, 24시간 열려 있고 무료야. 전화 한 통이면 돼. 너는 혼자가 아니야. 나도 여기 있을게.';

// ---- 채팅 답장 ----
app.post('/api/chat', requireAuth, aiLimiter, async (req, res) => {
  try {
    const { babyName, babyGender, tone, customTone, recentDiaries, messages, localHour } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'messages가 비어있어요.' });
    }
    // 안전망: 가장 최근 사용자 발화에 위험 신호가 있으면 AI 대신 상담 안내를 바로 응답.
    const lastUser = [...messages].reverse().find(m => m && m.role === 'user');
    if (lastUser && CRISIS_PATTERNS.test(lastUser.content || '')) {
      return res.json({ reply: CRISIS_REPLY, crisis: true });
    }
    const draft = await callModelKorean(chatSystemPrompt(babyName, babyGender, tone, customTone, recentDiaries, localHour), messages, { babyName });
    const reply = await naturalizeReply(draft, messages, babyName);
    res.json({ reply });
  } catch (e) {
    console.error(e); // 내부 오류는 로그에만 남기고, 사용자에겐 일반 메시지만.
    res.status(500).json({ error: '지금은 답장을 받아올 수 없어요. 잠시 후 다시 시도해주세요.' });
  }
});

// ---- 일기(편지) 생성 ----
app.post('/api/diary', requireAuth, aiLimiter, async (req, res) => {
  try {
    const { babyName, babyGender, tone, customTone, letterLength, content } = req.body || {};
    if (!content) return res.status(400).json({ error: 'content가 비어있어요.' });
    const draft = await callModelKorean(diarySystemPrompt(babyName, babyGender, tone, customTone, letterLength), [{ role: 'user', content }], { babyName });
    const diaryText = await ensureKoreanDiary(draft, babyName);
    res.json({ diaryText });
  } catch (e) {
    console.error(e); // 내부 오류는 로그에만 남기고, 사용자에겐 일반 메시지만.
    res.status(500).json({ error: '지금은 편지를 완성할 수 없어요. 잠시 후 다시 시도해주세요.' });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---- 프론트엔드 정적 파일 서빙 (배포용) ----
// frontend/dist 가 빌드되어 있으면 백엔드 서버 하나로 화면 + API를 함께 제공함.
// 로컬 개발 때는 dist가 없으니 이 블록은 건너뛰고, Vite 개발 서버(5173)를 그대로 쓰면 됨.
const FRONTEND_DIST = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

initStorage()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`✅ 백엔드 서버 실행 중: http://localhost:${PORT}`);
    });
  })
  .catch((e) => {
    console.error('❌ 저장소 초기화 실패로 서버를 시작하지 못했어요:', e.message);
    process.exit(1);
  });
