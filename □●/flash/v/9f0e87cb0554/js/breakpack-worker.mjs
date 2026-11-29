// js/breakpack.mjs packLoop() in a worker (js/breaks.js packOff()): a WAV packed into a loop of DRUMS/Breaks without
// holding the page (a second or two each; all 32 loops of clean-breaks for the emulator: half a minute or more).
// { id, wav: ArrayBuffer, opts } -> { id, blob: Uint8Array } or { id, error }
import { packLoop } from "./breakpack.mjs";

self.onmessage = (e) => {
  const { id, wav, opts } = e.data;
  try {
    const { blob } = packLoop(new Uint8Array(wav), opts);
    self.postMessage({ id, blob }, [blob.buffer]);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message ?? err) });
  }
};
