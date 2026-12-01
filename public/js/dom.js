export const $ = (sel) => document.querySelector(sel);
export const isTouch = matchMedia('(pointer: coarse)').matches;
export const isNarrow = () => matchMedia('(max-width: 700px)').matches;
