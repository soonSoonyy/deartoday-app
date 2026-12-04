import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Heart, Calendar as CalendarIcon, MessageCircle, Send,
  ChevronLeft, ChevronRight, X, Moon, Loader2, Pencil, Sparkles,
  Settings, Trash2, Phone, LifeBuoy
} from 'lucide-react';

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 성별 값('boy'|'girl'|'')을 화면에 보여줄 이모지+라벨로. 미설정('')이면 안내용 라벨.
function genderLabel(g) {
  if (g === 'boy') return '👦 아들';
  if (g === 'girl') return '👧 딸';
  return '＋ 성별';
}
// 성별 칩을 누를 때 순환: 미설정 → 아들 → 딸 → 아들 …
function nextGender(g) {
  if (g === 'boy') return 'girl';
  if (g === 'girl') return 'boy';
  return 'boy';
}

// 말투 선택지 (대화·편지의 톤). 기본은 'plain'(담백). example은 선택 시 보여줄 말투 미리보기.
const TONE_OPTIONS = [
  { value: 'plain', label: '담백', desc: '담담하고 편안하게', example: '오늘 하늘이랑 공원 다녀왔구나. 날씨도 좋았겠다.' },
  { value: 'warm', label: '다정', desc: '포근하고 다정하게', example: '공원이라니 생각만 해도 포근하다. 하늘이도, 엄마도 참 좋은 하루였겠네.' },
  { value: 'playful', label: '유쾌', desc: '장난기 있고 생기 있게', example: '오 공원 나들이! 하늘이 완전 신났겠는데? 오늘의 미니 소풍이었네 ㅎㅎ' },
  { value: 'calm', label: '차분', desc: '잔잔하고 진중하게', example: '공원 다녀왔구나. 하늘이도 바깥 공기 쐬니 좋았겠다. 오늘 하루 수고했어.' },
  { value: 'poetic', label: '감성', desc: '서정적이고 감성적으로', example: '가을 공원이라니. 바스락거리는 낙엽 사이로 하늘이 웃음소리가 들리는 것 같다.' },
  { value: 'brief', label: '간결', desc: '짧고 간결하게', example: '공원 다녀왔구나. 좋았겠다.' }
];

// 편지 길이 선택지. 편지(일기) 분량에만 적용됨.
const LENGTH_OPTIONS = [
  { value: 'short', label: '짧게', desc: '200자 내외' },
  { value: 'medium', label: '보통', desc: '400자 내외' },
  { value: 'long', label: '길게', desc: '700자 내외' }
];

// 위기·도움 지원 연락처 (탭하면 전화 연결). 한국 공식 창구.
const HELP_RESOURCES = [
  { label: '자살예방 상담전화', number: '109', note: '24시간·무료' },
  { label: '정신건강위기 상담', number: '1577-0199', note: '24시간' },
  { label: '여성긴급전화', number: '1366', note: '위기·폭력 24시간' },
  { label: '보건복지상담', number: '129', note: '' }
];
const HELP_DISCLAIMER = '이 앱은 의료·전문 상담 서비스가 아니에요. 많이 힘들거나 위급한 상황이면 위 번호나 119로 바로 연락해 주세요.';


function pad(n) { return String(n).padStart(2, '0'); }
function formatKey(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function formatNice(d) { return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}요일`; }

// Checks whether a Korean name's last syllable has a batchim (final consonant),
// e.g. "하늘" -> true, "콩이" -> false. Used to pick the right topic particle.
function hasBatchim(str) {
  const lastChar = (str || '').trim().slice(-1);
  const code = lastChar.charCodeAt(0);
  if (code < 0xAC00 || code > 0xD7A3) return false;
  return (code - 0xAC00) % 28 !== 0;
}

// 은/는 topic particle: names ending in a batchim get "이는" (e.g. "하늘이는"),
// names ending in a vowel just get "는" (e.g. "콩이는").
function withTopicParticle(name) {
  return hasBatchim(name) ? `${name}이는` : `${name}는`;
}
// 한글 입력기(IME)로 글자를 조합하는 도중 Enter를 누르면 브라우저가 keydown을
// 두 번(조합 확정 + 실제 Enter) 발생시켜 전송이 중복 실행됨. 조합 중인 Enter는 무시함.
function isImeComposing(e) {
  return e.nativeEvent?.isComposing || e.keyCode === 229;
}

function buildMonthGrid(year, month) {
  const firstDay = new Date(year, month, 1);
  const startWeekday = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

// Builds a valid alternating-role message list for the backend/API, merging any
// consecutive same-role messages (e.g. a few quick texts sent before the reply
// was requested) into a single turn.
function buildApiMessages(msgs) {
  const firstUserIdx = msgs.findIndex(m => m.role === 'user');
  if (firstUserIdx === -1) return [];
  const merged = [];
  msgs.slice(firstUserIdx).forEach(m => {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += '\n' + (m.content || '');
    else merged.push({ role: m.role, content: m.content || '' });
  });
  return merged;
}

// 최근 며칠 편지(일기)를 모아 대화 맥락으로 보냄(오늘 제외, 최신순 최대 5개).
// 친구가 지난 얘기를 자연스럽게 떠올리게 하는 '가벼운 기억' 용도.
function buildRecentDiaries(entries, todayKey) {
  return Object.keys(entries || {})
    .filter(k => k !== todayKey && entries[k] && entries[k].diaryText)
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, 5)
    .map(k => {
      const d = parseKey(k);
      return { date: `${d.getMonth() + 1}월 ${d.getDate()}일`, text: String(entries[k].diaryText).slice(0, 400) };
    });
}

// ---- Backend calls (the Groq API key lives only on the server) ----
async function fetchData() {
  const res = await fetch('/api/data');
  if (!res.ok) throw new Error('데이터를 불러오지 못했어요.');
  return res.json();
}

async function saveData(babyName, babyGender, tone, customTone, letterLength, entries) {
  const res = await fetch('/api/data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ babyName, babyGender, tone, customTone, letterLength, entries })
  });
  if (!res.ok) throw new Error('데이터를 저장하지 못했어요.');
  return res.json();
}

async function requestChatReply(babyName, babyGender, tone, customTone, recentDiaries, messages) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // 휴대폰의 현재 시각을 같이 보내서, 시간대에 맞게 대화하도록 함.
    body: JSON.stringify({ babyName, babyGender, tone, customTone, recentDiaries, messages, localHour: new Date().getHours() })
  });
  if (!res.ok) throw new Error('답장을 받아오지 못했어요.');
  const data = await res.json();
  return { reply: data.reply, crisis: !!data.crisis };
}

async function requestDiary(babyName, babyGender, tone, customTone, letterLength, content) {
  const res = await fetch('/api/diary', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ babyName, babyGender, tone, customTone, letterLength, content })
  });
  if (!res.ok) throw new Error('일기를 완성하지 못했어요.');
  const data = await res.json();
  return data.diaryText;
}

// ---- 인증 관련 API ----
async function fetchProviders() {
  try {
    const res = await fetch('/api/auth/providers');
    if (!res.ok) throw new Error();
    return res.json();
  } catch {
    return { google: false, kakao: false, email: true };
  }
}

async function fetchMe() {
  const res = await fetch('/api/auth/me');
  if (!res.ok) return null;
  const data = await res.json();
  return data.user;
}

async function emailSignup(email, password, displayName) {
  const res = await fetch('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, displayName })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '가입에 실패했어요.');
  return data.user;
}

async function emailLogin(email, password) {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '로그인에 실패했어요.');
  return data.user;
}

async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
}

async function deleteAccount(payload) {
  const res = await fetch('/api/auth/delete-account', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '탈퇴를 처리하지 못했어요.');
}

export default function App() {
  const [loaded, setLoaded] = useState(false);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [user, setUser] = useState(null);
  const [providers, setProviders] = useState({ google: false, kakao: false, email: true });
  const [data, setData] = useState({ babyName: '', babyGender: '', tone: 'plain', customTone: '', letterLength: 'medium', entries: {} });
  const [view, setView] = useState('chat');
  const [nameInput, setNameInput] = useState('');
  const [editingName, setEditingName] = useState(false);
  // 온보딩(처음 시작) 단계: 'name'(이름 입력) → 'gender'(성별 선택)
  const [onboardStep, setOnboardStep] = useState('name');
  const [genderInput, setGenderInput] = useState('');
  const [customInput, setCustomInput] = useState('');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [calYear, setCalYear] = useState(new Date().getFullYear());
  const [calMonth, setCalMonth] = useState(new Date().getMonth());
  const [selectedEntryKey, setSelectedEntryKey] = useState(null);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 일기를 불러오지 못했을 때: 빈 상태로 앱을 열면 다음 저장이 기존 일기를 덮어쓰므로 화면을 막음.
  const [loadError, setLoadError] = useState(false);
  // 회원 탈퇴 확인 단계
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [withdrawInput, setWithdrawInput] = useState('');
  const [withdrawError, setWithdrawError] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const scrollRef = useRef(null);
  const textareaRef = useRef(null);

  const today = new Date();
  const todayKey = formatKey(today);

  // 앱이 뜨면 먼저 로그인 상태를 확인하고, 로그인돼 있으면 그 사용자의 일기를 불러옴.
  useEffect(() => {
    (async () => {
      const [me, prov] = await Promise.all([fetchMe(), fetchProviders()]);
      setProviders(prov);
      setUser(me);
      if (me) {
        try {
          const parsed = await fetchData();
          setData({ babyName: parsed.babyName || '', babyGender: parsed.babyGender || '', tone: parsed.tone || 'plain', customTone: parsed.customTone || '', letterLength: parsed.letterLength || 'medium', entries: parsed.entries || {} });
          setLoaded(true);
        } catch (e) {
          console.error(e);
          setLoadError(true);
        }
      }
      setAuthLoaded(true);
    })();
  }, []);

  // 로그인/회원가입 성공 시: 사용자 설정 후 그 사람의 일기를 불러옴.
  const onAuthed = useCallback(async (u) => {
    setUser(u);
    try {
      const parsed = await fetchData();
      setData({ babyName: parsed.babyName || '', babyGender: parsed.babyGender || '', tone: parsed.tone || 'plain', customTone: parsed.customTone || '', letterLength: parsed.letterLength || 'medium', entries: parsed.entries || {} });
      setLoaded(true);
    } catch (e) {
      console.error(e);
      setLoadError(true);
    }
  }, []);

  // 로그아웃·탈퇴 후 화면 상태를 처음으로 되돌림.
  const resetToSignedOut = useCallback(() => {
    setUser(null);
    setLoaded(false);
    setLoadError(false);
    setConfirmDelete(false);
    setConfirmWithdraw(false);
    setWithdrawInput('');
    setWithdrawError('');
    setData({ babyName: '', babyGender: '', tone: 'plain', customTone: '', letterLength: 'medium', entries: {} });
    setView('chat');
    setShowPrivacy(false);
    setOnboardStep('name');
    setNameInput('');
    setGenderInput('');
  }, []);

  const handleWithdraw = useCallback(async () => {
    setWithdrawError('');
    setWithdrawing(true);
    try {
      await deleteAccount(user && user.provider === 'local' ? { password: withdrawInput } : { confirm: withdrawInput.trim() });
      try { localStorage.clear(); sessionStorage.clear(); } catch { /* 무시 */ }
      resetToSignedOut();
    } catch (e) {
      setWithdrawError(e.message);
    } finally {
      setWithdrawing(false);
    }
  }, [user, withdrawInput, resetToSignedOut]);

  const handleLogout = useCallback(async () => {
    try { await logout(); } catch (e) { console.error(e); }
    resetToSignedOut();
  }, [resetToSignedOut]);


  const persist = useCallback(async (next) => {
    setData(next);
    try {
      await saveData(next.babyName, next.babyGender, next.tone, next.customTone, next.letterLength, next.entries);
    } catch (e) {
      console.error('저장 실패', e);
    }
  }, []);

  // 저장된 직접 입력 말투를 입력창에 반영(로그인/로드 시).
  useEffect(() => { setCustomInput(data.customTone || ''); }, [data.customTone]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [data, view, sending]);

  // 모바일에서 키보드가 올라오면 보이는 영역(visualViewport)이 줄어드는데,
  // vh 기준 레이아웃은 그대로라 입력창이 키보드에 가려지고 화면이 위로 밀림.
  // 실제 보이는 높이를 CSS 변수(--pd-vvh)로 전달해 앱 높이를 그만큼으로 줄이고,
  // 브라우저가 페이지를 밀어올린 스크롤을 되돌린 뒤 대화는 맨 아래로 맞춰줌.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncHeight = () => {
      document.documentElement.style.setProperty('--pd-vvh', `${Math.round(vv.height)}px`);
      window.scrollTo(0, 0);
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    };
    vv.addEventListener('resize', syncHeight);
    syncHeight();
    return () => vv.removeEventListener('resize', syncHeight);
  }, []);

  const todayEntry = data.entries[todayKey] || { messages: [], diaryText: '' };

  // 오늘 대화가 비어 있으면 인사말을 자동으로 넣는 대신 선택 카드를 보여주고,
  // 사용자가 고른(또는 직접 쓴) 문구를 친구의 첫 질문으로 넣어 대화를 시작함.
  const startWithGreeting = (content) => {
    const greeting = { role: 'assistant', content };
    persist({
      ...data,
      entries: { ...data.entries, [todayKey]: { ...todayEntry, messages: [greeting] } }
    });
  };

  // 온보딩 1단계: 이름을 확인하고 성별 선택 단계로 넘어감(아직 저장하지 않음).
  const handleNameNext = () => {
    if (!nameInput.trim()) return;
    setOnboardStep('gender');
  };

  // 온보딩 2단계: 이름 + 성별을 함께 저장하며 앱을 시작함.
  const handleOnboardFinish = (gender) => {
    const name = nameInput.trim();
    if (!name || !gender) return;
    persist({ ...data, babyName: name, babyGender: gender });
  };

  // 이미 시작한 뒤엔 상단 성별 칩을 눌러 아들/딸을 바꿀 수 있음.
  const cycleGender = () => {
    persist({ ...data, babyGender: nextGender(data.babyGender) });
  };

  // 말투 프리셋 선택 — 설정 패널에서 바꿈.
  const setTone = (tone) => {
    persist({ ...data, tone });
  };

  // 직접 입력한 말투를 저장(입력창에서 포커스가 빠질 때). 공백은 정리.
  const commitCustomTone = () => {
    const v = customInput.replace(/\s+/g, ' ').trim();
    if (v !== (data.customTone || '')) persist({ ...data, customTone: v });
  };

  // 편지 길이 선택.
  const setLetterLength = (letterLength) => {
    persist({ ...data, letterLength });
  };

  const handleRenameSubmit = () => {
    const name = nameInput.trim();
    if (!name) { setEditingName(false); return; }
    persist({ ...data, babyName: name });
    setEditingName(false);
  };

  // Sending only appends the message locally — it does NOT call the AI.
  // This lets the parent fix a typo or split one thought across a few messages
  // before anything gets sent off for a reply.
  const sendMessage = async () => {
    const text = input.trim();
    if (!text) return;
    setError('');
    // 서버 저장을 기다리기 전에 입력창부터 비움 — 저장이 느릴 때 글이 남아 있으면
    // 사용자가 전송을 한 번 더 눌러 같은 메시지가 두 번 들어가는 원인이 됨.
    setInput('');
    const userMsg = { role: 'user', content: text };
    const updatedMessages = [...(todayEntry.messages || []), userMsg];
    const next = { ...data, entries: { ...data.entries, [todayKey]: { ...todayEntry, messages: updatedMessages } } };
    setTimeout(() => { if (textareaRef.current) textareaRef.current.focus(); }, 0);
    await persist(next);
  };

  // Triggered by the "답장 받기" button — sends everything since the last reply in one go.
  const requestReply = async () => {
    const msgs = todayEntry.messages || [];
    if (msgs.length === 0 || msgs[msgs.length - 1].role !== 'user' || sending) return;
    setError('');
    setSending(true);
    try {
      const apiMessages = buildApiMessages(msgs);
      const recentDiaries = buildRecentDiaries(data.entries, todayKey);
      const { reply, crisis } = await requestChatReply(data.babyName, data.babyGender, data.tone, data.customTone, recentDiaries, apiMessages);
      const withReply = [...msgs, { role: 'assistant', content: reply || '...' }];
      await persist({ ...data, entries: { ...data.entries, [todayKey]: { ...todayEntry, messages: withReply } } });
      // 위험 신호가 감지되면 상담 연락처 모달을 눈에 띄게 띄움.
      if (crisis) setShowHelp(true);
    } catch (e) {
      setError('지금은 답장을 받아올 수 없어. 잠시 후 다시 시도해줘.');
    } finally {
      setSending(false);
    }
  };

  const generateDiary = async () => {
    const msgs = todayEntry.messages || [];
    if (msgs.filter(m => m.role === 'user').length === 0 || generating) return;
    setGenerating(true);
    setError('');
    try {
      const transcript = msgs.map(m => {
        const who = m.role === 'user' ? '부모: ' : '친구: ';
        return who + (m.content || '');
      }).join('\n');
      const diaryText = await requestDiary(data.babyName, data.babyGender, data.tone, data.customTone, data.letterLength, transcript);
      const next = { ...data, entries: { ...data.entries, [todayKey]: { ...todayEntry, diaryText, createdAt: new Date().toISOString() } } };
      await persist(next);
    } catch (e) {
      setError('일기를 완성하지 못했어. 잠시 후 다시 시도해줘.');
    } finally {
      setGenerating(false);
    }
  };

  const backToChat = () => {
    persist({ ...data, entries: { ...data.entries, [todayKey]: { ...todayEntry, diaryText: '' } } });
  };

  const deleteAllEntries = async () => {
    await persist({ ...data, entries: {} });
    setConfirmDelete(false);
    setShowPrivacy(false);
  };

  // 인증 상태 확인 전엔 로딩, 로그인 안 돼 있으면 로그인 화면.
  if (!authLoaded) {
    return (
      <div className="pd-root">
        <div className="pd-loading"><Loader2 className="pd-spin" size={22} /></div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen providers={providers} onAuthed={onAuthed} />;
  }

  if (loadError) {
    return (
      <div className="pd-root">
        <div className="pd-onboard">
          <div className="pd-onboard-moon"><Moon size={28} /></div>
          <h1 className="pd-title">Dear, Today</h1>
          <p className="pd-sub">일기를 불러오지 못했어요.<br />잠시 후 다시 시도해주세요.</p>
          <button className="pd-btn-primary" onClick={() => window.location.reload()}>다시 시도</button>
          <button className="pd-logout-btn" onClick={handleLogout}>로그아웃</button>
        </div>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="pd-root">
        <div className="pd-loading"><Loader2 className="pd-spin" size={22} /></div>
      </div>
    );
  }

  if (loaded && !data.babyName) {
    const babyLabel = nameInput.trim() || '아기';
    return (
      <div className="pd-root">
        <div className="pd-onboard">
          <div className="pd-onboard-moon"><Moon size={28} /></div>
          <h1 className="pd-title">Dear, Today</h1>
          <p className="pd-sub">아가에게 쓰는 하루 이야기</p>
          {onboardStep === 'name' ? (
            <div className="pd-onboard-card">
              <p className="pd-onboard-label">아기 이름을 알려줘</p>
              <input
                className="pd-input"
                value={nameInput}
                onChange={e => setNameInput(e.target.value)}
                placeholder="예: 하늘이"
                autoFocus
                onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) handleNameNext(); }}
              />
              <button className="pd-btn-primary" onClick={handleNameNext} disabled={!nameInput.trim()}>다음</button>
            </div>
          ) : (
            <div className="pd-onboard-card">
              <p className="pd-onboard-label">{babyLabel}는 남자아이인가요, 여자아이인가요?</p>
              <div className="pd-gender-choices">
                <button
                  className={`pd-gender-choice ${genderInput === 'boy' ? 'selected' : ''}`}
                  onClick={() => setGenderInput('boy')}
                >
                  <span className="pd-gender-emoji">👦</span>
                  <span>남자아이</span>
                </button>
                <button
                  className={`pd-gender-choice ${genderInput === 'girl' ? 'selected' : ''}`}
                  onClick={() => setGenderInput('girl')}
                >
                  <span className="pd-gender-emoji">👧</span>
                  <span>여자아이</span>
                </button>
              </div>
              <button className="pd-btn-primary" onClick={() => handleOnboardFinish(genderInput)} disabled={!genderInput}>시작하기</button>
              <button className="pd-onboard-back" onClick={() => setOnboardStep('name')}>← 이름 다시 입력</button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div className="pd-root">
        <div className="pd-loading"><Loader2 className="pd-spin" size={22} /></div>
      </div>
    );
  }

  const monthCells = buildMonthGrid(calYear, calMonth);
  const selectedEntry = selectedEntryKey ? data.entries[selectedEntryKey] : null;
  const entryCount = Object.keys(data.entries).filter(k => data.entries[k].diaryText).length;
  const msgsToday = todayEntry.messages || [];
  const hasPendingUserMsg = msgsToday.length > 0 && msgsToday[msgsToday.length - 1].role === 'user';

  return (
    <div className="pd-root">
      <div className="pd-phone">
        <header className="pd-header">
          <div className="pd-header-left">
            <Moon size={18} className="pd-moon-icon" />
            <div>
              <div className="pd-app-title">Dear, Today</div>
              {!editingName ? (
                <div className="pd-name-row">
                  <button className="pd-baby-name" onClick={() => { setNameInput(data.babyName); setEditingName(true); }}>
                    {data.babyName} <Pencil size={11} />
                  </button>
                  <button className="pd-gender-chip" onClick={cycleGender} title="아기 성별 (눌러서 바꾸기)">
                    {genderLabel(data.babyGender)}
                  </button>
                </div>
              ) : (
                <input
                  className="pd-name-edit"
                  autoFocus
                  value={nameInput}
                  onChange={e => setNameInput(e.target.value)}
                  onBlur={handleRenameSubmit}
                  onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) handleRenameSubmit(); }}
                />
              )}
            </div>
          </div>
          <div className="pd-header-right">
            <div className="pd-header-date">{formatNice(today)}</div>
            <button className="pd-privacy-btn" onClick={() => setShowPrivacy(true)}>
              <Settings size={12} /> 설정
            </button>
          </div>
        </header>

        <main className="pd-main" ref={scrollRef}>
          {view === 'chat' && (
            todayEntry.diaryText ? (
              <LetterCard babyName={data.babyName} dateLabel={formatNice(today)} text={todayEntry.diaryText} onBack={backToChat} />
            ) : (
              <div className="pd-chat">
                {msgsToday.length === 0 && (
                  <GreetingPicker babyName={data.babyName} onPick={startWithGreeting} />
                )}
                {(todayEntry.messages || []).map((m, i) => (
                  <div key={i} className={`pd-bubble-row ${m.role}`}>
                    <div className={`pd-bubble ${m.role}`}>
                      {m.content && <div>{m.content}</div>}
                    </div>
                  </div>
                ))}
                {sending && (
                  <div className="pd-bubble-row assistant">
                    <div className="pd-bubble assistant pd-typing"><span></span><span></span><span></span></div>
                  </div>
                )}
                {error && <div className="pd-error">{error}</div>}
              </div>
            )
          )}

          {view === 'calendar' && (
            <div className="pd-calendar">
              <div className="pd-cal-nav">
                <button className="pd-icon-btn" onClick={() => {
                  const m = calMonth - 1;
                  if (m < 0) { setCalMonth(11); setCalYear(y => y - 1); } else setCalMonth(m);
                }}><ChevronLeft size={18} /></button>
                <div className="pd-cal-title">{calYear}년 {calMonth + 1}월</div>
                <button className="pd-icon-btn" onClick={() => {
                  const m = calMonth + 1;
                  if (m > 11) { setCalMonth(0); setCalYear(y => y + 1); } else setCalMonth(m);
                }}><ChevronRight size={18} /></button>
              </div>
              <div className="pd-cal-grid pd-cal-weekdays">
                {WEEKDAYS.map(w => <div key={w} className="pd-cal-weekday">{w}</div>)}
              </div>
              <div className="pd-cal-grid">
                {monthCells.map((d, i) => {
                  if (!d) return <div key={i} className="pd-cal-cell empty" />;
                  const key = formatKey(d);
                  const hasEntry = !!(data.entries[key] && data.entries[key].diaryText);
                  const isToday = key === todayKey;
                  return (
                    <button
                      key={i}
                      className={`pd-cal-cell ${isToday ? 'today' : ''} ${hasEntry ? 'has-entry' : ''}`}
                      onClick={() => { if (hasEntry) setSelectedEntryKey(key); else if (isToday) setView('chat'); }}
                    >
                      <span className="pd-cal-daynum">{d.getDate()}</span>
                      {hasEntry && <Heart size={11} className="pd-cal-heart" fill="currentColor" />}
                    </button>
                  );
                })}
              </div>
              {entryCount === 0 && (
                <p className="pd-cal-empty">아직 쓴 편지가 없어.<br />오늘의 대화를 시작해볼까?</p>
              )}
            </div>
          )}
        </main>

        {view === 'chat' && !todayEntry.diaryText && (
          <div className="pd-composer">
            <textarea
              ref={textareaRef}
              className="pd-textarea"
              value={input}
              placeholder="오늘 있었던 일을 편하게 얘기해줘..."
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) { e.preventDefault(); sendMessage(); } }}
              rows={1}
            />
            <button className="pd-send-btn" onClick={sendMessage} disabled={sending || !input.trim()}>
              <Send size={16} />
            </button>
          </div>
        )}

        {view === 'chat' && !todayEntry.diaryText && hasPendingUserMsg && (
          <button
            className="pd-reply-btn"
            onClick={() => { if (textareaRef.current) textareaRef.current.blur(); requestReply(); }}
            disabled={sending}
          >
            {sending ? (<><Loader2 size={14} className="pd-spin" /> 답장 기다리는 중...</>) : (<><MessageCircle size={14} /> 답장 받기</>)}
          </button>
        )}

        {view === 'chat' && !todayEntry.diaryText && (todayEntry.messages || []).some(m => m.role === 'user') && (
          <button className="pd-finish-btn" onClick={generateDiary} disabled={generating}>
            {generating ? (<><Loader2 size={14} className="pd-spin" /> 편지를 쓰는 중...</>) : (<><Sparkles size={14} /> 오늘 편지 완성하기</>)}
          </button>
        )}

        <nav className="pd-nav">
          <button className={`pd-nav-btn ${view === 'chat' ? 'active' : ''}`} onClick={() => setView('chat')}>
            <MessageCircle size={18} /><span>대화</span>
          </button>
          <button className={`pd-nav-btn ${view === 'calendar' ? 'active' : ''}`} onClick={() => setView('calendar')}>
            <CalendarIcon size={18} /><span>캘린더</span>
          </button>
        </nav>
      </div>

      {selectedEntry && (
        <div className="pd-modal-backdrop" onClick={() => setSelectedEntryKey(null)}>
          <div className="pd-modal" onClick={e => e.stopPropagation()}>
            <button className="pd-modal-close" onClick={() => setSelectedEntryKey(null)}><X size={16} /></button>
            <LetterCard babyName={data.babyName} dateLabel={formatNice(parseKey(selectedEntryKey))} text={selectedEntry.diaryText} />
          </div>
        </div>
      )}

      {showPrivacy && (
        <div className="pd-modal-backdrop" onClick={() => { setShowPrivacy(false); setConfirmDelete(false); setConfirmWithdraw(false); }}>
          <div className="pd-modal" onClick={e => e.stopPropagation()}>
            <button className="pd-modal-close" onClick={() => { setShowPrivacy(false); setConfirmDelete(false); setConfirmWithdraw(false); }}><X size={16} /></button>
            <div className="pd-privacy-panel">
              <div className="pd-privacy-icon"><Settings size={20} /></div>
              <h2 className="pd-privacy-title">설정</h2>
              {user && (
                <div className="pd-account-row">
                  <span className="pd-account-info">
                    {user.email || user.displayName || '로그인됨'}
                    {user.provider !== 'local' && <span className="pd-account-badge">{user.provider === 'google' ? 'Google' : user.provider === 'kakao' ? 'Kakao' : user.provider}</span>}
                  </span>
                  <button className="pd-logout-btn" onClick={handleLogout}>로그아웃</button>
                </div>
              )}
              <div className="pd-tone-setting">
                <p className="pd-tone-label">말투</p>
                <div className="pd-tone-options">
                  {TONE_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      className={`pd-tone-option ${!data.customTone && (data.tone || 'plain') === opt.value ? 'selected' : ''}`}
                      onClick={() => setTone(opt.value)}
                    >
                      <span className="pd-tone-option-name">{opt.label}</span>
                      <span className="pd-tone-option-desc">{opt.desc}</span>
                    </button>
                  ))}
                </div>
                {data.customTone ? (
                  <div className="pd-tone-example pd-tone-example-custom">
                    <span className="pd-tone-example-label">직접 입력한 말투가 적용돼요</span>
                    <p className="pd-tone-example-text">"{data.customTone}"</p>
                  </div>
                ) : (
                  <div className="pd-tone-example">
                    <span className="pd-tone-example-label">예시</span>
                    <p className="pd-tone-example-text">
                      {(TONE_OPTIONS.find(o => o.value === (data.tone || 'plain')) || TONE_OPTIONS[0]).example}
                    </p>
                  </div>
                )}
                <div className="pd-tone-custom">
                  <input
                    className="pd-input"
                    value={customInput}
                    onChange={e => setCustomInput(e.target.value)}
                    onBlur={commitCustomTone}
                    onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) e.target.blur(); }}
                    placeholder="원하는 말투를 직접 적어도 돼요"
                    maxLength={200}
                  />
                  <p className="pd-tone-custom-hint">직접 적으면 위 선택보다 우선 적용돼요. 비우면 선택한 말투로 돌아가요.</p>
                </div>
              </div>
              <div className="pd-tone-setting">
                <p className="pd-tone-label">편지 길이</p>
                <div className="pd-tone-options">
                  {LENGTH_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      className={`pd-tone-option ${(data.letterLength || 'medium') === opt.value ? 'selected' : ''}`}
                      onClick={() => setLetterLength(opt.value)}
                    >
                      <span className="pd-tone-option-name">{opt.label}</span>
                      <span className="pd-tone-option-desc">{opt.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
              <ul className="pd-privacy-text">
                <li>작성하신 대화와 일기는 본인 계정에만 연결되어 안전하게 보관돼요. 다른 분은 볼 수 없어요.</li>
                <li>일기를 완성할 때 대화 내용이 AI에게 전달돼요. 민감한 정보는 되도록 적게 남기시는 걸 권해드려요.</li>
                <li>언제든지 아래에서 저장된 일기를 모두 삭제하거나, 회원 탈퇴로 계정까지 완전히 지우실 수 있어요.</li>
              </ul>
              {!confirmDelete ? (
                <button className="pd-btn-danger" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={13} /> 저장된 모든 일기 삭제
                </button>
              ) : (
                <div className="pd-privacy-confirm">
                  <p>정말 모든 일기를 삭제하시겠어요? 삭제하면 되돌릴 수 없어요.</p>
                  <div className="pd-privacy-actions">
                    <button className="pd-btn-secondary" onClick={() => setConfirmDelete(false)}>취소</button>
                    <button className="pd-btn-danger" onClick={deleteAllEntries}>삭제할게요</button>
                  </div>
                </div>
              )}

              <div className="pd-help-setting">
                <p className="pd-tone-label">도움받기</p>
                <HelpList />
                <p className="pd-help-disclaimer">{HELP_DISCLAIMER}</p>
              </div>

              <div className="pd-withdraw">
                {!confirmWithdraw ? (
                  <button className="pd-withdraw-link" onClick={() => { setConfirmWithdraw(true); setWithdrawInput(''); setWithdrawError(''); }}>
                    회원 탈퇴
                  </button>
                ) : (
                  <div className="pd-privacy-confirm">
                    <p>탈퇴하시면 계정과 지금까지의 모든 대화·편지가 영구 삭제돼요. 삭제된 내용은 되돌릴 수 없어요.</p>
                    <input
                      className="pd-input"
                      type={user && user.provider === 'local' ? 'password' : 'text'}
                      value={withdrawInput}
                      onChange={e => setWithdrawInput(e.target.value)}
                      placeholder={user && user.provider === 'local' ? '비밀번호를 입력해주세요' : '확인을 위해 "탈퇴"라고 입력해주세요'}
                      autoComplete={user && user.provider === 'local' ? 'current-password' : 'off'}
                    />
                    {withdrawError && <p className="pd-withdraw-error">{withdrawError}</p>}
                    <div className="pd-privacy-actions">
                      <button className="pd-btn-secondary" onClick={() => setConfirmWithdraw(false)} disabled={withdrawing}>취소</button>
                      <button className="pd-btn-danger" onClick={handleWithdraw} disabled={withdrawing || !withdrawInput.trim()}>
                        {withdrawing ? '처리 중…' : '탈퇴할게요'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}

    </div>
  );
}

// 도움 연락처 목록 (탭하면 전화 연결). 위기 모달과 설정에서 공용으로 씀.
function HelpList() {
  return (
    <div className="pd-help-list">
      {HELP_RESOURCES.map(r => (
        <a key={r.number} className="pd-help-item" href={`tel:${r.number.replace(/-/g, '')}`}>
          <span className="pd-help-info">
            <span className="pd-help-name">{r.label}</span>
            {r.note && <span className="pd-help-note">{r.note}</span>}
          </span>
          <span className="pd-help-call"><Phone size={13} /> {r.number}</span>
        </a>
      ))}
    </div>
  );
}

// 위기 감지 시 뜨는 도움 안내 모달.
function HelpModal({ onClose }) {
  return (
    <div className="pd-modal-backdrop" onClick={onClose}>
      <div className="pd-modal" onClick={e => e.stopPropagation()}>
        <button className="pd-modal-close" onClick={onClose}><X size={16} /></button>
        <div className="pd-help-panel">
          <div className="pd-help-icon"><LifeBuoy size={22} /></div>
          <h2 className="pd-help-title">혼자가 아니에요</h2>
          <p className="pd-help-lead">많이 힘드셨죠. 지금 바로 이야기 나눌 수 있는 곳이 있어요. 아래를 누르면 전화가 연결돼요.</p>
          <HelpList />
          <p className="pd-help-disclaimer">{HELP_DISCLAIMER}</p>
        </div>
      </div>
    </div>
  );
}

// 로그인/회원가입 화면 — 이메일, 구글, 카카오 세 가지 방식.
function AuthScreen({ providers, onAuthed }) {
  const [mode, setMode] = useState('login'); // 'login' | 'signup'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // OAuth 콜백이 실패하면 ?auth_error=... 로 돌아옴. 메시지로 보여주고 주소는 깔끔히 정리.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const err = p.get('auth_error');
    if (err === 'google') setError('구글 로그인에 실패했어. 다시 시도해줘.');
    else if (err === 'kakao') setError('카카오 로그인에 실패했어. 다시 시도해줘.');
    else if (err === 'state') setError('로그인 세션이 만료됐어. 다시 시도해줘.');
    if (err) window.history.replaceState({}, '', window.location.pathname);
  }, []);

  const submit = async () => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const u = mode === 'signup'
        ? await emailSignup(email.trim(), password, displayName.trim())
        : await emailLogin(email.trim(), password);
      await onAuthed(u);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const social = (name) => {
    if (!providers[name]) {
      setError(name === 'google' ? '구글 로그인은 아직 설정 중이야.' : '카카오 로그인은 아직 설정 중이야.');
      return;
    }
    window.location.href = `/api/auth/${name}`;
  };

  const onEnter = (e) => { if (e.key === 'Enter' && !isImeComposing(e)) submit(); };

  return (
    <div className="pd-root">
      <div className="pd-onboard">
        <div className="pd-onboard-moon"><Moon size={28} /></div>
        <h1 className="pd-title">Dear, Today</h1>
        <p className="pd-sub">아가에게 쓰는 하루 이야기</p>
        <div className="pd-onboard-card">
          <div className="pd-auth-tabs">
            <button className={`pd-auth-tab ${mode === 'login' ? 'active' : ''}`} onClick={() => { setMode('login'); setError(''); }}>로그인</button>
            <button className={`pd-auth-tab ${mode === 'signup' ? 'active' : ''}`} onClick={() => { setMode('signup'); setError(''); }}>회원가입</button>
          </div>
          <input className="pd-input" type="email" autoComplete="email" placeholder="이메일" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={onEnter} />
          <input className="pd-input" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} placeholder="비밀번호 (8자 이상)" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={onEnter} />
          {mode === 'signup' && (
            <input className="pd-input" placeholder="닉네임 (선택)" value={displayName} onChange={e => setDisplayName(e.target.value)} onKeyDown={onEnter} />
          )}
          {error && <div className="pd-auth-error">{error}</div>}
          <button className="pd-btn-primary" onClick={submit} disabled={busy}>
            {busy ? '잠시만...' : (mode === 'signup' ? '가입하고 시작하기' : '로그인')}
          </button>
          <div className="pd-auth-divider"><span>또는</span></div>
          <button className="pd-social pd-social-google" onClick={() => social('google')}>
            <span className="pd-social-mark">G</span> 구글로 계속하기
          </button>
          <button className="pd-social pd-social-kakao" onClick={() => social('kakao')}>
            <span className="pd-social-mark">K</span> 카카오로 계속하기
          </button>
        </div>
      </div>
    </div>
  );
}

function GreetingPicker({ babyName, onPick }) {
  const [custom, setCustom] = useState('');
  const name = babyName || '아기';
  const options = [
    `${withTopicParticle(name)} 오늘 하루 어땠어?`,
    '아침부터 차근차근 얘기해볼까? 오늘 잘 잤어?',
    '오늘 제일 기억에 남는 순간 있었어?',
    '오늘 좀 힘들었지? 무슨 일 있었어?'
  ];
  const submitCustom = () => {
    const text = custom.trim();
    if (text) onPick(text);
  };
  return (
    <div className="pd-greeting-picker">
      <p className="pd-greeting-label">오늘은 어떤 얘기부터 할까? 친구의 첫 질문을 골라줘</p>
      {options.map(opt => (
        <button key={opt} className="pd-greeting-card" onClick={() => onPick(opt)}>{opt}</button>
      ))}
      <div className="pd-greeting-custom">
        <input
          className="pd-input"
          value={custom}
          onChange={e => setCustom(e.target.value)}
          placeholder="원하는 첫 질문을 직접 써도 돼"
          onKeyDown={e => { if (e.key === 'Enter' && !isImeComposing(e)) submitCustom(); }}
        />
        <button className="pd-greeting-custom-btn" onClick={submitCustom} disabled={!custom.trim()}>시작</button>
      </div>
    </div>
  );
}

function LetterCard({ babyName, dateLabel, text, onBack }) {
  return (
    <div className="pd-letter">
      <div className="pd-letter-seal"><Heart size={14} fill="currentColor" /></div>
      <div className="pd-letter-date">{dateLabel}</div>
      <div className="pd-letter-body">{text}</div>
      {onBack && <button className="pd-letter-back" onClick={onBack}>다시 대화하기</button>}
    </div>
  );
}
