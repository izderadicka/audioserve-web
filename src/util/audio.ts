export async function loadAudioFile(filepath: string, audioCtx: AudioContext) {
    const response = await fetch(filepath);
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    return audioBuffer;
  }

export function playBuffer(track: AudioBuffer, audioCtx: AudioContext) {
        const trackSource = audioCtx.createBufferSource();
        trackSource.buffer = track;
        trackSource.connect(audioCtx.destination)
        trackSource.start();
}

export function createAudioContext(): AudioContext {
    const AudioContext = window.AudioContext; //|| window.webkitAudioContext;
    const ac = new AudioContext();
    if (ac.state === 'suspended') {
        ac.resume();
    }
    return ac
}
/**
 * Creates object URL with short silent WAV (8-bit mono PCM).
 * Used to keep some audio playing during track transitions, so that
 * mobile Chrome (Android) does not stop its media foreground service
 * in the gap between tracks when page is in background.
 */
export function createSilentAudioUrl(seconds = 1, sampleRate = 8000): string {
  const numSamples = Math.round(seconds * sampleRate);
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, numSamples, true);
  new Uint8Array(buffer, 44).fill(128); // 128 is silence for 8-bit PCM
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}
