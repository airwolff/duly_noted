// hls.js ships no declarations for its `light` entry (it has no subtitles,
// EME or alternate audio, none of which the THS player needs). Its API is
// the full build's, so reuse those types.
declare module 'hls.js/light' {
  export * from 'hls.js';
  export { default } from 'hls.js';
}
