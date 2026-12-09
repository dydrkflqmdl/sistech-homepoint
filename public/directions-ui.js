// 길찾기 단추: 상세 카드에 카카오맵·네이버지도·카카오내비·티맵 4개를 바로 둔다. 누르면 그 앱의 자동차 길찾기를 연다.
// 상세 카드는 원격 변경으로 자주 새로 그려지므로, 단추는 그릴 때마다 새로 만들고 목적지(이름·위경도)는 그린 장소에서 복사해 둔다.
// 휴대폰이 아니면(PC) 카카오내비·티맵은 쓸 수 없어 꺼 두고, 묶음 아래 한 줄로 이유를 알려 준다.
import { h, toast } from './dom.js';
import { config, hooks } from './state.js';
import { logCause } from './api.js';
import { needsPhone, openRoute, platformOf, preloadKakaoNavi, ROUTE_APPS } from './directions.js';

// 카카오내비 SDK는 휴대폰에서 장소 상세를 처음 그릴 때 한 번만 불러오기 시작한다(쓸 수 없는 PC에서는 받지 않는다).
// 못 받아도 눌렀을 때 다시 시도하고 그때 알린다(directions.js).
let preloaded = false;

// 앱이 안 열린 것 같을 때(1.5초 뒤에도 화면 그대로) 묶음 아래에 보여 줄 안내: null 또는 { placeId, appId, platform, url, rerender }.
// rerender는 그 묶음을 부른 화면이 다시 그리는 함수다(홈 포인트 상세 카드와 답사 탭이 함께 쓴다).
let routeHelp = null;

// 안내를 지우고, 화면에 떠 있었으면 다시 그린다.
function clearHelp() {
  if (!routeHelp) return;
  const { rerender } = routeHelp;
  routeHelp = null;
  rerender();
}

// 안내가 뜬 뒤 사용자가 앱을 열어 페이지가 숨겨지면 안내를 지운다(돌아왔을 때 남아 있지 않게). 리스너는 한 번만 건다.
let watching = false;
function watchHidden() {
  if (watching) return;
  watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearHelp();
  });
}

// 앱을 누르면 연다. 카카오내비는 SDK가 아직 오는 중일 수 있어 끝나는 대로 열리고, 못 열면 알림으로 알린다.
async function choose(appId, place, rerender) {
  clearHelp(); // 이전 안내 제거
  watchHidden();
  try {
    await openRoute(appId, place, {
      kakaoKey: config.kakaoJsKey,
      onNotOpened: ({ platform, url }) => {
        if (!url) return;
        routeHelp = { placeId: place.id, appId, platform, url, rerender };
        rerender();
      },
    });
  } catch (err) {
    logCause(`길찾기(${appId})를 열지 못했습니다.`, err);
    toast(appId === 'kakaonavi' ? '카카오내비를 열지 못했습니다. 잠시 뒤 다시 눌러 주세요.' : '길찾기를 열지 못했습니다. 잠시 뒤 다시 눌러 주세요.');
  }
}

// "앱이 열리지 않으면 [링크]" 한 줄. 링크를 누르면 안내는 지운다(기본 동작은 막지 않는다).
function helpLine({ appId, platform, url, rerender }) {
  const text = appId === 'tmap' ? `${platform === 'ios' ? '앱스토어' : '플레이스토어'}에서 티맵 받기` : '웹에서 길찾기 열기';
  return h(
    'p',
    { class: 'route-help', role: 'status' },
    '앱이 열리지 않으면 ',
    h('a', { href: url, target: '_blank', rel: 'noopener', onclick: () => { routeHelp = null; setTimeout(rerender, 0); } }, text),
  );
}

// 길찾기 묶음(단추 4개 + PC 안내 한 줄)을 만든다. p는 { id, name, lat, lng }(id는 안내가 어느 묶음 것인지 가르는 값, 화면마다 겹치지 않게).
// 기본은 홈 포인트 상세 카드용이다. 다른 화면(답사 탭)은 rerender(안내가 뜨고 질 때 그 묶음을 다시 그림)와 안내 글 id(noteId)를 넘긴다.
// iconOnly(답사 탭): 앱 이름 글자 없이 아이콘만 한 줄로 보인다. 이름은 aria-label·title이 맡고(묶음 이름은 "주소 길찾기"), PC 안내 글은 sr-only, 아이콘 이미지는 줄이 많아 loading=lazy다.
export function routeActions(p, { rerender = () => hooks.renderKeepingInput?.(), noteId = 'route-note', iconOnly = false } = {}) {
  const place = { id: p.id, name: p.name, lat: p.lat, lng: p.lng };
  const platform = platformOf();
  if (!preloaded && !needsPhone('kakaonavi', platform)) {
    preloaded = true;
    preloadKakaoNavi();
  }
  const anyPhoneOnly = ROUTE_APPS.some((app) => needsPhone(app.id, platform));
  const apps = ROUTE_APPS.map((app) => {
    const phoneOnly = needsPhone(app.id, platform);
    return h(
      'button',
      {
        type: 'button',
        class: iconOnly ? 'btn route-app icon-only' : 'btn route-app',
        'data-app': app.id,
        disabled: phoneOnly,
        'aria-describedby': phoneOnly ? noteId : null,
        'aria-label': iconOnly ? app.label : null,
        title: iconOnly ? (phoneOnly ? `${app.label}: 휴대폰에서만 열 수 있습니다` : app.label) : null,
        onclick: () => choose(app.id, place, rerender),
      },
      // 앱 이름 글자가 단추 이름이므로 아이콘은 꾸밈(alt="")이다.
      h('img', { class: 'route-icon', src: app.icon, alt: '', width: iconOnly ? 32 : 24, height: iconOnly ? 32 : 24, decoding: 'async', loading: iconOnly ? 'lazy' : null }),
      !iconOnly && app.label,
    );
  });
  return [
    h('div', { class: iconOnly ? 'route-actions icons' : 'route-actions', role: 'group', 'aria-label': iconOnly ? `${p.name} 길찾기` : '길찾기' }, apps),
    // iconOnly(줄이 많은 화면)는 안내를 줄마다 보이지 않고 화면 읽기용으로만 두며, 눈에 보이는 안내 한 줄은 그 화면이 따로 둔다.
    anyPhoneOnly && h('p', { id: noteId, class: iconOnly ? 'route-note sr-only' : 'route-note' }, '카카오내비·티맵은 휴대폰에서만 열 수 있습니다.'),
    routeHelp?.placeId === place.id && helpLine(routeHelp),
  ];
}
