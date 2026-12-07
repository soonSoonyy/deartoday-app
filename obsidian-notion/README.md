# 옵시디언을 노션처럼 꾸미기

## 1. 스니펫 넣기 (안드로이드)

볼트 경로: `/storage/emulated/0/Documents/soonyys`

1. `notion-style.css` 파일을 다운로드합니다.
2. 아래 위치에 복사합니다 (폴더가 없으면 만드세요):
   ```
   /storage/emulated/0/Documents/soonyys/.obsidian/snippets/notion-style.css
   ```
   - `.obsidian`은 숨김 폴더입니다. 파일 관리자에서 **"숨김 파일 표시"**를 켜야 보입니다.
     (Material Files, Solid Explorer 등 앱 추천)
3. Obsidian → **설정 → 모양(Appearance)** → 맨 아래 **CSS 스니펫**
   - 새로고침 아이콘 누르기 → `notion-style` 토글 켜기
4. 같은 화면에서 **테마는 "기본(Default)"** 으로 두는 걸 권장합니다.

## 2. Obsidian Sync로 다른 기기에도 적용

설정 → **동기화(Sync)** → 다음 항목 켜기:
- **활성 CSS 스니펫 (Active CSS snippets)**
- **모양 설정 (Appearance settings)**

그러면 PC에서 한 번만 넣어도 폰에 자동 반영됩니다 (반대도 마찬가지).

## 3. 노션 느낌을 더 내는 플러그인 (선택)

| 플러그인 | 효과 |
|---|---|
| **Iconize** | 파일/폴더 앞에 이모지·아이콘 (노션 페이지 아이콘처럼) |
| **Banners** 또는 **Pixel Banner** | 페이지 상단 커버 이미지 |
| **Dataview** / 기본 **Bases** | 노션 데이터베이스처럼 표·보드 뷰 |
| **Kanban** | 노션 보드 뷰 |
| **Slash commands** (기본 내장) | 설정 → 코어 플러그인 → "슬래시 명령" 켜면 `/` 입력으로 블록 삽입 |

## 4. 노션식 콜아웃 쓰는 법

```markdown
> [!note] 💡 메모
> 노션 콜아웃처럼 회색/파란 박스로 보입니다.

> [!tip] ✅ 완료
> 초록 박스

> [!warning] ⚠️ 주의
> 주황 박스
```

## 5. 새 노트를 자동으로 노션 페이지처럼 만들기 (Templater)

새 노트를 만들면 아이콘, 태그, 상태, 생성일 속성이 자동으로 들어갑니다.

1. 설정 → 커뮤니티 플러그인 → **Templater** 설치 후 활성화
2. Obsidian에서 `_templates` 폴더를 만들고, 그 안에 `노션 기본` 노트를 만든 뒤
   `_templates/노션 기본.md` 내용을 그대로 붙여넣기
3. Templater 설정:
   - **Template folder location**: `_templates`
   - **Trigger Templater on new file creation**: 켜기
   - **Enable folder templates**: 켜기 → **Add new folder template**
     → 폴더 `/`, 템플릿 `_templates/노션 기본.md`
4. 설정 → 편집기 → **문서 내 속성(Properties in document)**: `표시(Visible)`
5. (선택) **Iconize** 설정 → Frontmatter 사용 켜기, 키를 `icon`으로
   → 파일 목록에 노트 아이콘이 표시됩니다.
