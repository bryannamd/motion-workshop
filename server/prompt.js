// AI 그림 서비스에 보낼 영어 요청문. 캐릭터를 그대로 두고 고른 곳만 바꾸라고 단단히 적어 둡니다.
export const FRAME_REQUESTS = {
  blink: 'the eyes gently closed, as in a happy blink (curved closed-eye lines in the same outline color)',
  mouth: 'the mouth open, as if cheerfully talking or saying "ah"',
  armUp: 'the arm raised up high in a cheerful greeting',
};

const RULES = [
  'This is a 2D character illustration. Keep it the exact same character: same design, proportions, colors, outline thickness, shading and art style.',
  'Only change the area marked by the mask (the transparent area of the mask, or the pink highlight in the hint image). Leave every other pixel unchanged.',
  'Keep the background fully transparent (or plain white if transparency is not possible).',
  'Do not add text, logos, new objects, extra limbs, extra characters, borders or shadows on the ground.',
];

/** 사용자 글은 따옴표로 감싸 요청의 한 부분으로만 넣고, 길이와 줄바꿈을 정리합니다. */
export const cleanText = (s, max = 200) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/["\\]/g, "'").trim().slice(0, max);

export function buildPrompt({ kind, request, parts = [], back = false }) {
  const names = parts.map((p) => cleanText(p, 30)).filter(Boolean);
  if (kind === 'layer') {
    return [
      `Redraw only one body part of this character${names.length ? ` (labelled in Korean: "${names[0]}")` : ''} as its own separate animation layer: the part alone, on a fully transparent background, at exactly the same position and size as in the original image.`,
      'Draw it as one clean, complete piece: a single closed outline of the same thickness and color as the original, no stray line fragments, no bits of neighbouring parts, no background.',
      back
        ? 'This part sits behind the body. Continue it naturally under the body edge inside the marked area (the hidden part will stay hidden when it is still and shows when it moves).'
        : 'This part sits in front of the body. Keep its visible shape exactly as in the original; where it joins the body, close the joint with a short rounded end inside the marked area instead of leaving an open cut.',
      'Everything outside this part must be transparent. Same design, colors, shading and art style as the original.',
    ].join('\n');
  }
  if (kind === 'fill') {
    return [
      `Remove the separated part${names.length > 1 ? 's' : ''}${names.length ? ` (labelled in Korean: ${names.map((n) => `"${n}"`).join(', ')})` : ''} inside the masked area and paint what would be behind ${names.length > 1 ? 'them' : 'it'}: the continuation of the character's body, with its outline where the body edge is.`,
      'If the masked area is outside the body, leave it transparent.',
      ...RULES,
    ].join('\n');
  }
  const want = (Object.hasOwn(FRAME_REQUESTS, request) && FRAME_REQUESTS[request]) || `this change requested by the user (in Korean or English): "${cleanText(request)}"`;
  return [
    `Redraw only the masked part${names.length ? ` (labelled in Korean: "${names[0]}")` : ''} so that it shows ${want}.`,
    'This image will be one frame of a simple animation, so the result must line up exactly with the original at the edges of the masked area.',
    ...RULES,
  ].join('\n');
}
