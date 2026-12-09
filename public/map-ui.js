// 카카오 지도: SDK 불러오기·실패 안내·다시 불러오기, 핀(바뀐 것만 고침), 배경 지도·지적편집도 버튼, 영역 맞추기, 좁은 높이에서 지도 접기.
// 지도 하나는 createMapView()로 만든다(같은 코드로 지도를 여럿). 홈 포인트 지도는 homeMap이고 startMap 등 예전 export는 그것으로 이어진다.
import { $, fill, focusDetailTitle, h, refocus, toast } from './dom.js';
import { config, hooks, placeColor, readStorage, state, writeStorage } from './state.js';
import { colorLabel } from './palette.js';
import { missionProgress } from './mission.js';

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MAP_FAILED_MESSAGE = '지도를 불러오지 못했습니다. 인터넷이 약하면 목록과 길찾기는 그대로 쓸 수 있습니다.';

const KAKAO_SDK_TIMEOUT_MS = 15000;
// SDK 주소(sdk.js)는 키가 틀려도 정상으로 내려오는 경우가 있어, 지도 모듈(kakao.maps.load)이 끝내 안 오면 실패로 본다.
// 다시 부르면 앞서 넣은 <script>를 지우고 새로 받는다(앞 시도에서 늦게라도 받아졌으면 그것을 쓴다).
function loadKakaoSdk(key) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('timeout')), KAKAO_SDK_TIMEOUT_MS);
    function ok(maps) {
      clearTimeout(timer);
      resolve(maps);
    }
    function fail(err) {
      clearTimeout(timer);
      reject(err);
    }
    const ready = () => {
      try {
        window.kakao.maps.load(() => ok(window.kakao.maps));
      } catch (err) {
        fail(err);
      }
    };
    // 자동 점검은 가짜 SDK를 먼저 심어 두므로, 이미 있으면 진짜를 불러오지 않는다.
    if (window.kakao?.maps) {
      ready();
      return;
    }
    document.getElementById('kakao-sdk')?.remove();
    const script = document.createElement('script');
    script.id = 'kakao-sdk';
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&autoload=false&libraries=services`;
    script.onload = () => (window.kakao?.maps ? ready() : fail(new Error('no kakao.maps')));
    script.onerror = () => fail(new Error('load error'));
    document.head.append(script);
  });
}

// 지도가 둘이어도 SDK는 한 번만 받는다(동시에 부르면 서로의 <script>를 지우지 않게). 실패하면 다음 시도에서 새로 받는다.
let sdkLoading = null;
function loadKakaoSdkOnce(key) {
  sdkLoading ??= loadKakaoSdk(key).catch((err) => {
    sdkLoading = null;
    throw err;
  });
  return sdkLoading;
}

// 배경 지도 3가지 + 지적편집도(필지 경계) 겹치기. 고른 값은 다음 접속 때도 쓴다.
// 저장 키는 모든 지도가 같이 쓴다(사람의 취향이라 지도마다 따로 고르게 하지 않음). 이미 열린 다른 지도는 다음 접속부터 따른다.
const BASE_LAYERS = {
  map: { label: '지도', type: 'ROADMAP' },
  satellite: { label: '위성', type: 'SKYVIEW' },
  hybrid: { label: '하이브리드', type: 'HYBRID' },
};
const BASE_LAYER_STORAGE_KEY = 'baseLayer';
const CADASTRAL_STORAGE_KEY = 'cadastral';

// 현위치: 누를 때 한 번만 읽는다. 좌표는 지도에만 그리고 어디에도 보내거나 저장하거나 기록하지 않는다.
const LOCATE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/><path d="M12 1v5M12 18v5M1 12h5M18 12h5"/></svg>';
// h()는 문자열을 글자로만 넣으므로(html 속성 없음) 아이콘은 직접 innerHTML로 넣는다. 고정된 SVG라 사용자 값이 섞이지 않는다.
function locateIcon() {
  const icon = h('span', { class: 'locate-icon', 'aria-hidden': 'true' });
  icon.innerHTML = LOCATE_ICON;
  return icon;
}
const INITIAL_CENTER = [36.4, 127.9];
const INITIAL_LEVEL = 10;
const LOCATE_MAX_ACCURACY_M = 2000;
const LOCATE_LEVEL = 4;

// 멀리서 보면 메모 글씨가 서로 겹치므로, 이만큼 멀어지면 선택한 장소의 메모만 보여 준다.
// 카카오 지도 단계는 숫자가 클수록 멀다(1이 가장 가까움). 7단계쯤이 예전(Leaflet) 12배율과 비슷하다.
const MEMO_LABEL_MAX_LEVEL = 6;
// 장소 이름은 8단계(축척 2km)까지 가까이 오면 핀 위에 보인다. 선택한 핀도 같은 규칙이다.
const NAME_LABEL_MAX_LEVEL = 8;

/**
 * 지도 하나를 만든다(카카오 지도·핀·지도 버튼·현위치·영역 맞추기). 홈 포인트 지도(#map)는 이 함수로 만든 homeMap이다.
 * 만들기만 하고 SDK는 부르지 않는다. 화면에 낼 때 start()를 부른다. 준비 전에 부른 render·fit은 준비되면 반영한다.
 *
 * @param {object} opts
 * @param {HTMLElement} opts.el    카카오 지도를 그릴 칸(통째로 쓴다). 불러오는 중·실패 안내도 여기에 나온다.
 *                                 줌에 따라 이 칸에 .hide-memo·.hide-names 클래스가 붙는다(CSS가 이름표·말풍선을 숨김).
 * @param {HTMLElement} opts.area  지도 버튼(배경 지도·필지·현위치)을 겹쳐 붙일 칸(position:relative, 보통 el의 부모).
 * @param {(item: object, selected: boolean) => { html: string, label: string, title: string }} opts.pin
 *   핀 모양. html은 .pin 안에 넣을 innerHTML(사용자 값은 직접 이스케이프), label은 aria-label, title은 마우스를 올렸을 때 글.
 *   핀 요소의 클래스(pin / pin selected)·role=button·tabindex·data-id·쌓는 순서는 지도가 맡는다. 바뀐 값만 DOM에 쓴다.
 * @param {(id: *, opts?: { pan: true }) => void} opts.onSelect
 *   핀을 골랐을 때. 클릭은 opts 없이, 핀에 초점을 둔 채 Enter·Space는 { pan: true }로 부른다. 지도를 옮기려면 panTo를 직접.
 * @param {string} [opts.idPrefix='']  버튼 id 앞말. 홈은 ''(#map-retry·#locate-btn). 두 번째 지도는 'survey-'처럼 겹치지 않게.
 * @param {(state: string) => void} [opts.onState]  상태가 바뀔 때 알림.
 *
 * 돌려주는 인스턴스:
 *   state                    'idle' → 'loading' → 'ready' | 'failed'(start()로 다시) | 'nokey'
 *   start()                  SDK를 (다시) 불러 지도를 만든다. loading·ready·nokey면 아무것도 안 한다.
 *   render(items, selectedId)  핀을 items(각각 id·lat·lng)에 맞춘다. 없어진 id는 지우고 바뀐 것만 고친다.
 *   fit(items)               모두 보이게 맞춘다(하나면 3단계에서 멈춤). 준비 전이면 준비 뒤에.
 *   panTo(item)              그 자리로 옮긴다(멀면 4단계까지 다가감).
 *   resizeKeepingTop(apply)  apply()로 칸 크기를 바꾸되 보이던 지도는 위 끝 기준 제자리에.
 *   reset()                  현위치 표시를 지우고 처음 중심·레벨로 돌린다(다른 사람이 로그인할 때). 핀은 render가 맡는다.
 *   relayout()               숨겨져 있던(display:none 등) 칸이 다시 보일 때 부른다. 카카오 지도에 칸 크기를 다시 읽힌다.
 */
export function createMapView({ el, area, pin, onSelect, idPrefix = '', onState }) {
  // 카카오맵 SDK는 키를 받아 비동기로 불러오므로, 지도가 준비되기 전에도 목록·상세 정보는 먼저 그린다.
  // 준비 전에 들어온 핀 그리기·영역 맞추기는 미뤄 두었다가 준비되면 한 번에 반영한다.
  let kmap = null;
  let pendingFit = null;
  let lastRender = null; // [items, selectedId] — 준비되면 이것으로 그린다.
  const markers = new Map(); // id → { overlay, el, look, label, position, selected }
  let controls = null;

  // 지도 상태: 'idle'(아직 안 함) → 'loading' → 'ready' | 'failed'(다시 시도 가능) | 'nokey'(설정 문제라 다시 해도 같음).
  let mapState = 'idle';
  const setState = (s) => {
    mapState = s;
    onState?.(s);
  };

  // 지도 칸 안에 안내 문구를 띄운다(키 없음·불러오기 실패). 목록·상세 정보는 그대로 쓸 수 있다.
  function showMapMessage(...lines) {
    fill(el, h('div', { class: 'map-message', role: 'status' }, lines.map((t) => h('p', {}, t))));
  }

  // 작업자에게는 쉬운 안내와 [지도 다시 불러오기]만 보여 준다. 등록 도메인 같은 관리자용 설명은 콘솔에만 남긴다.
  function showMapFailure() {
    fill(
      el,
      h(
        'div',
        { class: 'map-message', role: 'status' },
        h('p', {}, MAP_FAILED_MESSAGE),
        h('button', { type: 'button', class: 'btn', id: `${idPrefix}map-retry`, onclick: () => start() }, '지도 다시 불러오기'),
      ),
    );
  }

  // 지도를 (다시) 불러온다. 실패하면 [지도 다시 불러오기]를 보여 준다.
  function start() {
    if (mapState === 'loading' || mapState === 'ready' || mapState === 'nokey') return;
    setState('loading');
    showMapMessage('지도를 불러오는 중…');
    initMap().catch((err) => {
      kmap = null;
      setState('failed');
      console.warn(
        `[홈포인트] 카카오맵을 불러오지 못했습니다. developers.kakao.com에서 이 주소(${location.origin})가 Web 플랫폼에 등록되어 있고 "카카오맵" 사용 설정이 켜져 있는지 확인해 주세요.`,
        err,
      );
      showMapFailure();
    });
  }

  let baseLayerKey = 'map';
  let cadastralOn = false;

  function syncMapToggles() {
    if (!controls) return;
    for (const btn of controls.querySelectorAll('.layer-toggle [data-layer]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.layer === baseLayerKey));
    }
    controls.querySelector('.layer-toggle [data-overlay="cadastral"]')?.setAttribute('aria-pressed', String(cadastralOn));
  }

  function setBaseLayer(key) {
    if (!BASE_LAYERS[key] || !kmap) return;
    baseLayerKey = key;
    kmap.setMapTypeId(kakao.maps.MapTypeId[BASE_LAYERS[key].type]);
    writeStorage(BASE_LAYER_STORAGE_KEY, key);
    syncMapToggles();
  }

  function setCadastral(on) {
    if (!kmap) return;
    cadastralOn = on;
    if (on) kmap.addOverlayMapTypeId(kakao.maps.MapTypeId.USE_DISTRICT);
    else kmap.removeOverlayMapTypeId(kakao.maps.MapTypeId.USE_DISTRICT);
    writeStorage(CADASTRAL_STORAGE_KEY, on ? '1' : '0');
    syncMapToggles();
  }

  // 지도 오른쪽 위 버튼. 카카오 지도 칸 밖(겹친 층)에 두어 지도 끌기·확대와 섞이지 않게 한다.
  function mapControls() {
    return h(
      'div',
      { class: 'map-controls' },
      h(
        'div',
        { class: 'layer-toggle', role: 'group', 'aria-label': '배경 지도' },
        Object.entries(BASE_LAYERS).map(([key, { label }]) =>
          h('button', { type: 'button', 'data-layer': key, 'aria-pressed': 'false', onclick: () => setBaseLayer(key) }, label),
        ),
      ),
      h(
        'div',
        { class: 'layer-toggle', role: 'group', 'aria-label': '겹쳐 보기' },
        h(
          'button',
          { type: 'button', 'data-overlay': 'cadastral', 'aria-pressed': 'false', title: '지적편집도(필지 경계)', onclick: () => setCadastral(!cadastralOn) },
          '필지',
        ),
      ),
      h(
        'div',
        { class: 'layer-toggle locate-toggle', role: 'group', 'aria-label': '내 위치' },
        h(
          'button',
          { type: 'button', id: `${idPrefix}locate-btn`, 'aria-label': '현위치', title: '현위치', onclick: () => locateMe() },
          locateIcon(),
          '현위치',
        ),
      ),
    );
  }

  let locating = false;
  let locateGen = 0; // reset 전에 요청한 위치가 늦게 와도 그리지 않게
  let locateDot = null;
  let locateCircle = null;

  function clearLocateMarks() {
    locateDot?.setMap(null);
    locateCircle?.setMap(null);
    locateDot = null;
    locateCircle = null;
  }

  function setLocateBusy(on) {
    locating = on;
    const btn = controls?.querySelector('.locate-toggle button');
    if (!btn) return;
    btn.setAttribute('aria-busy', String(on));
    btn.classList.toggle('is-busy', on);
  }

  function showMyLocation(coords) {
    if (!kmap) return;
    clearLocateMarks();
    const pos = new kakao.maps.LatLng(coords.latitude, coords.longitude);
    if (coords.accuracy > 0 && coords.accuracy <= LOCATE_MAX_ACCURACY_M) {
      locateCircle = new kakao.maps.Circle({
        center: pos,
        radius: coords.accuracy,
        strokeWeight: 1,
        strokeColor: '#1a73e8',
        strokeOpacity: 0.6,
        fillColor: '#1a73e8',
        fillOpacity: 0.15,
        map: kmap,
      });
    }
    // 핀 클릭을 가리지 않게 pointer-events는 CSS에서 끈다.
    locateDot = new kakao.maps.CustomOverlay({
      position: pos,
      content: h('div', { class: 'my-location', 'aria-hidden': 'true' }),
      xAnchor: 0.5,
      yAnchor: 0.5,
      zIndex: 1,
      map: kmap,
    });
    kmap.setCenter(pos);
    if (kmap.getLevel() > LOCATE_LEVEL) kmap.setLevel(LOCATE_LEVEL, { anchor: pos });
  }

  function locateMe() {
    if (locating || !kmap) return;
    if (!window.isSecureContext || !navigator.geolocation) {
      toast('이 주소에서는 현위치를 쓸 수 없습니다(https에서만 됩니다).');
      return;
    }
    setLocateBusy(true);
    const gen = locateGen;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocateBusy(false);
        if (gen === locateGen) showMyLocation(pos.coords);
      },
      (err) => {
        setLocateBusy(false);
        if (gen !== locateGen) return;
        toast(
          err?.code === 1
            ? '위치 권한이 꺼져 있습니다. 브라우저(앱) 설정에서 위치를 허용해 주세요.'
            : err?.code === 3
              ? '현위치를 찾는 데 시간이 너무 걸립니다. 다시 눌러 주세요.'
              : '현위치를 찾지 못했습니다.',
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
    );
  }

  // 핀을 다시 그리지 않고 지도 칸의 클래스만 바꾼다(숨김은 CSS가 맡는다).
  function syncMemoLabels() {
    if (!kmap) return;
    const level = kmap.getLevel();
    el.classList.toggle('hide-memo', level > MEMO_LABEL_MAX_LEVEL);
    el.classList.toggle('hide-names', level > NAME_LABEL_MAX_LEVEL);
  }

  // 키가 틀렸거나, 이 주소가 앱에 등록되지 않았거나, 인터넷이 끊기면 loadKakaoSdk가 던진다(start가 받아 안내한다).
  async function initMap() {
    // 키는 config.js(window.APP_CONFIG.kakaoJsKey)에 들어 있다. 카카오 콘솔에 등록한 도메인에서만 동작하는 공개 키다.
    const key = config.kakaoJsKey;
    if (!key) {
      setState('nokey');
      showMapMessage('카카오맵 키가 없습니다. config.js의 kakaoJsKey(.env의 KAKAO_JS_KEY 또는 배포 설정의 Secrets)를 확인해 주세요.');
      return;
    }
    const maps = await loadKakaoSdkOnce(key);
    el.replaceChildren();
    kmap = new maps.Map(el, { center: new maps.LatLng(...INITIAL_CENTER), level: INITIAL_LEVEL });
    setState('ready');
    // 화면 폭이 바뀌어 지도 칸 크기가 달라지면 카카오 지도에 알려 줘야 빈 곳 없이 다시 그린다.
    new ResizeObserver(() => kmap?.relayout()).observe(el);
    maps.event.addListener(kmap, 'zoom_changed', syncMemoLabels);
    controls = mapControls();
    area.append(controls);

    const savedLayer = readStorage(BASE_LAYER_STORAGE_KEY);
    setBaseLayer(BASE_LAYERS[savedLayer] ? savedLayer : 'map');
    if (readStorage(CADASTRAL_STORAGE_KEY) === '1') setCadastral(true);
    syncMapToggles();
    syncMemoLabels();

    if (lastRender) render(...lastRender);
    if (pendingFit) fit(pendingFit);
    pendingFit = null;
  }

  // 핀 하나. 누르거나(클릭) 초점을 둔 채 Enter·Space를 누르면 onSelect.
  function createPin(item) {
    const pinEl = h('div', { class: 'pin', tabindex: '0', role: 'button', 'data-id': item.id });
    // 지도 끌기·클릭이 핀 아래로 새지 않게 한다.
    for (const type of ['mousedown', 'touchstart', 'dblclick']) pinEl.addEventListener(type, (e) => e.stopPropagation());
    pinEl.addEventListener('click', (e) => {
      e.stopPropagation();
      onSelect(item.id);
    });
    pinEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onSelect(item.id, { pan: true });
    });
    const overlay = new kakao.maps.CustomOverlay({
      position: new kakao.maps.LatLng(item.lat, item.lng),
      content: pinEl,
      xAnchor: 0.5,
      yAnchor: 1,
      clickable: true,
    });
    overlay.setMap(kmap);
    return { overlay, el: pinEl };
  }

  function render(items, selectedId) {
    lastRender = [items, selectedId];
    if (!kmap) return;
    const visibleIds = new Set(items.map((p) => p.id));
    for (const [id, marker] of markers) {
      if (!visibleIds.has(id)) {
        marker.overlay.setMap(null);
        markers.delete(id);
      }
    }
    // 핀은 그대로 두고, 모양(색·선택·말풍선)·이름표·위치·쌓는 순서 중 바뀐 것만 고친다.
    // 장소 하나를 고를 때 수백 개 핀을 모두 다시 그리지 않게 한다(바뀌는 핀은 앞서 고른 것과 새로 고른 것 둘뿐).
    for (const p of items) {
      const selected = p.id === selectedId;
      let marker = markers.get(p.id);
      if (!marker) {
        marker = createPin(p);
        markers.set(p.id, marker);
      }
      const { el: pinEl, overlay } = marker;
      const { html, label, title } = pin(p, selected);
      const look = `${selected}|${html}`;
      if (marker.look !== look) {
        marker.look = look;
        pinEl.className = selected ? 'pin selected' : 'pin';
        pinEl.innerHTML = html;
      }
      if (marker.label !== label || marker.title !== title) {
        marker.label = label;
        marker.title = title;
        pinEl.title = title;
        pinEl.setAttribute('aria-label', label);
      }
      const position = `${p.lat},${p.lng}`;
      if (marker.position !== position) {
        marker.position = position;
        overlay.setPosition(new kakao.maps.LatLng(p.lat, p.lng));
      }
      // 고른 핀을 맨 위에.
      if (marker.selected !== selected) {
        marker.selected = selected;
        overlay.setZIndex(selected ? 10 : 1);
      }
    }
  }

  // 모든 장소가 보이게 맞춘다. 장소가 하나뿐이면 너무 가까워지지 않게 3단계에서 멈춘다.
  function fit(items) {
    if (items.length === 0) return;
    if (!kmap) {
      pendingFit = items;
      return;
    }
    const bounds = new kakao.maps.LatLngBounds();
    for (const p of items) bounds.extend(new kakao.maps.LatLng(p.lat, p.lng));
    kmap.setBounds(bounds, 40, 40, 40, 40);
    if (kmap.getLevel() < 3) kmap.setLevel(3);
  }

  // 지도 칸 크기를 바꾸되 화면에 보이던 지도는 제자리(위 끝 기준)에 둔다. 휴대폰 아래 창 높이 조절(sheet-ui.js)이 쓴다.
  // apply()가 칸 크기를 바꾼다. 카카오 지도는 relayout하면 가운데 좌표를 새 칸의 가운데에 두므로, 칸이 아래로 늘거나
  // 줄면 지도가 그 절반만큼 밀린다. 새 칸의 가운데에 올 좌표를 (옛 화면 기준으로) 미리 구해 relayout 뒤 그 자리로 바로 옮긴다.
  function resizeKeepingTop(apply) {
    const before = el.getBoundingClientRect();
    apply();
    if (!kmap) return;
    const after = el.getBoundingClientRect();
    if (after.width < 1 || after.height < 1) return;
    if (Math.abs(after.height - before.height) < 1 && Math.abs(after.width - before.width) < 1) return;
    const center = kmap.getProjection().coordsFromContainerPoint(new kakao.maps.Point(after.width / 2, after.height / 2));
    kmap.relayout();
    kmap.setCenter(center);
  }

  // 고른 장소로 지도를 옮긴다. 멀리 있으면 4단계(예전 15배율쯤)까지 다가간다.
  function panTo(p) {
    if (!kmap) return;
    const latlng = new kakao.maps.LatLng(p.lat, p.lng);
    if (kmap.getLevel() > 4) kmap.setLevel(4, { anchor: latlng });
    kmap.panTo(latlng);
  }

  function reset() {
    locateGen++;
    pendingFit = null;
    clearLocateMarks();
    if (!kmap) return;
    kmap.setLevel(INITIAL_LEVEL);
    kmap.setCenter(new kakao.maps.LatLng(...INITIAL_CENTER));
  }

  return {
    get state() {
      return mapState;
    },
    reset,
    start,
    render,
    fit,
    panTo,
    resizeKeepingTop,
    relayout: () => kmap?.relayout(),
  };
}

// 홈 포인트 핀: 장소 색·미션 진행도(완료/전체)·메모 말풍선·이름표.
function homePin(p, selected) {
  const { total, done } = missionProgress(p.mission, p.missions);
  const color = placeColor(p);
  const progress = total > 0 ? `${done}/${total}` : '';
  // 화면 읽기 프로그램에는 이름과 진행 상태를 함께 알려 준다("SW_01, 진행 중 1/34").
  return {
    html: pinHtml(color, selected, p.memo.trim(), progress, p.name),
    label: `${p.name}, ${colorLabel(color)}${progress ? ` ${progress}` : ''}`,
    title: p.name,
  };
}

// 핀 모양(SVG)과 메모 말풍선. 메모나 미션이 있는 장소는 핀 바로 위에 미션 진행도(완료/전체)와 메모 내용을 띄운다.
// 다른 지도도 같은 핀 모양을 쓸 수 있게 내보낸다(문자열은 여기서 이스케이프한다).
export function pinHtml(color, selected, memo, progress = '', name = '') {
  const w = selected ? 34 : 26;
  const hgt = Math.round((w * 4) / 3);
  const memoLabel =
    memo || progress
      ? `<span class="memo-label"><svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 4v-4H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z" fill="${color}"/></svg>
        ${progress ? `<b class="memo-progress">${escapeHtml(progress)}</b>` : ''}${memo ? `<span class="memo-text">${escapeHtml(memo)}</span>` : ''}</span>`
      : '';
  // 이름표는 핀 이름(aria-label)과 겹치므로 화면 읽기 프로그램에는 숨긴다.
  const nameLabel = name ? `<span class="name-label" aria-hidden="true">${escapeHtml(name)}</span>` : '';
  return `<svg class="pin-shape" viewBox="0 0 24 32" width="${w}" height="${hgt}" aria-hidden="true">
      <path d="M12 1C5.9 1 1 5.8 1 11.8 1 20 12 31 12 31s11-11 11-19.2C23 5.8 18.1 1 12 1z" fill="${color}" stroke="#fff" stroke-width="1.6"/>
      <circle cx="12" cy="11.6" r="4.2" fill="#fff"/></svg>${nameLabel}${memoLabel}`;
}

// ── 홈 포인트 지도(첫 인스턴스). 아래 export는 예전 이름 그대로 이 지도로 이어진다. ──
// 지도 상태(app.js가 online 때 'failed'면 다시 부른다). homeMap.state와 같다.
export let mapState = 'idle';
export const homeMap = createMapView({
  el: $('#map'),
  area: $('.map-area'),
  pin: homePin,
  // 장소 고르기는 위쪽 모듈(detail-ui.js 등)에 있어 hooks로 부른다. 고르면 상세 정보 제목으로 초점을 옮긴다.
  onSelect: (id, opts) => {
    if (hooks.requestSelect(id, opts)) focusDetailTitle();
  },
  onState: (s) => (mapState = s),
});
export const startMap = () => homeMap.start();
export const renderMarkers = (visible) => homeMap.render(visible, state.selectedId);
export const fitToPlaces = (places) => homeMap.fit(places);
export const resizeMapKeepingTop = (apply) => homeMap.resizeKeepingTop(apply);
export const panToPlace = (p) => homeMap.panTo(p);

// 높이가 낮은 화면(가로로 든 휴대폰, 500px 이하)에서는 지도를 접어 목록을 넓게 쓸 수 있다. 고른 값은 기억한다.
const MAP_COLLAPSED_KEY = 'mapCollapsed';
let mapCollapsed = readStorage(MAP_COLLAPSED_KEY) === '1';
function syncMapToggle() {
  $('.app').classList.toggle('map-collapsed', mapCollapsed);
  const btn = $('#map-toggle');
  btn.setAttribute('aria-expanded', String(!mapCollapsed));
  btn.textContent = mapCollapsed ? '지도 펼치기' : '지도 접기';
}
$('#map-toggle').addEventListener('click', () => {
  mapCollapsed = !mapCollapsed;
  writeStorage(MAP_COLLAPSED_KEY, mapCollapsed ? '1' : '0');
  syncMapToggle();
  refocus('#map-toggle');
});
syncMapToggle();
