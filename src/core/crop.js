/**
 * 쪽 둘레의 빈 여백 찾기.
 *
 * 원본은 건드리지 않는다. 보이는 범위만 CSS(object-view-box)로 좁힌다.
 * 원칙은 "애매하면 자르지 않는다" — 네 귀퉁이가 같은 흰색·검은색이 아니거나,
 * 그림이 지나치게 많이 잘려 나가면 그대로 둔다.
 */

const TOLERANCE = 24; // 여백색과 이 이상 다르면 그림
const MIN_KEEP = 0.6; // 가로·세로 모두 이만큼은 남아야 한다
const MIN_TRIM = 0.02; // 이보다 얇은 여백은 그냥 둔다
const PADDING = 0.008; // 그림이 화면 끝에 붙지 않게 남기는 폭

/**
 * @param {Uint8ClampedArray} rgba  w×h×4
 * @returns {{top:number,right:number,bottom:number,left:number}|null} 0~1 비율
 */
export function contentInsets(rgba, width, height) {
  if (width < 20 || height < 20) return null;
  const luma = (x, y) => {
    const i = (y * width + x) * 4;
    return (rgba[i] * 3 + rgba[i + 1] * 6 + rgba[i + 2]) / 10;
  };
  const corners = [luma(0, 0), luma(width - 1, 0), luma(0, height - 1), luma(width - 1, height - 1)];
  const white = corners.every((v) => v >= 232);
  if (!white && !corners.every((v) => v <= 23)) return null;
  const background = corners.reduce((sum, v) => sum + v, 0) / 4;

  // 먼지 한두 점은 여백으로 친다
  const isBlank = (length, at) => {
    let marks = 0;
    for (let i = 0; i < length; i++) {
      if (Math.abs(at(i) - background) > TOLERANCE && ++marks > 1) return false;
    }
    return true;
  };
  const blankRow = (y) => isBlank(width, (x) => luma(x, y));
  const blankColumn = (x) => isBlank(height, (y) => luma(x, y));

  let top = 0;
  while (top < height && blankRow(top)) top++;
  if (top === height) return null; // 통째로 빈 쪽
  let bottom = 0;
  while (blankRow(height - 1 - bottom)) bottom++;
  let left = 0;
  while (left < width && blankColumn(left)) left++;
  let right = 0;
  while (right < width && blankColumn(width - 1 - right)) right++;

  const insets = {
    top: top / height - PADDING,
    right: right / width - PADDING,
    bottom: bottom / height - PADDING,
    left: left / width - PADDING,
  };
  for (const side of Object.keys(insets)) if (insets[side] < MIN_TRIM) insets[side] = 0;
  if (1 - insets.left - insets.right < MIN_KEEP || 1 - insets.top - insets.bottom < MIN_KEEP) return null;
  return Object.values(insets).some(Boolean) ? insets : null;
}

/** 읽어 온 그림의 여백을 재서 --crop 에 적는다. 실패하면(다른 출처 등) 그대로 둔다 */
export async function markMargins(img) {
  try {
    // 긴 웹툰 컷은 재지 않는다 — 픽셀이 많아 스크롤이 버벅인다
    if (!img.naturalWidth || img.naturalHeight > img.naturalWidth * 2.5) return;
    const width = 200;
    const height = Math.round((width * img.naturalHeight) / img.naturalWidth);
    const bitmap = await createImageBitmap(img, { resizeWidth: width, resizeHeight: height });
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const insets = contentInsets(context.getImageData(0, 0, width, height).data, width, height);
    if (!insets) return img.style.removeProperty('--crop');
    const { top, right, bottom, left } = insets;
    const pct = (v) => `${(v * 100).toFixed(2)}%`;
    img.style.setProperty('--crop', `inset(${pct(top)} ${pct(right)} ${pct(bottom)} ${pct(left)})`);
  } catch {
    /* 못 재면 원본 그대로 */
  }
}
