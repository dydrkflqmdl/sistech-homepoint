// 휴대폰(767px 이하) 아래 창(목록·상세 정보) 높이 조절 바. 지도와 아래 창 사이의 손잡이(#sheet-handle)를 위아래로 끈다.
// 끄는 동안에는 지도 칸을 화면 끝까지 늘려 둔 채 아래 창이 지도를 덮으며 움직인다(지도를 다시 그리지 않아 부드럽다).
// 손을 떼면 지도 칸을 창 위 끝까지로 한 번만 맞춘다. 카카오 로고·저작권 표시가 창에 가려지지 않고, 고른 핀이 보이는
// 지도 가운데에 온다. 지도 칸 크기를 바꿀 때 보이던 지도는 제자리(map-ui.js resizeMapKeepingTop).
// 정한 높이는 지도 칸의 비율로 이 브라우저에 기억한다. 손잡이를 두 번 누르면(또는 Enter) 기본값(지도 42%)으로.
// 키보드: ↑ 창을 키움, ↓ 창을 줄임(5%씩), Home 창 최대, End 창 최소. 넓은 화면에서는 CSS가 손잡이를 숨긴다.
// 손잡이 하나는 attachSheet()로 붙인다(같은 코드로 여럿). 홈 포인트 화면의 손잡이는 이 파일을 불러오면 붙는다.
import { $ } from './dom.js';
import { readStorage, writeStorage } from './state.js';
import { homeMap } from './map-ui.js';

const DEFAULT_RATIO = 0.42;
// 지도 칸 최소 높이(지도 종류 버튼·카카오 로고가 들어감)와 아래 창 최소 높이(손잡이 + 검색 칸). styles.css의 clamp와 같다.
const MIN_MAP = 72;
const MIN_SHEET = 160;
const STEP = 0.05;
// 이만큼(px) 움직여야 끌기로 본다. 그 전에 떼면 누르기(두 번 누르기 판단).
const DRAG_THRESHOLD = 4;
const DOUBLE_TAP_MS = 350;

const narrow = matchMedia('(max-width: 767px)');

/**
 * 지도 칸과 아래 창 사이 손잡이 하나를 붙인다.
 * @param {object} opts
 * @param {HTMLElement} opts.handle    손잡이(role=separator, tabindex=0, aria-valuemin/max는 HTML에)
 * @param {HTMLElement} opts.layout    지도 칸 + 아래 창을 담은 칸. 높이 비율을 CSS 변수 --map-h, 끄는 동안 --sheet-top으로 받는다.
 * @param {HTMLElement} opts.mapArea   지도 칸(aria-valuenow 계산용)
 * @param {HTMLElement} opts.dragClassTarget  끄는 동안 .sheet-dragging을 붙일 요소(홈은 .app). CSS가 이 클래스로 덮기 모드를 켠다.
 * @param {(apply: () => void) => void} opts.resize  칸 크기를 바꾸는 함수를 받아 지도를 제자리에 두며 실행(mapView.resizeKeepingTop)
 * @param {string} opts.storageKey     높이 비율을 기억할 localStorage 키(지도마다 따로)
 * @returns {{ setRatio: (ratio: number, opts?: { save?: boolean }) => void }}
 */
export function attachSheet({ handle, layout, mapArea, dragClassTarget, resize, storageKey }) {
  const saved = Number(readStorage(storageKey));
  let ratio = saved > 0 && saved < 1 ? saved : DEFAULT_RATIO;

  // 지금 화면 높이에서 허용되는 지도 칸 비율.
  function bounds() {
    const h = layout.getBoundingClientRect().height;
    if (h <= MIN_MAP + MIN_SHEET) return { min: 0, max: 1, h };
    return { min: MIN_MAP / h, max: (h - MIN_SHEET) / h, h };
  }

  const writeRatio = () => layout.style.setProperty('--map-h', `${(ratio * 100).toFixed(2)}%`);

  // 화면 읽기 프로그램용 값: 지도 칸이 차지하는 비율(%).
  function syncAria() {
    const h = layout.getBoundingClientRect().height;
    const now = h > 0 ? Math.round((mapArea.getBoundingClientRect().height / h) * 100) : Math.round(ratio * 100);
    handle.setAttribute('aria-valuenow', String(now));
    handle.setAttribute('aria-valuetext', `지도 ${now}%, 목록 ${100 - now}%`);
  }

  function setSheetRatio(next, { save = true } = {}) {
    const { min, max } = bounds();
    ratio = Math.min(max, Math.max(min, next));
    if (save) writeStorage(storageKey, ratio.toFixed(4));
    resize(writeRatio);
    syncAria();
  }

  // ── 끌기 ──
  let drag = null;
  let lastTap = 0;
  let frame = 0;

  handle.addEventListener('pointerdown', (e) => {
    if (!narrow.matches || e.button !== 0 || drag) return;
    e.preventDefault();
    handle.setPointerCapture?.(e.pointerId);
    const box = layout.getBoundingClientRect();
    drag = { id: e.pointerId, startY: e.clientY, startTop: mapArea.getBoundingClientRect().height, height: box.height, moved: false, top: null };
  });

  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      layout.style.setProperty('--sheet-top', `${drag.startTop}px`);
      // 끄는 동안: 지도 칸을 아래 끝까지 늘려 두고(여기서 한 번만 다시 그림) 아래 창이 그 위를 덮으며 움직인다.
      resize(() => dragClassTarget.classList.add('sheet-dragging'));
    }
    const { min, max } = bounds();
    drag.top = Math.min(max * drag.height, Math.max(min * drag.height, drag.startTop + dy));
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (drag?.top != null) layout.style.setProperty('--sheet-top', `${drag.top}px`);
      });
    }
  });

  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) {
      // 누르기: 두 번 누르면 기본 높이로.
      const now = e.timeStamp;
      if (now - lastTap < DOUBLE_TAP_MS) {
        lastTap = 0;
        setSheetRatio(DEFAULT_RATIO);
      } else lastTap = now;
      return;
    }
    cancelAnimationFrame(frame);
    frame = 0;
    ratio = (d.top ?? d.startTop) / d.height;
    writeStorage(storageKey, ratio.toFixed(4));
    // 손을 떼면: 지도 칸을 창 위 끝까지로 한 번만 맞춘다(보이던 지도는 제자리).
    resize(() => {
      writeRatio();
      dragClassTarget.classList.remove('sheet-dragging');
      layout.style.removeProperty('--sheet-top');
    });
    syncAria();
  }
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  // 손잡이 위에서 휴대폰이 화면을 스크롤하거나 길게 누름 메뉴를 띄우지 않게 한다(CSS touch-action: none과 함께).
  handle.addEventListener('contextmenu', (e) => e.preventDefault());

  // ── 키보드 ──
  handle.addEventListener('keydown', (e) => {
    const { min, max } = bounds();
    const next = { ArrowUp: ratio - STEP, ArrowDown: ratio + STEP, Home: min, End: max, Enter: DEFAULT_RATIO, ' ': DEFAULT_RATIO }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setSheetRatio(next);
  });

  writeRatio();
  syncAria();
  // 화면 크기가 바뀌면(돌림·주소창) 비율은 그대로 두고 화면 읽기 값만 다시 잰다. 넓은 화면으로 가면 끌던 것을 끝낸다.
  window.addEventListener('resize', syncAria);
  narrow.addEventListener('change', () => {
    if (!drag) return;
    drag = null;
    dragClassTarget.classList.remove('sheet-dragging');
    layout.style.removeProperty('--sheet-top');
  });

  return { setRatio: setSheetRatio };
}

// 홈 포인트 화면. 저장 키 'sheetMapRatio'는 예전 그대로.
export const { setRatio: setSheetRatio } = attachSheet({
  handle: $('#sheet-handle'),
  layout: $('.layout'),
  mapArea: $('#map-area'),
  dragClassTarget: $('.app'),
  resize: homeMap.resizeKeepingTop,
  storageKey: 'sheetMapRatio',
});
